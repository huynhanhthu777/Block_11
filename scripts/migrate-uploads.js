// Chạy MỘT LẦN trên máy có thư mục uploads/ cũ: đẩy các file ảnh cũ lên Supabase Storage.
// Dùng: node scripts/migrate-uploads.js
const fs = require("fs");
const path = require("path");
const db = require("../server/db");
const { ensureBucket } = require("../server/images");
const BUCKET = process.env.STORAGE_BUCKET || "uploads";
const MIME = { ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };

(async () => {
  await ensureBucket();
  const dir = path.resolve(process.env.UPLOAD_DIR || "./uploads");
  for (const f of fs.readdirSync(dir)) {
    const type = MIME[path.extname(f)];
    if (!type) continue;
    const { error } = await db.storage.from(BUCKET).upload(f, fs.readFileSync(path.join(dir, f)), { contentType: type, upsert: true });
    console.log(error ? `LỖI ${f}: ${error.message}` : `ok ${f}`);
  }
})();
