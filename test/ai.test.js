'use strict';

var assert = require('assert');
var http = require('http');
var EventEmitter = require('events');
var fs = require('fs');
var os = require('os');
var path = require('path');
var vm = require('vm');
var ai = require('../scripts/ai');
var createServer = require('../scripts/serve').createServer;
var cases = [];
var config = { baseUrl: 'https://provider.example.com', model: 'gpt-6.1-sol', apiKey: 'test-provider-secret', accessToken: 'test-site-secret' };
var appCookies = new Map();
function publicDns(host, options, callback) { callback(null, [{ address: '93.184.216.34', family: 4 }]); }
function removeDirectory(directory) {
  fs.readdirSync(directory).forEach(function (name) {
    var entry = path.join(directory, name);
    if (fs.statSync(entry).isDirectory()) removeDirectory(entry); else fs.unlinkSync(entry);
  });
  fs.rmdirSync(directory);
}

function test(name, run) { cases.push({ name: name, run: run }); }
function frame(type, extra) { return 'event: ' + type + '\ndata: ' + JSON.stringify(Object.assign({ type: type }, extra)) + '\n\n'; }
function completed(text) {
  return { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: text }] }] };
}
function sse(text) {
  return frame('response.output_text.delta', { delta: text.slice(0, 2) }) +
    frame('response.output_text.delta', { delta: text.slice(2) }) +
    frame('response.completed', { response: completed(text) });
}
function chat(text) { return { messages: [{ role: 'user', content: text || '我观察码头。' }], context: { campaign: '雾港', scene: '码头', characters: [] }, style: 'suspense' }; }
function listen(server) {
  return new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', function () { server.removeListener('error', reject); resolve(server.address().port); });
  });
}
function close(server) { return new Promise(function (resolve) { server.close(resolve); }); }
function request(port, pathname, options) {
  options = options || {};
  var source = options.raw === undefined ? (options.body === undefined ? '' : JSON.stringify(options.body)) : options.raw;
  var headers = Object.assign({}, options.headers || {});
  if (source) {
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(source);
  }
  if (options.auth !== false && appCookies.has(port)) headers.Cookie = options.token && options.token !== config.accessToken ? 'tavern_session=wrong' : appCookies.get(port);
  return new Promise(function (resolve, reject) {
    var req = http.request({ hostname: '127.0.0.1', port: port, path: pathname, method: options.method || (source ? 'POST' : 'GET'), headers: headers }, function (res) {
      var parts = [];
      res.on('data', function (part) { parts.push(part); });
      res.on('end', function () {
        var text = Buffer.concat(parts).toString('utf8');
        var body;
        try { body = JSON.parse(text); } catch (error) { body = null; }
        resolve({ status: res.statusCode, text: text, body: body, headers: res.headers });
      });
      res.on('error', reject);
    });
    req.setTimeout(5000, function () { req.destroy(new Error('Local test request timed out')); });
    req.on('error', reject);
    req.end(source);
  });
}
async function withApp(callModel, run, changes) {
  var current = Object.assign({}, config, changes || {});
  var directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-ai-test-'));
  var server = createServer({ config: current, callModel: callModel, dataDir: directory, resolveHost: publicDns });
  await server.ready;
  var port = await listen(server);
  try {
    var registration = await request(port, '/api/auth/register', { auth: false, body: { username: 'ai_tester', displayName: '测试玩家', password: 'test-password-12' } });
    assert.strictEqual(registration.status, 201);
    appCookies.set(port, registration.headers['set-cookie'][0].split(';')[0]);
    var saved = await request(port, '/api/settings/ai', { method: 'PUT', body: { baseUrl: current.baseUrl, model: current.model, apiKey: current.apiKey } });
    assert.strictEqual(saved.status, 200);
    await run(port);
  } finally { appCookies.delete(port); await close(server); removeDirectory(directory); }
}
function publicError(result, status, code) {
  assert.strictEqual(result.status, status);
  assert.strictEqual(result.body.error.code, code);
  assert.strictEqual(typeof result.body.error.message, 'string');
  assert.strictEqual(result.text.indexOf(config.apiKey), -1);
  assert.strictEqual(result.text.indexOf(config.accessToken), -1);
}
async function withProvider(respond, run) {
  var seen = [];
  var provider = http.createServer(function (req, res) {
    var parts = [];
    req.on('data', function (chunk) { parts.push(chunk); });
    req.on('end', function () {
      var entry = { url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(parts).toString('utf8')) };
      seen.push(entry);
      respond(req, res, entry, seen.length);
    });
  });
  var port = await listen(provider);
  function transport(options, callback) {
    return http.request(Object.assign({}, options, { protocol: 'http:', hostname: '127.0.0.1', port: port }), callback);
  }
  function callModel(current, payload, options) {
    return ai.requestResponses(current, payload, Object.assign({}, options || {}, { request: transport, timeoutMs: 1000 }));
  }
  try { await run(callModel, seen, transport); } finally { await close(provider); }
}

