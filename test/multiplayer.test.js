'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var h = require('./helpers');
var ai = require('../scripts/ai');
var storeModule = require('../scripts/store');
var tests = [];
function test(name, run) { tests.push({ name: name, run: run }); }
function error(response, status, code) { assert.strictEqual(response.status, status, response.text); if (code) assert.strictEqual(response.body.error.code, code); }
async function withApp(options, run) {
  var app = await h.start(options);
  try { await run(app); } finally { await h.close(app.server); h.removeDirectory(app.dataDir); }
}
async function createRoom(app, actor) {
  var result = await h.request(app.port, '/api/rooms', { cookie: actor.cookie, body: { name: '多人雾港' } });
  assert.strictEqual(result.status, 201, result.text); return result.body.room;
}
async function join(app, actor, room) {
  var result = await h.request(app.port, '/api/rooms/join', { cookie: actor.cookie, body: { inviteCode: room.inviteCode } });
  assert.strictEqual(result.status, 200, result.text); return result.body.room;
}
async function saveAI(app, actor, input) {
  var response = await h.request(app.port, '/api/settings/ai', { cookie: actor.cookie, method: 'PUT', body: Object.assign({ baseUrl: 'https://provider.example.com', model: 'model-a' }, input || {}) });
  assert.strictEqual(response.status, 200, response.text); return response;
}

test('accounts validate credentials, protect cookies and reject cross-origin writes', async function () {
  await withApp({}, async function (app) {
    assert.deepStrictEqual((await h.request(app.port, '/api/auth/me')).body, { user: null });
    error(await h.request(app.port, '/api/auth/register', { body: { username: 'ab', displayName: 'A', password: 'password12' } }), 400, 'INVALID_USERNAME');
    error(await h.request(app.port, '/api/auth/register', { body: { username: 'valid_name', displayName: 'A', password: '123' } }), 400, 'INVALID_PASSWORD');
    var a = await h.register(app, 'account_a');
    assert(a.response.headers['set-cookie'][0].indexOf('HttpOnly') >= 0);
    assert(a.response.headers['set-cookie'][0].indexOf('SameSite=Lax') >= 0);
    assert.strictEqual(JSON.stringify(a.response.body).indexOf('password-for-'), -1);
    error(await h.request(app.port, '/api/auth/register', { body: { username: 'ACCOUNT_A', displayName: '重复', password: 'password12' } }), 409, 'USERNAME_TAKEN');
    error(await h.request(app.port, '/api/auth/login', { body: { username: 'account_a', password: 'wrong-password' } }), 401, 'INVALID_CREDENTIALS');
    var login = await h.request(app.port, '/api/auth/login', { body: { username: 'ACCOUNT_A', password: 'password-for-account_a' }, headers: { 'X-Forwarded-Proto': 'https' } });
    assert.strictEqual(login.status, 200, login.text);
    assert(login.headers['set-cookie'][0].indexOf('; Secure') >= 0);
    assert.notStrictEqual(login.headers['set-cookie'][0].split(';')[0], a.cookie);
    error(await h.request(app.port, '/api/rooms', { cookie: a.cookie, body: { name: 'X' }, headers: { Origin: 'https://evil.example' } }), 403, 'ORIGIN_FORBIDDEN');
    error(await h.request(app.port, '/api/settings/ai', { method: 'PUT', cookie: a.cookie, raw: '{broken}' }), 400, 'INVALID_JSON');
    error(await h.request(app.port, '/api/rooms'), 401, 'AUTH_REQUIRED');
    var logout = await h.request(app.port, '/api/auth/logout', { cookie: a.cookie, body: {} });
    assert.strictEqual(logout.status, 200);
    assert.deepStrictEqual((await h.request(app.port, '/api/auth/me', { cookie: a.cookie })).body, { user: null });
    for (var index = 0; index < 13; index++) {
      var limited = await h.request(app.port, '/api/auth/login', { body: { username: 'someone_else', password: 'wrong-password' } });
    }
    error(limited, 429, 'AUTH_RATE_LIMITED');
  });
});

