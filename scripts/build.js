'use strict';

var fs = require('fs');
var path = require('path');

var root = path.resolve(__dirname, '..');
var destination = path.join(root, 'dist');
var files = ['index.html', 'styles.css', 'app.js'];

try {
  files.forEach(function (name) {
    if (!fs.statSync(path.join(root, name)).isFile()) {
      throw new Error('Source is not a file: ' + name);
    }
  });
  fs.mkdirSync(destination, { recursive: true });
  files.forEach(function (name) {
    fs.copyFileSync(path.join(root, name), path.join(destination, name));
  });
  console.log('Built ' + files.length + ' files into ' + destination);
} catch (error) {
  console.error('Build failed: ' + error.message);
  process.exitCode = 1;
}
