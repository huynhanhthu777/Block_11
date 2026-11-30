const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const db = require('./db');
const { uidFromRequest, getUser } = require('./auth');
const { cleanContent } = require('./sanitize');
const { canAccessRoom, friendIdsOf, MESSAGE_SELECT, toMessage } = require('./social');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CMID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// ---- trạng thái trong bộ nhớ (mất khi restart, client sẽ tự join lại) ----
const rooms = new Map();   // roomId -> Set<ws>          (room membership)
const online = new Map();  // userId -> Set<ws>          (presence)

const log = (ws, msg) => console.log(`[ws ${ws.connectionId}] ${msg}`);

function sendJson(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function sendToUser(uid, obj) {
  const set = online.get(uid);
  if (set) for (const ws of set) sendJson(ws, obj);
}

function isOnline(uid) {
  return online.has(uid) && online.get(uid).size > 0;
}

function setUserName(uid, name) {
  const set = online.get(uid);
  if (set) for (const w of set) w.user.name = name; // các connection đang mở dùng tên mới cho tin tiếp theo
}

// Đổi tên: báo cho chính user (mọi tab), bạn bè và những người đang ở cùng phòng để cập nhật tên trên tin cũ ngay
async function announceRename(uid, name) {
  const payload = { type: 'user:renamed', userId: uid, name };
  const sent = new Set();
  const push = (ws) => { if (!sent.has(ws)) { sent.add(ws); sendJson(ws, payload); } };
  const own = online.get(uid);
  if (own) {
    for (const ws of own) {
      push(ws);
      for (const rid of ws.joined) { const set = rooms.get(rid); if (set) for (const w of set) push(w); }
    }
  }
  try {
    for (const fid of await friendIdsOf(uid)) { const set = online.get(fid); if (set) for (const w of set) push(w); }
  } catch (e) { console.error('announceRename error', e.message); }
}

// Hủy kết bạn: đá mọi connection khỏi phòng DM ngay (không đợi họ reconnect)
function evictRoom(roomId) {
  const set = rooms.get(roomId);
  if (!set) return;
  for (const w of [...set]) { leaveRoom(w, roomId); sendJson(w, { type: 'kicked', roomId }); }
}

function broadcastRoom(roomId, obj) {
  const set = rooms.get(roomId);
  if (!set) return;
  const payload = JSON.stringify(obj);
  for (const ws of set) if (ws.readyState === 1) ws.send(payload); // chỉ connection đã join phòng này
}

function leaveRoom(ws, roomId) {
  const set = rooms.get(roomId);
  if (set) {
    set.delete(ws);
    if (!set.size) rooms.delete(roomId);
  }
  ws.joined.delete(roomId);
}

async function notifyPresence(uid, isOn) {
  try {
    const friends = await friendIdsOf(uid);
    for (const fid of friends) sendToUser(fid, { type: 'presence', userId: uid, online: isOn });
    if (!isOn) await db.from('users').update({ last_seen: new Date().toISOString() }).eq('id', uid);
  } catch (e) {
    console.error('presence error', e.message);
  }
}

// ---- xử lý sự kiện từ client ------------------------------------------------
async function handleJoin(ws, msg) {
  const roomId = Number(msg.roomId);
  if (!Number.isInteger(roomId)) return sendJson(ws, { type: 'error', code: 'BAD_ROOM', message: 'roomId không hợp lệ.' });
  const room = await canAccessRoom(ws.user.id, roomId);
  if (!room) return sendJson(ws, { type: 'error', code: 'FORBIDDEN', message: 'Bạn không có quyền vào phòng này.' });

  // Mỗi connection chỉ ở 1 phòng tại 1 thời điểm: rời phòng cũ trước khi vào phòng mới
  for (const old of [...ws.joined]) if (old !== roomId) { leaveRoom(ws, old); log(ws, `leave room ${old}`); }
  if (!rooms.has(roomId)) rooms.set(roomId, new Set());
  rooms.get(roomId).add(ws);
  ws.joined.add(roomId);
  log(ws, `join room ${roomId} (user ${ws.user.id})`);
  sendJson(ws, { type: 'joined', roomId });
}

function handleLeave(ws, msg) {
  const roomId = Number(msg.roomId);
  leaveRoom(ws, roomId);
  log(ws, `leave room ${roomId}`);
  sendJson(ws, { type: 'left', roomId });
}

async function fetchByClientId(uid, clientMessageId) {
  const { data } = await db
    .from('messages').select(MESSAGE_SELECT)
    .eq('user_id', uid).eq('client_message_id', clientMessageId).maybeSingle();
  return data ? toMessage(data) : null;
}

function ackDuplicate(ws, cmid, existing) {
  // Retry cùng clientMessageId: trả lại bản ghi cũ (không insert). Phát lại cho phòng để tab khác chắc chắn nhận được
  // (client hợp nhất theo ID nên nhận trùng cũng không hiển thị trùng).
  sendJson(ws, { type: 'ack', clientMessageId: cmid, message: existing, duplicate: true });
  if (ws.joined.has(existing.roomId)) broadcastRoom(existing.roomId, { type: 'message:new', message: existing });
}

// Gắn ảnh + insert message trong CÙNG 1 transaction (hàm Postgres send_message trong supabase/schema.sql)
async function insertMessage({ roomId, user, content, cmid, imageId }) {
  const { data: id, error } = await db.rpc('send_message', {
    p_room: roomId, p_user: user.id, p_name: user.name, p_content: content, p_cmid: cmid, p_image: imageId,
  });
  if (!error) {
    const { data, error: e2 } = await db.from('messages').select(MESSAGE_SELECT).eq('id', id).single();
    if (e2) throw e2;
    return data;
  }
  if (error.message && error.message.includes('IMAGE_UNAVAILABLE')) {
    throw Object.assign(new Error('IMAGE_UNAVAILABLE'), { code: 'IMAGE_UNAVAILABLE' });
  }
  if (error.code === 'PGRST202' || error.code === '42883') {
    console.warn('[send] chưa có hàm send_message trong DB -> dùng cách dự phòng. Hãy chạy lại supabase/schema.sql');
    return legacyInsert({ roomId, user, content, cmid, imageId });
  }
  throw error;
}

// Dự phòng khi chưa chạy lại schema.sql: giữ chỗ ảnh có điều kiện rồi insert, nhả ảnh nếu insert lỗi
async function legacyInsert({ roomId, user, content, cmid, imageId }) {
  let claimed = false;
  if (imageId) {
    const { data, error } = await db.from('images').update({ status: 'attached' })
      .eq('id', imageId).eq('owner_id', user.id).eq('kind', 'message').eq('status', 'unattached').select('id');
    if (error) throw error;
    if (!data || !data.length) throw Object.assign(new Error('IMAGE_UNAVAILABLE'), { code: 'IMAGE_UNAVAILABLE' });
    claimed = true;
  }
  const { data: row, error } = await db.from('messages').insert({
    room_id: roomId, user_id: user.id, display_name: user.name, content, format: 'html', version: 1,
    client_message_id: cmid, image_id: imageId,
  }).select(MESSAGE_SELECT).single();
  if (error) {
    if (claimed) await db.from('images').update({ status: 'unattached' }).eq('id', imageId);
    throw error;
  }
  return row;
}

async function handleSend(ws, msg) {
  const cmid = msg.clientMessageId;
  const fail = (code, message) => sendJson(ws, { type: 'error', clientMessageId: cmid, code, message });

  // 1) kiểm tra cấu trúc
  const roomId = Number(msg.roomId);
  if (!Number.isInteger(roomId)) return fail('BAD_ROOM', 'roomId không hợp lệ.');
  if (typeof cmid !== 'string' || !CMID_RE.test(cmid)) return fail('BAD_CLIENT_ID', 'clientMessageId không hợp lệ.');
  const imageId = msg.imageId == null ? null : msg.imageId;
  if (imageId !== null && (typeof imageId !== 'string' || !UUID_RE.test(imageId))) return fail('BAD_IMAGE', 'imageId không hợp lệ.');

  // 2) server tự kiểm tra membership (không tin client)
  if (!rooms.get(roomId) || !rooms.get(roomId).has(ws)) return fail('NOT_IN_ROOM', 'Bạn chưa tham gia phòng này.');

  // 3) rate limit đơn giản: 20 tin / 10 giây / connection
  const now = Date.now();
  ws.sendTimes = (ws.sendTimes || []).filter((t) => now - t < 10000);
  if (ws.sendTimes.length >= 20) return fail('RATE_LIMITED', 'Bạn gửi quá nhanh, thử lại sau vài giây.');
  ws.sendTimes.push(now);

  try {
    // 4) retry cùng clientMessageId => trả lại bản ghi cũ, không tạo mới
    const existing = await fetchByClientId(ws.user.id, cmid);
    if (existing) return ackDuplicate(ws, cmid, existing);

    // 5) validate + sanitize ở server
    const clean = cleanContent(msg.html, { hasImage: !!imageId });
    if (!clean.ok) return fail(clean.code, clean.message);

    // 6) LƯU DB TRƯỚC (nếu có ảnh thì gắn ảnh trong cùng transaction)
    let row;
    try {
      row = await insertMessage({ roomId, user: ws.user, content: clean.html, cmid, imageId });
    } catch (e) {
      if (e.code === 'IMAGE_UNAVAILABLE') return fail('IMAGE_UNAVAILABLE', 'Ảnh không tồn tại hoặc đã được dùng.');
      if (e.code === '23505') { // 2 frame trùng đến cùng lúc
        const dup = await fetchByClientId(ws.user.id, cmid);
        if (dup) return ackDuplicate(ws, cmid, dup);
      }
      throw e; // => không broadcast
    }

    // 7) ack cho người gửi, rồi MỚI broadcast cho đúng phòng
    const message = toMessage(row);
    sendJson(ws, { type: 'ack', clientMessageId: cmid, message });
    broadcastRoom(roomId, { type: 'message:new', message });
  } catch (e) {
    console.error('[send] lỗi lưu message:', e.message || e);
    fail('DB_ERROR', 'Không lưu được tin nhắn. Nội dung của bạn vẫn còn, hãy thử gửi lại.');
  }
}

// ---- khởi tạo WebSocket server ---------------------------------------------
function attach(server) {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 64 * 1024,
    verifyClient: (info, done) => {
      // Chặn Cross-Site WebSocket Hijacking: Origin phải trùng host
      const origin = info.origin;
      if (origin) {
        try {
          if (new URL(origin).host !== info.req.headers.host) return done(false, 403, 'Bad origin');
        } catch { return done(false, 403, 'Bad origin'); }
      }
      const uid = uidFromRequest(info.req);
      if (!uid) return done(false, 401, 'Unauthenticated');
      info.req.uid = uid;
      done(true);
    },
  });

  wss.on('connection', async (ws, req) => {
    ws.connectionId = crypto.randomBytes(4).toString('hex');
    ws.joined = new Set();
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    // Gom message đến trong lúc đang load user để không bị rơi
    const queue = [];
    let ready = false;
    ws.on('message', (raw) => (ready ? dispatch(ws, raw) : queue.push(raw)));

    const user = await getUser(req.uid).catch(() => null);
    if (!user) return ws.close(4401, 'Unauthenticated');
    ws.user = user;

    if (!online.has(user.id)) online.set(user.id, new Set());
    const wasOffline = online.get(user.id).size === 0;
    online.get(user.id).add(ws);
    log(ws, `connect (user ${user.id}, ${user.email})`);
    sendJson(ws, { type: 'hello', connectionId: ws.connectionId });
    if (wasOffline) notifyPresence(user.id, true);

    ready = true;
    queue.splice(0).forEach((r) => dispatch(ws, r));

    ws.on('close', () => {
      for (const r of [...ws.joined]) leaveRoom(ws, r);
      const set = online.get(user.id);
      if (set) {
        set.delete(ws);
        if (!set.size) { online.delete(user.id); notifyPresence(user.id, false); }
      }
      log(ws, 'disconnect');
    });
    ws.on('error', (e) => log(ws, `error ${e.message}`));
  });

  async function dispatch(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return sendJson(ws, { type: 'error', code: 'BAD_JSON', message: 'Frame không phải JSON.' }); }
    if (!msg || typeof msg !== 'object') return sendJson(ws, { type: 'error', code: 'BAD_JSON', message: 'Frame không hợp lệ.' });
    try {
      if (msg.type === 'join') await handleJoin(ws, msg);
      else if (msg.type === 'leave') handleLeave(ws, msg);
      else if (msg.type === 'send') await handleSend(ws, msg);
      else sendJson(ws, { type: 'error', code: 'UNKNOWN_TYPE', message: 'Loại sự kiện không hỗ trợ.' });
    } catch (e) {
      console.error('dispatch error', e);
      sendJson(ws, { type: 'error', code: 'SERVER_ERROR', message: 'Lỗi server.' });
    }
  }

  // Phát hiện connection chết (mất mạng đột ngột) bằng ping/pong
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { log(ws, 'ping timeout -> terminate'); ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  wss.on('close', () => clearInterval(timer));
  return wss;
}

module.exports = { attach, isOnline, sendToUser, setUserName, evictRoom, announceRename };