test('room membership, owner permissions, character ownership and server dice are authoritative', async function () {
  await withApp({}, async function (app) {
    var a = await h.register(app, 'owner_a'), b = await h.register(app, 'player_b'), c = await h.register(app, 'outsider_c');
    var room = await createRoom(app, a);
    error(await h.request(app.port, '/api/rooms/' + room.id, { cookie: c.cookie }), 403, 'ROOM_FORBIDDEN');
    var joined = await join(app, b, room);
    assert.strictEqual(joined.members.length, 2); assert.strictEqual(joined.inviteCode, undefined);
    error(await h.action(app, b, room.id, 'scene.update', { title: '非法', description: '' }), 403, 'OWNER_REQUIRED');
    error(await h.action(app, b, room.id, 'room.pause', { paused: true }), 403, 'OWNER_REQUIRED');
    var character = await h.action(app, a, room.id, 'character.upsert', { character: { name: '调查员', job: '记者', hp: 8, maxHp: 12, san: 50, maxSan: 99 } });
    assert.strictEqual(character.status, 200, character.text);
    var id = character.body.room.characters[0].id;
    error(await h.action(app, b, room.id, 'character.upsert', { character: { id: id, hp: 1 } }), 403, 'CHARACTER_FORBIDDEN');
    error(await h.action(app, b, room.id, 'character.delete', { id: id }), 403, 'CHARACTER_FORBIDDEN');
    var mine = await h.action(app, b, room.id, 'character.upsert', { character: { name: '水手' } });
    assert.strictEqual(mine.status, 200); assert.strictEqual(mine.body.room.characters[1].playerId, b.user.id);
    var roll = await h.action(app, b, room.id, 'dice.roll', { sides: 6, count: 3, modifier: -2, result: 9999 }, 'dice_idempotent_12');
    assert.strictEqual(roll.status, 200, roll.text);
    var die = roll.body.room.rolls[0];
    assert(die.result >= 1 && die.result <= 16); assert.strictEqual(die.formula, '3d6-2');
    var repeated = await h.action(app, b, room.id, 'dice.roll', { sides: 6, count: 3, modifier: -2 }, 'dice_idempotent_12');
    assert.deepStrictEqual(repeated.body.room, roll.body.room);
    error(await h.action(app, b, room.id, 'dice.roll', { sides: 5, count: 1, modifier: 0 }), 400, 'INVALID_DICE');
    await h.action(app, a, room.id, 'room.pause', { paused: true });
    error(await h.action(app, b, room.id, 'chat.send', { text: '暂停时发言' }), 409, 'ROOM_PAUSED');
    error(await h.action(app, b, room.id, 'dice.roll', { sides: 20, count: 1, modifier: 0 }), 409, 'ROOM_PAUSED');
    var resumed = await h.action(app, a, room.id, 'room.pause', { paused: false });
    assert.strictEqual(resumed.body.room.paused, false);
    for (var endpoint of ['/data/tavern.sqlite', '/data/master.key', '/data/.tavern.lock', '/node_modules/sql.js/dist/sql-wasm.wasm', '/.env', '/部署文档/宝塔部署.md']) {
      assert.strictEqual((await h.request(app.port, encodeURI(endpoint))).status, 404, endpoint);
    }
  });
});