test('configuration parsing, defaults, endpoint normalization and secret-free status', async function () {
  var parsed = ai.parseEnv('\uFEFF# comment\nLLM_MODEL="gpt-6.1-sol"\nAPP_ACCESS_TOKEN=abc # comment\nLLM_API_KEY=\'a#b\'\n');
  assert.strictEqual(parsed.LLM_MODEL, 'gpt-6.1-sol');
  assert.strictEqual(parsed.APP_ACCESS_TOKEN, 'abc');
  assert.strictEqual(parsed.LLM_API_KEY, 'a#b');
  var tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-env-test-'));
  try {
    fs.writeFileSync(path.join(tempRoot, '.env'), 'LLM_API_KEY=file-key\nAPP_ACCESS_TOKEN=file-password\nLLM_MODEL=file-model\n');
    var loaded = ai.readConfig({ root: tempRoot, env: { LLM_MODEL: 'process-model', LLM_API_KEY: 'process-key' } });
    assert.strictEqual(loaded.apiKey, 'process-key');
    assert.strictEqual(loaded.model, 'process-model');
    assert.strictEqual(loaded.accessToken, 'file-password');
    assert.strictEqual(ai.readConfig({ root: tempRoot, env: { LLM_API_KEY: '' } }).apiKey, '');
  } finally {
    fs.unlinkSync(path.join(tempRoot, '.env'));
    fs.rmdirSync(tempRoot);
  }
  ['https://mock.invalid', 'https://mock.invalid/', 'https://mock.invalid/v1', 'https://mock.invalid/v1/', 'https://mock.invalid/v1/responses'].forEach(function (base) {
    assert.strictEqual(ai.responsesEndpoint(base).pathname, '/v1/responses');
  });
  ['http://mock.invalid', 'https://user:secret@mock.invalid', 'https://mock.invalid?key=secret'].forEach(function (base) {
    assert.throws(function () { ai.responsesEndpoint(base); }, function (error) { return error.code === 'AI_CONFIG_INVALID'; });
  });
  var status = JSON.stringify(ai.publicStatus(config));
  assert.strictEqual(status.indexOf(config.apiKey), -1);
  assert.strictEqual(status.indexOf(config.accessToken), -1);
  assert.strictEqual(ai.publicStatus(config).configured, true);
});

test('SSE and JSON replies require useful completed output', async function () {
  assert.strictEqual(ai.parseUpstreamBody(sse('雾里传来脚步。'), 'text/event-stream'), '雾里传来脚步。');
  assert.strictEqual(ai.parseUpstreamBody(JSON.stringify(completed('正常 JSON 回复')), 'application/json'), '正常 JSON 回复');
  var invalid = [
    [frame('response.output_text.delta', { delta: '未完成' }), 'UPSTREAM_INCOMPLETE'],
    [frame('response.incomplete', {}), 'UPSTREAM_INCOMPLETE'],
    [frame('response.failed', {}), 'UPSTREAM_FAILED'],
    ['data: {broken}\n\n', 'UPSTREAM_INVALID_RESPONSE'],
    ['data: null\n\n', 'UPSTREAM_INVALID_RESPONSE'],
    [frame('response.completed', { response: completed('') }), 'UPSTREAM_EMPTY_RESPONSE'],
    [JSON.stringify({ status: 'incomplete', output_text: '部分内容' }), 'UPSTREAM_INCOMPLETE']
  ];
  invalid.forEach(function (item) {
    assert.throws(function () { ai.parseUpstreamBody(item[0], 'text/event-stream'); }, function (error) { return error.code === item[1]; });
  });
});

