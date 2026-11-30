# CHITCHAT-US — Tài liệu kiến trúc (Block 11)

## 0. Phạm vi

Phần **bắt buộc** của đề: phòng chat, tin nhắn realtime, rich text, 1 ảnh/tin, lưu bền vững, reconnect, chống trùng.
Phần **mở rộng** (ngoài phạm vi đề, đã tách riêng, không ảnh hưởng yêu cầu cốt lõi): đăng nhập Google, kết bạn qua Gmail,
trạng thái online/offline, phòng DM giữa bạn bè, đổi nền phòng chat, **vẽ trực tiếp lên nền**, đổi tên hiển thị.

## 1. Kiến trúc tổng thể

```
Browser (HTML/CSS/JS + Quill)
   │  HTTP  : /api/rooms, /api/rooms/:id/messages, /api/uploads, /api/friends...
   │  WS    : /ws  (join / leave / send / ack / message:new / presence)
   ▼
Node.js (Express + ws)  ── validate + sanitize ──►  Supabase (PostgreSQL)  : users, rooms, friendships, messages, images, room_settings
   │
   └── ghi bytes ảnh ──► Supabase Storage  bucket `uploads` (private) / <storageKey>
```

| Thành phần   | Trách nhiệm                                                               |
| ------------ | ------------------------------------------------------------------------- |
| Frontend     | Chọn phòng, soạn tin (Quill), hiển thị lịch sử, trạng thái gửi, reconnect |
| HTTP API     | Danh sách phòng, lịch sử (phân trang), upload ảnh, bạn bè, cài đặt nền    |
| WebSocket    | Chỉ chuyển tiếp sự kiện realtime theo room + presence                     |
| Database     | Dữ liệu bền vững                                                          |
| File storage | Bytes ảnh (Supabase Storage, bucket private `uploads`)                    |
| Server       | Xác thực, kiểm tra membership, validate/sanitize, lưu rồi mới broadcast   |

### Luồng gửi tin

1. Client gửi `{type:'send', roomId, clientMessageId, html, imageId}` qua WS.
2. Server kiểm tra connection **đã join** room (bộ nhớ server) → nếu không: `NOT_IN_ROOM`.
3. Nếu `clientMessageId` đã tồn tại → trả lại bản ghi cũ trong `ack`, **không insert**.
4. Validate + sanitize HTML (allowlist) → rỗng / quá lớn thì từ chối.
   5–6. **Lưu DB bằng hàm Postgres `send_message`** (1 transaction): nếu có ảnh thì chuyển `unattached → attached` có điều kiện
   (đúng chủ, đúng loại, chưa dùng) rồi insert message. Lỗi bất kỳ ⇒ rollback toàn bộ (ảnh vẫn `unattached`), trả `DB_ERROR`, **không broadcast**.
5. Gửi `ack` (kèm ID do server cấp) cho người gửi, rồi `message:new` tới **chỉ** các connection trong room.

### Luồng tải lịch sử / reconnect

Join room (WS) → nhận `joined` → mới gọi HTTP `GET /api/rooms/:id/messages` (không lọt tin mới).
Client hợp nhất HTTP + WS theo `id` (Map) nên không trùng. Reconnect: connection mới → join lại → `afterId=<lastId>` phân trang
đến hết → tự gửi lại các tin `đang gửi/lỗi` bằng **cùng clientMessageId**. Listener dùng `ws.onX` gán đè nên không bị chồng.

## 2. Đặc tả HTTP (JSON, cookie phiên `pinky_sid` HttpOnly + SameSite=Lax)