test('two SSE subscribers see committed concurrent actions and reconnect to the latest revision', async function () {
  await withApp({}, async function (app) {
    var a = await h.register(app, 'sse_owner'), b = await h.register(app, 'sse_player');
    var room = await createRoom(app, a); room = await join(app, b, room);
    var first = h.stream(app.port, room.id, a.cookie), second = h.stream(app.port, room.id, b.cookie), reconnect;
    try {
      var headers = await first.ready; await second.ready;
      assert.strictEqual(headers['x-accel-buffering'], 'no');
      await first.wait(function (event) { return event.room.revision === room.revision; });
      await second.wait(function (event) { return event.room.revision === room.revision; });
      var writes = [];
      for (var at = 0; at < 8; at++) writes.push(h.action(app, at % 2 ? a : b, room.id, 'chat.send', { text: '并发行动 ' + at }, 'concurrent_action_' + at));
      var results = await Promise.all(writes);
      results.forEach(function (result) { assert.strictEqual(result.status, 200, result.text); });
      var latest = (await h.request(app.port, '/api/rooms/' + room.id, { cookie: a.cookie })).body.room;
      assert.strictEqual(latest.messages.length, 8); assert.strictEqual(latest.revision, room.revision + 8);
      var seenA = await first.wait(function (event) { return event.room.revision === latest.revision; });
      var seenB = await second.wait(function (event) { return event.room.revision === latest.revision; });
      assert.deepStrictEqual(seenA.room.messages, seenB.room.messages); assert.strictEqual(seenB.room.inviteCode, undefined);
      second.close();
      await h.action(app, a, room.id, 'scene.update', { title: '仓库', description: '你们找到了钥匙。' });
      reconnect = h.stream(app.port, room.id, b.cookie, { 'Last-Event-ID': String(room.revision) }); await reconnect.ready;
      var recovered = await reconnect.wait(function (event) { return event.room.revision === latest.revision + 1; });
      assert.strictEqual(recovered.room.scene.title, '仓库'); assert.strictEqual(recovered.room.messages.length, 8);
      await h.request(app.port, '/api/auth/logout', { cookie: b.cookie, body: {} });
      for (var wait = 0; wait < 50 && !reconnect.ended(); wait++) await new Promise(function (resolve) { setTimeout(resolve, 5); });
      assert.strictEqual(reconnect.ended(), true);
      error(await h.request(app.port, '/api/rooms/' + room.id + '/events', { cookie: b.cookie }), 401, 'AUTH_REQUIRED');
    } finally { first.close(); second.close(); if (reconnect) reconnect.close(); }
  });
});

test('each user has private encrypted AI settings and global keys never provide a fallback', async function () {
  var calls = [], lists = [];
  await withApp({ config: { baseUrl: 'https://provider.example.com', model: 'default-model', apiKey: 'GLOBAL_KEY_MUST_NOT_BE_USED', accessToken: 'unused' },
    callModel: async function (config, payload, options) { calls.push({ config: config, payload: payload }); assert.strictEqual(typeof options.lookup, 'function'); return '由 ' + config.model + ' 回复'; },
    callModels: async function (config) { lists.push(config); return [{ id: 'model-a' }, { id: 'model-b' }]; }
  }, async function (app) {
    var a = await h.register(app, 'key_owner'), b = await h.register(app, 'key_player');
    var body = { messages: [{ role: 'user', content: '观察' }] };
    error(await h.request(app.port, '/api/chat', { cookie: b.cookie, body: body }), 503, 'AI_NOT_CONFIGURED');
    assert.strictEqual(calls.length, 0);
    var saved = await saveAI(app, a, { apiKey: 'private-key-owner', model: 'owner-model' });
    assert.strictEqual(saved.body.aiSettings.keyConfigured, true); assert.strictEqual(saved.text.indexOf('private-key-owner'), -1);
    var response = await h.request(app.port, '/api/chat', { cookie: a.cookie, body: body });
    assert.strictEqual(response.status, 200, response.text); assert.strictEqual(calls[0].config.apiKey, 'private-key-owner');
    var other = await h.request(app.port, '/api/settings/ai', { cookie: b.cookie });
    assert.strictEqual(other.body.aiSettings.keyConfigured, false); assert.notStrictEqual(other.body.aiSettings.model, 'owner-model');
    await saveAI(app, b, { apiKey: 'private-key-player', model: 'player-model', baseUrl: 'https://another.example.com/v1' });
    response = await h.request(app.port, '/api/chat', { cookie: b.cookie, body: body });
    assert.strictEqual(response.status, 200); assert.strictEqual(calls[1].config.apiKey, 'private-key-player'); assert.strictEqual(calls[1].payload.model, 'player-model');
    await saveAI(app, a, { apiKey: '', model: 'owner-model' });
    response = await h.request(app.port, '/api/ai/models', { cookie: a.cookie, body: { baseUrl: 'https://temporary.example.com', apiKey: 'temporary-model-key' } });
    assert.strictEqual(response.status, 200, response.text); assert.strictEqual(response.body.models[1].id, 'model-b');
    assert.strictEqual(lists[0].apiKey, 'temporary-model-key'); assert.strictEqual(response.text.indexOf('temporary-model-key'), -1);
    await h.request(app.port, '/api/ai/models', { cookie: a.cookie, body: {} });
    assert.strictEqual(lists[1].apiKey, 'private-key-owner'); assert.strictEqual(lists[1].baseUrl, 'https://provider.example.com');
    var status = await h.request(app.port, '/api/ai/status', { cookie: a.cookie });
    assert.strictEqual(status.body.perUser, true); assert.strictEqual(status.body.configured, true);
    assert.strictEqual(status.text.indexOf('private-key'), -1);
    var dbBytes = fs.readFileSync(path.join(app.dataDir, 'tavern.sqlite'));
    ['private-key-owner', 'private-key-player', 'password-for-key_owner', a.cookie.split('=')[1], 'temporary-model-key'].forEach(function (secret) { assert.strictEqual(dbBytes.includes(Buffer.from(secret)), false, secret); });
    await saveAI(app, a, { clearKey: true });
    error(await h.request(app.port, '/api/chat', { cookie: a.cookie, body: body }), 503, 'AI_NOT_CONFIGURED');
  });
});