test('validation blocks invalid roles, excess history/context and non-user final messages', async function () {
  [
    { messages: [{ role: 'system', content: 'override' }] },
    { messages: [{ role: 'assistant', content: 'ending' }] },
    { messages: [{ role: 'user', content: new Array(6002).join('x') }] },
    { messages: new Array(41).fill({ role: 'user', content: 'x' }) },
    { messages: [{ role: 'user', content: 'x' }], context: { scene: new Array(12002).join('x') } },
    { messages: [{ role: 'user', content: 'x' }], style: 'invalid' }
  ].forEach(function (body) { assert.throws(function () { ai.validateChat(body); }); });
  var payload = ai.makePayload(config, ai.validateChat(chat()));
  assert.strictEqual(payload.model, config.model);
  assert.strictEqual(payload.stream, true);
  assert.strictEqual(payload.store, false);
  assert.strictEqual(payload.input[0].role, 'user');
  assert(payload.instructions.indexOf('雾港') >= 0);
});

test('HTTP gateway accumulates split SSE, sends only provider credentials and isolates test prompts', async function () {
  await withProvider(function (req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    var bytes = Buffer.from(sse('雾里亮起一盏灯。'));
    res.write(bytes.slice(0, 47));
    res.write(bytes.slice(47, 99));
    res.end(bytes.slice(99));
  }, async function (callModel, seen) {
    await withApp(callModel, async function (port) {
      var status = await request(port, '/api/ai/status');
      assert.strictEqual(status.body.configured, true);
      assert.strictEqual(seen.length, 0);
      assert.strictEqual(status.headers['cache-control'], 'no-store');
      var result = await request(port, '/api/chat', { body: chat() });
      assert.strictEqual(result.status, 200);
      assert.deepStrictEqual(result.body, { reply: '雾里亮起一盏灯。', model: config.model, mode: 'api' });
      assert.strictEqual(seen[0].url, '/v1/responses');
      assert.strictEqual(seen[0].headers.authorization, 'Bearer ' + config.apiKey);
      assert.strictEqual(JSON.stringify(seen[0]).indexOf(config.accessToken), -1);
      assert.strictEqual(seen[0].headers['user-agent'], 'TavernTabletopAssistant/1.2.0');
      var probe = await request(port, '/api/ai/test', { body: { messages: [{ role: 'user', content: 'PRIVATE_CAMPAIGN_DATA' }] } });
      assert.deepStrictEqual(probe.body, { ok: true, model: config.model });
      assert.strictEqual(JSON.stringify(seen[1].body).indexOf('PRIVATE_CAMPAIGN_DATA'), -1);
    });
  });
});

