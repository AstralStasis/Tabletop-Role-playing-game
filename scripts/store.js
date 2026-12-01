'use strict';

var crypto = require('crypto');
var fs = require('fs');
var path = require('path');
var DEFAULT_BASE = 'https://api.xingchiapi.com';
var DEFAULT_MODEL = 'gpt-6.1-sol';
var DEFAULT_RULE = 'CoC 7th · 克苏鲁的呼唤';
var SESSION_MS = 7 * 24 * 60 * 60 * 1000;

function fail(status, code, message) {
  var error = new Error(message);
  error.status = status; error.code = code; error.isPublic = true;
  return error;
}
function id() { return crypto.randomBytes(16).toString('hex'); }
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function publicUser(row) { return row ? { id: row.id, username: row.username, displayName: row.display_name } : null; }
function credentials(input, registering) {
  input = input || {};
  var username = typeof input.username === 'string' ? input.username.trim() : '';
  var password = typeof input.password === 'string' ? input.password : '';
  if (!/^[A-Za-z0-9_]{3,32}$/.test(username)) throw fail(400, 'INVALID_USERNAME', '用户名须为 3 至 32 位英文字母、数字或下划线。');
  if (password.length < 8 || password.length > 128) throw fail(400, 'INVALID_PASSWORD', '密码须为 8 至 128 个字符。');
  var displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  if (registering && (!displayName || displayName.length > 20)) throw fail(400, 'INVALID_DISPLAY_NAME', '显示名称须为 1 至 20 个字符。');
  return { username: username, password: password, displayName: displayName };
}
function derive(password, salt) {
  return new Promise(function (resolve, reject) {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, function (error, result) {
      if (error) reject(error); else resolve(result);
    });
  });
}
function roomSetup(name, input) {
  input = input || {};
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw fail(400, 'INVALID_ROOM_NAME', '房间名称须为 1 至 80 个字符。');
  var rule = input.rule === undefined ? DEFAULT_RULE : input.rule;
  if (typeof rule !== 'string' || !rule.trim() || rule.length > 100) throw fail(400, 'INVALID_RULE', '规则系统须为 1 至 100 个字符。');
  var scene = input.scene === undefined ? {} : input.scene;
  if (!scene || typeof scene !== 'object' || Array.isArray(scene)) throw fail(400, 'INVALID_SCENE', '开场场景须为 JSON 对象。');
  var title = scene.title === undefined ? '新的冒险' : scene.title;
  var description = scene.description === undefined ? '' : scene.description;
  if (typeof title !== 'string' || !title.trim() || title.length > 100) throw fail(400, 'INVALID_SCENE', '场景名称须为 1 至 100 个字符。');
  if (typeof description !== 'string' || description.length > 6000) throw fail(400, 'INVALID_SCENE', '开场背景须为最多 6000 个字符的文本。');
  return { name: name.trim(), rule: rule.trim(), scene: { title: title.trim(), description: description.trim() } };
}

