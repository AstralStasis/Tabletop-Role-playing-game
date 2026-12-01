'use strict';

var https = require('https');
var ai = require('./ai');

function modelsEndpoint(baseUrl) {
  var target = ai.responsesEndpoint(baseUrl);
  var suppliedPath = new URL(baseUrl).pathname.replace(/\/+$/, '');
  target.pathname = /\/models$/.test(suppliedPath) ? suppliedPath : target.pathname.replace(/\/responses$/, '/models');
  return target;
}

function parseModels(source) {
  var body;
  try { body = JSON.parse(source); } catch (error) {
    throw ai.apiError(502, 'MODELS_INVALID_RESPONSE', '模型列表响应不是有效 JSON，可检查地址或手动填写模型名。');
  }
  var entries = body && (Array.isArray(body.data) ? body.data : body.models);
  if (!Array.isArray(entries)) throw ai.apiError(502, 'MODELS_INVALID_RESPONSE', '该服务未返回可识别的模型列表，请手动填写模型名。');
  var ids = Object.create(null);
  entries.slice(0, 1000).forEach(function (entry) {
    var id = typeof entry === 'string' ? entry : entry && entry.id;
    if (typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\x00-\x1f\x7f]/.test(id)) ids[id] = true;
  });
  return Object.keys(ids).sort().map(function (id) { return { id: id }; });
}

function requestModels(config, options) {
  options = options || {};
  return new Promise(function (resolve, reject) {
    var target;
    try { target = modelsEndpoint(config.baseUrl); } catch (error) { reject(error); return; }
    var request;
    var settled = false;
    var timer = setTimeout(function () {
      finish(ai.apiError(504, 'UPSTREAM_TIMEOUT', '获取模型列表超时，请稍后重试或手动填写模型名。'));
      if (request) request.destroy();
    }, options.timeoutMs || 15000);
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    }
    try {
      request = (options.request || https.request)({
        protocol: target.protocol, hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || 443, path: target.pathname, method: 'GET', agent: false, lookup: options.lookup,
        headers: { Authorization: 'Bearer ' + config.apiKey, Accept: 'application/json', 'User-Agent': ai.USER_AGENT }
      }, function (response) {
        var status = response.statusCode || 0;
        if (status < 200 || status >= 300) { finish(ai.upstreamStatusError(status)); response.destroy(); return; }
        var chunks = [];
        var bytes = 0;
        response.on('data', function (chunk) {
          if (settled) return;
          var data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += data.length;
          if (bytes > (options.upstreamBytes || ai.LIMITS.upstreamBytes)) {
            finish(ai.apiError(502, 'MODELS_TOO_LARGE', '模型列表过大，请手动填写模型名。'));
            response.destroy();
            request.destroy();
          } else chunks.push(data);
        });
        response.on('end', function () {
          if (settled) return;
          try { finish(null, parseModels(Buffer.concat(chunks).toString('utf8'))); } catch (error) { finish(error); }
        });
        response.on('aborted', function () { finish(ai.apiError(502, 'MODELS_INCOMPLETE', '模型列表连接中断，请重试。')); });
        response.on('error', function () { finish(ai.apiError(502, 'UPSTREAM_NETWORK_ERROR', '读取模型列表失败，请稍后重试。')); });
      });
      request.on('error', function () { finish(ai.apiError(502, 'UPSTREAM_NETWORK_ERROR', '无法连接模型列表接口，请检查 Base URL 与网络。')); });
      if (options.onRequest) options.onRequest(request);
      request.end();
    } catch (error) { finish(ai.apiError(502, 'UPSTREAM_NETWORK_ERROR', '无法发起模型列表请求，请检查 AI 配置。')); }
  });
}

module.exports = { modelsEndpoint: modelsEndpoint, parseModels: parseModels, requestModels: requestModels };