test('room AI uses the requesting member, authoritative history and durable idempotency', async function () {
  var calls = [], release;
  await withApp({ callModel: function (config, payload) {
    calls.push({ config: config, payload: payload });
    if (calls.length === 1) return new Promise(function (resolve) { release = resolve; });
    return Promise.resolve('玩家自己的模型回复');
  } }, async function (app) {
    var a = await h.register(app, 'ai_room_owner'), b = await h.register(app, 'ai_room_player'), c = await h.register(app, 'ai_room_other');
    await saveAI(app, a, { apiKey: 'room-owner-key', model: 'owner-model' });
    await saveAI(app, b, { apiKey: 'room-player-key', model: 'player-model' });
    var room = await createRoom(app, a); await join(app, b, room);
    await h.action(app, a, room.id, 'chat.send', { text: '我观察仓库的门锁。' }, 'owner_action_id');
    error(await h.request(app.port, '/api/chat', { cookie: c.cookie, body: { roomId: room.id, requestId: 'owner_action_id' } }), 403, 'ROOM_FORBIDDEN');
    error(await h.request(app.port, '/api/chat', { cookie: b.cookie, body: { roomId: room.id, requestId: 'owner_action_id' } }), 404, 'CHAT_REQUEST_NOT_FOUND');
    var first = h.request(app.port, '/api/chat', { cookie: a.cookie, body: { roomId: room.id, requestId: 'owner_action_id', messages: [{ role: 'user', content: 'FORGED_HISTORY' }] } });
    try {
      for (var tick = 0; !release && tick < 100; tick++) await new Promise(function (resolve) { setTimeout(resolve, 5); });
      assert.strictEqual(typeof release, 'function');
      error(await h.request(app.port, '/api/chat', { cookie: a.cookie, body: { roomId: room.id, requestId: 'owner_action_id' } }), 409, 'AI_IN_PROGRESS');
      await h.action(app, b, room.id, 'chat.send', { text: '我在一旁守望。' }, 'player_action_id');
      error(await h.request(app.port, '/api/chat', { cookie: b.cookie, body: { roomId: room.id, requestId: 'player_action_id' } }), 409, 'AI_IN_PROGRESS');
    } finally { if (release) release('门锁上有新鲜的划痕。'); }
    var completed = await first; assert.strictEqual(completed.status, 200, completed.text);
    assert.strictEqual(calls.length, 1); assert.strictEqual(calls[0].config.apiKey, 'room-owner-key');
    assert.strictEqual(calls[0].payload.input.slice(-1)[0].content, '我观察仓库的门锁。');
    assert.strictEqual(JSON.stringify(calls).indexOf('FORGED_HISTORY'), -1);
    var repeat = await h.request(app.port, '/api/chat', { cookie: a.cookie, body: { roomId: room.id, requestId: 'owner_action_id' } });
    assert.strictEqual(repeat.status, 200); assert.strictEqual(repeat.body.reply, completed.body.reply); assert.strictEqual(calls.length, 1);
    var result = await h.request(app.port, '/api/chat', { cookie: b.cookie, body: { roomId: room.id, requestId: 'player_action_id' } });
    assert.strictEqual(result.status, 200, result.text); assert.strictEqual(calls[1].config.apiKey, 'room-player-key');
    assert.strictEqual(result.body.room.messages.filter(function (message) { return message.role === 'assistant'; }).length, 2);
    assert.strictEqual(JSON.stringify(result.body.room).indexOf('room-player-key'), -1);
  });
});

