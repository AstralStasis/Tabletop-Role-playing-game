'use strict';

var dns = require('dns');
var net = require('net');
var ai = require('./ai');

// User-supplied model hosts may never resolve to the server's private network.
function isPublicAddress(address) {
  var family = net.isIP(address);
  if (family === 4) {
    var n = address.split('.').map(Number);
    if (n[0] === 0 || n[0] === 10 || n[0] === 127 || n[0] >= 224) return false;
    if (n[0] === 100 && n[1] >= 64 && n[1] <= 127) return false;
    if (n[0] === 169 && n[1] === 254) return false;
    if (n[0] === 172 && n[1] >= 16 && n[1] <= 31) return false;
    if (n[0] === 192 && (n[1] === 168 || (n[1] === 0 && (n[2] === 0 || n[2] === 2)) || (n[1] === 88 && n[2] === 99))) return false;
    if (n[0] === 198 && (n[1] === 18 || n[1] === 19 || (n[1] === 51 && n[2] === 100))) return false;
    if (n[0] === 203 && n[1] === 0 && n[2] === 113) return false;
    return true;
  }
  if (family === 6) {
    var normalized;
    try { normalized = new URL('https://[' + address + ']').hostname.slice(1, -1).toLowerCase(); } catch (error) { return false; }
    var blocks = normalized.split(':');
    var first = parseInt(blocks[0], 16);
    var second = parseInt(blocks[1] || '0', 16);
    // Restrict IPv6 to global unicast, excluding transition and special-use ranges.
    return first >= 0x2000 && first < 0x4000 && first !== 0x2002 &&
      !(first === 0x2001 && (second < 0x200 || second === 0xdb8)) &&
      !(first === 0x3fff && second < 0x1000);
  }
  return false;
}

function parsePublicUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) {
    throw ai.apiError(400, 'AI_BASE_URL_INVALID', '请填写有效的 HTTPS Base URL。');
  }
  var target;
  try { target = ai.responsesEndpoint(value.trim()); } catch (error) {
    throw ai.apiError(400, 'AI_BASE_URL_INVALID', 'Base URL 必须使用 HTTPS，且不能包含账号、查询参数或片段。');
  }
  var hostname = target.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname === 'localhost' || /(?:^|\.)(?:localhost|local|internal|home|invalid|test)$/.test(hostname) ||
      (!net.isIP(hostname) && hostname.indexOf('.') === -1) || (net.isIP(hostname) && !isPublicAddress(hostname))) {
    throw ai.apiError(400, 'AI_BASE_URL_FORBIDDEN', 'AI 服务必须使用可公开访问的 HTTPS 地址，不支持本机或内网地址。');
  }
  return { target: target, hostname: hostname, baseUrl: value.trim().replace(/\/+$/, '') };
}

function lookupAll(hostname, lookup) {
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = setTimeout(function () { done(new Error('DNS timeout')); }, 5000);
    function done(error, addresses) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error || !Array.isArray(addresses) || !addresses.length) {
        reject(ai.apiError(400, 'AI_HOST_UNAVAILABLE', '无法解析 AI 服务域名，请检查 Base URL 与服务器 DNS。'));
      } else resolve(addresses);
    }
    try { (lookup || dns.lookup)(hostname, { all: true, verbatim: true }, done); } catch (error) { done(error); }
  });
}

async function resolvePublicTarget(value, options) {
  options = options || {};
  var parsed = parsePublicUrl(value);
  var family = net.isIP(parsed.hostname);
  var addresses = family ? [{ address: parsed.hostname, family: family }] : await lookupAll(parsed.hostname, options.lookup);
  if (addresses.some(function (entry) { return !entry || !isPublicAddress(entry.address); })) {
    throw ai.apiError(400, 'AI_BASE_URL_FORBIDDEN', 'AI 域名解析到了本机、内网或保留地址，已阻止请求。');
  }
  var chosen = addresses.filter(function (entry) { return net.isIP(entry.address) === 4; })[0] || addresses[0];
  return {
    baseUrl: parsed.baseUrl,
    // HTTPS keeps the original host for TLS verification; only DNS is pinned.
    lookup: function (hostname, lookupOptions, callback) {
      if (typeof lookupOptions === 'function') callback = lookupOptions;
      var normalized = String(hostname).toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
      if (normalized !== parsed.hostname) return callback(new Error('Unexpected model host'));
      callback(null, chosen.address, net.isIP(chosen.address));
    }
  };
}

module.exports = { isPublicAddress: isPublicAddress, parsePublicUrl: parsePublicUrl, resolvePublicTarget: resolvePublicTarget };
