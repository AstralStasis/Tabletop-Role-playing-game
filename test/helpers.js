'use strict';
var assert = require('assert');
var fs = require('fs');
var http = require('http');
var os = require('os');
var path = require('path');
var createServer = require('../scripts/serve').createServer;

function removeDirectory(directory) {
  fs.readdirSync(directory).forEach(function (name) {
    var entry = path.join(directory, name);
    if (fs.statSync(entry).isDirectory()) removeDirectory(entry); else fs.unlinkSync(entry);
  });
  fs.rmdirSync(directory);
}
function temporary() { return fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-multiplayer-')); }
function publicDns(host, options, callback) { callback(null, [{ address: '93.184.216.34', family: 4 }]); }
function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () { server.removeListener('error', reject); resolve(server.address().port); });
  });
}
function close(server) { return new Promise(function (resolve, reject) { server.close(function (error) { if (error) reject(error); else resolve(); }); }); }
function request(port, endpoint, options) {
  options = options || {};
  var source = options.raw !== undefined ? options.raw : options.body === undefined ? '' : JSON.stringify(options.body);
  var headers = Object.assign({}, options.headers || {});
  if (options.cookie) headers.Cookie = options.cookie;
  if (source) {
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(source);
  }
  return new Promise(function (resolve, reject) {
    var req = http.request({ hostname: '127.0.0.1', port: port, path: endpoint, method: options.method || (source ? 'POST' : 'GET'), headers: headers }, function (res) {
      var parts = [];
      res.on('data', function (chunk) { parts.push(chunk); });
      res.on('end', function () {
        var text = Buffer.concat(parts).toString('utf8'), body;
        try { body = JSON.parse(text); } catch (error) { body = null; }
        resolve({ status: res.statusCode, body: body, text: text, headers: res.headers });
      });
      res.on('error', reject);
    });
    req.setTimeout(7000, function () { req.destroy(new Error('Test HTTP timeout: ' + endpoint)); });
    req.on('error', reject); req.end(source);
  });
}
function stream(port, roomId, cookie, headers) {
  var events = [], pending = [], ended = false, streamResponse, request;
  function settle() {
    pending.slice().forEach(function (waiter) {
      var found = events.filter(waiter.match)[0];
      if (found) { clearTimeout(waiter.timer); pending.splice(pending.indexOf(waiter), 1); waiter.resolve(found); }
    });
  }
  var ready = new Promise(function (resolve, reject) {
    request = http.get({ hostname: '127.0.0.1', port: port, path: '/api/rooms/' + roomId + '/events', headers: Object.assign({ Cookie: cookie }, headers || {}) }, function (res) {
      streamResponse = res;
      if (res.statusCode !== 200) { res.resume(); reject(new Error('SSE status ' + res.statusCode)); return; }
      var buffer = '';
      res.setEncoding('utf8');
      res.on('data', function (part) {
        buffer += part;
        var split;
        while ((split = buffer.indexOf('\n\n')) >= 0) {
          var frame = buffer.slice(0, split); buffer = buffer.slice(split + 2);
          var data = frame.split('\n').filter(function (line) { return line.indexOf('data: ') === 0; });
          if (data.length) { events.push(JSON.parse(data.map(function (line) { return line.slice(6); }).join('\n'))); settle(); }
        }
      });
      res.on('end', function () { ended = true; });
      res.on('error', function () { ended = true; });
      resolve(res.headers);
    });
    request.on('error', function (error) { if (!streamResponse) reject(error); });
  });
  return { ready: ready, events: events, ended: function () { return ended; },
    wait: function (match) {
      var found = events.filter(match)[0]; if (found) return Promise.resolve(found);
      return new Promise(function (resolve, reject) {
        var waiter = { match: match, resolve: resolve, timer: setTimeout(function () { pending.splice(pending.indexOf(waiter), 1); reject(new Error('SSE snapshot timeout')); }, 5000) }; pending.push(waiter);
      });
    },
    close: function () { if (streamResponse) streamResponse.destroy(); request.destroy(); pending.forEach(function (waiter) { clearTimeout(waiter.timer); }); }
  };
}
async function start(options) {
  var directory = options && options.dataDir || temporary();
  var server = createServer(Object.assign({ dataDir: directory, resolveHost: publicDns }, options || {}));
  await server.ready;
  var port = await listen(server);
  return { server: server, port: port, dataDir: directory };
}
async function register(app, name) {
  var response = await request(app.port, '/api/auth/register', { body: { username: name, displayName: name, password: 'password-for-' + name } });
  assert.strictEqual(response.status, 201, response.text);
  return { user: response.body.user, cookie: response.headers['set-cookie'][0].split(';')[0], response: response };
}
async function action(app, actor, roomId, type, payload, requestId) {
  return request(app.port, '/api/rooms/' + roomId + '/actions', { cookie: actor.cookie, body: { type: type, payload: payload || {}, requestId: requestId || require('crypto').randomBytes(16).toString('hex') } });
}
module.exports = { temporary: temporary, removeDirectory: removeDirectory, publicDns: publicDns, listen: listen, close: close, request: request, stream: stream, start: start, register: register, action: action };
