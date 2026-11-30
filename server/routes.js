const express = require("express");
const db = require("./db");
const auth = require("./auth");
const {
  GOOGLE_CLIENT_ID,
  PAGE_SIZE,
  MAX_IMAGE_BYTES,
  UPLOAD_RATE_MAX,
  UPLOAD_RATE_WINDOW_MS,
  MAX_UNATTACHED_PER_USER,
} = require("./config");
const { saveImage } = require("./images");
const { canAccessRoom, MESSAGE_SELECT, toMessage } = require("./social");
const { isOnline, sendToUser, setUserName, evictRoom, announceRename } = require("./ws");

const router = express.Router();
const wrap = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);
const httpErr = (status, code, message) =>
  Object.assign(new Error(message), { status, code });

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRESETS = ["sunny", "peach", "mint", "sky", "lilac", "dots"];

// ---------------------------------------------------------------- auth
router.get("/config", (req, res) =>
  res.json({ googleClientId: GOOGLE_CLIENT_ID }),
);

router.post(
  "/auth/google",
  wrap(async (req, res) => {
    const credential = req.body && req.body.credential;
    if (typeof credential !== "string" || credential.length > 4096)
      throw httpErr(400, "BAD_REQUEST", "Thiếu credential.");
    let user;
    try {
      user = await auth.loginWithGoogle(credential);
    } catch (e) {
      console.error("[auth] đăng nhập Google thất bại:", e.message);
      throw httpErr(
        401,
        "GOOGLE_AUTH_FAILED",
        "Đăng nhập Google thất bại, hãy thử lại.",
      );
    }
    auth.setSessionCookie(res, user.id);
    res.json({ user });
  }),
);

