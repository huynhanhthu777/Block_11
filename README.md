# 💗 CHITCHAT-US — Realtime Web Application (Block 11)

Ứng dụng chat realtime kiểu **CSR** (Client-Side Rendering): frontend thuần HTML/CSS/JS chạy ở trình duyệt, gọi HTTP API + WebSocket tới server Node.js.

**Tính năng**

- Đăng nhập bằng **Google** (server tự xác minh ID token).
- **Kết bạn bằng cách tìm Gmail** — server kiểm tra Gmail đã có trong database chưa (chưa có → báo "chưa đăng ký").
- Chat realtime 1-1 với bạn bè + 2 phòng chung tạo sẵn (`Chung`, `Web`).
- **Danh sách bạn bè hiện online / offline** (kèm "offline X phút trước").
- Rich text (đoạn văn, **đậm**, _nghiêng_, danh sách, link) bằng Quill; server validate + sanitize.
- Đính kèm tối đa 1 ảnh / tin; **ảnh lưu trong Supabase Storage (bucket private `uploads`)**.
- **Đổi ảnh nền phòng chat**: chọn mẫu có sẵn hoặc chọn ảnh từ máy (mỗi người một nền riêng cho từng phòng).
- **Vẽ gửi bạn** (kiểu Instagram): nút ✏️ ở thanh soạn tin → vẽ bằng bút/tẩy, chọn màu, cỡ nét, hoàn tác → gửi vào chat như một ảnh.
- Bấm **hình đại diện** của mình để xổ ra khung _Kết bạn bằng Gmail_ và _Lời mời_ (có chấm đỏ báo số lời mời mới); bấm lần nữa để ẩn.
- **Vẽ lên nền**: nút 🖍️ _Vẽ lên nền_ ở đầu khung chat → vẽ thẳng lên nền phòng chat (bút, tẩy, màu, cỡ, hoàn tác) → ✓ Lưu. Nét vẽ nằm dưới bong bóng chat, lưu lại và chỉ bạn nhìn thấy.
- Bấm vào tên của mình (có biểu tượng ✎) để **đổi tên hiển thị**. Tên trên mọi tin nhắn (cả lịch sử cũ) luôn lấy từ bảng `users`, và được cập nhật realtime cho bạn bè / người cùng phòng.
- **Dán ảnh (Ctrl+V)** thẳng vào ô soạn tin: ảnh chụp màn hình hoặc ảnh copy từ web/app khác sẽ tự được đính kèm, không cần chọn file từ máy.
- **📖 Hướng dẫn sử dụng**: bấm biểu tượng cuốn sách (cạnh nút đăng xuất, và ở đầu khung chat) để xem danh sách chức năng; bấm từng chức năng để đọc cách dùng bằng lời dễ hiểu, hoặc bấm "Chỉ mình xem" để màn hình khoanh vùng + zoom vào đúng nút cần bấm (code trong `public/help.js`).
- Dữ liệu lưu trong **Supabase** (PostgreSQL).
- Giao diện vàng – hồng kiểu tem dán (sticker), responsive cho điện thoại.

## 1. Yêu cầu

- Node.js **18+** (đã test cú pháp trên Node 22)
- Tài khoản Supabase (miễn phí) và Google Cloud (miễn phí)

## 2. Cài đặt

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
```

### 2.1 Supabase

1. Tạo project tại <https://supabase.com>.
2. Vào **SQL Editor → New query**, dán toàn bộ file `supabase/schema.sql` → **Run**.
   (Tạo bảng, ràng buộc, bật RLS, seed 2 phòng `Chung` và `Web`.)
3. **Project Settings → API**: copy `Project URL` → `SUPABASE_URL`, và key **service_role** → `SUPABASE_SERVICE_KEY`.
   ⚠️ service_role chỉ để trong `.env` ở server, **không** đưa lên GitHub/frontend.

### 2.2 Google đăng nhập

1. <https://console.cloud.google.com> → tạo project → **APIs & Services → OAuth consent screen** (External, điền tên app, email). Ở mục _Test users_ thêm các Gmail dùng để thử.
2. **Credentials → Create credentials → OAuth client ID → Web application**.
3. **Authorized JavaScript origins**: `http://localhost:3000` (không cần redirect URI).
4. Copy _Client ID_ → `GOOGLE_CLIENT_ID` trong `.env`.

### 2.3 `.env`

```
SESSION_SECRET=<chuỗi ngẫu nhiên dài>
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # lệnh tạo nhanh
```

### Nâng cấp từ phiên bản cũ

1. Giải nén đè lên thư mục cũ (giữ nguyên file `.env`).
2. Chạy lại `npm install` (có thêm gói `quill` 2.0.3).
3. Vào Supabase → **SQL Editor** → dán lại toàn bộ `supabase/schema.sql` → **Run** (an toàn khi chạy lại; thêm cột `doodle` và hàm `send_message`).
4. Tắt server (Ctrl+C), chạy lại `npm start`, tải lại trang bằng Ctrl+Shift+R.

## 3. Chạy

```bash
npm start
```

Mở <http://localhost:3000>. Để thử kết bạn / online: mở **2 trình duyệt khác nhau** (hoặc 1 cửa sổ thường + 1 cửa sổ ẩn danh) và đăng nhập bằng **2 Gmail khác nhau**.

## 4. Thử nhanh các chức năng

| Muốn thử       | Cách làm                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Kết bạn        | Ô "Kết bạn bằng Gmail" → nhập Gmail của tài khoản kia (tài khoản đó phải đã đăng nhập app ít nhất 1 lần) → bên kia bấm **Chấp nhận** |
| Online/offline | Đóng tab của bạn kia → chấm xanh chuyển xám ngay                                                                                     |
| Đổi nền        | Mở phòng chat → **🎨 Đổi nền** → chọn mẫu hoặc **Chọn ảnh từ máy**                                                                   |
| Gửi ảnh        | Biểu tượng 🖼️ trong thanh công cụ soạn tin                                                                                           |
| Vẽ rồi gửi     | Biểu tượng ✏️ trong thanh công cụ soạn tin                                                                                           |
| Vẽ lên nền     | Nút 🖍️ _Vẽ lên nền_ trên đầu khung chat                                                                                              |
| Reconnect      | DevTools → Network → Offline vài giây rồi bật lại                                                                                    |

## 5. Cấu trúc thư mục

```
server/        index.js (HTTP, bảo mật), ws.js (WebSocket, room, presence), routes.js (REST API),
               auth.js (Google + cookie phiên), sanitize.js, images.js, social.js, config.js, db.js
public/        index.html, styles.css, app.js (SPA phía client)
supabase/      schema.sql
uploads/       (chỉ còn dùng cho `scripts/migrate-uploads.js` khi chuyển ảnh cũ lên Supabase Storage; không commit)
docs/          ARCHITECTURE.md (kiến trúc, đặc tả HTTP/WS, quyết định, giới hạn, checklist test)
```

Chi tiết xem [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## 6. Lỗi thường gặp

- **`Thiếu hoặc chưa điền biến ...`** → chưa điền `.env`.
- **Nút Google không hiện / `origin_mismatch`** → origin trong Google Console phải đúng `http://localhost:3000` (đúng cổng).
- **Đăng nhập báo `access_denied`** → app đang ở chế độ Testing, hãy thêm Gmail vào _Test users_.
- **Tìm Gmail báo "chưa có trong hệ thống"** → người đó chưa đăng nhập app lần nào (tài khoản chỉ được tạo khi đăng nhập lần đầu).
- **Không lưu được tin** → kiểm tra đã chạy `schema.sql` và dùng đúng key `service_role`.
