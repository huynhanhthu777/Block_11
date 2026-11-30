const crypto = require("crypto");
const db = require("./db");
const { MAX_IMAGE_BYTES, UNATTACHED_TTL_HOURS } = require("./config");

// Bytes ảnh nằm trong Supabase Storage (bucket private) để dùng chung giữa local/Render và không mất khi redeploy.
const BUCKET = process.env.STORAGE_BUCKET || "uploads";

async function ensureBucket() {
  const { error } = await db.storage.createBucket(BUCKET, { public: false });
  if (error && !/already exists|duplicate/i.test(error.message || "")) {
    console.error("[storage] không tạo được bucket:", error.message);
  }
}

async function downloadImage(storageKey) {
  const { data, error } = await db.storage.from(BUCKET).download(storageKey);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

// ---------------------------------------------------------------------------
// Kiểm tra ảnh bằng NỘI DUNG THẬT (không tin tên file / MIME client gửi).
// Không chỉ nhìn magic bytes: đi qua cấu trúc file (chunk / segment / block), kiểm tra CRC (PNG),
// kích thước hợp lý và KHÔNG cho phép dữ liệu thừa phía sau phần kết thúc ảnh.
// Đây là kiểm tra cấu trúc, không giải mã từng điểm ảnh (không dùng thư viện native như sharp).
// ---------------------------------------------------------------------------
const MAX_DIM = 16384; // cạnh tối đa (px)

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const dimsOk = (w, h) => w > 0 && h > 0 && w <= MAX_DIM && h <= MAX_DIM;

function checkPng(buf) {
  let pos = 8,
    first = true,
    sawIdat = false,
    w = 0,
    h = 0;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const end = pos + 12 + len;
    if (end > buf.length) return null;
    if (
      crc32(buf.subarray(pos + 4, pos + 8 + len)) !==
      buf.readUInt32BE(pos + 8 + len)
    )
      return null;
    if (first) {
      if (type !== "IHDR" || len !== 13) return null;
      w = buf.readUInt32BE(pos + 8);
      h = buf.readUInt32BE(pos + 12);
      if (!dimsOk(w, h)) return null;
      first = false;
    } else if (type === "IDAT") sawIdat = true;
    else if (type === "IEND")
      return len === 0 && sawIdat && end === buf.length
        ? { width: w, height: h }
        : null; // không có byte thừa sau IEND
    pos = end;
  }
  return null;
}

function checkJpeg(buf) {
  if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) return null; // phải kết thúc bằng EOI
  let pos = 2,
    w = 0,
    h = 0;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff) return null;
    while (buf[pos] === 0xff && pos < buf.length) pos++; // bỏ byte đệm 0xFF
    const m = buf[pos++];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue; // marker không có độ dài
    if (m === 0xd9) return null; // EOI quá sớm (chưa có dữ liệu ảnh)
    if (pos + 2 > buf.length) return null;
    const len = buf.readUInt16BE(pos);
    if (len < 2 || pos + len > buf.length) return null;
    const isSof =
      m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (isSof) {
      if (len < 8) return null;
      h = buf.readUInt16BE(pos + 3);
      w = buf.readUInt16BE(pos + 5);
    }
    if (m === 0xda) return dimsOk(w, h) ? { width: w, height: h } : null; // vào dữ liệu ảnh; EOI đã kiểm ở trên
    pos += len;
  }
  return null;
}

function skipSubBlocks(buf, pos) {
  // GIF: chuỗi sub-block kết thúc bằng block độ dài 0
  while (pos < buf.length) {
    const n = buf[pos++];
    if (n === 0) return pos;
    pos += n;
  }
  return -1;
}
function checkGif(buf) {
  if (buf.length < 14) return null;
  const w = buf.readUInt16LE(6),
    h = buf.readUInt16LE(8);
  if (!dimsOk(w, h)) return null;
  let pos = 13;
  if (buf[10] & 0x80) pos += 3 * (1 << ((buf[10] & 7) + 1)); // global color table
  let frames = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    if (b === 0x3b)
      return frames > 0 && pos === buf.length ? { width: w, height: h } : null; // trailer phải là byte cuối
    if (b === 0x21) {
      pos = skipSubBlocks(buf, pos + 1);
      if (pos < 0) return null;
    } else if (b === 0x2c) {
      if (pos + 9 > buf.length) return null;
      const flags = buf[pos + 8];
      pos += 9;
      if (flags & 0x80) pos += 3 * (1 << ((flags & 7) + 1));
      pos += 1; // LZW minimum code size
      pos = skipSubBlocks(buf, pos);
      if (pos < 0) return null;
      frames++;
    } else return null;
  }
  return null;
}

