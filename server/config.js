require("dotenv").config();
const path = require("path");

function need(key) {
  const v = process.env[key];
  if (!v || /xxxxxxxx|doi-chuoi-nay|eyJ\.\.\./.test(v)) {
    console.error(
      `\n[Cấu hình] Thiếu hoặc chưa điền biến ${key} trong file .env (xem README.md)\n`,
    );
    process.exit(1);
  }
  return v;
}

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  SUPABASE_URL: need("SUPABASE_URL"),
  SUPABASE_SERVICE_KEY: need("SUPABASE_SERVICE_KEY"),
  GOOGLE_CLIENT_ID: need("GOOGLE_CLIENT_ID"),
  SESSION_SECRET: need("SESSION_SECRET"),
  UPLOAD_DIR: path.resolve(process.env.UPLOAD_DIR || "./uploads"),
  IS_PROD: process.env.NODE_ENV === "production",

  // Giới hạn do nhóm chọn (ghi trong docs/ARCHITECTURE.md)
  MAX_CONTENT_BYTES: 10 * 1024, // 10 KB HTML sau sanitize
  MAX_IMAGE_BYTES: 5 * 1024 * 1024, // 5 MB
  SESSION_DAYS: 7,
  UNATTACHED_TTL_HOURS: 24,
  UPLOAD_RATE_MAX: 20, // tối đa 20 lần upload / 10 phút / người dùng
  UPLOAD_RATE_WINDOW_MS: 10 * 60 * 1000,
  MAX_UNATTACHED_PER_USER: 20, // tối đa 20 ảnh đã upload nhưng chưa gắn vào đâu
  PAGE_SIZE: 50,
};