async function initializeStore(options) {
  options = options || {};
  var defaultBase = options.defaultBaseUrl || DEFAULT_BASE;
  var defaultModel = options.defaultModel || DEFAULT_MODEL;
  var dataDir = path.resolve(options.dataDir || path.join(options.root || path.resolve(__dirname, '..'), 'data'));
  fs.mkdirSync(dataDir, { recursive: true, mode: 448 });
  var lockPath = path.join(dataDir, '.tavern.lock');
  var nonce = id();
  var lock;
  var lockCreated = false;
  try {
    lock = fs.openSync(lockPath, 'wx', 384);
    lockCreated = true;
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, nonce: nonce, startedAt: new Date().toISOString() }));
    fs.closeSync(lock); lock = null;
  } catch (error) {
    if (lock !== undefined && lock !== null) { try { fs.closeSync(lock); } catch (ignored) {} }
    if (lockCreated) { try { fs.unlinkSync(lockPath); } catch (ignored) {} }
    throw fail(503, 'DATA_DIR_LOCKED', '数据目录已被占用。请勿启动多个进程；异常退出后须先确认旧进程已停止，再移除目录锁。');
  }
  var db;
  var closed = false;
  function releaseLock() {
    try {
      if (JSON.parse(fs.readFileSync(lockPath, 'utf8')).nonce === nonce) fs.unlinkSync(lockPath);
    } catch (ignored) {}
  }
  var exitHandler = function () { releaseLock(); };
  try {
    var SQL = options.SQL;
    if (!SQL) {
      var initializeSql = require('sql.js');
      SQL = await initializeSql({ locateFile: function (name) { return require.resolve('sql.js/dist/' + name); } });
    }
    var dbPath = path.join(dataDir, 'tavern.sqlite');
    db = fs.existsSync(dbPath) ? new SQL.Database(fs.readFileSync(dbPath)) : new SQL.Database();
    db.run('PRAGMA foreign_keys=ON;');
    db.run('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, display_name TEXT NOT NULL, password_salt TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL);' +
      'CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);' +
      'CREATE TABLE IF NOT EXISTS ai_configs (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, base_url TEXT NOT NULL, model TEXT NOT NULL, encrypted_key TEXT, updated_at TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES users(id), invite_code TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL, state_json TEXT NOT NULL, updated_at TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS room_members (room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL, joined_at TEXT NOT NULL, PRIMARY KEY(room_id,user_id));' +
      'CREATE TABLE IF NOT EXISTS requests (room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL, request_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(room_id,user_id,kind,request_id));');
    var masterKey;
    if (options.encryptionKey !== undefined) {
      if (!Buffer.isBuffer(options.encryptionKey) && (typeof options.encryptionKey !== 'string' || !/^[A-Fa-f0-9]{64}$/.test(options.encryptionKey))) throw fail(500, 'ENCRYPTION_KEY_INVALID', '服务器加密主密钥必须为 32 字节或 64 位十六进制字符串。');
      masterKey = Buffer.isBuffer(options.encryptionKey) ? Buffer.from(options.encryptionKey) : Buffer.from(String(options.encryptionKey), 'hex');
    } else {
      var keyPath = path.join(dataDir, 'master.key');
      if (fs.existsSync(keyPath)) masterKey = fs.readFileSync(keyPath);
      else {
        var encryptedRows = db.exec('SELECT COUNT(*) FROM ai_configs WHERE encrypted_key IS NOT NULL');
        if (encryptedRows[0] && encryptedRows[0].values[0][0] > 0) throw fail(503, 'MASTER_KEY_MISSING', '已有加密 API 密钥，但服务器 master.key 缺失。请恢复原主密钥，系统不会生成替代密钥。');
        masterKey = crypto.randomBytes(32);
        fs.writeFileSync(keyPath, masterKey, { flag: 'wx', mode: 384 });
      }
      try { fs.chmodSync(keyPath, 384); } catch (ignored) {}
    }
    if (masterKey.length !== 32) throw fail(500, 'ENCRYPTION_KEY_INVALID', '服务器加密主密钥必须为 32 字节。');
    var dummySalt = crypto.randomBytes(16).toString('hex');
    var dummyHash = await derive('not-a-real-password', dummySalt);
    function now() { return typeof options.now === 'function' ? options.now() : Date.now(); }
    function timestamp() { return new Date(now()).toISOString(); }
    function ensureOpen() { if (closed) throw fail(503, 'STORE_CLOSED', '数据库尚未就绪或已关闭。'); }
    function rows(sql, params) {
      ensureOpen();
      var statement = db.prepare(sql);
      try { statement.bind(params || []); var result = []; while (statement.step()) result.push(statement.getAsObject()); return result; }
      finally { statement.free(); }
    }
    function one(sql, params) { return rows(sql, params)[0] || null; }
    function persist() {
      var tempPath = path.join(dataDir, '.tavern-' + id() + '.tmp');
      var fd;
      try {
        fd = fs.openSync(tempPath, 'wx', 384);
        var exported = db.export(); db.run('PRAGMA foreign_keys=ON');
        fs.writeFileSync(fd, Buffer.from(exported));
        fs.fsyncSync(fd); fs.closeSync(fd); fd = null;
        fs.renameSync(tempPath, dbPath);
        try { fs.chmodSync(dbPath, 384); } catch (ignored) {}
      } catch (error) {
        if (fd !== undefined && fd !== null) { try { fs.closeSync(fd); } catch (ignored) {} }
        try { fs.unlinkSync(tempPath); } catch (ignored) {}
        throw fail(503, 'DATABASE_WRITE_FAILED', '数据库保存失败，本次操作未提交，请检查磁盘空间及目录权限。');
      }
    }
    function transaction(work) {
      ensureOpen();
      var before = db.export();
      db.run('PRAGMA foreign_keys=ON');
      try {
        db.run('BEGIN IMMEDIATE');
        var result = work();
        db.run('COMMIT');
        persist();
        return result;
      } catch (error) {
        try { db.run('ROLLBACK'); } catch (ignored) {}
        try { db.close(); } catch (ignored) {}
        db = new SQL.Database(before); db.run('PRAGMA foreign_keys=ON');
        throw error;
      }
    }
    function user(userId) { return publicUser(one('SELECT * FROM users WHERE id=?', [userId])); }
    function requireUser(userId) { var value = user(userId); if (!value) throw fail(401, 'AUTH_REQUIRED', '请先登录。'); return value; }
    function encrypt(userId, secret) {
      var iv = crypto.randomBytes(12);
      var cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
      cipher.setAAD(Buffer.from(userId, 'utf8'));
      var data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      return JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
    }
    function decrypt(userId, value) {
      try {
        var envelope = JSON.parse(value);
        var decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, Buffer.from(envelope.iv, 'base64'));
        decipher.setAAD(Buffer.from(userId, 'utf8'));
        decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
        return Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]).toString('utf8');
      } catch (error) { throw fail(503, 'AI_KEY_DECRYPT_FAILED', '无法解密个人模型密钥，请检查服务器主密钥或重新保存 API Key。'); }
    }
    function aiRow(userId) { requireUser(userId); return one('SELECT * FROM ai_configs WHERE user_id=?', [userId]); }
    function settings(userId) { var row = aiRow(userId); return { baseUrl: row ? row.base_url : defaultBase, model: row ? row.model : defaultModel, keyConfigured: Boolean(row && row.encrypted_key) }; }
    function membership(roomId, userId) {
      requireUser(userId);
      var room = one('SELECT * FROM rooms WHERE id=?', [roomId]);
      if (!room) throw fail(404, 'ROOM_NOT_FOUND', '跑团房间不存在。');
      if (!one('SELECT role FROM room_members WHERE room_id=? AND user_id=?', [roomId, userId])) throw fail(403, 'ROOM_FORBIDDEN', '你尚未加入这个跑团房间。');
      return room;
    }
    function rawRoom(row) {
      var value = JSON.parse(row.state_json);
      value.rule = typeof value.rule === 'string' && value.rule ? value.rule : DEFAULT_RULE;
      value.id = row.id; value.name = row.name; value.ownerId = row.owner_id; value.inviteCode = row.invite_code; value.revision = row.revision;
      value.members = rows('SELECT u.id,u.username,u.display_name,m.role FROM room_members m JOIN users u ON u.id=m.user_id WHERE m.room_id=? ORDER BY m.joined_at,u.id', [row.id]).map(function (member) { return { id: member.id, username: member.username, displayName: member.display_name, role: member.role }; });
      return value;
    }
    function viewRoom(value, userId) { var result = JSON.parse(JSON.stringify(value)); if (result.ownerId !== userId) delete result.inviteCode; return result; }
    function getRoom(roomId, userId) { return viewRoom(rawRoom(membership(roomId, userId)), userId); }
    function saveRoom(value) {
      value.messages = value.messages.slice(-200); value.rolls = value.rolls.slice(-100); value.logs = value.logs.slice(-100);
      var state = { paused: Boolean(value.paused), rule: value.rule || DEFAULT_RULE, scene: value.scene, characters: value.characters, messages: value.messages, rolls: value.rolls, logs: value.logs };
      while (JSON.stringify(state).length > 500000 && state.messages.length > 1) state.messages.shift();
      if (JSON.stringify(state).length > 500000) throw fail(400, 'ROOM_STATE_TOO_LARGE', '房间资料过大，请减少角色或日志内容。');
      db.run('UPDATE rooms SET name=?,revision=?,state_json=?,updated_at=? WHERE id=?', [value.name, value.revision, JSON.stringify(state), timestamp(), value.id]);
    }
    function hasRequest(roomId, userId, kind, requestId) { membership(roomId, userId); return Boolean(one('SELECT request_id FROM requests WHERE room_id=? AND user_id=? AND kind=? AND request_id=?', [roomId, userId, kind, requestId])); }
    var probe = one('SELECT user_id,encrypted_key FROM ai_configs WHERE encrypted_key IS NOT NULL LIMIT 1');
    if (probe) decrypt(probe.user_id, probe.encrypted_key);
    var store = {
      dataDir: dataDir,
      createUser: async function (input) {
        var value = credentials(input, true);
        if (one('SELECT id FROM users WHERE username=? COLLATE NOCASE', [value.username])) throw fail(409, 'USERNAME_TAKEN', '这个用户名已被注册。');
        var salt = crypto.randomBytes(16).toString('hex');
        var passwordHash = await derive(value.password, salt);
        return transaction(function () {
          if (one('SELECT id FROM users WHERE username=? COLLATE NOCASE', [value.username])) throw fail(409, 'USERNAME_TAKEN', '这个用户名已被注册。');
          var userId = id();
          db.run('INSERT INTO users VALUES(?,?,?,?,?,?)', [userId, value.username, value.displayName, salt, passwordHash.toString('hex'), timestamp()]);
          db.run('INSERT INTO ai_configs VALUES(?,?,?,?,?)', [userId, defaultBase, defaultModel, null, timestamp()]);
          return user(userId);
        });
      },
      verifyUser: async function (input) {
        var value = credentials(input, false);
        var row = one('SELECT * FROM users WHERE username=? COLLATE NOCASE', [value.username]);
        var actual = await derive(value.password, row ? row.password_salt : dummySalt);
        var expected = row ? Buffer.from(row.password_hash, 'hex') : dummyHash;
        return actual.length === expected.length && crypto.timingSafeEqual(actual, expected) && row ? publicUser(row) : null;
      },
      getUser: user,
      createSession: function (userId) {
        var value = requireUser(userId), token = crypto.randomBytes(32).toString('hex'), sessionHash = hash(token), expiresAt = now() + SESSION_MS;
        transaction(function () { db.run('DELETE FROM sessions WHERE expires_at<=?', [now()]); db.run('INSERT INTO sessions VALUES(?,?,?,?)', [sessionHash, userId, expiresAt, timestamp()]); });
        return { token: token, sessionHash: sessionHash, expiresAt: expiresAt, user: value };
      },
      getSession: function (token) {
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
        var sessionHash = hash(token), row = one('SELECT * FROM sessions WHERE hash=? AND expires_at>?', [sessionHash, now()]);
        return row ? { user: user(row.user_id), sessionHash: sessionHash, expiresAt: row.expires_at } : null;
      },
      deleteSession: function (token) {
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
        var sessionHash = hash(token);
        transaction(function () { db.run('DELETE FROM sessions WHERE hash=?', [sessionHash]); }); return sessionHash;
      },
      getAISettings: settings,
      getAIConfig: function (userId) { var row = aiRow(userId); return { baseUrl: row ? row.base_url : defaultBase, model: row ? row.model : defaultModel, apiKey: row && row.encrypted_key ? decrypt(userId, row.encrypted_key) : '' }; },
      setAISettings: function (userId, input) {
        requireUser(userId);
        var existing = aiRow(userId);
        var encrypted = existing ? existing.encrypted_key : null;
        if (input.clearKey) encrypted = null;
        else if (typeof input.apiKey === 'string' && input.apiKey.trim()) encrypted = encrypt(userId, input.apiKey.trim());
        transaction(function () { db.run('INSERT OR REPLACE INTO ai_configs VALUES(?,?,?,?,?)', [userId, input.baseUrl, input.model, encrypted, timestamp()]); });
        return settings(userId);
      },
      listRooms: function (userId) {
        requireUser(userId);
        return rows('SELECT r.*,(SELECT COUNT(*) FROM room_members x WHERE x.room_id=r.id) AS member_count FROM rooms r JOIN room_members m ON m.room_id=r.id WHERE m.user_id=? ORDER BY r.updated_at DESC', [userId]).map(function (row) { var state = JSON.parse(row.state_json); return { id: row.id, name: row.name, rule: state.rule || DEFAULT_RULE, ownerId: row.owner_id, revision: row.revision, paused: Boolean(state.paused), memberCount: row.member_count }; });
      },
      createRoom: function (userId, name, input) {
        requireUser(userId);
        var setup = roomSetup(name, input);
        if (one('SELECT COUNT(*) AS total FROM rooms WHERE owner_id=?', [userId]).total >= 20) throw fail(400, 'ROOM_LIMIT', '每个账号最多创建 20 个房间。');
        var roomId = id(), inviteCode = crypto.randomBytes(6).toString('hex').toUpperCase();
        transaction(function () {
          db.run('INSERT INTO rooms VALUES(?,?,?,?,?,?,?)', [roomId, setup.name, userId, inviteCode, 1, JSON.stringify({ paused: false, rule: setup.rule, scene: setup.scene, characters: [], messages: [], rolls: [], logs: [] }), timestamp()]);
          db.run('INSERT INTO room_members VALUES(?,?,?,?)', [roomId, userId, 'owner', timestamp()]);
        }); return getRoom(roomId, userId);
      },
      joinRoom: function (userId, inviteCode) {
        requireUser(userId);
        var row = one('SELECT * FROM rooms WHERE invite_code=?', [inviteCode.toUpperCase()]);
        if (!row) throw fail(404, 'INVITE_NOT_FOUND', '邀请码无效。');
        if (one('SELECT user_id FROM room_members WHERE room_id=? AND user_id=?', [row.id, userId])) return getRoom(row.id, userId);
        if (one('SELECT COUNT(*) AS total FROM room_members WHERE room_id=?', [row.id]).total >= 20) throw fail(400, 'ROOM_FULL', '这个房间已达到 20 人上限。');
        if (one('SELECT COUNT(*) AS total FROM room_members WHERE user_id=?', [userId]).total >= 50) throw fail(400, 'MEMBERSHIP_LIMIT', '每个账号最多加入 50 个房间。');
        transaction(function () { db.run('INSERT INTO room_members VALUES(?,?,?,?)', [row.id, userId, 'player', timestamp()]); var value = rawRoom(row); value.revision += 1; saveRoom(value); });
        return getRoom(row.id, userId);
      },
      getRoom: getRoom,
      hasRequest: hasRequest,
      mutateRoom: function (roomId, userId, kind, requestId, mutate) {
        var row = membership(roomId, userId);
        if (hasRequest(roomId, userId, kind, requestId)) return { room: getRoom(roomId, userId), changed: false };
        transaction(function () {
          var value = rawRoom(row);
          mutate(value, user(userId)); value.revision += 1; saveRoom(value);
          db.run('INSERT INTO requests VALUES(?,?,?,?,?)', [roomId, userId, kind, requestId, timestamp()]);
        }); return { room: getRoom(roomId, userId), changed: true };
      },
      close: function () { if (closed) return; closed = true; try { db.close(); } finally { masterKey.fill(0); releaseLock(); process.removeListener('exit', exitHandler); } }
    };
    persist();
    process.once('exit', exitHandler);
    return store;
  } catch (error) { if (db) { try { db.close(); } catch (ignored) {} } if (masterKey) masterKey.fill(0); releaseLock(); throw error; }
}

module.exports = { initializeStore: initializeStore, openStore: initializeStore, fail: fail, hashSession: hash, DEFAULT_BASE: DEFAULT_BASE, DEFAULT_MODEL: DEFAULT_MODEL, DEFAULT_RULE: DEFAULT_RULE };