router.post("/auth/logout", (req, res) => {
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

router.get(
  "/me",
  auth.requireAuth,
  wrap(async (req, res) => {
    const user = await auth.getUser(req.uid);
    if (!user) {
      auth.clearSessionCookie(res);
      throw httpErr(
        401,
        "UNAUTHENTICATED",
        "Phiên đăng nhập không còn hợp lệ.",
      );
    }
    res.json({ user });
  }),
);

router.put(
  "/me",
  auth.requireAuth,
  wrap(async (req, res) => {
    const name = String((req.body && req.body.name) || "")
      .replace(/[\u0000-\u001f<>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (name.length < 1 || name.length > 40)
      throw httpErr(400, "BAD_NAME", "Tên hiển thị phải từ 1 đến 40 ký tự.");
    const { data, error } = await db
      .from("users")
      .update({ name })
      .eq("id", req.uid)
      .select("id,email,name,avatar_url")
      .single();
    if (error) throw error;
    setUserName(req.uid, name);
    announceRename(req.uid, name);
    res.json({ user: data });
  }),
);

// tất cả route bên dưới cần đăng nhập
router.use(auth.requireAuth);

// ---------------------------------------------------------------- rooms
router.get(
  "/rooms",
  wrap(async (req, res) => {
    const { data, error } = await db
      .from("rooms")
      .select("id,name")
      .eq("kind", "public")
      .order("id");
    if (error) throw error;
    res.json({ rooms: data });
  }),
);

router.get(
  "/rooms/:id/messages",
  wrap(async (req, res) => {
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId))
      throw httpErr(400, "BAD_ROOM", "roomId không hợp lệ.");
    if (!(await canAccessRoom(req.uid, roomId)))
      throw httpErr(403, "FORBIDDEN", "Bạn không có quyền vào phòng này.");

    const limit = Math.min(
      Math.max(parseInt(req.query.limit, 10) || PAGE_SIZE, 1),
      100,
    );
    const afterId =
      req.query.afterId !== undefined ? Number(req.query.afterId) : null;
    const beforeId =
      req.query.beforeId !== undefined ? Number(req.query.beforeId) : null;
    if (
      (afterId !== null && !Number.isInteger(afterId)) ||
      (beforeId !== null && !Number.isInteger(beforeId))
    )
      throw httpErr(400, "BAD_CURSOR", "afterId/beforeId không hợp lệ.");

    let q = db.from("messages").select(MESSAGE_SELECT).eq("room_id", roomId);
    if (afterId !== null)
      q = q.gt("id", afterId).order("id", { ascending: true }); // đồng bộ sau reconnect
    else {
      if (beforeId !== null) q = q.lt("id", beforeId);
      q = q.order("id", { ascending: false }); // lịch sử, mới -> cũ
    }
    const { data, error } = await q.limit(limit + 1);
    if (error) throw error;
    const hasMore = data.length > limit;
    let rows = data.slice(0, limit);
    if (afterId === null) rows = rows.reverse();
    res.json({ messages: rows.map(toMessage), hasMore });
  }),
);

// Nét vẽ trên nền: danh sách nét dạng vector, toạ độ chuẩn hoá theo chiều rộng khung chat
const DOODLE_MAX_STROKES = 300;
const DOODLE_MAX_POINTS = 20000;
function validateDoodle(d) {
  const bad = (m) => httpErr(400, "BAD_DOODLE", m || "Hình vẽ không hợp lệ.");
  if (!Array.isArray(d)) throw bad();
  if (d.length > DOODLE_MAX_STROKES)
    throw bad("Hình vẽ có quá nhiều nét, hãy xóa bớt.");
  let points = 0;
  const out = [];
  for (const s of d) {
    if (!s || typeof s !== "object" || !/^#[0-9a-f]{6}$/i.test(String(s.c)))
      throw bad();
    const size = Number(s.s);
    if (!(size > 0 && size <= 0.2)) throw bad();
    if (!Array.isArray(s.p) || s.p.length < 2 || s.p.length % 2 !== 0)
      throw bad();
    points += s.p.length / 2;
    if (points > DOODLE_MAX_POINTS)
      throw bad("Hình vẽ quá phức tạp, hãy xóa bớt.");
    const p = s.p.map(Number);
    if (p.some((v) => !Number.isFinite(v) || v < -0.2 || v > 6)) throw bad();
    out.push({
      c: String(s.c).toLowerCase(),
      s: Math.round(size * 10000) / 10000,
      e: s.e ? 1 : 0,
      p: p.map((v) => Math.round(v * 1000) / 1000),
    });
  }
  return out;
}
function parseDoodle(text) {
  try {
    const v = JSON.parse(text || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// cài đặt nền phòng chat của từng người
async function resolveBackground(bg) {
  if (!bg) return { type: "default" };
  if (bg.startsWith("preset:")) return { type: "preset", value: bg.slice(7) };
  if (bg.startsWith("image:")) {
    const { data } = await db
      .from("images")
      .select("storage_key")
      .eq("id", bg.slice(6))
      .maybeSingle();
    if (data) return { type: "image", value: `/media/${data.storage_key}` };
  }
  return { type: "default" };
}

router.get(
  "/rooms/:id/settings",
  wrap(async (req, res) => {
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId) || !(await canAccessRoom(req.uid, roomId)))
      throw httpErr(403, "FORBIDDEN", "Không có quyền.");
    let { data, error } = await db
      .from("room_settings")
      .select("background,doodle")
      .eq("user_id", req.uid)
      .eq("room_id", roomId)
      .maybeSingle();
    if (error && /doodle/.test(error.message || "")) {
      // chưa chạy lại schema.sql => vẫn trả nền như cũ
      ({ data } = await db
        .from("room_settings")
        .select("background")
        .eq("user_id", req.uid)
        .eq("room_id", roomId)
        .maybeSingle());
    }
    res.json({
      background: await resolveBackground(data && data.background),
      doodle: parseDoodle(data && data.doodle),
    });
  }),
);

router.put(
  "/rooms/:id/settings",
  wrap(async (req, res) => {
    const roomId = Number(req.params.id);
    if (!Number.isInteger(roomId) || !(await canAccessRoom(req.uid, roomId)))
      throw httpErr(403, "FORBIDDEN", "Không có quyền.");
    if (req.body && req.body.doodle !== undefined) {
      const strokes = validateDoodle(req.body.doodle);
      const { error } = await db.from("room_settings").upsert(
        {
          user_id: req.uid,
          room_id: roomId,
          doodle: JSON.stringify(strokes),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id,room_id" },
      );
      if (error) {
        if (/doodle/.test(error.message || ""))
          throw httpErr(
            422,
            "MIGRATION_NEEDED",
            "Database chưa có cột doodle: hãy chạy lại file supabase/schema.sql trong Supabase SQL Editor.",
          );
        throw error;
      }
      return res.json({ doodle: strokes });
    }
    const { preset, imageId, reset } = req.body || {};

    const { data: old } = await db
      .from("room_settings")
      .select("background")
      .eq("user_id", req.uid)
      .eq("room_id", roomId)
      .maybeSingle();
    let background = null;
    if (reset) background = null;
    else if (typeof preset === "string") {
      if (!PRESETS.includes(preset))
        throw httpErr(400, "BAD_PRESET", "Nền không hợp lệ.");
      background = `preset:${preset}`;
    } else if (typeof imageId === "string" && UUID_RE.test(imageId)) {
      // chỉ cho dùng ảnh nền do chính mình tải lên và chưa dùng
      const { data, error } = await db
        .from("images")
        .update({ status: "attached" })
        .eq("id", imageId)
        .eq("owner_id", req.uid)
        .eq("kind", "background")
        .select("id");
      if (error) throw error;
      if (!data.length)
        throw httpErr(400, "IMAGE_UNAVAILABLE", "Ảnh nền không hợp lệ.");
      background = `image:${imageId}`;
    } else throw httpErr(400, "BAD_REQUEST", "Thiếu preset / imageId / reset.");

    const { error } = await db.from("room_settings").upsert(
      {
        user_id: req.uid,
        room_id: roomId,
        background,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,room_id" },
    );
    if (error) throw error;

    // Ảnh nền cũ không còn dùng => đánh dấu unattached để job dọn dẹp xóa sau
    if (
      old &&
      old.background &&
      old.background.startsWith("image:") &&
      old.background !== background
    ) {
      await db
        .from("images")
        .update({ status: "unattached" })
        .eq("id", old.background.slice(6));
    }
    res.json({ background: await resolveBackground(background) });
  }),
);

// ---------------------------------------------------------------- upload ảnh (HTTP)
// Giới hạn theo người dùng (chặn đầy ổ đĩa): rate limit trong bộ nhớ + số ảnh "chưa dùng" tối đa.
// Chạy TRƯỚC khi đọc body nên request bị từ chối không tốn băng thông đọc ảnh.
const uploadHits = new Map(); // uid -> [timestamp]
async function uploadGuard(req, res, next) {
  const now = Date.now();
  const hits = (uploadHits.get(req.uid) || []).filter(
    (t) => now - t < UPLOAD_RATE_WINDOW_MS,
  );
  if (hits.length >= UPLOAD_RATE_MAX) {
    throw httpErr(
      429,
      "UPLOAD_LIMIT",
      "Bạn tải ảnh lên quá nhiều, hãy thử lại sau vài phút.",
    );
  }
  const { count, error } = await db
    .from("images")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", req.uid)
    .eq("status", "unattached");
  if (error) throw error;
  if (count >= MAX_UNATTACHED_PER_USER) {
    throw httpErr(
      429,
      "UPLOAD_LIMIT",
      "Bạn có quá nhiều ảnh chưa dùng. Hãy gửi hoặc đợi hệ thống dọn bớt rồi thử lại.",
    );
  }
  hits.push(now);
  uploadHits.set(req.uid, hits);
  next();
}
setInterval(
  () => {
    // dọn bản ghi rate limit đã hết hạn
    const now = Date.now();
    for (const [uid, hits] of uploadHits)
      if (!hits.some((t) => now - t < UPLOAD_RATE_WINDOW_MS))
        uploadHits.delete(uid);
  },
  10 * 60 * 1000,
).unref();

router.post(
  "/uploads",
  wrap(uploadGuard),
  express.raw({ type: () => true, limit: MAX_IMAGE_BYTES + 1024 }),
  wrap(async (req, res) => {
    const kind = req.query.kind === "background" ? "background" : "message";
    const img = await saveImage({ buffer: req.body, ownerId: req.uid, kind });
    res.status(201).json({ imageId: img.id, url: img.url });
  }),
);

// ---------------------------------------------------------------- bạn bè
async function loadFriendships(uid) {
  const { data, error } = await db
    .from("friendships")
    .select("*")
    .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data;
}

router.get(
  "/friends",
  wrap(async (req, res) => {
    const rows = await loadFriendships(req.uid);
    const otherIds = [
      ...new Set(
        rows.map((f) =>
          f.requester_id === req.uid ? f.addressee_id : f.requester_id,
        ),
      ),
    ];
    const users = {};
    if (otherIds.length) {
      const { data } = await db
        .from("users")
        .select("id,email,name,avatar_url,last_seen")
        .in("id", otherIds);
      (data || []).forEach((u) => {
        users[u.id] = u;
      });
    }
    const out = { friends: [], incoming: [], outgoing: [] };
    for (const f of rows) {
      const mine = f.requester_id === req.uid;
      const u = users[mine ? f.addressee_id : f.requester_id];
      if (!u) continue;
      const item = {
        friendshipId: f.id,
        user: {
          id: u.id,
          email: u.email,
          name: u.name,
          avatarUrl: u.avatar_url,
        },
      };
      if (f.status === "accepted") {
        out.friends.push({
          ...item,
          roomId: Number(f.room_id),
          online: isOnline(u.id),
          lastSeen: u.last_seen,
        });
      } else if (mine) out.outgoing.push(item);
      else out.incoming.push(item);
    }
    // online lên đầu
    out.friends.sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        a.user.name.localeCompare(b.user.name),
    );
    res.json(out);
  }),
);

// Kết bạn bằng cách tìm Gmail: kiểm tra Gmail đã có trong database chưa
router.post(
  "/friends/request",
  wrap(async (req, res) => {
    const email = String((req.body && req.body.email) || "")
      .trim()
      .toLowerCase();
    if (!EMAIL_RE.test(email))
      throw httpErr(400, "BAD_EMAIL", "Gmail không hợp lệ.");

    const { data: target, error } = await db
      .from("users")
      .select("id,name,email")
      .eq("email", email)
      .maybeSingle();
    if (error) throw error;
    if (!target)
      throw httpErr(
        404,
        "USER_NOT_FOUND",
        "Gmail này chưa có trong hệ thống. Hãy rủ bạn ấy đăng nhập CHITCHAT-US trước nhé!",
      );
    if (target.id === req.uid)
      throw httpErr(400, "SELF", "Bạn không thể kết bạn với chính mình.");

    const rows = await loadFriendships(req.uid);
    const dup = rows.find(
      (f) => f.requester_id === target.id || f.addressee_id === target.id,
    );
    if (dup) {
      if (dup.status === "accepted")
        throw httpErr(
          409,
          "ALREADY_FRIENDS",
          `Bạn và ${target.name} đã là bạn bè rồi.`,
        );
      if (dup.requester_id === req.uid)
        throw httpErr(
          409,
          "ALREADY_SENT",
          "Bạn đã gửi lời mời cho người này rồi.",
        );
      throw httpErr(
        409,
        "THEY_SENT",
        `${target.name} đã gửi lời mời cho bạn — hãy chấp nhận ở mục “Lời mời”.`,
      );
    }

    const { error: insErr } = await db
      .from("friendships")
      .insert({ requester_id: req.uid, addressee_id: target.id });
    if (insErr) {
      if (insErr.code === "23505")
        throw httpErr(409, "ALREADY_SENT", "Lời mời đã tồn tại.");
      throw insErr;
    }
    sendToUser(target.id, { type: "friends:changed" });
    res
      .status(201)
      .json({ ok: true, target: { name: target.name, email: target.email } });
  }),
);

router.post(
  "/friends/:id/accept",
  wrap(async (req, res) => {
    if (!UUID_RE.test(req.params.id))
      throw httpErr(400, "BAD_ID", "ID không hợp lệ.");
    const { data: f } = await db
      .from("friendships")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!f || f.addressee_id !== req.uid || f.status !== "pending")
      throw httpErr(404, "NOT_FOUND", "Không tìm thấy lời mời.");

    // mỗi cặp bạn bè có 1 phòng chat riêng
    const { data: room, error: rErr } = await db
      .from("rooms")
      .insert({ name: "dm", kind: "dm" })
      .select("id")
      .single();
    if (rErr) throw rErr;
    const { error } = await db
      .from("friendships")
      .update({ status: "accepted", room_id: room.id })
      .eq("id", f.id)
      .eq("status", "pending");
    if (error) throw error;
    sendToUser(f.requester_id, { type: "friends:changed" });
    res.json({ ok: true });
  }),
);

// từ chối lời mời / hủy lời mời đã gửi / hủy kết bạn
router.delete(
  "/friends/:id",
  wrap(async (req, res) => {
    if (!UUID_RE.test(req.params.id))
      throw httpErr(400, "BAD_ID", "ID không hợp lệ.");
    const { data: f } = await db
      .from("friendships")
      .select("*")
      .eq("id", req.params.id)
      .maybeSingle();
    if (!f || (f.requester_id !== req.uid && f.addressee_id !== req.uid))
      throw httpErr(404, "NOT_FOUND", "Không tìm thấy.");
    const { error } = await db.from("friendships").delete().eq("id", f.id);
    if (error) throw error;
    if (f.status === "accepted" && f.room_id) evictRoom(Number(f.room_id));
    sendToUser(f.requester_id === req.uid ? f.addressee_id : f.requester_id, {
      type: "friends:changed",
    });
    res.json({ ok: true });
  }),
);

module.exports = router;
