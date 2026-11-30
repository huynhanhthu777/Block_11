// Truy vấn dùng chung: bạn bè & quyền truy cập phòng
const db = require('./db');

async function canAccessRoom(uid, roomId) {
  const { data: room } = await db.from('rooms').select('id,kind,name').eq('id', roomId).maybeSingle();
  if (!room) return null;
  if (room.kind === 'public') return room;
  const { data: f } = await db
    .from('friendships')
    .select('id')
    .eq('room_id', roomId)
    .eq('status', 'accepted')
    .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`)
    .maybeSingle();
  return f ? room : null;
}

async function friendIdsOf(uid) {
  const { data } = await db
    .from('friendships')
    .select('requester_id,addressee_id')
    .eq('status', 'accepted')
    .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`);
  return (data || []).map((f) => (f.requester_id === uid ? f.addressee_id : f.requester_id));
}

// Tên hiển thị luôn lấy từ bảng users (tên hiện tại), display_name lưu trong messages chỉ là dự phòng
const MESSAGE_SELECT = '*, users(name,avatar_url), images(storage_key)';

function toMessage(row) {
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    userId: row.user_id,
    displayName: (row.users && row.users.name) || row.display_name,
    avatarUrl: row.users ? row.users.avatar_url : null,
    content: row.content,
    format: row.format,
    version: row.version,
    clientMessageId: row.client_message_id,
    createdAt: row.created_at,
    image: row.images ? { id: row.image_id, url: `/media/${row.images.storage_key}` } : null,
  };
}

module.exports = { canAccessRoom, friendIdsOf, MESSAGE_SELECT, toMessage };