function checkWebp(buf) {
  if (buf.readUInt32LE(4) + 8 !== buf.length) return null; // kích thước RIFF phải khớp đúng file
  let pos = 12,
    first = true;
  while (pos + 8 <= buf.length) {
    const type = buf.toString("latin1", pos, pos + 4);
    const len = buf.readUInt32LE(pos + 4);
    if (first && !["VP8 ", "VP8L", "VP8X"].includes(type)) return null;
    first = false;
    pos += 8 + len + (len & 1);
    if (pos > buf.length) return null;
  }
  return pos === buf.length ? { width: 0, height: 0 } : null; // không biết kích thước nếu không giải mã, chỉ cần cấu trúc khớp
}

/** @returns {{mime,ext}|null} null nếu không phải ảnh hợp lệ (JPEG/PNG/WebP/GIF) */
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 14) return null;
  let kind = null,
    res = null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    kind = ["image/jpeg", ".jpg"];
    res = checkJpeg(buf);
  } else if (
    buf
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    kind = ["image/png", ".png"];
    res = checkPng(buf);
  } else if (
    buf.toString("latin1", 0, 4) === "RIFF" &&
    buf.toString("latin1", 8, 12) === "WEBP"
  ) {
    kind = ["image/webp", ".webp"];
    res = checkWebp(buf);
  } else {
    const head = buf.toString("latin1", 0, 6);
    if (head === "GIF87a" || head === "GIF89a") {
      kind = ["image/gif", ".gif"];
      res = checkGif(buf);
    }
  }
  if (!kind || !res) return null;
  return { mime: kind[0], ext: kind[1], width: res.width, height: res.height };
}

/** Lưu bytes vào thư mục local + metadata vào DB. Trả về {id,url}. */
async function saveImage({ buffer, ownerId, kind }) {
  if (!buffer || buffer.length === 0) {
    const e = new Error("Không có dữ liệu ảnh.");
    e.status = 400;
    e.code = "NO_FILE";
    throw e;
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    const e = new Error("Ảnh vượt quá 5 MB.");
    e.status = 413;
    e.code = "FILE_TOO_LARGE";
    throw e;
  }
  const info = sniffImage(buffer);
  if (!info) {
    const e = new Error(
      "File không phải ảnh hợp lệ (chỉ nhận JPEG, PNG, WebP, GIF).",
    );
    e.status = 415;
    e.code = "NOT_AN_IMAGE";
    throw e;
  }
  const storageKey = crypto.randomBytes(16).toString("hex") + info.ext; // key ngẫu nhiên do server sinh
  const up = await db.storage
    .from(BUCKET)
    .upload(storageKey, buffer, { contentType: info.mime, upsert: false });
  if (up.error) throw up.error;

  const { data, error } = await db
    .from("images")
    .insert({
      storage_key: storageKey,
      mime: info.mime,
      size_bytes: buffer.length,
      kind,
      owner_id: ownerId,
      status: "unattached",
    })
    .select("id")
    .single();
  if (error) {
    await db.storage
      .from(BUCKET)
      .remove([storageKey])
      .catch(() => {});
    throw error;
  }
  return { id: data.id, url: `/media/${storageKey}` };
}

/** Job dọn ảnh "unattached" quá hạn: xóa file + bản ghi. */
async function cleanupUnattached() {
  const cutoff = new Date(
    Date.now() - UNATTACHED_TTL_HOURS * 3600 * 1000,
  ).toISOString();
  const { data, error } = await db
    .from("images")
    .select("id,storage_key")
    .eq("status", "unattached")
    .lt("created_at", cutoff)
    .limit(200);
  if (error || !data || !data.length) return 0;
  // Ảnh nền đang được dùng thì đã 'attached', nên ở đây an toàn để xóa.
  await db.storage
    .from(BUCKET)
    .remove(data.map((i) => i.storage_key))
    .catch(() => {});
  await db
    .from("images")
    .delete()
    .in(
      "id",
      data.map((i) => i.id),
    );
  console.log(`[cleanup] đã dọn ${data.length} ảnh chưa dùng`);
  return data.length;
}

module.exports = {
  sniffImage,
  saveImage,
  cleanupUnattached,
  ensureBucket,
  downloadImage,
};
