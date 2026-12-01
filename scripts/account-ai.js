'use strict';

var ai = require('./ai');
var network = require('./network');
var models = require('./models');

function createAccountApiHandler(options) {
  var multiplayer = options.multiplayer;
  var callModel = options.callModel || ai.requestResponses;
  var callModels = options.callModels || models.requestModels;
  var active = 0;
  var roomCalls = new Map();
  var rates = new Map();
  var lastSweep = 0;

  function allow(key) {
    var now = Date.now();
    if (now - lastSweep > 60000) {
      rates.forEach(function (entry, name) { if (now - entry.start >= 60000) rates.delete(name); });
      lastSweep = now;
    }
    var rate = rates.get(key);
    if (!rate || now - rate.start >= 60000) { rate = { start: now, count: 0 }; rates.set(key, rate); }
    if (rate.count >= ai.LIMITS.requestsPerMinute) return false;
    rate.count += 1;
    return true;
  }

  function status(identity) {
    if (!identity) return { configured: false, authenticated: false, perUser: true, apiStyle: 'responses',
      message: '请先登录账户，再配置你自己的 AI API。' };
    var config = multiplayer.getUserAIConfig(identity.user.id);
    return { configured: Boolean(config.apiKey), authenticated: true, perUser: true, apiStyle: 'responses',
      baseUrl: config.baseUrl, model: config.model, keyConfigured: Boolean(config.apiKey),
      message: config.apiKey ? '你的 AI 配置已保存；请测试连接以确认服务可用。' : '请在助手设置中保存你自己的 API Key。' };
  }

  async function processCall(request, response, pathname, identity) {
    var roomId = null;
    var counted = false;
    var ownsRoom = false;
    var upstream = null;
    function cancel() { if (upstream && !response.writableEnded) upstream.destroy(); }
    response.once('close', cancel);
    try {
      var isModels = pathname === '/api/ai/models';
      var body = await ai.readJson(request, pathname === '/api/ai/test' || isModels);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw ai.apiError(400, 'INVALID_JSON', '请求正文必须是 JSON 对象。');
      var chat;
      if (isModels) {
        chat = null;
      } else if (pathname === '/api/ai/test') {
        chat = { messages: [{ role: 'user', content: '请只回复 OK。' }], context: {}, style: 'suspense' };
      } else if (body.roomId !== undefined) {
        if (typeof body.roomId !== 'string' || !body.roomId || body.roomId.length > 128 ||
            typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(body.requestId)) {
          throw ai.apiError(400, 'INVALID_ROOM_REQUEST', '房间 AI 请求需要有效的房间与行动编号。');
        }
        roomId = body.roomId;
        var cached = multiplayer.getAIResult(roomId, identity.user.id, body.requestId);
        if (cached) {
          ai.sendJson(response, 200, Object.assign({ mode: 'api' }, cached));
          return;
        }
        var history = multiplayer.getAIContext(roomId, identity.user.id, body.requestId);
        chat = ai.validateChat({ messages: history.messages, context: history.context, style: body.style });
      } else chat = ai.validateChat(body);

      var config = multiplayer.getUserAIConfig(identity.user.id);
      if (isModels) {
        config = Object.assign({}, config);
        if (body.baseUrl !== undefined) {
          if (typeof body.baseUrl !== 'string') throw ai.apiError(400, 'AI_BASE_URL_INVALID', '请填写有效的 Base URL。');
          config.baseUrl = body.baseUrl.trim();
        }
        if (body.apiKey !== undefined) {
          if (typeof body.apiKey !== 'string' || body.apiKey.length > 4096 || /[^\x21-\x7e]/.test(body.apiKey)) {
            if (body.apiKey !== '') throw ai.apiError(400, 'AI_KEY_INVALID', 'API Key 格式不正确。');
          }
          if (body.apiKey) config.apiKey = body.apiKey;
        }
      }
      if (!config.apiKey) throw ai.apiError(503, 'AI_NOT_CONFIGURED', '请先在助手设置中保存你自己的 AI API Key。');
      if (!allow('user:' + identity.user.id) || !allow('ip:' + ai.clientAddress(request))) {
        throw ai.apiError(429, 'RATE_LIMITED', 'AI 请求过于频繁，每个账户与 IP 每分钟最多 12 次，请稍后重试。');
      }
      if (roomId && roomCalls.has(roomId)) throw ai.apiError(409, 'AI_IN_PROGRESS', '这个房间已有 AI 正在回复，请等待完成后再试。');
      if (active >= ai.LIMITS.concurrency) throw ai.apiError(429, 'SERVER_BUSY', '当前已有两条 AI 请求处理中，请稍后重试。');
      active += 1;
      counted = true;
      if (roomId) { roomCalls.set(roomId, body.requestId); ownsRoom = true; }
      var target = await network.resolvePublicTarget(config.baseUrl, { lookup: options.resolveHost });
      if (response.destroyed) return;
      var callOptions = {
        lookup: target.lookup,
        onRequest: function (modelRequest) { upstream = modelRequest; if (response.destroyed) upstream.destroy(); }
      };
      var reply = isModels ? await callModels(config, callOptions) : await callModel(config, ai.makePayload(config, chat), callOptions);
      if (!isModels && (typeof reply !== 'string' || !reply.trim() || reply.length > 60000)) {
        throw ai.apiError(502, 'UPSTREAM_INVALID_RESPONSE', 'AI 回复为空或过长，请缩短请求后重试。');
      }
      var currentIdentity = multiplayer.authenticate(request);
      if (!currentIdentity || currentIdentity.sessionHash !== identity.sessionHash) {
        throw ai.apiError(401, 'AUTH_REQUIRED', '登录已失效，请重新登录。');
      }
      if (isModels) ai.sendJson(response, 200, { models: reply });
      else if (pathname === '/api/ai/test') ai.sendJson(response, 200, { ok: true, model: config.model });
      else {
        var result = { reply: reply, model: config.model, mode: 'api' };
        if (roomId) {
          result.room = multiplayer.appendAI(roomId, identity.user.id, { requestId: body.requestId, reply: reply, model: config.model });
          // Return the same archived text on first delivery and a later retry.
          var archived = multiplayer.getAIResult(roomId, identity.user.id, body.requestId);
          result.reply = archived.reply;
          result.model = archived.model;
        }
        ai.sendJson(response, 200, result);
      }
    } finally {
      if (counted) active -= 1;
      if (ownsRoom) roomCalls.delete(roomId);
      response.removeListener('close', cancel);
    }
  }

  return function handleAccountAI(request, response, pathname) {
    if (pathname.indexOf('/api/') !== 0 && pathname !== '/api') return false;
    if (!ai.sameOrigin(request)) {
      request.resume();
      ai.sendJson(response, 403, { error: { code: 'ORIGIN_FORBIDDEN', message: '不允许从其他网站调用本站接口。' } });
      return true;
    }
    var identity = multiplayer.authenticate(request);
    if (pathname === '/api/ai/status') {
      request.resume();
      if (request.method !== 'GET') ai.sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '此接口仅支持 GET。' } }, { Allow: 'GET' });
      else ai.sendJson(response, 200, status(identity));
      return true;
    }
    if (pathname !== '/api/chat' && pathname !== '/api/ai/test' && pathname !== '/api/ai/models') {
      request.resume();
      ai.sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '接口不存在。' } });
      return true;
    }
    if (request.method !== 'POST') {
      request.resume();
      ai.sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '此接口仅支持 POST。' } }, { Allow: 'POST' });
      return true;
    }
    if (!identity) {
      request.resume();
      ai.sendJson(response, 401, { error: { code: 'AUTH_REQUIRED', message: '请先登录账户，再使用你自己的 AI API。' } });
      return true;
    }
    processCall(request, response, pathname, identity).catch(function (error) {
      var safe = error && error.isPublic ? error : ai.apiError(500, 'INTERNAL_ERROR', '处理 AI 请求失败，请稍后重试。');
      ai.sendJson(response, safe.status, { error: { code: safe.code, message: safe.message } }, safe.status === 429 ? { 'Retry-After': '60' } : undefined);
    });
    return true;
  };
}

module.exports = { createAccountApiHandler: createAccountApiHandler };
