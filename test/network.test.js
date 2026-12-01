'use strict';

var assert = require('assert');
var EventEmitter = require('events');
var network = require('../scripts/network');
var models = require('../scripts/models');
var ai = require('../scripts/ai');
var tests = [];
var PRIVATE_MARKER = 'private-key-and-upstream-debug-must-stay-private';
var config = { baseUrl: 'https://provider.example.com', apiKey: 'personal-user-one-key', model: 'unused-model', accessToken: 'never-forward-site-token' };

function test(name, run) { tests.push({ name: name, run: run }); }
function publicError(code, status) {
  return function (error) {
    assert(error && error.isPublic, 'Expected a public error');
    assert.strictEqual(error.code, code);
    if (status !== undefined) assert.strictEqual(error.status, status);
    assert.strictEqual(error.message.indexOf(PRIVATE_MARKER), -1);
    return true;
  };
}
function fixedLookup(target, hostname, options) {
  return new Promise(function (resolve, reject) {
    var done = function (error, address, family) { if (error) reject(error); else resolve({ address: address, family: family }); };
    if (options === undefined) target.lookup(hostname, done); else target.lookup(hostname, options, done);
  });
}
function mockTransport(plan) {
  plan = plan || {};
  var calls = [];
  function request(options, callback) {
    if (plan.throwRequest) throw new Error(PRIVATE_MARKER);
    var req = new EventEmitter();
    var call = { options: options, request: req, ends: 0, body: undefined, response: null };
    calls.push(call);
    req.destroyed = false;
    req.destroy = function () { req.destroyed = true; };
    req.write = function () { assert.fail('Model-list GET must never write a request body'); };
    req.end = function (body) {
      call.ends += 1; call.body = body;
      if (plan.throwEnd) throw new Error(PRIVATE_MARKER);
      if (plan.hang) return;
      setImmediate(function () {
        if (plan.requestError) { req.emit('error', new Error(PRIVATE_MARKER)); return; }
        var response = new EventEmitter();
        call.response = response;
        response.statusCode = plan.status === undefined ? 200 : plan.status;
        response.headers = plan.headers || {};
        response.destroyed = false;
        response.destroy = function () { response.destroyed = true; };
        callback(response);
        if (response.destroyed) return;
        if (plan.aborted) { response.emit('aborted'); return; }
        if (plan.responseError) { response.emit('error', new Error(PRIVATE_MARKER)); return; }
        var chunks = plan.chunks || [plan.body === undefined ? JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }] }) : plan.body];
        for (var index = 0; index < chunks.length && !response.destroyed; index++) response.emit('data', chunks[index]);
        if (!response.destroyed) response.emit('end');
        if (plan.lateRequestError) req.emit('error', new Error(PRIVATE_MARKER));
      });
    };
    return req;
  }
  return { request: request, calls: calls };
}

test('public IPv4 addresses and private/special-use boundaries are classified conservatively', function () {
  [
    '1.1.1.1', '8.8.8.8', '93.184.216.34', '100.63.255.255', '100.128.0.0',
    '172.15.255.255', '172.32.0.0', '192.0.1.1', '192.0.3.1', '192.88.98.255',
    '192.88.100.0', '198.17.255.255', '198.20.0.0', '198.51.99.255', '198.51.101.0',
    '203.0.112.255', '203.0.114.0', '223.255.255.255'
  ].forEach(function (address) { assert.strictEqual(network.isPublicAddress(address), true, address); });
  [
    '0.0.0.0', '0.255.255.255', '10.0.0.0', '10.255.255.255', '127.0.0.1', '127.255.255.255',
    '100.64.0.0', '100.127.255.255', '169.254.0.1', '169.254.255.255', '172.16.0.0', '172.31.255.255',
    '192.168.0.0', '192.168.255.255', '192.0.0.0', '192.0.0.255', '192.0.2.1', '192.88.99.1',
    '198.18.0.0', '198.19.255.255', '198.51.100.1', '203.0.113.1', '224.0.0.0', '239.255.255.255',
    '240.0.0.0', '255.255.255.255'
  ].forEach(function (address) { assert.strictEqual(network.isPublicAddress(address), false, address); });
});