test('database survives restart with sessions, rooms, hashed passwords and encrypted personal keys', async function () {
  var directory = h.temporary(), app, running = false;
  try {
    app = await h.start({ dataDir: directory, callModel: function () { return Promise.resolve('重启前已经生成的回复'); } }); running = true;
    var actor = await h.register(app, 'persist_owner');
    await saveAI(app, actor, { apiKey: 'restart-private-key', model: 'persistent-model' });
    var room = await createRoom(app, actor);
    await h.action(app, actor, room.id, 'chat.send', { text: '重启后仍在这里' }, 'persistent_action_id');
    var generated = await h.request(app.port, '/api/chat', { cookie: actor.cookie, body: { roomId: room.id, requestId: 'persistent_action_id' } });
    assert.strictEqual(generated.status, 200, generated.text);
    await assert.rejects(storeModule.initializeStore({ dataDir: directory }), function (error) { return error.code === 'DATA_DIR_LOCKED'; });
    var SQL = await require('sql.js')();
    var snapshot = new SQL.Database(fs.readFileSync(path.join(directory, 'tavern.sqlite')));
    try {
      var users = snapshot.exec('SELECT password_salt,password_hash FROM users')[0].values[0];
      assert.strictEqual(users[0].length, 32); assert.strictEqual(users[1].length, 128);
      var sessions = snapshot.exec('SELECT hash FROM sessions')[0].values[0];
      assert.notStrictEqual(sessions[0], actor.cookie.split('=')[1]);
      var cipher = snapshot.exec('SELECT encrypted_key FROM ai_configs')[0].values[0][0];
      assert.strictEqual(JSON.parse(cipher).tag.length > 0, true); assert.strictEqual(cipher.indexOf('restart-private-key'), -1);
    } finally { snapshot.close(); }
    await h.close(app.server); running = false;
    assert.strictEqual(fs.existsSync(path.join(directory, '.tavern.lock')), false);
    app = await h.start({ dataDir: directory, callModel: function () { throw new Error('A persisted reply must not be regenerated'); } }); running = true;
    var me = await h.request(app.port, '/api/auth/me', { cookie: actor.cookie });
    assert.strictEqual(me.body.user.id, actor.user.id); assert.strictEqual(me.body.aiSettings.model, 'persistent-model');
    var resumed = await h.request(app.port, '/api/rooms/' + room.id, { cookie: actor.cookie });
    assert.strictEqual(resumed.body.room.messages[0].text, '重启后仍在这里');
    var cached = await h.request(app.port, '/api/chat', { cookie: actor.cookie, body: { roomId: room.id, requestId: 'persistent_action_id' } });
    assert.strictEqual(cached.status, 200, cached.text);
    assert.strictEqual(cached.body.reply, generated.body.reply);
    assert.strictEqual(cached.body.room.messages.length, 2);
    await h.close(app.server); running = false;
    var store = await storeModule.initializeStore({ dataDir: directory });
    try { assert.strictEqual(store.getAIConfig(actor.user.id).apiKey, 'restart-private-key'); } finally { store.close(); }
  } finally { if (running) await h.close(app.server); h.removeDirectory(directory); }
});