| Method & path                                | Mô tả                                                                                                                                                          |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/config`                            | `{googleClientId}`                                                                                                                                             |
| `POST /api/auth/google` `{credential}`       | Server xác minh Google ID token, upsert user, set cookie                                                                                                       |
| `POST /api/auth/logout`                      | Xóa cookie                                                                                                                                                     |
| `GET /api/me`                                | Người dùng hiện tại                                                                                                                                            |
| `GET /api/rooms`                             | Phòng chung (seed `Chung`, `Web`)                                                                                                                              |
| `GET /api/rooms/:id/messages?limit&beforeId` | Lịch sử (cũ → mới), `hasMore`                                                                                                                                  |
| `GET /api/rooms/:id/messages?afterId&limit`  | Phần bỏ lỡ sau reconnect, tăng dần                                                                                                                             |
| `POST /api/uploads?kind=message\|background` | Body = bytes ảnh. Trả `{imageId,url}`. Lỗi: `NOT_AN_IMAGE` (415), `FILE_TOO_LARGE` (413), `UPLOAD_LIMIT` (429: quá 20 lần/10 phút hoặc đã có 20 ảnh chưa dùng) |
| `GET/PUT /api/rooms/:id/settings`            | Nền phòng: `{preset}` / `{imageId}` / `{reset:true}`; nét vẽ trên nền: `{doodle:[...]}` (GET trả `{background, doodle}`)                                       |
| `PUT /api/me` `{name}`                       | Đổi tên hiển thị (1–40 ký tự) — áp dụng cho tin nhắn từ lúc đổi trở đi                                                                                         |
| `GET /api/friends`                           | `{friends(online), incoming, outgoing}`                                                                                                                        |
| `POST /api/friends/request {email}`          | Tìm Gmail trong DB → gửi lời mời (`USER_NOT_FOUND` nếu chưa có)                                                                                                |
| `POST /api/friends/:id/accept`               | Chấp nhận, tạo phòng DM riêng cho cặp bạn                                                                                                                      |
| `DELETE /api/friends/:id`                    | Từ chối / hủy lời mời / hủy kết bạn                                                                                                                            |
| `GET /media/:storageKey`                     | Ảnh (cần đăng nhập)                                                                                                                                            |

Lỗi luôn có dạng `{code, message}`.

## 3. Đặc tả WebSocket (`/ws`, JSON)

Client → server: `join{roomId}`, `leave{roomId}`, `send{roomId, clientMessageId, html, imageId?}`
Server → client: `hello{connectionId}`, `joined{roomId}`, `left`, `ack{clientMessageId, message, duplicate?}`,
`message:new{message}`, `error{code,message,clientMessageId?}`, `presence{userId,online}`, `friends:changed`, `kicked{roomId}` (bị loại khỏi phòng DM khi hủy kết bạn).

Bảo mật kết nối: kiểm tra cookie phiên + kiểm tra `Origin` (chống CSWSH); `maxPayload` 64 KB; rate limit 20 tin / 10 s / connection;
ping/pong 30 s dọn connection chết. Log join/leave/connect/disconnect kèm `connectionId`.

Mã lỗi: `BAD_ROOM, BAD_CLIENT_ID, BAD_IMAGE, NOT_IN_ROOM, EMPTY, TOO_LARGE, INVALID_CONTENT, IMAGE_UNAVAILABLE, RATE_LIMITED, DB_ERROR, FORBIDDEN, BAD_JSON, UNKNOWN_TYPE`.

## 4. Lược đồ database

Xem `supabase/schema.sql`. Điểm chính:

- `users(google_sub unique, email unique theo lower())` — tài khoản tạo khi đăng nhập Google lần đầu.
- `rooms(kind: public|dm)` — seed 2 phòng public; mỗi cặp bạn bè có 1 phòng `dm`.
- `friendships(requester, addressee, status, room_id)` — unique index theo `(least, greatest)` ⇒ mỗi cặp 1 quan hệ.
- `messages(id bigint identity, room_id, user_id, display_name, content, format, version, client_message_id, image_id)`
  — `unique(user_id, client_message_id)` chống trùng; `unique(image_id)` mỗi ảnh chỉ gắn 1 tin.
- `images(storage_key, mime, size_bytes, kind, owner_id, status unattached|attached)` — bytes ở Supabase Storage, bucket `uploads` (tên file = `storage_key`).
- `room_settings(user_id, room_id, background, doodle)` — nền riêng của từng người; `doodle` là JSON nét vẽ vector.
- Hàm `send_message(...)` — gắn ảnh + insert message trong một transaction (quyền execute chỉ cấp cho `service_role`).
- RLS bật cho mọi bảng, không có policy ⇒ anon key không đọc được; server dùng `service_role`.

## 5. Quyết định thiết kế và lý do

| Chủ đề          | Quyết định                                                                                                                                                                                                                                                                                                        | Lý do                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Realtime        | WebSocket (`ws`)                                                                                                                                                                                                                                                                                                  | Hai chiều, cần theo dõi connection/room; HTTP vẫn dùng cho lịch sử & upload                          |
| Room            | Seed 2 phòng + phòng DM tạo khi kết bạn                                                                                                                                                                                                                                                                           | Đúng yêu cầu tối thiểu, DM phục vụ chức năng bạn bè                                                  |
| Membership      | `Map<roomId, Set<ws>>` trong bộ nhớ, dọn khi `close`, rời phòng cũ trước khi vào phòng mới                                                                                                                                                                                                                        | 1 instance là đủ; không broadcast toàn hệ thống                                                      |
| Thứ tự          | `messages.id` do DB cấp                                                                                                                                                                                                                                                                                           | Không phụ thuộc đồng hồ client                                                                       |
| Chống trùng     | `clientMessageId` + unique `(user_id, client_message_id)`                                                                                                                                                                                                                                                         | Retry an toàn, kể cả mất ack                                                                         |
| UI gửi          | Optimistic UI + ack                                                                                                                                                                                                                                                                                               | Hiển thị "đang gửi"; chỉ "✓ đã gửi" khi có ack với ID server                                         |
| Editor          | **Quill 2.0.3** (khai báo cố định trong `package.json`, server phục vụ ở `/vendor/quill/*`; chưa `npm install` thì tự chuyển sang CDN cùng phiên bản), license **BSD-3-Clause**                                                                                                                                   | Nhẹ, đủ paragraph/bold/italic/list/link; `formats` giới hạn 4 định dạng                              |
| Format          | **HTML là nguồn chuẩn**, lưu `format='html'`, `version=1`                                                                                                                                                                                                                                                         | Render đơn giản bằng sanitize allowlist; `format/version` để đổi editor sau này                      |
| Sanitize        | `sanitize-html`, allowlist `p br strong em ul ol li a`, scheme `http/https/mailto`, `rel=noopener nofollow`, `target=_blank`                                                                                                                                                                                      | Server không tin client; payload gửi thẳng WS cũng bị làm sạch                                       |
| Giới hạn        | HTML ≤ 10 KB; ảnh ≤ 5 MB; JPEG/PNG/WebP/GIF                                                                                                                                                                                                                                                                       | Do nhóm chọn                                                                                         |
| Ảnh             | Upload HTTP → `imageId` → WS chỉ tham chiếu; **kiểm tra cấu trúc file thật** (PNG: duyệt chunk + CRC + `IEND` là byte cuối; JPEG: duyệt segment + kích thước + kết thúc `EOI`; GIF: duyệt block + trailer `;` cuối file; WebP: kích thước RIFF khớp đúng + chunk hợp lệ; cạnh ≤ 16384 px); key ngẫu nhiên 128-bit | Không tin tên/MIME client; không Base64 qua WS; file có header ảnh nhưng chèn mã phía sau bị từ chối |
| Giới hạn upload | Mỗi người: tối đa 20 lần upload / 10 phút (bộ nhớ server) và tối đa 20 ảnh `unattached` (đếm trong DB); kiểm tra **trước** khi đọc body                                                                                                                                                                           | Chặn một tài khoản làm đầy ổ đĩa; job dọn 24 giờ chỉ là lưới an toàn                                 |
| Nháp theo phòng | Nội dung đang soạn + ảnh đã tải lên được giữ theo `roomId` trong bộ nhớ tab; tin đang chờ ack vẫn được theo dõi khi đổi phòng                                                                                                                                                                                     | Đổi phòng rồi quay lại không mất chữ; ack của tin đang gửi dở không bị bỏ                            |
| Gắn ảnh         | Hàm Postgres `send_message` (RPC): claim ảnh + insert message trong 1 transaction. Nếu DB chưa có hàm, server tự dùng đường dự phòng (claim có điều kiện, nhả ảnh khi lỗi) và ghi cảnh báo                                                                                                                        | Đúng khuyến nghị "cùng transaction"; không có trạng thái nửa vời                                     |
| Ảnh mồ côi      | `unattached` + job dọn mỗi giờ, hạn 24 giờ                                                                                                                                                                                                                                                                        | Ảnh upload mà không gửi tin                                                                          |
| Presence        | User online khi còn ≥1 connection; broadcast `presence` tới bạn bè khi 0→1 và 1→0; lưu `last_seen`                                                                                                                                                                                                                | Mỗi tab là 1 connection                                                                              |
| Nền phòng       | Lưu theo `(user, room)`; ảnh nền cũng qua pipeline upload, loại `background`                                                                                                                                                                                                                                      | Mỗi người tự chọn nền riêng                                                                          |
| Vẽ lên nền      | Canvas nằm giữa lớp nền và lớp tin nhắn; nét lưu dạng **vector** (màu, cỡ, điểm — toạ độ chuẩn hoá theo chiều rộng khung) trong `room_settings.doodle`; server validate (≤300 nét, ≤20.000 điểm, màu `#rrggbb`, số hữu hạn)                                                                                       | Hiển thị đúng ở mọi kích thước cửa sổ, nhẹ hơn lưu ảnh, hoàn tác dễ; chỉ người vẽ nhìn thấy          |
| Hình vẽ gửi     | Nút ✏️ vẽ ra ảnh PNG rồi đi qua đúng pipeline upload ảnh + gửi như tin có 1 ảnh                                                                                                                                                                                                                                   | Tái sử dụng kiểm tra file/magic bytes                                                                |
| Display name    | Mặc định lấy tên Google, người dùng có thể đổi (`PUT /api/me`); tên chỉ là nhãn, quyền truy cập luôn dựa vào `user.id`; tin cũ giữ tên lúc gửi (`messages.display_name`)                                                                                                                                          | Đề yêu cầu display name nhưng không coi là danh tính xác thực                                        |
| Hủy kết bạn     | Server đá mọi connection khỏi phòng DM (`kicked`)                                                                                                                                                                                                                                                                 | Không để socket đã join tiếp tục gửi sau khi hết quan hệ                                             |

## 6. Giới hạn còn tồn tại

- Membership/presence lưu trong RAM ⇒ chỉ chạy **1 instance** (nhiều instance cần Redis/broker).
- Chưa xóa metadata EXIF (GPS) của ảnh; chưa nén/chuẩn hóa ảnh.
- Kiểm tra ảnh là **kiểm tra cấu trúc**, không giải mã từng điểm ảnh (không dùng thư viện native như `sharp`); dữ liệu bất thường nằm _bên trong_ phần dữ liệu ảnh hợp lệ (ví dụ giữa SOS và EOI của JPEG) không bị phát hiện. Ảnh luôn được phục vụ với `nosniff` và theo đuôi file do server đặt.
- Giới hạn upload (rate limit) lưu trong RAM: mất khi restart server và không dùng chung giữa nhiều instance.
- Đăng xuất chỉ xóa cookie ở trình duyệt; token phiên là token tự ký không lưu phía server nên **không thể thu hồi** trước hạn 7 ngày nếu bị lộ (muốn thu hồi cần bảng phiên hoặc `token_version` trong DB).
- Nháp theo phòng chỉ nằm trong bộ nhớ của tab (reload là mất). Nếu đổi phòng _trong lúc ảnh đang tải lên_, ảnh sẽ gắn vào khung soạn của phòng mới.
- Người đã đăng nhập biết đúng `storageKey` (128-bit ngẫu nhiên) vẫn xem được ảnh đó, dù không ở trong phòng.
- Rate limit theo connection, chưa theo IP/tài khoản. Chưa có CSRF token (dựa vào SameSite=Lax + body JSON/octet-stream).
- Nếu chưa chạy lại `schema.sql`, việc gắn ảnh dùng đường dự phòng không nằm trong 1 transaction (sự cố đúng giữa 2 bước có thể để lại ảnh `attached` mồ côi).
- Nét vẽ trên nền chỉ hiển thị cho người vẽ (không đồng bộ realtime cho bạn bè); mỗi phòng tối đa 300 nét / 20.000 điểm.
- Hủy kết bạn rồi kết bạn lại sẽ tạo phòng DM mới (lịch sử phòng cũ không được hiển thị lại).
- Tin nhắn hiển thị "chưa nhận ack" sau 12 s có thể vẫn đã được lưu; retry cùng `clientMessageId` đảm bảo không trùng.
- Không có sửa/xóa tin nhắn, không có nhiều ảnh/tin (ngoài phạm vi đề).
- Phần CSP/Google Sign-In cần thử trên trình duyệt thật với Client ID của nhóm (chưa test được môi trường tạo ra project này vì không có mạng/Google).

## 7. Ghi chú sử dụng coding agent

Toàn bộ mã nguồn và tài liệu ban đầu được sinh bằng coding agent (Claude). **Nhóm cần tự rà soát**: luồng gửi tin trong `server/ws.js`,
sanitize trong `server/sanitize.js`, kiểm tra ảnh trong `server/images.js`, và tự chạy các kiểm thử ở mục 8.
Đã kiểm tra tự động trong quá trình sinh: `node --check` toàn bộ file JS; thử `sniffImage` (PNG hợp lệ / file giả); ký–xác minh cookie phiên; kiểm tra hàm validate nét vẽ; và chạy giao diện trong trình duyệt tự động với server giả lập
(vẽ lên nền, lưu và tải lại, tẩy, đổi tên, hiển thị theo `format/version`, gửi hình vẽ qua upload, khung kết bạn xổ xuống).
Chưa chạy end-to-end với Supabase/Google thật.

### Sửa sau rà soát (do coding agent thực hiện theo danh sách lỗi nhóm tìm được)

| Lỗi tìm thấy                                                                                          | Cách sửa                                                                                                                  | File                                   |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Link mất `rel`/`target` (doc ghi có nhưng thực tế bị allowlist loại) → bấm link thoát khỏi trang chat | Thêm `rel`, `target` vào allowlist của `a`; giá trị do server ghi đè (client gửi `target=_top`/`rel=opener` cũng bị thay) | `server/sanitize.js`                   |
| Ảnh chỉ kiểm tra vài byte đầu, file header-hợp-lệ + mã thừa vẫn qua                                   | Kiểm tra cấu trúc từng định dạng, không cho byte thừa sau phần kết thúc                                                   | `server/images.js`                     |
| `/api/uploads` không giới hạn theo người dùng                                                         | Rate limit 20 lần/10 phút + tối đa 20 ảnh chưa dùng, kiểm tra trước khi đọc body                                          | `server/routes.js`, `server/config.js` |
| Đổi phòng mất nháp; tin đang gửi dở bị bỏ theo dõi ack                                                | Nháp theo phòng; giữ `pending` khi đổi phòng                                                                              | `public/app.js`                        |
| Logout không thu hồi được token                                                                       | Chưa sửa, ghi vào giới hạn (mục 6)                                                                                        | —                                      |

Nhóm tự điền: phần nào nhóm đã đọc lại / kiểm thử độc lập: ****\*\*****\_\_****\*\*****

## 8. Checklist kiểm thử (điền kết quả + chụp bằng chứng khi nộp)

- [ ] 3 tab: 2 tab cùng phòng nhận tin ngay, tab phòng khác không nhận frame (xem Network → WS).
- [ ] Reload / restart server: lịch sử và ảnh còn.
- [ ] Làm DB lỗi (đổi tạm service key) ⇒ có thông báo lỗi, không broadcast, nội dung còn trong bong bóng để "gửi lại".
- [ ] Gửi lặp cùng `clientMessageId` ⇒ chỉ 1 bản ghi.
- [ ] Gửi WS vào phòng chưa join ⇒ `NOT_IN_ROOM`.
- [ ] Tin rỗng, chỉ khoảng trắng, `<p></p>`, quá 10 KB ⇒ bị từ chối.
- [ ] `<a href="javascript:...">`, `onerror=`, `<script>` gửi thẳng qua WS ⇒ bị loại khỏi DB.
- [ ] Upload `.png` giả (file text) ⇒ `NOT_AN_IMAGE`; ảnh > 5 MB ⇒ `FILE_TOO_LARGE`; upload lỗi ⇒ draft còn.
- [ ] Mất mạng một tab, tab khác gửi, bật lại ⇒ tải bù, không trùng.
- [ ] Đối chiếu UI ↔ bảng `messages` ↔ `images` ↔ file trong bucket `uploads` (Supabase Dashboard → Storage).
- [ ] Kết bạn: Gmail chưa có trong DB ⇒ báo lỗi; đã có ⇒ gửi lời mời; chấp nhận ⇒ chat được.
- [ ] Đóng tab bạn ⇒ chấm xanh → xám; mở lại ⇒ xanh.
- [ ] Đổi nền bằng mẫu và bằng ảnh từ máy; reload vẫn còn.
- [ ] Gửi tin có link → link mở **tab mới**, trang chat không bị thoát; DOM có `rel="noopener noreferrer nofollow" target="_blank"`.
- [ ] Gửi qua WS `<a href="https://x" target="_top" rel="opener">` ⇒ DB lưu `target="_blank"` + `rel="noopener noreferrer nofollow"`.
- [ ] Upload file có header PNG hợp lệ + `<script>` phía sau, PNG hỏng CRC, JPEG cắt cụt ⇒ `NOT_AN_IMAGE`; PNG/JPEG/GIF/WebP bình thường ⇒ qua.
- [ ] Upload 21 lần liên tiếp ⇒ lần vượt giới hạn nhận `429 UPLOAD_LIMIT`; đối chiếu số dòng `images` và file trong bucket `uploads` (Supabase Dashboard → Storage).
- [ ] Soạn dở ở phòng Chung (có ảnh), sang phòng Web rồi quay lại ⇒ chữ + ảnh còn; gửi tin rồi đổi phòng ngay ⇒ quay lại thấy tin đã lưu, không trùng.

### Mẫu bug report

| Mục                          | Nội dung       |
| ---------------------------- | -------------- |
| Mã                           | BUG-001        |
| Mô tả                        |                |
| Các bước tái hiện            |                |
| Thực tế / Mong đợi           |                |
| Mức độ                       |                |
| Nguyên nhân / Cách khắc phục |                |
| Bằng chứng                   | ảnh chụp / log |

## 9. Đối chiếu với file đề (Block 11)

| Yêu cầu trong đề                                                                      | Trạng thái                                                   | Ở đâu                                                  |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------ |
| ≥ 2 room tạo sẵn, lịch sử riêng, leave/join khi đổi room                              | Đạt                                                          | `schema.sql` (seed), `ws.js` `handleJoin`, `routes.js` |
| Display name hiển thị cạnh tin nhắn, không dùng để phân quyền                         | Đạt (tên lấy từ Google, đổi được; phân quyền theo `user.id`) | `auth.js`, `PUT /api/me`                               |
| Server lưu DB thành công rồi mới broadcast; ack cho người gửi                         | Đạt                                                          | `ws.js` `handleSend`                                   |
| Chỉ phát cho connection trong đúng room; từ chối gửi vào room chưa join               | Đạt                                                          | `ws.js` `broadcastRoom`, `NOT_IN_ROOM`                 |
| Rich text: paragraph, bold, italic, list, link; validate + sanitize ở server          | Đạt                                                          | `public/app.js` (Quill `formats`), `sanitize.js`       |
| Tin rỗng / `<p></p>` / chỉ khoảng trắng bị từ chối; giới hạn kích thước               | Đạt                                                          | `sanitize.js`                                          |
| Chọn editor; ghi tên, version, license; `package.json` khớp tài liệu                  | Đạt (`quill` 2.0.3 trong `package.json`)                     | mục 5                                                  |
| Một format chuẩn + `format`/`version`; renderer đọc theo format/version               | Đạt                                                          | `messages.format/version`, `renderContent()`           |
| ≤ 1 ảnh/tin, upload HTTP, WS chỉ gửi `imageId`, bytes ở storage                       | Đạt                                                          | `routes.js /uploads`, `images.js`                      |
| Kiểm tra nội dung file thật (không tin tên/MIME), key ngẫu nhiên do server sinh       | Đạt (kiểm tra cấu trúc, xem giới hạn ở mục 6)                | `images.js` `sniffImage`                               |
| Upload lỗi giữ nguyên draft; khóa nút gửi khi đang upload                             | Đạt                                                          | `app.js` `onPickImage`                                 |
| Gắn ảnh + lưu message cùng transaction; ảnh `unattached` + job dọn dẹp                | Đạt (cần chạy lại `schema.sql` để có hàm `send_message`)     | `schema.sql`, `ws.js`, `images.js`                     |
| `clientMessageId` + unique; retry không tạo bản ghi trùng                             | Đạt                                                          | `schema.sql`, `ws.js`                                  |
| Sắp xếp theo ID server                                                                | Đạt                                                          | `messages.id`                                          |
| Phân trang lịch sử; hợp nhất HTTP + WS theo ID                                        | Đạt                                                          | `routes.js`, `app.js`                                  |
| Reconnect: connection mới, join lại, gỡ listener cũ, tải `afterId`, không mất/trùng   | Đạt                                                          | `app.js` `connectWS`, `syncMissed`                     |
| Cleanup membership khi disconnect; log kèm `connectionId`                             | Đạt                                                          | `ws.js`                                                |
| README, kiến trúc, đặc tả HTTP/WS, schema, quyết định, giới hạn, ghi chú coding agent | Đạt                                                          | `README.md`, tài liệu này                              |
| Video nhiều tab + Network, bằng chứng DB/storage, thử payload độc, ≥ 1 bug report     | **Nhóm tự làm**                                              | mục 8                                                  |
| Ngoài phạm vi (đăng nhập, online/offline...)                                          | Làm thêm, đã tách riêng                                      | mục 0                                                  |