test('IPv6 permits public global unicast and rejects mapped, transition and special-use ranges', function () {
  ['2606:4700:4700::1111', '2001:4860:4860::8888', '2001:200::1', '2a00:1450:4001::1', '3fff:1000::1'].forEach(function (address) {
    assert.strictEqual(network.isPublicAddress(address), true, address);
  });
  [
    '::', '::1', '0:0:0:0:0:0:0:1', '::ffff:8.8.8.8', '::ffff:127.0.0.1',
    '64:ff9b::808:808', '100::1', 'fc00::1', 'fdff:ffff::1', 'fe80::1', 'fec0::1', 'ff02::1',
    '2001::1', '2001:1ff::1', '2001:db8::1', '2002:808:808::1', '3fff::1', '3fff:fff:ffff::1', '4000::1'
  ].forEach(function (address) { assert.strictEqual(network.isPublicAddress(address), false, address); });
  ['', 'localhost', '127.1', '2130706433', '0x7f000001', '999.1.1.1', '1.2.3', '8.8.8.8/24', 'not-an-ip', '[::1]'].forEach(function (address) {
    assert.strictEqual(network.isPublicAddress(address), false, address);
  });
});

test('Base URLs reject invalid schemes, credentials, query strings and fragments', function () {
  [undefined, null, {}, '', ' ', 'not a URL', 'http://provider.example.com', 'file:///etc/passwd',
    'https://user:password@provider.example.com', 'https://provider.example.com/?key=x',
    'https://provider.example.com/#fragment', 'https://' + 'a'.repeat(2049)
  ].forEach(function (value) {
    assert.throws(function () { network.parsePublicUrl(value); }, publicError('AI_BASE_URL_INVALID', 400));
  });
});

test('localhost aliases and WHATWG-rewritten numeric or encoded private hosts fail before DNS', async function () {
  var lookups = 0;
  var lookup = function () { lookups += 1; throw new Error('Forbidden host reached DNS'); };
  var forbidden = [
    'https://localhost', 'https://LOCALHOST.', 'https://x.localhost', 'https://%6cocalhost',
    'https://127.1', 'https://2130706433', 'https://0x7f000001', 'https://0177.0.0.1',
    'https://%31%32%37.0.0.1', 'https://0x0a000001', 'https://[::1]', 'https://[::ffff:127.0.0.1]',
    'https://[2001:db8::1]', 'https://192.168.1.1', 'https://router', 'https://x.local',
    'https://x.internal', 'https://x.home', 'https://x.invalid', 'https://x.test'
  ];
  for (var index = 0; index < forbidden.length; index++) {
    await assert.rejects(network.resolvePublicTarget(forbidden[index], { lookup: lookup }), publicError('AI_BASE_URL_FORBIDDEN', 400));
  }
  assert.strictEqual(lookups, 0);
  var parsed = network.parsePublicUrl('  https://PROVIDER.example.com./prefix/  ');
  assert.strictEqual(parsed.hostname, 'provider.example.com');
  assert.strictEqual(parsed.baseUrl, 'https://PROVIDER.example.com./prefix');
  assert.strictEqual(parsed.target.pathname, '/prefix/v1/responses');
});

test('every DNS result must be public even with mixed families or forged family metadata', async function () {
  var results = [
    [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }],
    [{ address: 'fd00::1', family: 6 }, { address: '8.8.8.8', family: 4 }],
    [{ address: '8.8.8.8', family: 4 }, { address: '2001:db8::1', family: 6 }],
    [{ address: '10.0.0.1', family: 6 }],
    [{ address: '8.8.8.8', family: 4 }, { address: 'not-an-ip', family: 4 }],
    [{ address: '8.8.8.8', family: 4 }, null]
  ];
  for (var index = 0; index < results.length; index++) {
    var entries = results[index];
    await assert.rejects(network.resolvePublicTarget('https://provider.example.com', {
      lookup: function (host, options, callback) { callback(null, entries); }
    }), publicError('AI_BASE_URL_FORBIDDEN', 400));
  }
});