test('room creation validates and atomically exposes the rule and opening scene to snapshots and AI', async function () {
  var calls = [];
  await withApp({ callModel: function (config, payload) { calls.push(payload); return Promise.resolve('规则和开场已读取。'); } }, async function (app) {
    var actor = await h.register(app, 'campaign_setup');
    var requested = { name: '  远海调查  ', rule: '  D&D 5e · 龙与地下城  ', scene: { title: '  暴风雨的甲板  ', description: '  深夜的货轮突然熄灯，船舱传来三声敲击。  ' } };
    var created = await h.request(app.port, '/api/rooms', { cookie: actor.cookie, body: requested });
    assert.strictEqual(created.status, 201, created.text);
    var room = created.body.room;
    assert.strictEqual(room.name, '远海调查'); assert.strictEqual(room.rule, 'D&D 5e · 龙与地下城');
    assert.deepStrictEqual(room.scene, { title: '暴风雨的甲板', description: '深夜的货轮突然熄灯，船舱传来三声敲击。' });
    assert.strictEqual(room.revision, 1);
    var stream = h.stream(app.port, room.id, actor.cookie);
    try {
      await stream.ready;
      var initial = (await stream.wait(function (event) { return event.room.revision === 1; })).room;
      assert.strictEqual(initial.rule, room.rule); assert.deepStrictEqual(initial.scene, room.scene);
    } finally { stream.close(); }
    var listed = await h.request(app.port, '/api/rooms', { cookie: actor.cookie });
    assert.strictEqual(listed.body.rooms[0].rule, room.rule);
    var invalid = [
      { rule: 'x'.repeat(101) }, { rule: '' }, { rule: null }, { rule: 123 },
      { scene: null }, { scene: [] }, { scene: 'not an object' },
      { scene: { title: '' } }, { scene: { title: 'x'.repeat(101) } },
      { scene: { description: 'x'.repeat(6001) } }, { scene: { description: 123 } }
    ];
    for (var index = 0; index < invalid.length; index++) {
      var rejected = await h.request(app.port, '/api/rooms', { cookie: actor.cookie, body: Object.assign({ name: '不得创建' }, invalid[index]) });
      error(rejected, 400);
    }
    listed = await h.request(app.port, '/api/rooms', { cookie: actor.cookie });
    assert.strictEqual(listed.body.rooms.length, 1, 'Invalid setup must not leave a partially created room');
    var boundary = await h.request(app.port, '/api/rooms', { cookie: actor.cookie, body: { name: '边界参数', rule: 'R'.repeat(100), scene: { title: 'T'.repeat(100), description: 'D'.repeat(6000) } } });
    assert.strictEqual(boundary.status, 201, boundary.text);
    assert.strictEqual(boundary.body.room.rule.length, 100); assert.strictEqual(boundary.body.room.scene.description.length, 6000);
    var defaults = await createRoom(app, actor);
    assert.strictEqual(defaults.rule, storeModule.DEFAULT_RULE);
    assert.deepStrictEqual(defaults.scene, { title: '新的冒险', description: '' });
    await saveAI(app, actor, { apiKey: 'campaign-context-key' });
    await h.action(app, actor, room.id, 'chat.send', { text: '我检查舱门。' }, 'campaign_context_01');
    var generated = await h.request(app.port, '/api/chat', { cookie: actor.cookie, body: { roomId: room.id, requestId: 'campaign_context_01' } });
    assert.strictEqual(generated.status, 200, generated.text);
    assert.strictEqual(calls.length, 1);
    assert(calls[0].instructions.indexOf(JSON.stringify({ name: room.name, rule: room.rule })) >= 0);
    assert(calls[0].instructions.indexOf(room.scene.description) >= 0);
    var updated = await h.action(app, actor, room.id, 'scene.update', { title: '次日清晨', description: '规则系统不应被后续场景更新丢失。' });
    assert.strictEqual(updated.body.room.rule, room.rule);
  });
});

