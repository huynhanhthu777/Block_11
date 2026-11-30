const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const { UPLOAD_DIR, MAX_IMAGE_BYTES, UNATTACHED_TTL_HOURS } = require('./config');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Nhận diện ảnh bằng "magic bytes" của nội dung thật, KHÔNG tin tên file / MIME client gửi.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { mime: 'image/png', ext: '.png' };
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP')
    return { mime: 'image/webp', ext: '.webp' };
  const head = buf.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return { mime: 'image/gif', ext: '.gif' };
  return null;
}

/** Lưu bytes vào thư mục local + metadata vào DB. Trả về {id,url}. */
async function saveImage({ buffer, ownerId, kind }) {
  if (!buffer || buffer.length === 0) {
    const e = new Error('Không có dữ liệu ảnh.'); e.status = 400; e.code = 'NO_FILE'; throw e;
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    const e = new Error('Ảnh vượt quá 5 MB.'); e.status = 413; e.code = 'FILE_TOO_LARGE'; throw e;
  }
  const info = sniffImage(buffer);
  if (!info) {
    const e = new Error('File không phải ảnh hợp lệ (chỉ nhận JPEG, PNG, WebP, GIF).');
    e.status = 415; e.code = 'NOT_AN_IMAGE'; throw e;
  }
  const storageKey = crypto.randomBytes(16).toString('hex') + info.ext; // key ngẫu nhiên do server sinh
  const filePath = path.join(UPLOAD_DIR, storageKey);
  await fsp.writeFile(filePath, buffer, { flag: 'wx' });

  const { data, error } = await db
    .from('images')
    .insert({
      storage_key: storageKey, mime: info.mime, size_bytes: buffer.length,
      kind, owner_id: ownerId, status: 'unattached',
    })
    .select('id')
    .single();
  if (error) {
    await fsp.unlink(filePath).catch(() => {});
    throw error;
  }
  return { id: data.id, url: `/media/${storageKey}` };
}

/** Job dọn ảnh "unattached" quá hạn: xóa file + bản ghi. */
async function cleanupUnattached() {
  const cutoff = new Date(Date.now() - UNATTACHED_TTL_HOURS * 3600 * 1000).toISOString();
  const { data, error } = await db
    .from('images')
    .select('id,storage_key')
    .eq('status', 'unattached')
    .lt('created_at', cutoff)
    .limit(200);
  if (error || !data || !data.length) return 0;
  for (const img of data) {
    // Ảnh nền đang được dùng thì đã 'attached', nên ở đây an toàn để xóa.
    await fsp.unlink(path.join(UPLOAD_DIR, img.storage_key)).catch(() => {});
  }
  await db.from('images').delete().in('id', data.map((i) => i.id));
  console.log(`[cleanup] đã dọn ${data.length} ảnh chưa dùng`);
  return data.length;
}

module.exports = { sniffImage, saveImage, cleanupUnattached };