test('DNS failures, empty answers and synchronous exceptions become safe public errors', async function () {
  var lookups = [
    function (host, options, callback) { callback(new Error(PRIVATE_MARKER)); },
    function (host, options, callback) { callback(null, []); },
    function (host, options, callback) { callback(null, { address: '8.8.8.8' }); },
    function () { throw new Error(PRIVATE_MARKER); }
  ];
  for (var index = 0; index < lookups.length; index++) {
    await assert.rejects(network.resolvePublicTarget('https://provider.example.com', { lookup: lookups[index] }), publicError('AI_HOST_UNAVAILABLE', 400));
  }
});

test('DNS is resolved once and pinned lookups validate the original hostname without resolving again', async function () {
  var calls = 0;
  var target = await network.resolvePublicTarget('https://PROVIDER.example.com./v1', {
    lookup: function (hostname, options, callback) {
      calls += 1;
      assert.strictEqual(hostname, 'provider.example.com');
      assert.deepStrictEqual(options, { all: true, verbatim: true });
      callback(null, [{ address: '2606:4700:4700::1111', family: 6 }, { address: '8.8.8.8', family: 6 }]);
      callback(new Error('A late DNS result must not change the pinned address'));
    }
  });
  assert.deepStrictEqual(await fixedLookup(target, 'provider.example.com', {}), { address: '8.8.8.8', family: 4 });
  assert.deepStrictEqual(await fixedLookup(target, 'PROVIDER.EXAMPLE.COM.'), { address: '8.8.8.8', family: 4 });
  await assert.rejects(fixedLookup(target, 'attacker.example.com', {}), /Unexpected model host/);
  await assert.rejects(fixedLookup(target, 'provider.example.com.attacker.com', {}), /Unexpected model host/);
  assert.strictEqual(calls, 1);
});

test('public IP literals use canonical fixed addresses without any DNS query', async function () {
  var calls = 0;
  var lookup = function () { calls += 1; throw new Error('IP literal reached DNS'); };
  var ipv4 = await network.resolvePublicTarget('https://0x08080808', { lookup: lookup });
  assert.deepStrictEqual(await fixedLookup(ipv4, '8.8.8.8'), { address: '8.8.8.8', family: 4 });
  var ipv6 = await network.resolvePublicTarget('https://[2606:4700:4700::1111]', { lookup: lookup });
  assert.deepStrictEqual(await fixedLookup(ipv6, '[2606:4700:4700::1111]', {}), { address: '2606:4700:4700::1111', family: 6 });
  assert.strictEqual(calls, 0);
});

test('model-list endpoints normalize root, v1, responses, explicit models and custom prefixes', function () {
  [
    ['', '/v1/models'], ['/', '/v1/models'], ['/v1', '/v1/models'], ['/v1/', '/v1/models'],
    ['/responses', '/models'], ['/v1/responses/', '/v1/models'], ['/models', '/models'], ['/models/', '/models'],
    ['/v1/models', '/v1/models'], ['/v1/models///', '/v1/models'], ['/api', '/api/v1/models'],
    ['/api/v1', '/api/v1/models'], ['/api/v1/responses', '/api/v1/models'], ['/api/v1/models', '/api/v1/models'],
    ['/api/../v1', '/v1/models']
  ].forEach(function (entry) {
    var target = models.modelsEndpoint('https://provider.example.com:8443' + entry[0]);
    assert.strictEqual(target.pathname, entry[1], entry[0]);
    assert.strictEqual(target.protocol, 'https:'); assert.strictEqual(target.port, '8443');
    assert.strictEqual(target.hostname, 'provider.example.com');
  });
});

