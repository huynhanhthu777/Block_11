/* CHITCHAT-US - frontend (vanilla JS + Quill). Server là nơi quyết định mọi thứ; client chỉ hiển thị. */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const MAX_IMG = 5 * 1024 * 1024;

  const state = {
    me: null,
    friends: [],
    incoming: [],
    outgoing: [],
    rooms: [],
    current: null, // { roomId, title, avatarUrl, friendId|null }
    msgs: new Map(), // id -> message (đã có ID server)
    nodes: new Map(), // id -> DOM
    pending: new Map(), // clientMessageId -> entry (đang gửi / lỗi)
    lastId: 0,
    oldestId: 0,
    hasMore: false,
    syncedRoom: null, // phòng đã tải lịch sử xong trên connection hiện tại
    ws: null,
    retry: 0,
    reconnectTimer: null,
    attach: null, // { id, url } ảnh đang đính kèm
    uploading: false,
    drafts: new Map(), // roomId -> { delta, attach }: nháp đang soạn của từng phòng (chỉ trong bộ nhớ tab)
  };

  /* ------------------------------------------------------------ tiện ích */
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.add("hidden"), 3500);
  }

  async function api(path, opts = {}) {
    const init = {
      credentials: "same-origin",
      ...opts,
      headers: { ...(opts.headers || {}) },
    };
    if (opts.json !== undefined) {
      init.method = init.method || "POST";
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.json);
    }
    let res;
    try {
      res = await fetch("/api" + path, init);
    } catch {
      throw Object.assign(new Error("Không kết nối được. Bạn kiểm tra mạng rồi thử lại nhé."), {
        code: "NETWORK",
      });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
      throw Object.assign(new Error(data.message || "Có lỗi xảy ra."), {
        code: data.code,
        status: res.status,
      });
    return data;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  const initialAvatar = (name) =>
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' width='80' height='80'><rect width='80' height='80' fill='#ffb3d1'/><text x='50%' y='56%' font-family='sans-serif' font-size='38' font-weight='700' fill='#5a2850' text-anchor='middle' dominant-baseline='middle'>${(
        name || "?"
      )
        .trim()
        .charAt(0)
        .toUpperCase()
        .replace(/[<>&"']/g, "?")}</text></svg>`,
    );
  function setAvatar(img, url, name) {
    img.referrerPolicy = "no-referrer";
    img.onerror = () => {
      img.onerror = null;
      img.src = initialAvatar(name);
    };
    img.src = url || initialAvatar(name);
  }
  const fmtTime = (iso) =>
    new Date(iso).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  const uuid = () =>
    crypto.randomUUID
      ? crypto.randomUUID()
      : "m-" +
        Date.now().toString(36) +
        Math.random().toString(36).slice(2, 10);

  /* ------------------------------------------------------------ logo tem dán */
  function buildLogo() {
    const colors = [
      ["#ff5fa2", "#fff", "#ff8a1f"],
      ["#fff1a0", "#e8590c", "#ff8a1f"],
      ["#8fe3de", "#5a2850", "#ff5fa2"],
      ["#ffffff", "#ff5fa2", "#8fe3de"],
      ["#ff9a3d", "#fff", "#ff5fa2"],
      ["#ffd3e6", "#d4136e", "#ff8a1f"],
    ];
    const rot = [-6, 4, -3, 6, -5, 3, -4];
    const logo = $("#logo");
    let i = 0;
    for (const ch of "chitchat-us") {
      if (ch === "-") {
        logo.appendChild(el("span", "dash"));
        continue;
      }
      const [c, t, o] = colors[i % colors.length];
      const s = el("span", "tile", ch.toUpperCase());
      s.style.cssText = `--c:${c};--t:${t};--o:${o};--r:${rot[i % rot.length]}deg`;
      s.setAttribute("aria-hidden", "true");
      logo.appendChild(s);
      i++;
    }
  }

  /* ------------------------------------------------------------ đăng nhập Google */
  async function boot() {
    buildLogo();
    bindUi();
    const cfg = await api("/config").catch(() => null);
    try {
      const { user } = await api("/me");
      state.me = user;
      return startApp();
    } catch {
      /* chưa đăng nhập */
    }
    if (!cfg) {
      $("#login-msg").textContent = "Không kết nối được. Bạn kiểm tra mạng rồi thử lại nhé.";
      return;
    }
    initGoogle(cfg.googleClientId);
  }

  function initGoogle(clientId, tries = 0) {
    if (!window.google || !google.accounts) {
      if (tries > 50) {
        $("#login-msg").textContent =
          "Không tải được Google Sign-In. Kiểm tra mạng rồi tải lại trang.";
        return;
      }
      return setTimeout(() => initGoogle(clientId, tries + 1), 150);
    }
    google.accounts.id.initialize({
      client_id: clientId,
      callback: onGoogleCredential,
      ux_mode: "popup",
    });
    google.accounts.id.renderButton($("#google-btn"), {
      theme: "filled_blue",
      size: "large",
      shape: "pill",
      text: "signin_with",
      locale: "vi",
    });
  }

  async function onGoogleCredential(resp) {
    $("#login-msg").textContent = "Đang đăng nhập…";
    try {
      const { user } = await api("/auth/google", {
        json: { credential: resp.credential },
      });
      state.me = user;
      $("#login-msg").textContent = "";
      startApp();
    } catch (e) {
      $("#login-msg").textContent = e.message;
    }
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    if (window.google && google.accounts)
      google.accounts.id.disableAutoSelect();
    location.reload();
  }

  /* ------------------------------------------------------------ khởi động app */
  let quill = null;
  function startApp() {
    $("#login-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    setAvatar($("#me-avatar"), state.me.avatar_url, state.me.name);
    $("#me-name").textContent = state.me.name;
    $("#me-email").textContent = state.me.email;
    initEditor();
    connectWS();
    refreshSidebar();
  }

  /* ------------------------------------------------------------ sidebar */
  async function refreshSidebar() {
    try {
      const [f, r] = await Promise.all([api("/friends"), api("/rooms")]);
      state.friends = f.friends;
      state.incoming = f.incoming;
      state.outgoing = f.outgoing;
      state.rooms = r.rooms;
    } catch (e) {
      if (e.status === 401) return location.reload();
      toast(e.message);
      return;
    }
    renderSidebar();
  }

  function renderSidebar() {
    // Bạn bè (online lên đầu)
    const fl = $("#friends");
    fl.replaceChildren();
    const friends = [...state.friends].sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        a.user.name.localeCompare(b.user.name, "vi"),
    );
    const onCount = friends.filter((f) => f.online).length;
    $("#friend-count").textContent = `${onCount}/${friends.length}`;
    $("#friends-empty").classList.toggle("hidden", friends.length > 0);
    for (const f of friends) {
      const li = el("li");
      const btn = el(
        "button",
        "item" +
          (state.current && state.current.roomId === f.roomId ? " active" : ""),
      );
      btn.type = "button";
      const wrap = el("span", "avwrap");
      const av = el("img", "avatar");
      av.alt = "";
      setAvatar(av, f.user.avatarUrl, f.user.name);
      wrap.append(av, el("span", "dot" + (f.online ? " on" : "")));
      const meta = el("span", "meta");
      meta.append(
        el("b", "", f.user.name),
        el("small", "", f.online ? "Đang hoạt động" : lastSeenText(f.lastSeen)),
      );
      btn.append(wrap, meta);
      btn.onclick = () =>
        openRoom({
          roomId: f.roomId,
          title: f.user.name,
          avatarUrl: f.user.avatarUrl,
          friendId: f.user.id,
        });
      li.appendChild(btn);
      fl.appendChild(li);
    }

    // Lời mời
    const inc = $("#incoming");
    inc.replaceChildren();
    for (const r of state.incoming) {
      const li = el("li", "req");
      const av = el("img", "avatar");
      av.alt = "";
      setAvatar(av, r.user.avatarUrl, r.user.name);
      const meta = el("span", "meta");
      meta.append(el("b", "", r.user.name), el("small", "", r.user.email));
      const ok = el("button", "btn pink sm", "Chấp nhận");
      ok.type = "button";
      ok.onclick = () =>
        friendAction(
          () => api(`/friends/${r.friendshipId}/accept`, { method: "POST" }),
          ok,
        );
      const no = el("button", "icon-btn", "✕");
      no.type = "button";
      no.title = "Từ chối";
      no.setAttribute("aria-label", "Từ chối");
      no.onclick = () =>
        friendAction(
          () => api(`/friends/${r.friendshipId}`, { method: "DELETE" }),
          no,
        );
      li.append(av, meta, ok, no);
      inc.appendChild(li);
    }
    const out = $("#outgoing");
    out.replaceChildren();
    for (const r of state.outgoing) {
      const li = el("li", "req");
      const meta = el("span", "meta");
      meta.append(
        el("b", "", r.user.name),
        el("small", "", "Đã gửi lời mời · chờ chấp nhận"),
      );
      const no = el("button", "icon-btn", "✕");
      no.type = "button";
      no.title = "Hủy lời mời";
      no.setAttribute("aria-label", "Hủy lời mời");
      no.onclick = () =>
        friendAction(
          () => api(`/friends/${r.friendshipId}`, { method: "DELETE" }),
          no,
        );
      li.append(meta, no);
      out.appendChild(li);
    }
    const total = state.incoming.length + state.outgoing.length;
    $("#req-count").textContent = String(state.incoming.length);
    const badge = $("#me-badge");
    badge.textContent = String(state.incoming.length);
    badge.classList.toggle("hidden", state.incoming.length === 0);
    $("#req-empty").classList.toggle("hidden", total > 0);

    // Phòng chung
    const rl = $("#rooms");
    rl.replaceChildren();
    for (const r of state.rooms) {
      const li = el("li");
      const btn = el(
        "button",
        "item" +
          (state.current && state.current.roomId === r.id ? " active" : ""),
      );
      btn.type = "button";
      const ico = el("span", "room-ico", "#");
      const meta = el("span", "meta");
      meta.append(el("b", "", r.name), el("small", "", "Phòng chung"));
      btn.append(ico, meta);
      btn.onclick = () =>
        openRoom({
          roomId: r.id,
          title: r.name,
          avatarUrl: null,
          friendId: null,
        });
      li.appendChild(btn);
      rl.appendChild(li);
    }
    updateHeadStatus();
  }

  function lastSeenText(iso) {
    if (!iso) return "Ngoại tuyến";
    const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return "Vừa mới offline";
    if (m < 60) return `Offline ${m} phút trước`;
    if (m < 1440) return `Offline ${Math.floor(m / 60)} giờ trước`;
    return `Offline ${Math.floor(m / 1440)} ngày trước`;
  }

  async function friendAction(fn, btn) {
    btn.disabled = true;
    try {
      await fn();
    } catch (e) {
      toast(e.message);
    }
    await refreshSidebar();
  }

  async function addFriend(ev) {
    ev.preventDefault();
    const input = $("#add-email"),
      msg = $("#add-msg");
    const email = input.value.trim();
    if (!email) return;
    msg.className = "form-msg";
    msg.textContent = "Đang tìm…";
    try {
      const r = await api("/friends/request", { json: { email } });
      msg.className = "form-msg ok";
      msg.textContent = `Đã gửi lời mời tới ${r.target.name} 💌`;
      input.value = "";
      refreshSidebar();
    } catch (e) {
      msg.className = "form-msg err";
      msg.textContent = e.message;
    }
  }

  function updateHeadStatus() {
    const cur = state.current;
    if (!cur) return;
    const s = $("#head-status");
    if (cur.friendId) {
      const f = state.friends.find((x) => x.user.id === cur.friendId);
      const on = !!(f && f.online);
      s.textContent = on ? "Đang hoạt động" : f ? lastSeenText(f.lastSeen) : "";
      s.className = on ? "on" : "";
    } else {
      s.textContent = "Phòng chung";
      s.className = "";
    }
  }

  /* ------------------------------------------------------------ WebSocket */
  function setConn(on) {
    const c = $("#conn");
    c.textContent = on ? "đã kết nối" : "mất kết nối · đang thử lại…";
    c.className = "conn " + (on ? "on" : "off");
  }

  function connectWS() {
    clearTimeout(state.reconnectTimer);
    const ws = new WebSocket(
      `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`,
    );
    state.ws = ws;
    // Dùng onX (gán đè) thay vì addEventListener => không bao giờ bị chồng listener sau reconnect
    ws.onopen = () => {
      if (state.ws !== ws) return;
      state.retry = 0;
      setConn(true);
      state.syncedRoom = null; // connection mới => phải join lại + đồng bộ
      if (state.current) sendWs({ type: "join", roomId: state.current.roomId });
      refreshSidebar(); // lấy lại trạng thái online của bạn bè
    };
    ws.onmessage = (e) => {
      if (state.ws === ws) {
        try {
          onWsMessage(JSON.parse(e.data));
        } catch (err) {
          console.error(err);
        }
      }
    };
    ws.onclose = (e) => {
      if (state.ws !== ws) return;
      setConn(false);
      if (e.code === 4401) return location.reload(); // phiên hết hạn
      for (const p of state.pending.values())
        if (p.status === "sending") failPending(p, "Mất kết nối");
      const delay = Math.min(15000, 800 * 2 ** state.retry++);
      state.reconnectTimer = setTimeout(connectWS, delay);
    };
  }

  function sendWs(obj) {
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  function onWsMessage(m) {
    switch (m.type) {
      case "joined":
        if (state.current && m.roomId === state.current.roomId) onJoined();
        break;
      case "message:new":
        if (state.current && m.message.roomId === state.current.roomId)
          addMessage(m.message, true);
        break;
      case "ack":
        onAck(m);
        break;
      case "error":
        onWsError(m);
        break;
      case "presence": {
        const f = state.friends.find((x) => x.user.id === m.userId);
        if (f) {
          f.online = m.online;
          if (!m.online) f.lastSeen = new Date().toISOString();
          renderSidebar();
        }
        break;
      }
      case "user:renamed":
        applyRename(m.userId, m.name);
        break;
      case "friends:changed":
        refreshSidebar();
        break;
      case "kicked":
        if (state.current && state.current.roomId === m.roomId)
          closeChat("Bạn không còn quyền vào cuộc trò chuyện này.");
        break;
      default:
        break;
    }
  }

  /** Đổi tên → cập nhật mọi chỗ đang hiển thị tên cũ (tin trong khung chat, sidebar, tiêu đề phòng). */
  function applyRename(userId, name) {
    if (state.me && state.me.id === userId) {
      state.me.name = name;
      $("#me-name").textContent = name;
    }
    for (const m of state.msgs.values()) if (m.userId === userId) m.displayName = name;
    for (const row of document.querySelectorAll("#msg-list .msg")) {
      if (row.dataset.userId !== userId) continue;
      const who = row.querySelector(".who");
      if (who) who.textContent = name;
      const av = row.querySelector("img.avatar");
      const msg = state.msgs.get(Number(row.dataset.id));
      if (av && msg && !msg.avatarUrl) setAvatar(av, null, name); // avatar chữ cái đầu theo tên mới
    }
    const f = state.friends.find((x) => x.user.id === userId);
    if (f) f.user.name = name;
    if (state.current && state.current.friendId === userId) {
      state.current.title = name;
      const t = $("#head-name");
      if (t) t.textContent = name;
    }
    renderSidebar();
  }

  /* ------------------------------------------------------------ mở phòng + lịch sử */
  function openRoom(target) {
    if (state.current && state.current.roomId === target.roomId) {
      $("#app-view").classList.add("in-chat");
      return;
    }
    if (state.current) {
      sendWs({ type: "leave", roomId: state.current.roomId }); // rời phòng cũ
      saveDraft(state.current.roomId); // giữ nháp đang soạn của phòng cũ
    }
    state.current = target;
    // Tin đang chờ ack KHÔNG bị bỏ khi đổi phòng: vẫn theo dõi ack/lỗi, chỉ gỡ khỏi DOM của phòng cũ
    state.msgs.clear();
    state.nodes.clear();
    state.lastId = 0;
    state.oldestId = 0;
    state.hasMore = false;
    state.syncedRoom = null;
    const list = $("#msg-list");
    list.replaceChildren();
    for (const p of state.pending.values())
      if (p.roomId === target.roomId && p.node) list.appendChild(p.node);
    $("#older-btn").classList.add("hidden");
    clearDraft();
    restoreDraft(target.roomId);

    $("#chat-empty").classList.add("hidden");
    $("#chat-main").classList.remove("hidden");
    $("#app-view").classList.add("in-chat");
    $("#head-name").textContent = target.title;
    const av = $("#head-avatar");
    if (target.friendId) {
      av.classList.remove("hidden");
      setAvatar(av, target.avatarUrl, target.title);
    } else av.classList.add("hidden");
    updateHeadStatus();
    renderSidebar();
    doodleReset();
    loadBackground();

    // Join phòng TRƯỚC, rồi mới tải lịch sử (khi nhận 'joined') để không lọt message trong lúc tải
    sendWs({ type: "join", roomId: target.roomId });
  }

  async function onJoined() {
    const roomId = state.current.roomId;
    try {
      if (state.syncedRoom === roomId) return;
      if (state.lastId > 0)
        await syncMissed(roomId); // reconnect: chỉ tải phần bỏ lỡ
      else await loadLatest(roomId);
      if (!state.current || state.current.roomId !== roomId) return;
      state.syncedRoom = roomId;
      // gửi lại các tin đang chờ/lỗi (cùng clientMessageId => server chống trùng)
      for (const p of state.pending.values())
        if (p.roomId === roomId && p.status !== "sending") trySend(p);
    } catch (e) {
      toast("Không tải được tin nhắn: " + e.message);
    }
  }

  async function loadLatest(roomId) {
    const r = await api(`/rooms/${roomId}/messages?limit=50`);
    if (!state.current || state.current.roomId !== roomId) return;
    r.messages.forEach((m) => addMessage(m, false));
    state.hasMore = r.hasMore;
    $("#older-btn").classList.toggle("hidden", !r.hasMore);
    scrollBottom(true);
  }

  async function syncMissed(roomId) {
    // phân trang đến khi đồng bộ đủ
    for (let i = 0; i < 20; i++) {
      const r = await api(
        `/rooms/${roomId}/messages?afterId=${state.lastId}&limit=100`,
      );
      if (!state.current || state.current.roomId !== roomId) return;
      r.messages.forEach((m) => addMessage(m, true));
      if (!r.hasMore) break;
    }
  }

  async function loadOlder() {
    const roomId = state.current.roomId;
    const box = $("#messages");
    const prevH = box.scrollHeight;
    const r = await api(
      `/rooms/${roomId}/messages?beforeId=${state.oldestId}&limit=50`,
    );
    if (!state.current || state.current.roomId !== roomId) return;
    r.messages.forEach((m) => addMessage(m, false));
    state.hasMore = r.hasMore;
    $("#older-btn").classList.toggle("hidden", !r.hasMore);
    box.scrollTop = box.scrollHeight - prevH;
  }

  /* ------------------------------------------------------------ hiển thị message */
  // Renderer đọc đúng format/version của từng message (hiện có: html v1, đã được server sanitize theo allowlist)
  function renderContent(node, m) {
    if ((m.format || "html") === "html" && (m.version || 1) === 1)
      node.innerHTML = m.content;
    else {
      node.textContent = m.content;
      node.title = "Tin nhắn này chưa hiển thị đầy đủ";
    }
  }

  function buildMessageNode(m, pendingEntry) {
    const mine = m.userId === state.me.id;
    const row = el("div", "msg" + (mine ? " mine" : ""));
    row.dataset.userId = m.userId;
    if (!mine) {
      const av = el("img", "avatar");
      av.alt = "";
      setAvatar(av, m.avatarUrl, m.displayName);
      row.appendChild(av);
    }
    const body = el("div", "bubble-body");
    if (!mine) body.appendChild(el("div", "who", m.displayName));
    if (m.content) {
      const t = el("div", "text");
      renderContent(t, m);
      body.appendChild(t);
    }
    if (m.image) {
      const img = el("img", "pic");
      img.src = m.image.url;
      img.alt = "Ảnh đính kèm";
      img.loading = "lazy";
      img.onclick = () => window.open(m.image.url, "_blank", "noopener");
      img.onload = () => {
        if (nearBottom()) scrollBottom();
      };
      body.appendChild(img);
    }
    const meta = el("div", "meta-line");
    meta.appendChild(el("span", "", m.createdAt ? fmtTime(m.createdAt) : ""));
    if (pendingEntry) meta.appendChild(el("span", "st", "đang gửi…"));
    else if (mine) meta.appendChild(el("span", "st", "✓ đã gửi"));
    body.appendChild(meta);
    row.appendChild(body);
    return row;
  }

  function addMessage(m, stick) {
    if (state.pending.has(m.clientMessageId) && m.userId === state.me.id)
      removePending(m.clientMessageId);
    if (state.msgs.has(m.id)) return; // hợp nhất HTTP + WebSocket theo ID, chống trùng
    state.msgs.set(m.id, m);
    const node = buildMessageNode(m, null);
    node.dataset.id = String(m.id);
    state.nodes.set(m.id, node);

    const list = $("#msg-list");
    const wasNear = nearBottom();
    // chèn đúng vị trí theo ID server (trước các tin đang chờ ack)
    let before = null;
    for (const c of list.children) {
      if (c.dataset.pending) {
        before = c;
        break;
      }
      if (Number(c.dataset.id) > m.id) {
        before = c;
        break;
      }
    }
    list.insertBefore(node, before);
    if (m.id > state.lastId) state.lastId = m.id;
    if (!state.oldestId || m.id < state.oldestId) state.oldestId = m.id;
    if (stick && (wasNear || m.userId === state.me.id)) scrollBottom();
  }

  const nearBottom = () => {
    const b = $("#messages");
    return b.scrollHeight - b.scrollTop - b.clientHeight < 120;
  };
  function scrollBottom(force) {
    const b = $("#messages");
    requestAnimationFrame(() => {
      b.scrollTop = b.scrollHeight;
    });
    void force;
  }

  /* ------------------------------------------------------------ soạn + gửi tin (optimistic UI) */
  function initEditor() {
    if (quill) return;
    quill = new Quill("#editor", {
      theme: "snow",
      placeholder: "Hãy gửi một lời nhắn…",
      formats: ["bold", "italic", "list", "link"],
      modules: {
        toolbar: "#toolbar",
        keyboard: {
          bindings: {
            send: {
              key: "Enter",
              shiftKey: false,
              handler(range, ctx) {
                if (ctx.format.list) return true;
                sendMessage();
                return false;
              },
            },
            sendCtrl: {
              key: "Enter",
              ctrlKey: true,
              handler() {
                sendMessage();
                return false;
              },
            },
          },
        },
      },
    });
  }

  /** Quill 2 xuất bullet list dạng <ol><li data-list="bullet">; chuyển về <ul>/<ol> chuẩn. */
  function editorHtml() {
    const doc = new DOMParser().parseFromString(
      quill.getSemanticHTML(),
      "text/html",
    );
    const out = document.createElement("div");
    for (const node of [...doc.body.childNodes]) {
      if (node.nodeName === "OL" || node.nodeName === "UL") {
        let cur = null,
          curType = null;
        for (const li of node.children) {
          const type =
            li.getAttribute("data-list") === "bullet" || node.nodeName === "UL"
              ? "UL"
              : "OL";
          if (type !== curType) {
            cur = document.createElement(type.toLowerCase());
            out.appendChild(cur);
            curType = type;
          }
          const nli = document.createElement("li");
          nli.innerHTML = li.innerHTML;
          cur.appendChild(nli);
        }
      } else out.appendChild(node.cloneNode(true));
    }
    out.querySelectorAll("p").forEach((p) => {
      if (!p.textContent.replace(/ /g, " ").trim() && !p.querySelector("br"))
        p.remove();
    });
    return out.innerHTML.replace(/<p><br><\/p>/g, "").trim();
  }

  function clearDraft() {
    if (quill) quill.setContents([]);
    clearAttach();
  }

  // Nháp theo từng phòng (bộ nhớ của tab): đổi phòng rồi quay lại vẫn còn chữ + ảnh đã tải lên
  function saveDraft(roomId) {
    if (!quill) return;
    const hasText = quill.getText().trim().length > 0;
    if (!hasText && !state.attach) {
      state.drafts.delete(roomId);
      return;
    }
    state.drafts.set(roomId, {
      delta: quill.getContents(),
      attach: state.attach,
    });
  }
  function restoreDraft(roomId) {
    const d = state.drafts.get(roomId);
    if (!d || !quill) return;
    quill.setContents(d.delta);
    if (d.attach) {
      state.attach = d.attach;
      $("#attach-preview").classList.remove("hidden");
      $("#attach-img").src = d.attach.url;
      $("#attach-status").textContent = "Ảnh đã sẵn sàng 🖼️";
    }
  }

  function sendMessage() {
    if (!state.current) return;
    if (state.uploading) return toast("Ảnh đang tải lên, đợi một chút nhé…");
    const text = quill.getText().trim();
    if (!text && !state.attach) return;
    const entry = {
      clientMessageId: uuid(),
      roomId: state.current.roomId,
      html: text ? editorHtml() : "",
      imageId: state.attach ? state.attach.id : null,
      imageUrl: state.attach ? state.attach.url : null,
      status: "sending",
      timer: null,
    };
    state.pending.set(entry.clientMessageId, entry);
    renderPending(entry);
    quill.setContents([]);
    clearAttach();
    quill.focus();
    state.drafts.delete(entry.roomId);
    trySend(entry);
  }

  function renderPending(entry) {
    let node = entry.node;
    if (!node) {
      node = buildMessageNode(
        {
          userId: state.me.id,
          displayName: state.me.name,
          content: entry.html,
          image: entry.imageUrl ? { url: entry.imageUrl } : null,
          createdAt: new Date().toISOString(),
        },
        entry,
      );
      node.dataset.pending = entry.clientMessageId;
      entry.node = node;
      $("#msg-list").appendChild(node);
      scrollBottom();
    }
    node.classList.toggle("pending", entry.status === "sending");
    node.classList.toggle("failed", entry.status === "failed");
    const st = node.querySelector(".meta-line .st");
    st.replaceChildren();
    if (entry.status === "sending") st.textContent = "đang gửi…";
    else {
      st.append(document.createTextNode((entry.error || "Gửi lỗi") + " · "));
      if (entry.retryable !== false) {
        const b = el("button", "retry", "gửi lại");
        b.type = "button";
        b.onclick = () => trySend(entry);
        st.appendChild(b);
        st.append(document.createTextNode(" · "));
      }
      const x = el("button", "retry", "xóa");
      x.type = "button";
      x.onclick = () => removePending(entry.clientMessageId);
      st.appendChild(x);
    }
  }

  function trySend(entry) {
    entry.status = "sending";
    entry.error = null;
    entry.retryable = true;
    renderPending(entry);
    clearTimeout(entry.timer);
    const ok = sendWs({
      type: "send",
      roomId: entry.roomId,
      clientMessageId: entry.clientMessageId,
      html: entry.html,
      imageId: entry.imageId,
    });
    if (!ok) return failPending(entry, "Mất kết nối");
    // không nhận được ack trong 12s => báo lỗi (giữ nguyên clientMessageId để retry không bị trùng)
    entry.timer = setTimeout(() => {
      if (entry.status === "sending")
        failPending(entry, "Chưa nhận được xác nhận");
    }, 12000);
  }

  function failPending(entry, error, retryable = true) {
    clearTimeout(entry.timer);
    entry.status = "failed";
    entry.error = error;
    entry.retryable = retryable;
    renderPending(entry);
  }

  function removePending(cmid) {
    const e = state.pending.get(cmid);
    if (!e) return;
    clearTimeout(e.timer);
    if (e.node) e.node.remove();
    state.pending.delete(cmid);
  }

  function onAck(m) {
    // Chỉ báo "đã gửi" khi có ack mang ID do server cấp
    removePending(m.clientMessageId);
    if (state.current && m.message.roomId === state.current.roomId)
      addMessage(m.message, true);
  }

  function onWsError(m) {
    const p = m.clientMessageId && state.pending.get(m.clientMessageId);
    if (p) {
      const retryable = ["DB_ERROR", "RATE_LIMITED", "NOT_IN_ROOM"].includes(
        m.code,
      );
      failPending(p, m.message, retryable);
      if (m.code === "NOT_IN_ROOM" && state.current)
        sendWs({ type: "join", roomId: state.current.roomId });
    } else toast(m.message);
  }

  /* ------------------------------------------------------------ ảnh đính kèm (upload qua HTTP) */
  async function uploadImage(file, kind) {
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type))
      throw new Error("Chỉ nhận ảnh JPEG, PNG, WebP hoặc GIF.");
    if (file.size > MAX_IMG) throw new Error("Ảnh vượt quá 5 MB.");
    let res;
    try {
      res = await fetch(`/api/uploads?kind=${kind}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
    } catch {
      throw new Error("Upload lỗi: mất kết nối.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || "Upload thất bại.");
    return data;
  }

  /** Đính kèm 1 ảnh (từ file chọn, hoặc dán từ clipboard): hiện xem trước, upload, giữ id để gửi cùng tin. */
  async function attachImageFile(file) {
    if (!state.current) return;
    if (state.uploading) return toast("Đang tải ảnh lên, đợi chút nhé.");
    const replacing = !!state.attach;
    state.uploading = true;
    $("#send-btn").disabled = true; // khóa nút gửi khi đang upload
    $("#attach-preview").classList.remove("hidden");
    $("#attach-img").src = URL.createObjectURL(file);
    $("#attach-status").textContent = "Đang tải ảnh lên…";
    try {
      const r = await uploadImage(file, "message");
      state.attach = { id: r.imageId, url: r.url };
      $("#attach-status").textContent = "Ảnh đã sẵn sàng 🖼️";
      if (replacing) toast("Mỗi tin gửi được 1 ảnh thôi nên mình đã đổi sang ảnh mới nhé.");
    } catch (e) {
      clearAttach();
      toast(e.message); // nội dung đang soạn trong editor vẫn giữ nguyên
    } finally {
      state.uploading = false;
      $("#send-btn").disabled = false;
    }
  }

  async function onPickImage() {
    const input = $("#file-input");
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    await attachImageFile(file);
  }

  /** Dán ảnh (Ctrl+V) vào ô soạn tin: ảnh copy từ web, ảnh chụp màn hình, ảnh copy từ app khác... */
  function onPasteImage(e) {
    const cd = e.clipboardData;
    if (!cd) return;
    let file = null;
    for (const it of cd.items || []) {
      if (it.kind === "file" && it.type.startsWith("image/")) {
        file = it.getAsFile();
        if (file) break;
      }
    }
    if (!file) return; // không có ảnh -> để Quill dán chữ như bình thường
    e.preventDefault();
    e.stopPropagation();
    // Clipboard vừa có ảnh vừa có chữ (copy từ Word/trang web): vẫn dán phần chữ
    const text = cd.getData("text/plain");
    if (text && text.trim() && quill) {
      const range = quill.getSelection(true);
      quill.insertText(range.index, text, "user");
      quill.setSelection(range.index + text.length, 0, "silent");
    }
    attachImageFile(file);
  }

  function clearAttach() {
    state.attach = null;
    $("#attach-preview").classList.add("hidden");
    $("#attach-img").removeAttribute("src");
  }

  /* ------------------------------------------------------------ nền phòng chat */
  const PRESET_CLASSES = [
    "bg-default",
    "bg-sunny",
    "bg-peach",
    "bg-mint",
    "bg-sky",
    "bg-lilac",
    "bg-dots",
    "bg-image",
  ];
  function applyBackground(bg) {
    const box = $("#stage");
    box.classList.remove(...PRESET_CLASSES);
    box.style.backgroundImage = "";
    if (bg && bg.type === "preset") box.classList.add("bg-" + bg.value);
    else if (bg && bg.type === "image") {
      box.classList.add("bg-image");
      box.style.backgroundImage = `url("${bg.value}")`;
    } else box.classList.add("bg-default");
    document.querySelectorAll("#presets .sw").forEach((b) => {
      b.classList.toggle(
        "sel",
        (bg && bg.type === "preset" && b.dataset.bg === bg.value) ||
          ((!bg || bg.type === "default") && b.dataset.bg === "default"),
      );
    });
  }

  async function loadBackground() {
    const roomId = state.current.roomId;
    applyBackground(null);
    try {
      const { background, doodle: strokes } = await api(
        `/rooms/${roomId}/settings`,
      );
      if (state.current && state.current.roomId === roomId) {
        applyBackground(background);
        setDoodle(strokes);
      }
    } catch {
      /* giữ nền mặc định */
    }
  }

  async function saveBackground(payload) {
    const msg = $("#bg-msg");
    msg.className = "form-msg";
    msg.textContent = "";
    try {
      const { background } = await api(
        `/rooms/${state.current.roomId}/settings`,
        { method: "PUT", json: payload },
      );
      applyBackground(background);
      msg.className = "form-msg ok";
      msg.textContent = "Đã đổi nền 💗";
    } catch (e) {
      msg.className = "form-msg err";
      msg.textContent = e.message;
    }
  }

  async function onPickBackground() {
    const input = $("#bg-file");
    const file = input.files[0];
    input.value = "";
    if (!file) return;
    const msg = $("#bg-msg");
    msg.className = "form-msg";
    msg.textContent = "Đang tải ảnh nền…";
    try {
      const r = await uploadImage(file, "background");
      await saveBackground({ imageId: r.imageId });
    } catch (e) {
      msg.className = "form-msg err";
      msg.textContent = e.message;
    }
  }

  /* ------------------------------------------------------------ mở/đóng khung kết bạn */
  function toggleTools() {
    const panel = $("#tools");
    const open = panel.classList.contains("collapsed"); // đang đóng => sẽ mở
    panel.classList.toggle("collapsed", !open);
    panel.inert = !open;
    $("#me-toggle").setAttribute("aria-expanded", String(open));
    if (open) setTimeout(() => $("#add-email").focus(), 320);
  }

  /* ------------------------------------------------------------ vẽ rồi gửi (kiểu Instagram) */
  const COLORS = [
    "#ff3d8b",
    "#ff8a1f",
    "#ffd400",
    "#2ecc71",
    "#2bb3ff",
    "#7a4dff",
    "#5a2850",
    "#ffffff",
    "#000000",
  ];
  const draw = {
    ctx: null,
    color: COLORS[0],
    size: 6,
    erase: false,
    active: false,
    last: null,
    history: [],
    dirty: false,
  };

  function paintPaper() {
    const c = $("#draw-canvas");
    draw.ctx.fillStyle = "#ffffff";
    draw.ctx.fillRect(0, 0, c.width, c.height);
  }

  function resetDrawing() {
    paintPaper();
    draw.history = [];
    draw.dirty = false;
  }

  function setDrawTool(erase) {
    draw.erase = erase;
    $("#draw-pen").classList.toggle("sel", !erase);
    $("#draw-eraser").classList.toggle("sel", erase);
  }

  function pickColor(color) {
    draw.color = color;
    setDrawTool(false);
    document
      .querySelectorAll("#draw-colors button")
      .forEach((b) => b.classList.toggle("sel", b.dataset.c === color));
    $("#draw-color-pick").value = /^#[0-9a-f]{6}$/i.test(color)
      ? color
      : "#ff3d8b";
  }

  function canvasPos(e) {
    const c = $("#draw-canvas");
    const r = c.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (c.width / r.width),
      y: (e.clientY - r.top) * (c.height / r.height),
    };
  }

  function strokeStyle() {
    const { ctx } = draw;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = draw.erase ? "#ffffff" : draw.color;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = draw.size;
  }

  function initDraw() {
    const c = $("#draw-canvas");
    draw.ctx = c.getContext("2d", { willReadFrequently: true });
    resetDrawing();

    const box = $("#draw-colors");
    for (const col of COLORS) {
      const b = el("button");
      b.type = "button";
      b.dataset.c = col;
      b.style.background = col;
      b.setAttribute("aria-label", "Màu " + col);
      b.onclick = () => pickColor(col);
      box.appendChild(b);
    }
    pickColor(COLORS[0]);
    setDrawTool(false);

    c.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button > 0) return;
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      draw.history.push(draw.ctx.getImageData(0, 0, c.width, c.height)); // để hoàn tác
      if (draw.history.length > 15) draw.history.shift();
      draw.active = true;
      draw.dirty = true;
      const p = canvasPos(e);
      draw.last = p;
      strokeStyle();
      draw.ctx.beginPath();
      draw.ctx.arc(p.x, p.y, draw.size / 2, 0, Math.PI * 2);
      draw.ctx.fill(); // chạm 1 cái ra 1 chấm
      draw.ctx.beginPath();
      draw.ctx.moveTo(p.x, p.y);
    });
    c.addEventListener("pointermove", (e) => {
      if (!draw.active) return;
      e.preventDefault();
      const p = canvasPos(e);
      const l = draw.last;
      const mid = { x: (l.x + p.x) / 2, y: (l.y + p.y) / 2 }; // làm mượt nét vẽ
      strokeStyle();
      draw.ctx.quadraticCurveTo(l.x, l.y, mid.x, mid.y);
      draw.ctx.stroke();
      draw.ctx.beginPath();
      draw.ctx.moveTo(mid.x, mid.y);
      draw.last = p;
    });
    const end = () => {
      draw.active = false;
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
    c.addEventListener("pointerleave", end);

    $("#draw-size").oninput = (e) => {
      draw.size = Number(e.target.value);
    };
    $("#draw-color-pick").oninput = (e) => pickColor(e.target.value);
    $("#draw-pen").onclick = () => setDrawTool(false);
    $("#draw-eraser").onclick = () => setDrawTool(true);
    $("#draw-undo").onclick = () => {
      const h = draw.history.pop();
      if (h) draw.ctx.putImageData(h, 0, 0);
      if (!draw.history.length) draw.dirty = false;
    };
    $("#draw-clear").onclick = () => {
      draw.history.push(draw.ctx.getImageData(0, 0, c.width, c.height));
      paintPaper();
      draw.dirty = false;
    };
    $("#draw-cancel").onclick = () => $("#draw-dialog").close();
    $("#draw-send").onclick = sendDrawing;
    $("#draw-btn").onclick = () => {
      if (!state.current) return;
      $("#draw-dialog").showModal();
    };
  }

  async function sendDrawing() {
    if (state.uploading) return;
    if (!state.current) return;
    if (!draw.dirty) return toast("Bạn chưa vẽ gì hết nè 🎨");
    const btn = $("#draw-send");
    btn.disabled = true;
    btn.textContent = "Đang gửi…";
    state.uploading = true;
    $("#send-btn").disabled = true;
    try {
      const blob = await new Promise((res, rej) =>
        $("#draw-canvas").toBlob(
          (b) => (b ? res(b) : rej(new Error("Không xuất được hình vẽ."))),
          "image/png",
        ),
      );
      const r = await uploadImage(blob, "message"); // dùng chung đường upload ảnh (kiểm tra ở server)
      state.attach = { id: r.imageId, url: r.url };
      state.uploading = false;
      $("#send-btn").disabled = false;
      $("#draw-dialog").close();
      resetDrawing();
      sendMessage(); // gửi luôn hình vẽ (kèm chữ đang soạn nếu có)
    } catch (e) {
      toast(e.message); // hình vẽ vẫn còn trên bảng để gửi lại
    } finally {
      state.uploading = false;
      $("#send-btn").disabled = false;
      btn.disabled = false;
      btn.textContent = "Gửi hình vẽ ➤";
    }
  }

  /* ------------------------------------------------------------ vẽ trực tiếp lên nền phòng chat */
  // Nét vẽ lưu dạng vector: { c: màu, s: cỡ nét (tỉ lệ theo chiều rộng khung), e: 1 nếu là tẩy, p: [x,y,x,y,...] (tỉ lệ theo chiều rộng) }
  // => hiển thị đúng ở mọi kích thước cửa sổ; chỉ mình bạn nhìn thấy (giống nền riêng).
  const DD_MAX_STROKES = 300,
    DD_MAX_POINTS = 20000;
  const doodle = {
    strokes: [],
    backup: null,
    mode: false,
    color: COLORS[0],
    size: 6,
    erase: false,
    cur: null,
  };
  const ddPoints = () => doodle.strokes.reduce((n, s) => n + s.p.length / 2, 0);

  function doodleResize() {
    const st = $("#stage"),
      cv = $("#doodle");
    const w = st.clientWidth,
      h = st.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    doodleRender();
  }

  function doodleRender() {
    const cv = $("#doodle"),
      ctx = cv.getContext("2d"),
      cw = cv.width;
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const s of doodle.strokes) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.globalCompositeOperation = s.e ? "destination-out" : "source-over";
      ctx.strokeStyle = s.c;
      ctx.fillStyle = s.c;
      ctx.lineWidth = Math.max(1, s.s * cw);
      const p = s.p;
      ctx.beginPath();
      if (p.length === 2) {
        ctx.arc(p[0] * cw, p[1] * cw, ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.moveTo(p[0] * cw, p[1] * cw);
        for (let i = 2; i < p.length - 2; i += 2) {
          ctx.quadraticCurveTo(
            p[i] * cw,
            p[i + 1] * cw,
            ((p[i] + p[i + 2]) / 2) * cw,
            ((p[i + 1] + p[i + 3]) / 2) * cw,
          );
        }
        ctx.lineTo(p[p.length - 2] * cw, p[p.length - 1] * cw);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function setDoodle(strokes) {
    doodle.strokes = Array.isArray(strokes) ? strokes : [];
    doodleRender();
  }

  function doodleSetUi(on) {
    doodle.mode = on;
    $("#stage").classList.toggle("drawing", on);
    $("#doodle-bar").classList.toggle("hidden", !on);
    $("#doodle-btn").classList.toggle("on", on);
    $("#doodle-btn").textContent = on ? "✖ Thoát vẽ" : "🖍️ Vẽ lên nền";
  }

  function doodleReset() {
    // đổi phòng: bỏ chế độ vẽ + xóa nét của phòng cũ (nét phòng mới tải ở loadBackground)
    doodle.cur = null;
    doodle.backup = null;
    doodleSetUi(false);
    setDoodle([]);
  }

  function doodleEnter() {
    if (!state.current) return;
    doodle.backup = JSON.parse(JSON.stringify(doodle.strokes));
    doodleSetUi(true);
    toast("Vẽ thẳng lên nền nhé! Xong thì bấm ✓ Lưu 🎨");
  }

  function doodleExit(revert) {
    if (!doodle.mode) return;
    if (revert && doodle.backup) doodle.strokes = doodle.backup;
    doodle.cur = null;
    doodle.backup = null;
    doodleSetUi(false);
    doodleRender();
  }

  async function doodleSave() {
    if (!state.current) return;
    if (doodle.strokes.length > DD_MAX_STROKES || ddPoints() > DD_MAX_POINTS)
      return toast("Hình vẽ quá phức tạp, hãy xóa bớt nhé.");
    const roomId = state.current.roomId,
      btn = $("#dd-save");
    btn.disabled = true;
    try {
      const r = await api(`/rooms/${roomId}/settings`, {
        method: "PUT",
        json: { doodle: doodle.strokes },
      });
      if (!state.current || state.current.roomId !== roomId) return;
      doodle.strokes = r.doodle;
      doodleExit(false);
      toast("Đã lưu nét vẽ trên nền 🎨");
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  function initDoodle() {
    const cv = $("#doodle");
    const box = $("#dd-colors");
    const pick = (color) => {
      doodle.color = color;
      doodle.erase = false;
      $("#dd-pen").classList.add("sel");
      $("#dd-eraser").classList.remove("sel");
      box
        .querySelectorAll("button")
        .forEach((b) => b.classList.toggle("sel", b.dataset.c === color));
      if (/^#[0-9a-f]{6}$/i.test(color)) $("#dd-color-pick").value = color;
    };
    for (const col of COLORS) {
      const b = el("button");
      b.type = "button";
      b.dataset.c = col;
      b.style.background = col;
      b.setAttribute("aria-label", "Màu " + col);
      b.onclick = () => pick(col);
      box.appendChild(b);
    }
    pick(COLORS[0]);

    const pos = (e) => {
      const r = cv.getBoundingClientRect();
      return {
        x: Math.round(((e.clientX - r.left) / r.width) * 10000) / 10000,
        y: Math.round(((e.clientY - r.top) / r.width) * 10000) / 10000,
        w: r.width,
      };
    };
    cv.addEventListener("pointerdown", (e) => {
      if (!doodle.mode || (e.button !== undefined && e.button > 0)) return;
      if (
        doodle.strokes.length >= DD_MAX_STROKES ||
        ddPoints() >= DD_MAX_POINTS
      )
        return toast("Hết chỗ vẽ rồi, hãy xóa bớt nét nhé.");
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      const p = pos(e);
      doodle.cur = {
        c: doodle.color,
        s: Math.round((doodle.size / p.w) * 10000) / 10000,
        e: doodle.erase ? 1 : 0,
        p: [p.x, p.y],
      };
      doodle.strokes.push(doodle.cur);
      doodleRender();
    });
    cv.addEventListener("pointermove", (e) => {
      if (!doodle.cur) return;
      e.preventDefault();
      const p = pos(e),
        q = doodle.cur.p,
        lx = q[q.length - 2],
        ly = q[q.length - 1];
      if (
        Math.hypot(p.x - lx, p.y - ly) * p.w < 2 ||
        ddPoints() >= DD_MAX_POINTS
      )
        return; // bỏ điểm quá sát để nhẹ dữ liệu
      q.push(p.x, p.y);
      doodleRender();
    });
    const end = () => {
      doodle.cur = null;
    };
    cv.addEventListener("pointerup", end);
    cv.addEventListener("pointercancel", end);

    $("#dd-color-pick").oninput = (e) => pick(e.target.value);
    $("#dd-size").oninput = (e) => {
      doodle.size = Number(e.target.value);
    };
    $("#dd-pen").onclick = () => {
      doodle.erase = false;
      $("#dd-pen").classList.add("sel");
      $("#dd-eraser").classList.remove("sel");
    };
    $("#dd-eraser").onclick = () => {
      doodle.erase = true;
      $("#dd-eraser").classList.add("sel");
      $("#dd-pen").classList.remove("sel");
    };
    $("#dd-undo").onclick = () => {
      doodle.strokes.pop();
      doodleRender();
    };
    $("#dd-clear").onclick = () => {
      doodle.strokes = [];
      doodleRender();
    };
    $("#dd-cancel").onclick = () => doodleExit(true);
    $("#dd-save").onclick = doodleSave;
    $("#doodle-btn").onclick = () =>
      doodle.mode ? doodleExit(true) : doodleEnter();
    new ResizeObserver(doodleResize).observe($("#stage"));
  }

  /* ------------------------------------------------------------ đổi tên hiển thị / đóng chat */
  function renameMe() {
    const dlg = $("#rename-dialog"),
      input = $("#rename-input"),
      msg = $("#rename-msg");
    input.value = state.me.name;
    msg.textContent = "";
    input.classList.remove("invalid");
    $("#rename-count").textContent = `${[...input.value].length}/40`;
    dlg.showModal();
    input.focus();
    input.select();
  }
  function initRenameDialog() {
    const dlg = $("#rename-dialog"),
      form = $("#rename-form"),
      input = $("#rename-input"),
      msg = $("#rename-msg");
    input.addEventListener("input", () => {
      $("#rename-count").textContent = `${[...input.value].length}/40`;
      msg.textContent = "";
      input.classList.remove("invalid");
    });
    $("#rename-cancel").onclick = () => dlg.close();
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close();
    }); // bấm ra ngoài để đóng
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) {
        msg.textContent = "Tên không được để trống.";
        input.classList.add("invalid");
        return input.focus();
      }
      if ([...name].length > 40) {
        msg.textContent = "Tên tối đa 40 ký tự.";
        input.classList.add("invalid");
        return;
      }
      if (name === state.me.name) return dlg.close();
      const save = $("#rename-save");
      save.disabled = true;
      try {
        const { user } = await api("/me", { method: "PUT", json: { name } });
        applyRename(user.id, user.name);
        state.me = user;
        dlg.close();
        toast("Đã đổi tên hiển thị ✨");
      } catch (err) {
        msg.textContent = err.message;
        input.classList.add("invalid");
      } finally {
        save.disabled = false;
      }
    });
  }

  function closeChat(note) {
    if (state.current) {
      // bị loại khỏi phòng: bỏ tin chờ + nháp của phòng đó
      const rid = state.current.roomId;
      for (const p of [...state.pending.values()])
        if (p.roomId === rid) removePending(p.clientMessageId);
      state.drafts.delete(rid);
    }
    state.current = null;
    doodleReset();
    $("#chat-main").classList.add("hidden");
    $("#chat-empty").classList.remove("hidden");
    $("#app-view").classList.remove("in-chat");
    if (note) toast(note);
    refreshSidebar();
  }

  /* ------------------------------------------------------------ gắn sự kiện */
  function bindUi() {
    initDoodle();
    $("#rename-btn").onclick = renameMe;
    initRenameDialog();
    $("#me-toggle").onclick = toggleTools;
    initDraw();
    $("#logout-btn").onclick = logout;
    $("#add-form").onsubmit = addFriend;
    $("#send-btn").onclick = sendMessage;
    // capture=true để chạy TRƯỚC bộ xử lý dán của Quill
    $("#editor").addEventListener("paste", onPasteImage, true);
    $("#attach-btn").onclick = () => $("#file-input").click();
    $("#file-input").onchange = onPickImage;
    $("#attach-remove").onclick = clearAttach;
    $("#older-btn").onclick = () => loadOlder().catch((e) => toast(e.message));
    $("#back-btn").onclick = () => $("#app-view").classList.remove("in-chat");
    $("#bg-btn").onclick = () => $("#bg-dialog").showModal();
    $("#bg-close").onclick = () => $("#bg-dialog").close();
    $("#bg-upload").onclick = () => $("#bg-file").click();
    $("#bg-file").onchange = onPickBackground;
    $("#presets").onclick = (e) => {
      const b = e.target.closest(".sw");
      if (!b) return;
      saveBackground(
        b.dataset.bg === "default" ? { reset: true } : { preset: b.dataset.bg },
      );
    };
    // cập nhật "offline X phút trước" định kỳ
    setInterval(() => {
      if (state.me) renderSidebar();
    }, 60000);
  }

  boot();
})();