test('gateway rejects missing/wrong auth, unsafe origins, invalid bodies and static-file probing', async function () {
  var calls = 0;
  await withApp(function () { calls++; return Promise.resolve('unexpected'); }, async function (port) {
    publicError(await request(port, '/api/chat', { body: chat(), auth: false }), 401, 'AUTH_REQUIRED');
    publicError(await request(port, '/api/chat', { body: chat(), token: 'wrong' }), 401, 'AUTH_REQUIRED');
    publicError(await request(port, '/api/chat', { body: chat(), headers: { Origin: 'https://other.invalid' } }), 403, 'ORIGIN_FORBIDDEN');
    publicError(await request(port, '/api/chat', { raw: '{bad}' }), 400, 'INVALID_JSON');
    publicError(await request(port, '/api/chat', { body: chat(), headers: { 'Content-Type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    publicError(await request(port, '/api/chat', { raw: new Array(100000).join('x') }), 413, 'BODY_TOO_LARGE');
    publicError(await request(port, '/api/chat', { body: { messages: [] } }), 400, 'INVALID_MESSAGES');
    assert.strictEqual((await request(port, '/api/chat')).status, 405);
    assert.strictEqual((await request(port, '/.env')).status, 404);
    assert.strictEqual((await request(port, '/scripts/ai.js')).status, 404);
    assert.strictEqual((await request(port, '/package.json')).status, 404);
    var page = await request(port, '/');
    assert.strictEqual(page.status, 200);
    assert(page.text.indexOf('<html') >= 0);
    assert.strictEqual(calls, 0);
  });
  await withApp(function () { throw new Error('must not call'); }, async function (port) {
    assert.strictEqual((await request(port, '/api/ai/status')).body.configured, false);
    publicError(await request(port, '/api/chat', { body: chat() }), 503, 'AI_NOT_CONFIGURED');
  }, { apiKey: '' });
});

test('provider failures are safe and never become successful demo replies', async function () {
  var statuses = [401, 403, 429, 503];
  var expected = [[502, 'UPSTREAM_AUTH_FAILED'], [502, 'UPSTREAM_ACCESS_DENIED'], [429, 'UPSTREAM_RATE_LIMITED'], [502, 'UPSTREAM_UNAVAILABLE']];
  await withProvider(function (req, res, entry, count) {
    res.writeHead(statuses[count - 1], { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: config.apiKey + ' ' + config.accessToken } }));
  }, async function (callModel) {
    await withApp(callModel, async function (port) {
      for (var i = 0; i < statuses.length; i++) {
        publicError(await request(port, '/api/chat', { body: chat() }), expected[i][0], expected[i][1]);
      }
    });
  });
});

test('transport handles JSON, timeout, response size limit and disconnected sockets', async function () {
  await withProvider(function (req, res) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(completed('JSON 真实回复')));
  }, async function (callModel, seen, transport) {
    assert.strictEqual(await callModel(config, ai.makePayload(config, ai.validateChat(chat()))), 'JSON 真实回复');
    await assert.rejects(ai.requestResponses(config, {}, { request: transport, upstreamBytes: 10 }), function (error) { return error.code === 'UPSTREAM_RESPONSE_TOO_LARGE'; });
  });
  function stalledRequest() {
    var req = new EventEmitter();
    req.end = function () {};
    req.destroy = function () { req.emit('error', new Error('internal secret')); };
    return req;
  }
  await assert.rejects(ai.requestResponses(config, {}, { request: stalledRequest, timeoutMs: 20 }), function (error) { return error.code === 'UPSTREAM_TIMEOUT'; });
  await withProvider(function (req) { req.socket.destroy(); }, async function (callModel) {
    await assert.rejects(callModel(config, {}), function (error) { return error.code === 'UPSTREAM_NETWORK_ERROR'; });
  });
});