test('model IDs are sorted, deduplicated, bounded and safe from object prototype keys', function () {
  var validLong = 'x'.repeat(200);
  var source = { data: ['zeta', { id: 'alpha', secret: PRIVATE_MARKER }, 'zeta', '__proto__', 'constructor',
    null, 42, {}, { id: '' }, { id: 0 }, { id: 'bad' + String.fromCharCode(0) },
    { id: 'bad' + String.fromCharCode(31) }, { id: 'bad' + String.fromCharCode(127) }, { id: 'x'.repeat(201) }, validLong] };
  var expected = ['zeta', 'alpha', '__proto__', 'constructor', validLong].sort().map(function (id) { return { id: id }; });
  assert.deepStrictEqual(models.parseModels(JSON.stringify(source)), expected);
  assert.deepStrictEqual(models.parseModels(JSON.stringify({ models: ['two', { id: 'one' }, 'two'] })), [{ id: 'one' }, { id: 'two' }]);
  assert.deepStrictEqual(models.parseModels(JSON.stringify({ data: [], models: ['ignored'] })), []);
  var entries = [];
  for (var index = 0; index < 1001; index++) entries.push({ id: 'id-' + String(index).padStart(4, '0') });
  var bounded = models.parseModels(JSON.stringify({ data: entries }));
  assert.strictEqual(bounded.length, 1000);
  assert.strictEqual(bounded.some(function (entry) { return entry.id === 'id-1000'; }), false);
  assert.strictEqual(JSON.stringify(expected).indexOf(PRIVATE_MARKER), -1);
});

test('invalid model-list response bodies produce a safe explicit parse error', function () {
  ['<html>' + PRIVATE_MARKER + '</html>', '{broken', 'null', '[]', '{}', '{"data":{}}', '{"error":{"message":"' + PRIVATE_MARKER + '"}}'].forEach(function (body) {
    assert.throws(function () { models.parseModels(body); }, publicError('MODELS_INVALID_RESPONSE', 502));
  });
});

