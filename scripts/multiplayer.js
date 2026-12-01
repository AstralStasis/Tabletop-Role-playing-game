'use strict';

var crypto = require('crypto');
var ai = require('./ai');
var storage = require('./store');
var fail = storage.fail;
var COOKIE = 'tavern_session';
var own = Object.prototype.hasOwnProperty;
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function newId() { return crypto.randomBytes(16).toString('hex'); }
function text(value, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.length > max) throw fail(400, 'INVALID_INPUT', '输入内容格式不正确或超过长度限制。');
  return value.trim();
}
function number(value, min, max, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw fail(400, 'INVALID_INPUT', '数值超出允许范围。');
  return value;
}
function requestId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(value)) throw fail(400, 'INVALID_REQUEST_ID', '请提供 8 至 128 位的有效操作编号。');
  return value;
}
function characterId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw fail(400, 'INVALID_CHARACTER', '角色编号格式不正确。');
  return value;
}
function contextText(value, limit) {
  value = String(value || '');
  if (JSON.stringify(value).length <= limit) return value;
  var low = 0, high = value.length;
  while (low < high) {
    var middle = Math.ceil((low + high) / 2);
    if (JSON.stringify(value.slice(0, middle)).length <= limit) low = middle; else high = middle - 1;
  }
  return value.slice(0, low);
}
function roomContext(room) {
  var rule = room.rule || storage.DEFAULT_RULE;
  var context = { campaign: { name: room.name, rule: rule }, scene: room.scene, characters: room.characters };
  if (JSON.stringify(context).length <= 12000) return context;
  return {
    campaign: { name: contextText(room.name, 160), rule: contextText(rule, 620) },
    scene: { title: contextText(room.scene.title, 200), description: contextText(room.scene.description, 1500), note: '资料较长，已为本次模型请求压缩场景和角色摘要。' },
    characters: room.characters.map(function (entry) {
      return { name: contextText(entry.name, 50), player: contextText(entry.player, 34), role: contextText(entry.job || entry.className || entry.race, 46), hp: [entry.hp, entry.maxHp], san: [entry.san, entry.maxSan], ac: entry.ac, status: contextText(entry.status, 30) };
    })
  };
}
function send(response, status, body, headers) {
  if (response.writableEnded || response.destroyed) return;
  var data = Buffer.from(JSON.stringify(body), 'utf8');
  var output = { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  Object.keys(headers || {}).forEach(function (key) { output[key] = headers[key]; });
  response.writeHead(status, output); response.end(data);
}
function readBody(request) {
  return new Promise(function (resolve, reject) {
    var type = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') { request.resume(); reject(fail(415, 'UNSUPPORTED_MEDIA_TYPE', '请使用 application/json 发送请求。')); return; }
    if (Number(request.headers['content-length']) > 96 * 1024) { request.resume(); reject(fail(413, 'BODY_TOO_LARGE', '请求内容不能超过 96KB。')); return; }
    var parts = [], bytes = 0, settled = false;
    var timer = setTimeout(function () { finish(fail(408, 'BODY_TIMEOUT', '读取请求超时，请重试。')); }, 15000);
    function finish(error, value) {
      if (settled) return; settled = true; clearTimeout(timer);
      request.removeListener('data', data); request.removeListener('end', end); request.removeListener('aborted', aborted);
      if (error) { request.resume(); reject(error); } else resolve(value);
    }
    function data(part) { bytes += part.length; if (bytes > 96 * 1024) finish(fail(413, 'BODY_TOO_LARGE', '请求内容不能超过 96KB。')); else parts.push(part); }
    function end() {
      try { var parsed = JSON.parse(Buffer.concat(parts).toString('utf8')); if (!object(parsed)) throw new Error('object required'); finish(null, parsed); }
      catch (error) { finish(fail(400, 'INVALID_JSON', '请求必须是有效的 JSON 对象。')); }
    }
    function aborted() { finish(fail(400, 'REQUEST_ABORTED', '请求已中断。')); }
    request.on('data', data); request.once('end', end); request.once('aborted', aborted);
    request.once('error', function () { finish(fail(400, 'REQUEST_READ_FAILED', '无法读取请求内容。')); });
  });
}
function cookieToken(request) {
  var entries = String(request.headers.cookie || '').split(';');
  for (var index = 0; index < entries.length; index++) {
    var pair = entries[index].trim().split('=');
    if (pair.shift() === COOKIE) return pair.join('=');
  }
  return '';
}
function cookie(request, token, expiresAt) {
  var secure = Boolean(request.socket.encrypted) ||
    (['127.0.0.1', '::1', '::ffff:127.0.0.1'].indexOf(request.socket.remoteAddress) !== -1 && String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
  return COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (token ? '604800' : '0') +
    '; Expires=' + new Date(token ? expiresAt : 0).toUTCString() + (secure ? '; Secure' : '');
}
function owner(room, userId) { if (room.ownerId !== userId) throw fail(403, 'OWNER_REQUIRED', '只有房主可以执行这个操作。'); }
function playable(room) { if (room.paused) throw fail(409, 'ROOM_PAUSED', '房间已暂停，继续场次后再聊天、掷骰或请求 AI。'); }
function addLog(room, title, detail, type, time) { room.logs.push({ id: newId(), title: title, detail: String(detail || '').slice(0, 1200), type: type || 'system', time: time }); }
function field(input, previous, key, fallback) { return own.call(input, key) ? input[key] : previous && own.call(previous, key) ? previous[key] : fallback; }
function character(input, previous, room, actor) {
  if (!object(input)) throw fail(400, 'INVALID_CHARACTER', '角色资料格式不正确。');
  var playerId = field(input, previous, 'playerId', actor.id) || actor.id;
  if (room.ownerId !== actor.id && (playerId !== actor.id || (previous && previous.playerId !== actor.id))) throw fail(403, 'CHARACTER_FORBIDDEN', '你只能修改属于自己的角色。');
  var member = room.members.filter(function (value) { return value.id === playerId; })[0];
  if (!member) throw fail(400, 'INVALID_PLAYER', '角色所属玩家必须是房间成员。');
  var name = text(field(input, previous, 'name', ''), 60);
  if (!name) throw fail(400, 'INVALID_CHARACTER', '请填写角色姓名。');
  var maxHp = number(field(input, previous, 'maxHp', 10), 1, 999, 10);
  var maxSan = number(field(input, previous, 'maxSan', 99), 0, 999, 99);
  var tags = field(input, previous, 'tags', []);
  if (!Array.isArray(tags) || tags.length > 12) throw fail(400, 'INVALID_CHARACTER', '角色技能标签最多 12 个。');
  tags = tags.map(function (tag) { return text(tag, 30); });
  var color = text(field(input, previous, 'color', ''), 20);
  if (['', 'gold', 'purple', 'teal', 'blue', 'red', 'green'].indexOf(color) === -1 && !/^#[a-fA-F0-9]{6}$/.test(color)) throw fail(400, 'INVALID_CHARACTER', '角色颜色无效。');
  var value = {
    id: previous ? previous.id : (input.id ? characterId(input.id) : newId()), name: name, player: member.displayName, playerId: playerId,
    race: text(field(input, previous, 'race', ''), 60), className: text(field(input, previous, 'className', ''), 60),
    job: text(field(input, previous, 'job', ''), 60), level: number(field(input, previous, 'level', 1), 1, 20, 1),
    maxHp: maxHp, hp: Math.min(maxHp, number(field(input, previous, 'hp', maxHp), 0, 999, maxHp)),
    ac: number(field(input, previous, 'ac', 10), 0, 100, 10), initiative: number(field(input, previous, 'initiative', 0), -100, 100, 0),
    maxSan: maxSan, san: Math.min(maxSan, number(field(input, previous, 'san', maxSan), 0, 999, maxSan)),
    emoji: text(field(input, previous, 'emoji', '♙'), 12), color: color, initial: text(field(input, previous, 'initial', name.slice(0, 1)), 2),
    tags: tags, status: text(field(input, previous, 'status', '行动中'), 30)
  };
  return value;
}
function diceValue(sides) {
  var limit = Math.floor(4294967296 / sides) * sides, value;
  do { value = crypto.randomBytes(4).readUInt32BE(0); } while (value >= limit);
  return value % sides + 1;
}
function importState(room, value, user, time) {
  owner(room, user.id);
  if (room.characters.length || room.messages.length || room.rolls.length) throw fail(409, 'ROOM_NOT_EMPTY', '只能向尚无角色、消息及骰子记录的空房间导入资料。');
  if (!object(value)) throw fail(400, 'INVALID_IMPORT', '导入资料格式不正确。');
  ['characters', 'messages', 'rolls', 'logs'].forEach(function (key) { if (value[key] !== undefined && !Array.isArray(value[key])) throw fail(400, 'INVALID_IMPORT', '导入列表格式不正确。'); });
  if ((value.characters || []).length > 40 || (value.messages || []).length > 200 || (value.rolls || []).length > 100 || (value.logs || []).length > 100) throw fail(400, 'IMPORT_TOO_LARGE', '导入内容超过房间记录上限。');
  var scene = object(value.scene) ? value.scene : {};
  room.scene = { title: text(scene.title, 100, '新的冒险'), description: text(scene.description, 6000, '') };
  var importedIds = Object.create(null);
  room.characters = (value.characters || []).map(function (item) {
    var imported = character(item, null, room, user);
    if (importedIds[imported.id]) throw fail(400, 'INVALID_IMPORT', '导入资料包含重复的角色编号。');
    importedIds[imported.id] = true; return imported;
  });
  room.messages = (value.messages || []).map(function (item) {
    if (!object(item) || ['user', 'assistant', 'system'].indexOf(item.role) === -1) throw fail(400, 'INVALID_IMPORT', '导入消息角色无效。');
    return { id: newId(), userId: user.id, author: text(item.author, 60, user.displayName), role: item.role, text: text(item.text, 6000), time: time, mode: 'import' };
  });
  room.rolls = (value.rolls || []).map(function (item) {
    if (!object(item)) throw fail(400, 'INVALID_IMPORT', '导入骰子记录无效。');
    return { id: newId(), userId: user.id, author: text(item.author, 60, user.displayName), formula: text(item.formula, 60), result: number(item.result, -100000, 100000, 0), detail: text(item.detail, 1200, ''), time: time, mode: 'import' };
  });
  room.logs = (value.logs || []).map(function (item) {
    if (!object(item)) throw fail(400, 'INVALID_IMPORT', '导入日志无效。');
    return { id: newId(), title: text(item.title, 120, '导入记录'), detail: text(item.detail, 1200, ''), type: text(item.type, 30, 'system'), time: time };
  });
  addLog(room, '导入本地资料', user.displayName + ' 导入了本地旧记录，来源已标注。', 'system', time);
}

function createMultiplayerHandler(options) {
  options = options || {};
  var store = options.store;
  if (!store) throw new Error('A ready store is required');
  var clients = new Set(), attempts = new Map(), closed = false, activeAuth = 0;
  function authenticate(request) { return store.getSession(cookieToken(request)); }
  function required(request) { var session = authenticate(request); if (!session || !session.user) throw fail(401, 'AUTH_REQUIRED', '请先登录账号。'); return session; }
  function authAllowed(request) {
    var now = Date.now(), ip = ai.clientAddress(request);
    attempts.forEach(function (entry, key) { if (now - entry.start >= 60000) attempts.delete(key); });
    var entry = attempts.get(ip);
    if (!entry) { entry = { start: now, count: 0 }; attempts.set(ip, entry); }
    if (entry.count >= 12) return false; entry.count += 1; return true;
  }
  function closeClient(client) {
    if (!clients.has(client)) return; clients.delete(client); clearInterval(client.timer); clearTimeout(client.expiryTimer);
    if (!client.response.writableEnded) client.response.end();
  }
  function snapshot(client) {
    if (!clients.has(client) || client.response.writableEnded || client.response.destroyed || client.blocked) return;
    try {
      var room = store.getRoom(client.roomId, client.userId);
      if (!client.response.write('id: ' + room.revision + '\nevent: snapshot\ndata: ' + JSON.stringify({ room: room }) + '\n\n')) {
        client.blocked = true;
        client.response.once('drain', function () { client.blocked = false; if (client.dirty) { client.dirty = false; snapshot(client); } });
      }
    } catch (error) { closeClient(client); }
  }
  function broadcast(roomId) { clients.forEach(function (client) { if (client.roomId === roomId) { if (client.blocked) client.dirty = true; else snapshot(client); } }); }
  function events(request, response, roomId, session) {
    store.getRoom(roomId, session.user.id);
    var count = 0; clients.forEach(function (client) { if (client.sessionHash === session.sessionHash) count++; });
    if (count >= 5) throw fail(429, 'STREAM_LIMIT', '当前账号会话打开了过多实时连接，请关闭多余标签页。');
    if (typeof request.setTimeout === 'function') request.setTimeout(0);
    if (typeof response.setTimeout === 'function') response.setTimeout(0);
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
    if (typeof response.flushHeaders === 'function') response.flushHeaders();
    var client = { response: response, roomId: roomId, userId: session.user.id, sessionHash: session.sessionHash, blocked: false, dirty: false };
    clients.add(client);
    client.timer = setInterval(function () {
      if (response.writableEnded || response.destroyed) closeClient(client);
      else if (!client.blocked) response.write(': keepalive\n\n');
    }, 15000);
    client.expiryTimer = setTimeout(function () { closeClient(client); }, Math.max(1, session.expiresAt - Date.now()));
    response.once('close', function () { closeClient(client); }); request.once('aborted', function () { closeClient(client); });
    snapshot(client);
  }
  function aiMessage(room, userId, value) {
    requestId(value);
    var position = -1;
    room.messages.forEach(function (message, index) { if (message.role === 'user' && message.userId === userId && message.requestId === value) position = index; });
    if (position < 0) throw fail(404, 'CHAT_REQUEST_NOT_FOUND', '找不到属于你的玩家消息，请先发送行动。');
    return position;
  }
  function getAIResult(roomId, userId, value) {
    var room = store.getRoom(roomId, userId); aiMessage(room, userId, value);
    var found = room.messages.filter(function (message) { return message.role === 'assistant' && message.userId === userId && message.requestId === value && message.mode === 'api'; })[0];
    return found ? { reply: found.text, model: found.model, room: room } : null;
  }
  function getAIContext(roomId, userId, value) {
    var room = store.getRoom(roomId, userId); playable(room); var index = aiMessage(room, userId, value);
    var history = room.messages.slice(0, index + 1).filter(function (message) { return message.role === 'user' || (message.role === 'assistant' && message.mode === 'api'); });
    var budget = 40000, messages = [];
    for (var at = history.length - 1; at >= 0 && messages.length < 20; at--) {
      var content = history[at].text.slice(0, 6000); if (content.length > budget) break;
      messages.unshift({ role: history[at].role, content: content }); budget -= content.length;
    }
    return { messages: messages, context: roomContext(room) };
  }
  function appendAI(roomId, userId, input) {
    input = input || {}; requestId(input.requestId);
    var previous = getAIResult(roomId, userId, input.requestId); if (previous) return previous.room;
    var reply = text(input.reply, 2000000); if (!reply) throw fail(502, 'UPSTREAM_EMPTY_RESPONSE', '模型没有返回正文。');
    if (reply.length > 20000) reply = reply.slice(0, 19960) + '\n[回复过长，归档内容已截断]';
    var model = text(input.model, 200, '');
    var result = store.mutateRoom(roomId, userId, 'ai', input.requestId, function (room, user) {
      playable(room); aiMessage(room, userId, input.requestId);
      var time = new Date().toISOString();
      room.messages.push({ id: newId(), userId: userId, author: 'AI 主持人', role: 'assistant', text: reply, time: time, mode: 'api', model: model, requestId: input.requestId });
      addLog(room, 'AI 主持人回复', user.displayName + ' 使用了自己的 ' + model + ' 模型配置。', 'ai', time);
    });
    if (result.changed) broadcast(roomId); return result.room;
  }
  function applyAction(roomId, user, action) {
    var value = requestId(action.requestId), type = action.type, payload = action.payload === undefined ? {} : action.payload;
    if (!object(payload)) throw fail(400, 'INVALID_ACTION', '操作参数须为 JSON 对象。');
    var allowed = ['chat.send', 'character.upsert', 'character.delete', 'dice.roll', 'scene.update', 'room.pause', 'room.import'];
    if (allowed.indexOf(type) === -1) throw fail(400, 'INVALID_ACTION', '不支持这个房间操作。');
    var result = store.mutateRoom(roomId, user.id, 'action', value, function (room, actor) {
      var time = new Date().toISOString();
      if (type === 'chat.send') {
        playable(room); var message = text(payload.text, 6000); if (!message) throw fail(400, 'EMPTY_MESSAGE', '请填写行动内容。');
        room.messages.push({ id: newId(), userId: actor.id, author: actor.displayName, role: 'user', text: message, time: time, requestId: value });
        addLog(room, actor.displayName + ' 发送了行动', message, 'chat', time);
      } else if (type === 'character.upsert') {
        var input = payload.character; if (!object(input)) throw fail(400, 'INVALID_CHARACTER', '角色资料格式不正确。');
        var previous = room.characters.filter(function (entry) { return entry.id === input.id; })[0];
        if (!previous && room.characters.length >= 40) throw fail(400, 'CHARACTER_LIMIT', '每个房间最多保存 40 张角色卡。');
        var updated = character(input, previous, room, actor);
        if (previous) room.characters[room.characters.indexOf(previous)] = updated; else room.characters.push(updated);
        addLog(room, actor.displayName + ' 更新了角色', updated.name, 'character', time);
      } else if (type === 'character.delete') {
        var existing = room.characters.filter(function (entry) { return entry.id === payload.id; })[0];
        if (!existing) throw fail(404, 'CHARACTER_NOT_FOUND', '角色不存在。');
        if (room.ownerId !== actor.id && existing.playerId !== actor.id) throw fail(403, 'CHARACTER_FORBIDDEN', '你只能删除自己的角色。');
        room.characters.splice(room.characters.indexOf(existing), 1); addLog(room, '删除角色', existing.name, 'character', time);
      } else if (type === 'dice.roll') {
        playable(room);
        var sides = number(payload.sides, 4, 100, 20), count = number(payload.count, 1, 20, 1), modifier = number(payload.modifier, -100, 100, 0);
        if ([4, 6, 8, 10, 12, 20, 100].indexOf(sides) === -1) throw fail(400, 'INVALID_DICE', '不支持这种骰子面数。');
        var rolls = []; for (var die = 0; die < count; die++) rolls.push(diceValue(sides));
        var formula = count + 'd' + sides + (modifier ? (modifier > 0 ? '+' : '') + modifier : '');
        var total = rolls.reduce(function (sum, entry) { return sum + entry; }, modifier);
        var detail = rolls.join(' + ') + (modifier ? (modifier > 0 ? ' + ' : ' - ') + Math.abs(modifier) : '');
        room.rolls.push({ id: newId(), userId: actor.id, author: actor.displayName, formula: formula, result: total, detail: detail, time: time, requestId: value });
        addLog(room, actor.displayName + ' 掷骰 ' + formula, detail + ' = ' + total, 'dice', time);
      } else if (type === 'scene.update') {
        owner(room, actor.id); room.scene = { title: text(payload.title, 100), description: text(payload.description, 6000, '') };
        if (!room.scene.title) throw fail(400, 'INVALID_SCENE', '请填写场景名称。');
        addLog(room, '更新场景', room.scene.title, 'scene', time);
      } else if (type === 'room.pause') {
        owner(room, actor.id); if (typeof payload.paused !== 'boolean') throw fail(400, 'INVALID_ACTION', '暂停状态须为布尔值。');
        room.paused = payload.paused; addLog(room, room.paused ? '场次已暂停' : '场次已继续', actor.displayName, 'system', time);
      } else if (type === 'room.import') importState(room, payload.state, actor, time);
    });
    if (result.changed) broadcast(roomId); return result.room;
  }
  async function handler(request, response, pathname) {
    var authRoute = /^\/api\/auth\/(register|login|logout|me)$/.exec(pathname);
    var settingsRoute = pathname === '/api/settings/ai';
    var roomsRoute = pathname === '/api/rooms' || pathname === '/api/rooms/join';
    var roomRoute = /^\/api\/rooms\/([A-Za-z0-9_-]{1,100})(?:\/(events|actions))?$/.exec(pathname);
    if (!authRoute && !settingsRoute && !roomsRoute && !roomRoute) return false;
    try {
      if (closed) throw fail(503, 'SERVER_CLOSED', '服务器正在关闭，请稍后重试。');
      if (!ai.sameOrigin(request)) throw fail(403, 'ORIGIN_FORBIDDEN', '不允许从其他网站调用本站接口。');
      var method = request.method;
      if (authRoute) {
        var action = authRoute[1];
        if (method !== (action === 'me' ? 'GET' : 'POST')) throw fail(405, 'METHOD_NOT_ALLOWED', '此接口不支持这个请求方法。');
        if (action === 'me') {
          var current = authenticate(request);
          send(response, 200, current ? { user: current.user, rooms: store.listRooms(current.user.id), aiSettings: store.getAISettings(current.user.id) } : { user: null }); return true;
        }
        if ((action === 'login' || action === 'register') && !authAllowed(request)) throw fail(429, 'AUTH_RATE_LIMITED', '登录或注册过于频繁，请一分钟后重试。');
        var body = await readBody(request);
        if (action === 'logout') {
          var sessionHash = store.deleteSession(cookieToken(request));
          if (sessionHash) clients.forEach(function (client) { if (client.sessionHash === sessionHash) closeClient(client); });
          send(response, 200, { ok: true }, { 'Set-Cookie': cookie(request, '', 0) }); return true;
        }
        if (activeAuth >= 4) throw fail(429, 'AUTH_BUSY', '当前登录请求较多，请稍后重试。');
        activeAuth += 1; var user;
        try { user = action === 'register' ? await store.createUser(body) : await store.verifyUser(body); } finally { activeAuth -= 1; }
        if (!user) throw fail(401, 'INVALID_CREDENTIALS', '用户名或密码不正确。');
        var session = store.createSession(user.id);
        send(response, action === 'register' ? 201 : 200, { user: user, rooms: store.listRooms(user.id), aiSettings: store.getAISettings(user.id) }, { 'Set-Cookie': cookie(request, session.token, session.expiresAt) }); return true;
      }
      var identity = required(request), actor = identity.user;
      if (settingsRoute) {
        if (method === 'GET') { send(response, 200, { aiSettings: store.getAISettings(actor.id) }); return true; }
        if (method !== 'PUT') throw fail(405, 'METHOD_NOT_ALLOWED', '模型设置接口仅支持 GET 和 PUT。');
        var input = await readBody(request), old = store.getAISettings(actor.id);
        var baseUrl = text(input.baseUrl, 2000, old.baseUrl), model = text(input.model, 200, old.model);
        if (!baseUrl || !model || /[\x00-\x1f\x7f]/.test(model)) throw fail(400, 'INVALID_AI_SETTINGS', '请填写有效的模型服务地址与模型名。');
        if (typeof options.validateBaseUrl === 'function') baseUrl = await options.validateBaseUrl(baseUrl);
        else if (baseUrl !== storage.DEFAULT_BASE && baseUrl !== old.baseUrl) throw fail(503, 'BASE_URL_VALIDATION_UNAVAILABLE', '服务器尚未启用模型地址安全校验，暂时只能使用默认服务地址。');
        if (input.apiKey !== undefined) {
          if (typeof input.apiKey !== 'string') throw fail(400, 'INVALID_API_KEY', 'API Key 格式不正确。');
          input.apiKey = input.apiKey.trim();
          if (input.apiKey.length > 4096 || (input.apiKey && /[^\x21-\x7e]/.test(input.apiKey))) throw fail(400, 'INVALID_API_KEY', 'API Key 须为不含空白或控制字符的有效令牌。');
        }
        if (input.clearKey !== undefined && typeof input.clearKey !== 'boolean') throw fail(400, 'INVALID_AI_SETTINGS', '清除密钥标记须为布尔值。');
        var saved = store.setAISettings(actor.id, { baseUrl: baseUrl, model: model, apiKey: input.apiKey, clearKey: input.clearKey });
        send(response, 200, { aiSettings: saved }); return true;
      }
      if (pathname === '/api/rooms') {
        if (method === 'GET') { send(response, 200, { rooms: store.listRooms(actor.id) }); return true; }
        if (method !== 'POST') throw fail(405, 'METHOD_NOT_ALLOWED', '房间列表接口仅支持 GET 和 POST。');
        var creation = await readBody(request);
        send(response, 201, { room: store.createRoom(actor.id, creation.name, { rule: creation.rule, scene: creation.scene }) }); return true;
      }
      if (pathname === '/api/rooms/join') {
        if (method !== 'POST') throw fail(405, 'METHOD_NOT_ALLOWED', '加入房间须使用 POST。');
        var joining = await readBody(request), inviteCode = text(joining.inviteCode, 40);
        var joined = store.joinRoom(actor.id, inviteCode); broadcast(joined.id); send(response, 200, { room: joined }); return true;
      }
      var roomId = roomRoute[1], operation = roomRoute[2];
      if (!operation) { if (method !== 'GET') throw fail(405, 'METHOD_NOT_ALLOWED', '读取房间须使用 GET。'); send(response, 200, { room: store.getRoom(roomId, actor.id) }); return true; }
      if (operation === 'events') { if (method !== 'GET') throw fail(405, 'METHOD_NOT_ALLOWED', '实时订阅须使用 GET。'); events(request, response, roomId, identity); return true; }
      if (method !== 'POST') throw fail(405, 'METHOD_NOT_ALLOWED', '房间操作须使用 POST。');
      send(response, 200, { room: applyAction(roomId, actor, await readBody(request)) }); return true;
    } catch (error) {
      request.resume();
      var safe = error && error.isPublic ? error : fail(500, 'INTERNAL_ERROR', '服务器处理失败，请稍后重试。');
      if (typeof options.onError === 'function' && !(error && error.isPublic)) { try { options.onError(new Error('Multiplayer request failed')); } catch (ignored) {} }
      send(response, safe.status, { error: { code: safe.code, message: safe.message } }, safe.status === 429 ? { 'Retry-After': '60' } : undefined); return true;
    }
  }
  handler.authenticate = authenticate;
  handler.getUserAIConfig = function (userId) { return store.getAIConfig(userId); };
  handler.getRoomForUser = function (roomId, userId) { return store.getRoom(roomId, userId); };
  handler.getAIContext = getAIContext; handler.getAIResult = getAIResult; handler.appendAI = appendAI;
  handler.commitAI = function (input) { return appendAI(input.roomId, input.userId, input); };
  handler.close = function () { closed = true; clients.forEach(closeClient); };
  return handler;
}

module.exports = { createMultiplayerHandler: createMultiplayerHandler, COOKIE: COOKIE };
