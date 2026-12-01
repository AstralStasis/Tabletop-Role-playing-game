'use strict';

var fs = require('fs');
var http = require('http');
var path = require('path');
var url = require('url');
var ai = require('./ai');
var storeModule = require('./store');
var multiplayerModule = require('./multiplayer');
var accountAI = require('./account-ai');
var network = require('./network');

var files = {
  '/': { name: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { name: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { name: 'styles.css', type: 'text/css; charset=utf-8' },
  '/app.js': { name: 'app.js', type: 'application/javascript; charset=utf-8' }
};

function createServer(options) {
  options = options || {};
  var projectRoot = options.root || path.resolve(__dirname, '..');
  var root = options.staticRoot || path.resolve(projectRoot, options.useDist ? 'dist' : '.');
  var store = null;
  var multiplayer = null;
  var handleAI = null;
  var closing = false;
  var settings = options.config || ai.readConfig(options);
  var environment = options.env || process.env;
  var fileEnv = {};
  try { fileEnv = ai.parseEnv(fs.readFileSync(path.join(projectRoot, '.env'), 'utf8')); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  var dataDir = options.dataDir || environment.DATA_DIR || fileEnv.DATA_DIR || path.join(projectRoot, 'data');
  dataDir = path.resolve(projectRoot, dataDir);
  var ready = storeModule.initializeStore({ dataDir: dataDir, defaultBaseUrl: settings.baseUrl, defaultModel: settings.model,
    encryptionKey: options.encryptionKey }).then(function (initialized) {
    store = initialized;
    multiplayer = multiplayerModule.createMultiplayerHandler({ store: store, validateBaseUrl: async function (value) {
      return (await network.resolvePublicTarget(value, { lookup: options.resolveHost })).baseUrl;
    } });
    handleAI = accountAI.createAccountApiHandler({ multiplayer: multiplayer, callModel: options.callModel,
      callModels: options.callModels, resolveHost: options.resolveHost });
    if (closing) multiplayer.close();
    return true;
  });
  // A caller can inspect server.ready; also handle startup failures before listen.
  ready.catch(function () {});
  var server = http.createServer(function (request, response) {
    function reply(status, text, extraHeaders) {
      if (response.writableEnded || response.destroyed) return;
      var content = Buffer.from(text, 'utf8');
      var headers = {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': content.length,
        'X-Content-Type-Options': 'nosniff'
      };
      if (extraHeaders) {
        Object.keys(extraHeaders).forEach(function (key) {
          headers[key] = extraHeaders[key];
        });
      }
      response.writeHead(status, headers);
      response.end(request.method === 'HEAD' ? undefined : content);
    }

    var pathname;
    try {
      pathname = decodeURIComponent(url.parse(request.url).pathname || '/');
    } catch (error) {
      reply(400, 'Bad Request\n');
      request.resume();
      return;
    }

    if (pathname === '/api' || pathname.indexOf('/api/') === 0) {
      ready.then(async function () {
        if (closing) { request.resume(); reply(503, 'Server is shutting down\n'); return; }
        if (await multiplayer(request, response, pathname)) return;
        handleAI(request, response, pathname);
      }).catch(function () {
        request.resume();
        ai.sendJson(response, 503, { error: { code: 'SERVER_UNAVAILABLE', message: '账户服务暂时不可用，请联系部署者检查数据库或服务状态。' } });
      });
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      reply(405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
      request.resume();
      return;
    }

    if (pathname === '/favicon.ico') {
      response.writeHead(204, { 'X-Content-Type-Options': 'nosniff' });
      response.end();
      return;
    }

    if (!Object.prototype.hasOwnProperty.call(files, pathname)) {
      reply(404, 'Not Found\n');
      return;
    }

    var file = files[pathname];
    fs.readFile(path.join(root, file.name), function (error, content) {
      if (error) {
        reply(error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : 500,
          error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'Not Found\n' : 'Internal Server Error\n');
        return;
      }
      if (response.writableEnded || response.destroyed) return;
      response.writeHead(200, {
        'Content-Type': file.type,
        'Content-Length': content.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      response.end(request.method === 'HEAD' ? undefined : content);
    });
  });
  server.ready = ready;
  var nativeClose = server.close;
  server.close = function (callback) {
    closing = true;
    if (multiplayer) multiplayer.close();
    return nativeClose.call(server, function (error) {
      ready.then(function () { if (store) store.close(); }, function () {}).then(function () {
        if (callback) callback(error);
      });
    });
  };
  server.setTimeout(110000);
  return server;
}

if (require.main === module) {
  var host = process.env.HOST || '127.0.0.1';
  var port = process.env.PORT === undefined ? 4173 : Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('PORT must be an integer from 0 to 65535.');
    process.exitCode = 1;
  } else {
    var useDist = process.argv.indexOf('--dist') !== -1;
    var server = createServer({ useDist: useDist });
    server.on('error', function (error) {
      console.error('Unable to start server: ' + error.message);
      process.exitCode = 1;
    });
    server.ready.then(function () { server.listen(port, host, function () {
      var address = server.address();
      var displayHost = host.indexOf(':') === -1 ? host : '[' + host + ']';
      console.log('Tavern is ready at http://' + displayHost + ':' + address.port);
      console.log('Serving ' + path.resolve(__dirname, '..', useDist ? 'dist' : '.'));
      console.log('Accounts and rooms: SQLite, single-process mode');
    }); }).catch(function (error) {
      console.error('Unable to initialize accounts: ' + error.message);
      process.exitCode = 1;
    });
    function shutdown() { server.close(function () { process.exitCode = 0; }); }
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  }
}

module.exports = { createServer: createServer };