test('mock HTTPS GET sends only the current personal key, no body and the pinned lookup', async function () {
  var original = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = 'global-key-must-not-be-used';
  try {
    var target = await network.resolvePublicTarget(config.baseUrl, { lookup: function (host, options, callback) { callback(null, [{ address: '8.8.8.8', family: 4 }]); } });
    for (var index = 0; index < 2; index++) {
      var personal = Object.assign({}, config, { baseUrl: 'https://provider.example.com:8443/api/v1', apiKey: 'personal-user-' + index + '-key' });
      var mock = mockTransport({ lateRequestError: true }), observed;
      var result = await models.requestModels(personal, { request: mock.request, lookup: target.lookup, onRequest: function (request) { observed = request; } });
      assert.deepStrictEqual(result, [{ id: 'model-a' }, { id: 'model-b' }]);
      assert.strictEqual(mock.calls.length, 1);
      var call = mock.calls[0], sent = call.options;
      assert.strictEqual(sent.method, 'GET'); assert.strictEqual(sent.protocol, 'https:');
      assert.strictEqual(sent.hostname, 'provider.example.com'); assert.strictEqual(sent.port, '8443');
      assert.strictEqual(sent.path, '/api/v1/models'); assert.strictEqual(sent.agent, false);
      assert.strictEqual(sent.lookup, target.lookup); assert.strictEqual(observed, call.request);
      assert.strictEqual(sent.headers.Authorization, 'Bearer ' + personal.apiKey);
      assert.strictEqual(sent.headers.Accept, 'application/json'); assert.strictEqual(sent.headers['User-Agent'], ai.USER_AGENT);
      assert.strictEqual(call.ends, 1); assert.strictEqual(call.body, undefined);
      var serialized = JSON.stringify(sent.headers);
      assert.strictEqual(serialized.indexOf(personal.accessToken), -1);
      assert.strictEqual(serialized.indexOf('global-key-must-not-be-used'), -1);
      assert.strictEqual(serialized.indexOf('personal-user-' + (1 - index) + '-key'), -1);
    }
  } finally { if (original === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = original; }
});

test('invalid transport URLs are rejected before any mock HTTPS request starts', async function () {
  var mock = mockTransport();
  await assert.rejects(models.requestModels(Object.assign({}, config, { baseUrl: 'http://provider.example.com' }), { request: mock.request }), publicError('AI_CONFIG_INVALID', 503));
  assert.strictEqual(mock.calls.length, 0);
});

test('HTTP auth and upstream failures discard sensitive bodies and never follow redirects', async function () {
  var statuses = [[401, 'UPSTREAM_AUTH_FAILED', 502], [403, 'UPSTREAM_ACCESS_DENIED', 502],
    [429, 'UPSTREAM_RATE_LIMITED', 429], [500, 'UPSTREAM_UNAVAILABLE', 502],
    [302, 'UPSTREAM_REJECTED', 502], [307, 'UPSTREAM_REJECTED', 502], [400, 'UPSTREAM_REJECTED', 502]];
  for (var index = 0; index < statuses.length; index++) {
    var row = statuses[index], mock = mockTransport({ status: row[0], headers: { location: 'https://attacker.example.com/capture' }, body: PRIVATE_MARKER });
    await assert.rejects(models.requestModels(config, { request: mock.request }), publicError(row[1], row[2]));
    assert.strictEqual(mock.calls.length, 1); assert.strictEqual(mock.calls[0].response.destroyed, true);
    assert.strictEqual(mock.calls[0].options.hostname, 'provider.example.com');
  }
});

test('model transport handles malformed JSON, missing data and interrupted response bodies', async function () {
  var plans = [
    [{ body: '{invalid-' + PRIVATE_MARKER }, 'MODELS_INVALID_RESPONSE'],
    [{ body: JSON.stringify({ error: { message: PRIVATE_MARKER } }) }, 'MODELS_INVALID_RESPONSE'],
    [{ aborted: true }, 'MODELS_INCOMPLETE'], [{ responseError: true }, 'UPSTREAM_NETWORK_ERROR'],
    [{ requestError: true }, 'UPSTREAM_NETWORK_ERROR'], [{ throwRequest: true }, 'UPSTREAM_NETWORK_ERROR'],
    [{ throwEnd: true }, 'UPSTREAM_NETWORK_ERROR']
  ];
  for (var index = 0; index < plans.length; index++) {
    var mock = mockTransport(plans[index][0]);
    await assert.rejects(models.requestModels(config, { request: mock.request }), publicError(plans[index][1], 502));
  }
});

test('model-list timeouts cancel their outstanding request', async function () {
  var mock = mockTransport({ hang: true });
  await assert.rejects(models.requestModels(config, { request: mock.request, timeoutMs: 20 }), publicError('UPSTREAM_TIMEOUT', 504));
  assert.strictEqual(mock.calls.length, 1); assert.strictEqual(mock.calls[0].request.destroyed, true);
});

test('model response limits count bytes across chunks and cancel oversized streams', async function () {
  var source = JSON.stringify({ data: [{ id: '猫模型' }] }), data = Buffer.from(source, 'utf8');
  assert(data.length > source.length);
  var exact = mockTransport({ chunks: [data.slice(0, 7), data.slice(7)] });
  assert.deepStrictEqual(await models.requestModels(config, { request: exact.request, upstreamBytes: data.length }), [{ id: '猫模型' }]);
  var large = mockTransport({ chunks: [data.slice(0, 7), data.slice(7)] });
  await assert.rejects(models.requestModels(config, { request: large.request, upstreamBytes: data.length - 1 }), publicError('MODELS_TOO_LARGE', 502));
  assert.strictEqual(large.calls[0].request.destroyed, true); assert.strictEqual(large.calls[0].response.destroyed, true);
  var stringChunk = mockTransport({ chunks: [source] });
  await assert.rejects(models.requestModels(config, { request: stringChunk.request, upstreamBytes: source.length }), publicError('MODELS_TOO_LARGE', 502));
});

(async function () {
  var failures = 0;
  for (var index = 0; index < tests.length; index++) {
    try { await tests[index].run(); console.log('PASS ' + tests[index].name); }
    catch (error) { failures += 1; console.error('FAIL ' + tests[index].name); console.error(error.stack); }
  }
  console.log((tests.length - failures) + '/' + tests.length + ' network and model-list groups passed.');
  if (failures) process.exitCode = 1;
})().catch(function (error) { console.error(error.stack); process.exitCode = 1; });
