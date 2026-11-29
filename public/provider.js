/* 이송단 화면: 가입 · 로그인 · 콜 받기
 * 4초마다 콜 판을 확인하고, 새 콜이 들어오면 소리·진동·알림으로 알려 줍니다.
 * "수락"을 가장 먼저 누른 이송단 1곳만 배정됩니다. */
(function () {
  "use strict";
  const { $, $$, api, toast, escapeHtml, formatPhone, formatDateTime, ago, tel, mapLink, summarize, storage, icon } = window.U;
  const fresh = new Set(); // 새로 들어와 아직 확인하지 않은 콜 (확인할 때까지 강조 유지)
  const urgCls = (c) => (c.urgency === "긴급" ? "urgent" : c.when === "예약" ? "reserve" : "normal");
  const mins = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));
  const TOKEN_KEY = "ambulance:providerToken";
  let token = storage.get(TOKEN_KEY) || "";
  let ver = null;
  let knownOpen = null; // 처음 불러온 뒤부터 새 콜 감지
  let timer = null;
  let board = { open: [], mine: [] };

  const authed = (path, opts = {}) => api(path, { ...opts, headers: { Authorization: `Bearer ${token}` } });

  function show(view) {
    ["authView", "pendingView", "boardView"].forEach((v) => ($("#" + v).hidden = v !== view));
    $("#logoutBtn").hidden = view === "authView";
  }

  // ---------- 로그인 · 가입 ----------
  $$("[data-auth]").forEach((b) =>
    b.addEventListener("click", () => {
      $$("[data-auth]").forEach((x) => x.classList.toggle("active", x === b));
      $("#loginForm").hidden = b.dataset.auth !== "login";
      $("#signupForm").hidden = b.dataset.auth !== "signup";
    })
  );
  ["#loginPhone", "#signPhone"].forEach((s) => $(s).addEventListener("input", (e) => (e.target.value = formatPhone(e.target.value))));

  function afterAuth(res) {
    token = res.token;
    storage.set(TOKEN_KEY, token);
    start();
  }

  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      afterAuth(await api("/api/providers/login", { method: "POST", body: { phone: $("#loginPhone").value, password: $("#loginPw").value } }));
      $("#loginPw").value = "";
    } catch (err) {
      toast(err.message);
    }
  });

  async function searchBiz() {
    const name = $("#bizSearch").value.trim();
    const list = $("#bizList");
    $("#bizStatus").textContent = "검색 중…";
    list.innerHTML = "";
    try {
      const rows = await api(`/api/providers/lookup?name=${encodeURIComponent(name)}`);
      $("#bizStatus").textContent = rows.length
        ? `${rows.length}곳 · 우리 업체를 선택하세요.`
        : "등록 업체 중 찾지 못했습니다. 업체명을 직접 입력해도 가입 신청은 됩니다.";
      list.innerHTML = rows
        .map(
          (c, i) => `<li><button type="button" class="biz-item" data-i="${i}">
            <strong>${escapeHtml(c.name)}</strong>
            <span>${escapeHtml(c.address)}${c.phone ? " · " + escapeHtml(c.phone) : ""} · ${escapeHtml(c.status)}${c.ambulances ? ` · 구급차 ${c.ambulances}대` : ""} · 출처: ${escapeHtml(c.source || "")}</span>
          </button></li>`
        )
        .join("");
      list.onclick = (e) => {
        const btn = e.target.closest(".biz-item");
        if (!btn) return;
        const c = rows[btn.dataset.i];
        $("#bizName").value = c.name;
        $("#mngNo").value = c.mngNo;
        $("#bizPicked").textContent = `등록 업체 선택됨 (${c.source})${c.licensedAt ? " · 인허가 " + c.licensedAt : ""} · ${c.address}${
          c.mngNo.startsWith("seoul:") ? " — 차량번호를 입력하면 이 업체 등록 차량인지도 확인합니다." : ""
        }`;
        $$(".biz-item", list).forEach((x) => x.classList.toggle("picked", x === btn));
      };
    } catch (err) {
      $("#bizStatus").textContent = `${err.message} — 업체명을 직접 입력해도 가입 신청은 됩니다.`;
    }
  }
  $("#bizSearchBtn").addEventListener("click", searchBiz);
  $("#bizSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      searchBiz();
    }
  });
  // 업체명을 손으로 고치면 선택 해제
  $("#bizName").addEventListener("input", () => {
    $("#mngNo").value = "";
    $("#bizPicked").textContent = "직접 입력: 관리자가 허가 여부를 확인한 뒤 승인합니다.";
  });

  $("#signupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      afterAuth(
        await api("/api/providers/signup", {
          method: "POST",
          body: {
            bizName: $("#bizName").value,
            mngNo: $("#mngNo").value,
            contactName: $("#contactName").value,
            vehicleNo: $("#vehicleNo").value,
            phone: $("#signPhone").value,
            password: $("#signPw").value,
          },
        })
      );
      toast("가입 신청이 접수되었습니다.");
    } catch (err) {
      toast(err.message);
    }
  });

  $("#logoutBtn").addEventListener("click", () => {
    token = "";
    storage.set(TOKEN_KEY, null);
    stopPolling();
    show("authView");
  });
  $("#recheckBtn").addEventListener("click", () => start());

  // ---------- 알림 (소리 · 진동 · 브라우저 알림) ----------
  let audioCtx = null;
  $("#alertBtn").addEventListener("click", async () => {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      await audioCtx.resume();
      beep();
    } catch {}
    if ("Notification" in window && Notification.permission === "default") {
      try {
        await Notification.requestPermission();
      } catch {}
    }
    $("#alertBtn").innerHTML = `${icon("bell")}알림 켜짐`;
    $("#alertBtn").className = "btn ghost sm";
    $("#alertBtn").disabled = true;
  });
  function beep() {
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    [0, 0.35, 0.7].forEach((t) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, now + t);
      g.gain.exponentialRampToValueAtTime(0.4, now + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.25);
      o.connect(g).connect(audioCtx.destination);
      o.start(now + t);
      o.stop(now + t + 0.3);
    });
  }
  function alertNewCalls(calls) {
    beep();
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    const c = calls[0];
    const text = `${c.urgency === "긴급" ? "[긴급] " : ""}${c.fromArea} → ${c.toArea}`;
    toast(`새 콜: ${text}`);
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        new Notification("새 이송 콜", { body: text, tag: "ambulance-call" });
      } catch {}
    }
  }

  // ---------- 콜 판 ----------
  async function poll(force) {
    try {
      const res = await authed(`/api/provider/board${!force && ver !== null ? `?ver=${ver}` : ""}`);
      $("#liveDot").classList.add("on");
      $("#liveText").textContent = `실시간 확인 중 · ${new Date().toLocaleTimeString()}`;
      if (res.unchanged) return "ok";
      ver = res.ver;
      board = res;
      $("#meLine").textContent = `${res.me.bizName} · ${res.me.contactName}`;
      const ids = res.open.map((c) => c.id);
      if (knownOpen) {
        const added = res.open.filter((c) => !knownOpen.has(c.id));
        added.forEach((c) => fresh.add(c.id));
        if (added.length) alertNewCalls(added);
      }
      knownOpen = new Set(ids);
      render();
      return "ok";
    } catch (err) {
      $("#liveDot").classList.remove("on");
      if (err.status === 401) {
        token = "";
        storage.set(TOKEN_KEY, null);
        stopPolling();
        show("authView");
        toast(err.message);
        return "auth";
      }
      if (err.status === 403) {
        stopPolling();
        showPending(err);
        return "pending";
      }
      $("#liveText").textContent = "연결이 끊겼습니다. 다시 시도 중…";
      return "error";
    }
  }

  function tagsOf(c) {
    return [
      c.stale && `${c.waitingMin}분째 대기`,
      c.when === "예약" ? `예약 ${String(c.reserveAt).replace("T", " ")}` : "즉시",
      c.mobility,
      c.conscious && `의식 ${c.conscious}`,
      ...(c.equip || []),
      c.roundTrip && "왕복",
      c.guardianRide && "보호자 동승",
      c.elevator && c.elevator !== "있음" && `엘리베이터 ${c.elevator}`,
    ].filter(Boolean);
  }

  function render() {
    if (dragging) return void (renderPending = true); // 미는 중에는 다시 그리지 않음
    renderPending = false;
    const { open, mine } = board;
    $("#openCount").textContent = open.length;
    $("#openCount").classList.toggle("zero", !open.length);
    $("#openEmpty").hidden = open.length > 0;
    $("#openList").innerHTML = open
      .map(
        (c) => `
      <article class="req ${urgCls(c)}${fresh.has(c.id) ? " fresh" : ""}${c.stale ? " stale" : ""}" data-open="${escapeHtml(c.id)}">
        <div class="req-head">
          <div>
            <strong>${c.urgency === "긴급" ? "긴급" : c.when === "예약" ? "예약" : "일반"} · ${escapeHtml(c.ptSex)}/${escapeHtml(c.ptAge)}세${c.ptWeight ? "/" + escapeHtml(c.ptWeight) + "kg" : ""}</strong>
            <span class="req-meta">${ago(c.createdAt)} 접수 · ${escapeHtml(c.fromType)}</span>
          </div>
          <div class="wait"><b>${mins(c.createdAt)}</b><span>분 대기</span></div>
        </div>
        <div class="req-route">${escapeHtml(c.fromArea)} <span class="arrow">→</span> ${escapeHtml(c.toArea)}</div>
        ${c.fee ? `<div class="fee-chip">${icon("card")}${escapeHtml(window.U.feeLine(c))}</div>` : ""}
        <div class="req-tags">${tagsOf(c).map((t) => `<span class="tag${/분째 대기$/.test(t) ? " red" : ""}">${escapeHtml(t)}</span>`).join("")}</div>
        <div class="swipe" data-swipe="${escapeHtml(c.id)}">
          <span class="fill"></span>
          <span class="lbl"><i>밀어서 수락</i></span>
          <button type="button" class="knob" aria-label="이 콜 수락하기 (밀거나 Enter)">${icon("arrow")}</button>
        </div>
      </article>`
      )
      .join("");

    const active = mine.filter((r) => r.status !== "완료" && r.status !== "취소");
    const done = mine.filter((r) => r.status === "완료" || r.status === "취소").slice(0, 5);
    const list = active.concat(done);
    $("#mineEmpty").hidden = active.length > 0;
    $("#mineList").innerHTML = list
      .map(
        (r) => `
      <article class="req mine" data-id="${escapeHtml(r.id)}">
        <div class="req-head">
          <div>
            <strong>${escapeHtml(r.ptName)}</strong>
            <span class="req-meta">${escapeHtml(r.ptSex)}/${escapeHtml(r.ptAge)}세 · ${escapeHtml(r.id)} · 배정 ${formatDateTime(r.assignedAt)}</span>
          </div>
          <span class="status status-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span>
        </div>
        <div class="req-route">${escapeHtml(r.fromAddr)} ${escapeHtml(r.fromDetail)} <span class="arrow">→</span> ${escapeHtml(r.toAddr)}</div>
        <div class="req-tags">${tagsOf(r).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</div>
        <details ${r.status === "배차완료" ? "open" : ""}><summary class="hint">전체 내용</summary><pre>${escapeHtml(summarize(r))}</pre></details>
        ${
          r.status === "완료" || r.status === "취소"
            ? ""
            : `<div class="req-actions">
          <a class="btn ghost sm" href="${tel(r.reqPhone)}">${icon("phone")}보호자 ${escapeHtml(formatPhone(r.reqPhone))}</a>
          ${r.fromGeo ? `<a class="btn ghost sm" href="${mapLink(r.fromGeo)}" target="_blank" rel="noopener">출발지 지도</a>` : ""}
          ${r.status === "배차완료" ? `<button class="btn primary sm" data-status="이송중" type="button">환자 탑승 · 이송 시작</button>` : ""}
          ${r.status === "이송중" ? `<button class="btn primary sm" data-status="완료" type="button">이송 완료</button>` : ""}
          ${r.status === "배차완료" ? `<button class="btn text sm" data-status="반납" type="button">못 가게 됨 (콜 반납)</button>` : ""}
        </div>`
        }
      </article>`
      )
      .join("");
  }

  // ---------- 밀어서 수락 (실수로 눌러 수락되는 것 방지) ----------
  let dragging = null;
  let renderPending = false;
  $("#openList").addEventListener("pointerdown", (e) => {
    const knob = e.target.closest(".knob");
    if (!knob) return;
    const sw = knob.closest(".swipe");
    if (sw.classList.contains("busy")) return;
    try { knob.setPointerCapture(e.pointerId); } catch {}
    sw.classList.remove("back");
    dragging = { sw, knob, x0: e.clientX, max: sw.clientWidth - knob.offsetWidth - 8 };
  });
  $("#openList").addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = Math.max(0, Math.min(dragging.max, e.clientX - dragging.x0));
    dragging.dx = dx;
    dragging.knob.style.transform = `translateX(${dx}px)`;
    $(".fill", dragging.sw).style.width = `${dx + 60}px`;
  });
  const endDrag = () => {
    if (!dragging) return;
    const { sw, knob, dx = 0, max } = dragging;
    dragging = null;
    if (dx < max * 0.85 && renderPending) setTimeout(render, 450);
    if (dx >= max * 0.85) {
      knob.style.transform = `translateX(${max}px)`;
      accept(sw);
    } else {
      sw.classList.add("back");
      knob.style.transform = "";
      $(".fill", sw).style.width = "";
    }
  };
  $("#openList").addEventListener("pointerup", endDrag);
  $("#openList").addEventListener("pointercancel", endDrag);
  $("#openList").addEventListener("keydown", (e) => {
    const knob = e.target.closest(".knob");
    if (knob && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      accept(knob.closest(".swipe"));
    }
  });
  $("#openList").addEventListener("click", (e) => {
    const card = e.target.closest("[data-open]");
    if (card && fresh.delete(card.dataset.open)) card.classList.remove("fresh");
  });

  async function accept(sw) {
    const id = sw.dataset.swipe;
    sw.classList.add("busy");
    $(".lbl i", sw).textContent = "수락 중…";
    try {
      await authed(`/api/provider/calls/${encodeURIComponent(id)}/accept`, { method: "POST" });
      fresh.delete(id);
      toast("배정되었습니다! 보호자에게 바로 전화해 주세요.");
      if (navigator.vibrate) navigator.vibrate(200);
    } catch (err) {
      toast(err.message);
    }
    await poll(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  $("#mineList").addEventListener("click", async (e) => {
    const status = e.target.dataset.status;
    if (!status) return;
    const id = e.target.closest(".req").dataset.id;
    if (status === "반납" && !confirm("이 콜을 반납할까요? 다른 이송단이 다시 수락할 수 있게 됩니다.")) return;
    try {
      await authed(`/api/provider/calls/${encodeURIComponent(id)}/status`, { method: "POST", body: { status } });
      toast(status === "반납" ? "콜을 반납했습니다." : `상태: ${status}`);
    } catch (err) {
      toast(err.message);
    }
    poll(true);
  });

  // ---------- 처음 온 이송단에게 한 번만 짚어 주기 (코치마크) ----------
  const COACH_KEY = "ambulance:coach:provider";
  function maybeCoach() {
    if (storage.get(COACH_KEY) || $("#boardView").hidden) return;
    const swipe = $("#openList .swipe");
    const steps = [
      { el: $("#alertBtn"), title: "먼저 소리 알림을 켜 주세요", text: "새 콜이 오면 소리·진동·알림으로 알려 드려요. 휴대폰은 한 번 눌러야 소리를 낼 수 있어요." },
      swipe
        ? { el: swipe, title: "끝까지 밀어야 수락돼요", text: "화살표를 오른쪽 끝까지 밀면 이 콜이 배정돼요. 실수로 스쳐도 수락되지 않아요. 먼저 민 1곳만 배정됩니다." }
        : { el: $("#openList").previousElementSibling, title: "대기 콜이 여기에 걸려요", text: "콜이 오면 이 아래에 태그로 걸려요. 화살표를 오른쪽 끝까지 밀어야 수락돼요." },
      { el: $("#mineList").previousElementSibling, title: "수락한 콜은 여기로 옮겨져요", text: "보호자 전화, 출발지 지도, 이송 시작·완료 단추가 이 태그에 있어요." },
    ].filter((x) => x.el);
    let i = 0;
    const spot = document.createElement("div");
    spot.className = "coach-spot";
    const tip = document.createElement("div");
    tip.className = "coach-tip";
    tip.setAttribute("role", "dialog");
    tip.setAttribute("aria-live", "polite");
    document.body.append(spot, tip);
    const done = () => {
      storage.set(COACH_KEY, "1");
      spot.remove();
      tip.remove();
      removeEventListener("resize", place);
    };
    function place() {
      const st = steps[i];
      st.el.scrollIntoView({ block: "center", behavior: "instant" }); // 부드러운 스크롤이면 위치를 재기 전에 움직여서 어긋남
      const r = st.el.getBoundingClientRect();
      Object.assign(spot.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
      const below = r.bottom + 14 + 170 < innerHeight;
      tip.style.top = `${below ? r.bottom + 14 : Math.max(12, r.top - 14 - tip.offsetHeight)}px`;
    }
    function showStep() {
      const st = steps[i];
      const last = i === steps.length - 1;
      tip.innerHTML = `<b>${escapeHtml(st.title)}</b><p>${escapeHtml(st.text)}</p>
        <div class="row"><span class="count">${i + 1} / ${steps.length}</span>
        <span><button type="button" class="btn text sm" data-c="skip">건너뛰기</button>
        <button type="button" class="btn primary sm" data-c="next">${last ? "알겠어요" : "다음"}</button></span></div>`;
      place();
      requestAnimationFrame(place);
      $('[data-c="next"]', tip).focus();
    }
    tip.addEventListener("click", (e) => {
      const c = e.target.closest("[data-c]");
      if (!c) return;
      if (c.dataset.c === "skip" || i === steps.length - 1) return done();
      i++;
      showStep();
    });
    addEventListener("resize", place);
    showStep();
  }

  // ---------- 시작 ----------
  function showPending(err) {
    const p = err.data && err.data.provider;
    show("pendingView");
    $("#pendingText").textContent = p
      ? `${p.bizName} (${formatPhone(p.phone)}) · ${p.status === "pending" ? "관리자가 허가 정보를 확인한 뒤 승인합니다." : err.message}`
      : err.message;
  }
  function stopPolling() {
    clearInterval(timer);
    timer = null;
  }
  async function start() {
    if (!token) return show("authView");
    ver = null;
    knownOpen = null;
    const result = await poll(true);
    if (result === "auth" || result === "pending") return;
    show("boardView");
    setTimeout(maybeCoach, 400);
    stopPolling();
    timer = setInterval(() => {
      if (!document.hidden) poll(false);
    }, 4000);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && timer) poll(false);
  });
  // 경과 시간("3분 전") 갱신
  setInterval(() => {
    if (!$("#boardView").hidden) render();
  }, 30000);

  start();
})();
