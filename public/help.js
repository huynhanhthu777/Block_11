/* CHITCHAT-US - 📖 Hướng dẫn sử dụng: danh sách chức năng + khoanh vùng/zoom chỉ tận nơi. Chỉ thao tác DOM, không đụng logic chat. */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* view: "list" = thanh bên (danh sách bạn bè), "chat" = khung chat; tools: true/false = mở/đóng khung kết bạn */
  const FEATURES = [
    {
      icon: "💌",
      title: "Kết bạn bằng Gmail",
      desc: "Tìm bạn qua địa chỉ Gmail của họ",
      intro: "Chỉ cần biết Gmail của bạn mình là kết bạn được.",
      steps: [
        { sel: "#me-toggle", view: "list", tools: false, shape: "circle", text: "Bấm vào hình đại diện của bạn để mở khung kết bạn." },
        { sel: "#add-form", view: "list", tools: true, text: "Gõ Gmail của người bạn muốn kết bạn rồi bấm “Tìm”. Lời mời sẽ được gửi đi ngay." },
        { sel: "#req-card", view: "list", tools: true, text: "Lời mời bạn gửi và lời mời bạn nhận được nằm ở đây. Có người mời bạn thì hình đại diện sẽ hiện chấm đỏ, bấm đồng ý là thành bạn bè." },
        { sel: "#friends-card", view: "list", tools: false, text: "Khi hai bên đồng ý, người đó sẽ xuất hiện trong danh sách Bạn bè." },
      ],
    },
    {
      icon: "💬",
      title: "Nhắn tin cho bạn bè",
      desc: "Chọn một người rồi trò chuyện",
      intro: "Nhắn riêng với từng người bạn, hoặc vào phòng chung để nói chuyện cùng mọi người.",
      steps: [
        { sel: "#friends-card", view: "list", tools: false, text: "Bấm vào tên một người bạn hoặc một phòng chung để mở khung trò chuyện." },
        { sel: "#editor", view: "chat", text: "Gõ lời nhắn ở đây. Bấm Enter để gửi, muốn xuống dòng thì giữ Shift rồi bấm Enter." },
        { sel: "#send-btn", view: "chat", shape: "circle", text: "Hoặc bấm nút mũi tên này để gửi." },
      ],
    },
    {
      icon: "🟢",
      title: "Xem ai đang online",
      desc: "Biết bạn nào đang hoạt động",
      intro: "Bạn nào đang online sẽ được xếp lên đầu danh sách.",
      steps: [
        { sel: "#friends-card", view: "list", tools: false, text: "Chấm xanh cạnh tên nghĩa là bạn ấy đang online. Nếu không, mình sẽ cho biết bạn ấy offline được bao lâu rồi.", fallback: "Khi bạn có bạn bè, chấm xanh cạnh tên nghĩa là bạn ấy đang online." },
        { sel: "#head-status", view: "chat", text: "Ngay trên khung chat cũng cho biết bạn ấy đang hoạt động hay vừa offline lúc nào." },
      ],
    },
    {
      icon: "✨",
      title: "Chữ đậm, nghiêng, danh sách, liên kết",
      desc: "Làm tin nhắn đẹp và rõ hơn",
      intro: "Tin nhắn có thể in đậm, in nghiêng, gạch đầu dòng hoặc chèn đường link.",
      steps: [
        { sel: "#toolbar", view: "chat", text: "Bôi đen đoạn chữ rồi bấm B để in đậm, I để in nghiêng. Hai nút danh sách để gạch đầu dòng hoặc đánh số, nút cuối cùng để gắn đường link." },
      ],
    },
    {
      icon: "🖼️",
      title: "Gửi ảnh",
      desc: "Chọn ảnh từ máy hoặc dán ảnh vào",
      intro: "Mỗi tin nhắn gửi kèm được 1 ảnh.",
      steps: [
        { sel: "#attach-btn", view: "chat", shape: "circle", text: "Bấm nút này để chọn một ảnh từ máy của bạn." },
        { sel: "#editor", view: "chat", text: "Hoặc sao chép một ảnh (ảnh chụp màn hình cũng được) rồi bấm Ctrl+V tại ô nhắn tin, ảnh sẽ tự được đính kèm." },
        { sel: "#send-btn", view: "chat", shape: "circle", text: "Thêm vài chữ nếu muốn, rồi bấm gửi là xong!" },
      ],
    },
    {
      icon: "✏️",
      title: "Vẽ rồi gửi cho bạn",
      desc: "Vẽ nhanh một bức tranh nhỏ",
      intro: "Vẽ tay một bức tranh rồi gửi vào chat như một tấm ảnh.",
      steps: [
        { sel: "#draw-btn", view: "chat", shape: "circle", text: "Bấm nút cây bút này để mở bảng vẽ." },
        { sel: "#draw-btn", view: "chat", shape: "circle", text: "Trong bảng vẽ bạn có bút, tẩy, đổi màu, đổi cỡ nét, hoàn tác và xóa hết. Vẽ xong bấm “Gửi hình vẽ” là bạn của bạn thấy ngay." },
      ],
    },
    {
      icon: "🎨",
      title: "Đổi hình nền phòng chat",
      desc: "Chọn màu hoặc ảnh bạn thích",
      intro: "Mỗi phòng chat có thể có một nền riêng, chỉ mình bạn nhìn thấy.",
      steps: [
        { sel: "#bg-btn", view: "chat", text: "Bấm “Đổi nền” ở góc trên khung chat." },
        { sel: "#stage", view: "chat", text: "Chọn một màu có sẵn, hoặc “Chọn ảnh từ máy” để dùng ảnh của riêng bạn. Nền này chỉ hiện trên máy của bạn thôi." },
      ],
    },
    {
      icon: "🖍️",
      title: "Vẽ lên nền phòng chat",
      desc: "Trang trí nền bằng nét vẽ của bạn",
      intro: "Vẽ thẳng lên nền, các tin nhắn sẽ nằm phía trên nét vẽ.",
      steps: [
        { sel: "#doodle-btn", view: "chat", text: "Bấm “Vẽ lên nền” để bắt đầu trang trí." },
        { sel: "#stage", view: "chat", text: "Dùng ngón tay hoặc chuột vẽ ngay trên khung chat. Xong thì bấm “✓ Lưu”, chưa ưng thì bấm “Hủy”." },
      ],
    },
    {
      icon: "✎",
      title: "Đổi tên hiển thị",
      desc: "Đổi tên mà bạn bè nhìn thấy",
      intro: "Bạn có thể đặt một cái tên khác cho vui, bạn bè sẽ thấy tên mới ngay.",
      steps: [
        { sel: "#rename-btn", view: "list", tools: false, text: "Bấm vào tên của bạn (chỗ có hình cây bút nhỏ), gõ tên mới rồi bấm “Lưu tên”." },
      ],
    },
    {
      icon: "⏻",
      title: "Đăng xuất",
      desc: "Thoát khỏi tài khoản",
      intro: "Dùng khi bạn mượn máy người khác hoặc muốn nghỉ.",
      steps: [
        { sel: "#logout-btn", view: "list", tools: false, shape: "circle", text: "Bấm nút này để đăng xuất. Lần sau đăng nhập lại bằng Google là vào được." },
      ],
    },
  ];

  /* ---------------------------------------------------------------- hộp thoại danh sách */
  const dlg = $("#help-dialog");
  let current = null; // feature đang xem

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function showHome() {
    current = null;
    $("#help-detail").classList.add("hidden");
    $("#help-home").classList.remove("hidden");
  }

  function showDetail(f) {
    current = f;
    $("#help-d-title").textContent = `${f.icon} ${f.title}`;
    $("#help-d-intro").textContent = f.intro;
    const ol = $("#help-d-steps");
    ol.replaceChildren();
    f.steps.forEach((st, i) => {
      const li = el("li");
      const b = el("button", "help-step", st.text);
      b.type = "button";
      b.onclick = () => startTour(f, i);
      li.appendChild(b);
      ol.appendChild(li);
    });
    $("#help-home").classList.add("hidden");
    $("#help-detail").classList.remove("hidden");
    dlg.scrollTop = 0;
  }

  function openHelp() {
    const list = $("#help-list");
    if (!list.children.length) {
      for (const f of FEATURES) {
        const li = el("li");
        const b = el("button", "help-item");
        b.type = "button";
        b.append(el("span", "help-ico", f.icon), (() => {
          const w = el("span", "help-txt");
          w.append(el("b", "", f.title), el("small", "", f.desc));
          return w;
        })());
        b.onclick = () => showDetail(f);
        li.appendChild(b);
        list.appendChild(li);
      }
    }
    showHome();
    if (!dlg.open) dlg.showModal();
  }

  /* ---------------------------------------------------------------- khoanh vùng + zoom */
  const tour = $("#tour"), spot = $("#tour-spot"), card = $("#tour-card");
  let tf = null, ti = 0, token = 0, openedTools = false, running = false;

  const isOpenTools = () => !$("#tools").classList.contains("collapsed");
  const visible = (e) => {
    if (!e || e.closest(".hidden")) return false;
    const r = e.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };

  async function prepare(step) {
    if (step.view === "list") {
      $("#app-view").classList.remove("in-chat");
      if (step.tools !== undefined && step.tools !== isOpenTools()) {
        if (step.tools) openedTools = true;
        $("#me-toggle").click();
        await sleep(400);
      }
    } else if (step.view === "chat") {
      if (!$("#chat-main") || $("#chat-main").classList.contains("hidden")) {
        const first = $("#rooms button") || $("#friends button");
        if (first) { first.click(); await sleep(250); }
      }
      if (!$("#chat-main").classList.contains("hidden")) $("#app-view").classList.add("in-chat");
      await sleep(80);
    }
  }

  function place(rect, circle) {
    const pad = 7;
    const L = Math.max(rect.left - pad, 4), T = Math.max(rect.top - pad, 4);
    const W = Math.min(rect.width + pad * 2, innerWidth - L - 4);
    const H = Math.min(rect.height + pad * 2, innerHeight - T - 4);
    Object.assign(spot.style, {
      left: L + "px", top: T + "px", width: W + "px", height: H + "px",
      borderRadius: circle ? "50%" : "16px",
    });
    return { L, T, W, H };
  }

  function placeCard(box) {
    const cw = Math.min(340, innerWidth - 24);
    card.style.width = cw + "px";
    const ch = card.offsetHeight;
    let top;
    if (!box) top = (innerHeight - ch) / 2;
    else if (box.T + box.H + 14 + ch <= innerHeight - 8) top = box.T + box.H + 14;
    else if (box.T - 14 - ch >= 8) top = box.T - 14 - ch;
    else top = Math.max(8, innerHeight - ch - 12);
    let left = box ? box.L + box.W / 2 - cw / 2 : (innerWidth - cw) / 2;
    left = Math.min(Math.max(left, 12), innerWidth - cw - 12);
    card.style.left = left + "px";
    card.style.top = top + "px";
  }

  async function show(i) {
    const my = ++token;
    ti = i;
    const step = tf.steps[i];
    card.classList.add("busy");
    await prepare(step);
    if (my !== token) return;
    const target = $(step.sel);
    let ok = visible(target);
    if (ok) {
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
      await sleep(120);
      if (my !== token) return;
    }
    $("#tour-count").textContent = `Bước ${i + 1}/${tf.steps.length} · ${tf.icon} ${tf.title}`;
    $("#tour-text").textContent = ok ? step.text : (step.fallback || "Chỗ này chưa hiện ra lúc này. " + step.text);
    $("#tour-prev").disabled = i === 0;
    $("#tour-next").textContent = i === tf.steps.length - 1 ? "Xong ✓" : "Tiếp →";
    let box = null;
    spot.classList.toggle("none", !ok);
    if (ok) {
      const circle = step.shape === "circle";
      box = place(target.getBoundingClientRect(), circle);
    }
    card.classList.remove("busy");
    placeCard(box);
  }

  async function startTour(f, i = 0) {
    tf = f;
    if (dlg.open) dlg.close();
    running = true;
    openedTools = false;
    tour.classList.remove("hidden");
    // bắt đầu từ toàn màn hình rồi "zoom vào" chỗ cần chỉ
    spot.classList.add("no-anim");
    Object.assign(spot.style, { left: "0px", top: "0px", width: innerWidth + "px", height: innerHeight + "px", borderRadius: "0px" });
    void spot.offsetWidth;
    spot.classList.remove("no-anim");
    card.classList.add("busy");
    await show(i);
    $("#tour-next").focus({ preventScroll: true });
  }

  function endTour(backToHelp) {
    token++;
    running = false;
    tour.classList.add("hidden");
    if (openedTools && isOpenTools()) $("#me-toggle").click();
    openedTools = false;
    if (backToHelp && tf) { openHelp(); showDetail(tf); }
  }

  $("#tour-prev").onclick = () => { if (ti > 0) show(ti - 1); };
  $("#tour-next").onclick = () => (ti < tf.steps.length - 1 ? show(ti + 1) : endTour(true));
  $("#tour-stop").onclick = () => endTour(false);
  document.addEventListener("keydown", (e) => {
    if (!running) return;
    if (e.key === "Escape") { e.preventDefault(); endTour(false); }
    else if (e.key === "ArrowRight") $("#tour-next").click();
    else if (e.key === "ArrowLeft") $("#tour-prev").click();
  });
  window.addEventListener("resize", () => { if (running) show(ti); });

  /* ---------------------------------------------------------------- gắn nút */
  document.querySelectorAll(".js-help").forEach((b) => (b.onclick = openHelp));
  $("#help-back").onclick = showHome;
  $("#help-close").onclick = () => dlg.close();
  $("#help-show").onclick = () => current && startTour(current, 0);
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
})();