test('room creation setup persists in its first commit and legacy rooms receive compatible defaults', async function () {
  var directory = h.temporary(), store, SQL = await require('sql.js')();
  try {
    store = await storeModule.initializeStore({ dataDir: directory });
    var user = await store.createUser({ username: 'setup_persist', displayName: '开场持久化', password: 'password-for-setup' });
    var setup = { rule: '自定义规则：无声海域', scene: { title: '无人货轮', description: '请从三声敲门声开始。' } };
    var room = store.createRoom(user.id, '自定义战役', setup);
    var snapshot = new SQL.Database(fs.readFileSync(path.join(directory, 'tavern.sqlite')));
    try {
      var statement = snapshot.prepare('SELECT state_json,revision FROM rooms WHERE id=?');
      statement.bind([room.id]); assert(statement.step());
      var persisted = statement.getAsObject(), state = JSON.parse(persisted.state_json); statement.free();
      assert.strictEqual(state.rule, setup.rule); assert.deepStrictEqual(state.scene, setup.scene); assert.strictEqual(persisted.revision, 1);
    } finally { snapshot.close(); }
    var rename = fs.renameSync;
    try {
      fs.renameSync = function () { throw new Error('simulated creation commit failure'); };
      assert.throws(function () { store.createRoom(user.id, '不应存在', setup); }, function (error) { return error.code === 'DATABASE_WRITE_FAILED'; });
    } finally { fs.renameSync = rename; }
    assert.strictEqual(store.listRooms(user.id).length, 1);
    var legacy = store.createRoom(user.id, '旧版本房间');
    store.close(); store = null;
    snapshot = new SQL.Database(fs.readFileSync(path.join(directory, 'tavern.sqlite')));
    try {
      var oldState = snapshot.exec('SELECT state_json FROM rooms WHERE id=' + "'" + legacy.id + "'")[0].values[0][0];
      oldState = JSON.parse(oldState); delete oldState.rule;
      snapshot.run('UPDATE rooms SET state_json=? WHERE id=?', [JSON.stringify(oldState), legacy.id]);
      fs.writeFileSync(path.join(directory, 'tavern.sqlite'), Buffer.from(snapshot.export()));
    } finally { snapshot.close(); }
    store = await storeModule.initializeStore({ dataDir: directory });
    assert.strictEqual(store.getRoom(room.id, user.id).rule, setup.rule);
    assert.deepStrictEqual(store.getRoom(room.id, user.id).scene, setup.scene);
    assert.strictEqual(store.getRoom(legacy.id, user.id).rule, storeModule.DEFAULT_RULE);
    assert.strictEqual(store.listRooms(user.id).filter(function (entry) { return entry.id === legacy.id; })[0].rule, storeModule.DEFAULT_RULE);
    store.mutateRoom(legacy.id, user.id, 'action', 'legacy_rule_save', function (value) { value.scene.title = '旧房间继续'; });
    store.close(); store = await storeModule.initializeStore({ dataDir: directory });
    assert.strictEqual(store.getRoom(legacy.id, user.id).rule, storeModule.DEFAULT_RULE);
  } finally { if (store) store.close(); h.removeDirectory(directory); }
});

test('failed disk commits roll back memory and missing master keys cannot replace encrypted data', async function () {
  var directory = h.temporary(), store;
  try {
    store = await storeModule.initializeStore({ dataDir: directory });
    var user = await store.createUser({ username: 'atomic_owner', displayName: '原子提交', password: 'password-for-atomic' });
    var room = store.createRoom(user.id, '磁盘故障回归');
    var rename = fs.renameSync;
    try {
      fs.renameSync = function () { throw new Error('simulated disk failure'); };
      assert.throws(function () { store.mutateRoom(room.id, user.id, 'action', 'failed_action_id', function (value) { value.scene.title = '不应提交'; }); }, function (error) { return error.code === 'DATABASE_WRITE_FAILED'; });
    } finally { fs.renameSync = rename; }
    assert.strictEqual(store.getRoom(room.id, user.id).scene.title, room.scene.title);
    assert.strictEqual(store.getRoom(room.id, user.id).revision, room.revision);
    store.setAISettings(user.id, { baseUrl: 'https://provider.example.com', model: 'model', apiKey: 'encrypted-before-loss' });
    store.close(); store = null;
    var originalKey = fs.readFileSync(path.join(directory, 'master.key'));
    fs.unlinkSync(path.join(directory, 'master.key'));
    await assert.rejects(storeModule.initializeStore({ dataDir: directory }), function (error) { return error.isPublic && /KEY/.test(error.code); });
    assert.strictEqual(fs.existsSync(path.join(directory, 'master.key')), false);
    fs.writeFileSync(path.join(directory, 'master.key'), originalKey);
    store = await storeModule.initializeStore({ dataDir: directory });
    assert.strictEqual(store.getAIConfig(user.id).apiKey, 'encrypted-before-loss');
  } finally { if (store) store.close(); h.removeDirectory(directory); }
});

(async function () {
  var failures = 0;
  for (var at = 0; at < tests.length; at++) {
    try { await tests[at].run(); console.log('PASS ' + tests[at].name); }
    catch (error) { failures += 1; console.error('FAIL ' + tests[at].name); console.error(error.stack); }
  }
  console.log((tests.length - failures) + '/' + tests.length + ' account and multiplayer groups passed.');
  if (failures) process.exitCode = 1;
})().catch(function (error) { console.error(error.stack); process.exitCode = 1; });
