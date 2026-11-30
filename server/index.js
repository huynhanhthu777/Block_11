const http = require("http");
const fs = require("fs");
const path = require("path");
const express = require("express");
const config = require("./config");
const { requireAuth } = require("./auth");
const routes = require("./routes");
const ws = require("./ws");
const { cleanupUnattached } = require("./images");

const app = express();
app.disable("x-powered-by");

// Header bảo mật cơ bản (CSP cho phép Google Identity, Quill CDN và Google Fonts)
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Content-Security-Policy",
    [
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "script-src 'self' https://accounts.google.com/gsi/client https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style https://cdn.jsdelivr.net https://fonts.googleapis.com",
      "font-src https://fonts.gstatic.com",
      "frame-src https://accounts.google.com/gsi/",
      "connect-src 'self' ws: wss: https://accounts.google.com/gsi/ https://cdn.jsdelivr.net",
    ].join("; "),
  );
  next();
});

app.put("/api/rooms/:id/settings", express.json({ limit: "400kb" })); // nét vẽ trên nền có thể lớn hơn
app.use(express.json({ limit: "16kb" }));
app.use("/api", routes);

// Ảnh upload: chỉ người đã đăng nhập mới xem được; tên file là key ngẫu nhiên
app.use(
  "/media",
  requireAuth,
  express.static(config.UPLOAD_DIR, {
    index: false,
    dotfiles: "deny",
    maxAge: "7d",
    setHeaders: (res) =>
      res.setHeader("Cache-Control", "private, max-age=604800"),
  }),
);

// Quill: phục vụ đúng phiên bản trong package.json (node_modules/quill); nếu chưa npm install thì chuyển sang CDN cùng phiên bản
const QUILL_DIST = path.join(__dirname, "..", "node_modules", "quill", "dist");
app.use("/vendor/quill", (req, res) => {
  const name = path.basename(req.path);
  const file = path.join(QUILL_DIST, name);
  if (name && fs.existsSync(file)) return res.sendFile(file);
  res.redirect(
    302,
    `https://cdn.jsdelivr.net/npm/quill@2.0.3/dist/${encodeURIComponent(name)}`,
  );
});

app.use(express.static(path.join(__dirname, "..", "public")));

// Lỗi trả về dạng JSON có cấu trúc
app.use((err, req, res, next) => {
  // eslint-disable-line no-unused-vars
  if (err.type === "entity.too.large") {
    return res.status(413).json({
      code: "FILE_TOO_LARGE",
      message: "Dữ liệu gửi lên quá lớn (ảnh tối đa 5 MB).",
    });
  }
  if (err.type === "entity.parse.failed") {
    return res
      .status(400)
      .json({ code: "BAD_JSON", message: "JSON không hợp lệ." });
  }
  const status = err.status || 500;
  if (status >= 500) console.error("[http]", err.message || err);
  res.status(status).json({
    code:
      err.code && typeof err.code === "string" && status < 500
        ? err.code
        : "SERVER_ERROR",
    message: status < 500 ? err.message : "Lỗi server, vui lòng thử lại.",
  });
});

const server = http.createServer(app);
ws.attach(server);

server.listen(config.PORT, () => {
  console.log(`CHITCHAT-US chạy tại http://localhost:${config.PORT}`);
});

// Dọn ảnh chưa dùng: lúc khởi động và mỗi giờ
cleanupUnattached().catch((e) => console.error("[cleanup]", e.message));
setInterval(
  () => cleanupUnattached().catch((e) => console.error("[cleanup]", e.message)),
  3600 * 1000,
).unref();