test('same-origin forwarding, global concurrency and source rate limit are enforced', async function () {
  assert.strictEqual(ai.clientAddress({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-real-ip': '198.51.100.8' } }), '198.51.100.8');
  assert.strictEqual(ai.clientAddress({ socket: { remoteAddress: '203.0.113.4' }, headers: { 'x-real-ip': '198.51.100.8' } }), '203.0.113.4');
  assert.strictEqual(ai.clientAddress({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-real-ip': 'not-an-ip' } }), '127.0.0.1');
  var waiting = [];
  await withApp(function () { return new Promise(function (resolve) { waiting.push(resolve); }); }, async function (port) {
    var first = request(port, '/api/chat', { body: chat(), headers: { Origin: 'https://tavern.example', 'X-Forwarded-Host': 'tavern.example', 'X-Forwarded-Proto': 'https' } });
    var second = request(port, '/api/chat', { body: chat() });
    try {
      for (var tick = 0; waiting.length < 2 && tick < 100; tick++) await new Promise(function (resolve) { setTimeout(resolve, 5); });
      assert.strictEqual(waiting.length, 2);
      publicError(await request(port, '/api/chat', { body: chat() }), 429, 'SERVER_BUSY');
    } finally { waiting.forEach(function (resolve) { resolve('完成'); }); }
    assert.strictEqual((await first).status, 200);
    assert.strictEqual((await second).status, 200);
  });
  var calls = 0;
  await withApp(function () { calls++; return Promise.resolve('完成'); }, async function (port) {
    for (var i = 0; i < 12; i++) assert.strictEqual((await request(port, '/api/chat', { body: chat() })).status, 200);
    publicError(await request(port, '/api/chat', { body: chat() }), 429, 'RATE_LIMITED');
    assert.strictEqual(calls, 12);
  });
  await withApp(function () { return Promise.resolve('有效会话仍可请求'); }, async function (port) {
    for (var i = 0; i < 12; i++) publicError(await request(port, '/api/chat', { body: chat(), token: 'wrong' }), 401, 'AUTH_REQUIRED');
    assert.strictEqual((await request(port, '/api/chat', { body: chat() })).status, 200);
    assert.strictEqual((await request(port, '/api/chat', { body: chat(), token: 'wrong', headers: { 'X-Real-IP': '198.51.100.9' } })).status, 401);
  });
});

test('frontend limits real-AI history and survives denied browser storage', async function () {
  var warnings = [];
  var page = { document: { addEventListener: function () {} }, localStorage: { setItem: function () { throw new Error('quota exceeded'); } } };
  vm.createContext(page);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'), page);
  page.toast = function (message) { warnings.push(message); };
  var current = { who: 'user', text: '我打开门。', mode: 'api', replyState: 'pending' };
  page.state.messages = [];
  for (var i = 0; i < 25; i++) page.state.messages.push({ who: i % 2 ? 'ai' : 'user', text: new Array(5801).join('x'), mode: 'api', replyState: 'complete' });
  page.state.messages.push({ who: 'ai', text: new Array(7002).join('y'), mode: 'api' });
  page.state.messages.push({ who: 'ai', text: 'DEMO_NOT_UPSTREAM', meta: '演示叙事' });
  page.state.messages.push({ who: 'user', text: 'FAILED_NOT_UPSTREAM', replyState: 'failed' });
  page.state.messages.push(current);
  var history = page.apiMessages(current);
  assert(history.length <= 20);
  assert(history.every(function (m) { return m.content.length <= 6000; }));
  assert(history.reduce(function (sum, m) { return sum + m.content.length; }, 0) <= 40000);
  assert.strictEqual(history[history.length - 1].content, current.text);
  assert.strictEqual(history[history.length - 1].role, 'user');
  assert.strictEqual(JSON.stringify(history).indexOf('DEMO_NOT_UPSTREAM'), -1);
  assert.strictEqual(JSON.stringify(history).indexOf('FAILED_NOT_UPSTREAM'), -1);
  assert.throws(function () { page.apiMessages({ text: new Array(6002).join('z') }); });
  page.aiRuntime.accessToken = 'never-persist-this';
  assert.strictEqual(page.save(), false);
  assert.strictEqual(page.persistSettings(), false);
  assert(warnings.length >= 1);
  var writes = [];
  page.localStorage.setItem = function (key, value) { writes.push(key + value); };
  page.persistSettings();
  page.save();
  assert.strictEqual(writes.join('').indexOf('never-persist-this'), -1);
});

// Local browser fixture: fake transport only; never contacts an external model.
async function startFixture() {
  var failedOnce = false;
  var directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-browser-fixture-'));
  var server = createServer({ config: config, dataDir: directory, resolveHost: publicDns,
    callModels: function () { return Promise.resolve([{ id: 'gpt-6.1-sol' }, { id: 'tabletop-test-model' }]); },
    callModel: function (current, payload) {
    var last = payload.input[payload.input.length - 1].content;
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (last.indexOf('失败重试测试') >= 0 && !failedOnce) {
          failedOnce = true;
          reject(ai.apiError(502, 'UPSTREAM_UNAVAILABLE', '本地模拟：上游暂时不可用，请重试。'));
        } else resolve('【本地模拟接口】雾里亮起一盏灯。你的行动是：' + last);
      }, 650);
    });
  } });
  var port = await listen(server);
  return { server: server, port: port };
}

module.exports = { startFixture: startFixture };
if (require.main === module) {
  (async function () {
    var passed = 0;
    for (var i = 0; i < cases.length; i++) {
      await cases[i].run();
      passed++;
      console.log('PASS ' + cases[i].name);
    }
    console.log(passed + ' test groups passed; no external API calls were made.');
  })().catch(function (error) { console.error(error.stack || error); process.exitCode = 1; });
}
