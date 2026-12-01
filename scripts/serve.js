'use strict';

var fs = require('fs');
var http = require('http');
var path = require('path');
var url = require('url');

var host = process.env.HOST || '127.0.0.1';
var port = process.env.PORT === undefined ? 4173 : Number(process.env.PORT);
var root = path.resolve(__dirname, '..', process.argv.indexOf('--dist') !== -1 ? 'dist' : '.');
var files = {
  '/': { name: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { name: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { name: 'styles.css', type: 'text/css; charset=utf-8' },
  '/app.js': { name: 'app.js', type: 'application/javascript; charset=utf-8' }
};

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('PORT must be an integer from 0 to 65535.');
  process.exitCode = 1;
} else {
  var server = http.createServer(function (request, response) {
    function reply(status, text, extraHeaders) {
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

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      reply(405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
      return;
    }

    var pathname;
    try {
      pathname = decodeURIComponent(url.parse(request.url).pathname || '/');
    } catch (error) {
      reply(400, 'Bad Request\n');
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
      response.writeHead(200, {
        'Content-Type': file.type,
        'Content-Length': content.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      });
      response.end(request.method === 'HEAD' ? undefined : content);
    });
  });

  server.on('error', function (error) {
    console.error('Unable to start server: ' + error.message);
    process.exitCode = 1;
  });

  server.listen(port, host, function () {
    var address = server.address();
    var displayHost = host.indexOf(':') === -1 ? host : '[' + host + ']';
    console.log('Tavern is ready at http://' + displayHost + ':' + address.port);
    console.log('Serving ' + root);
  });
}
