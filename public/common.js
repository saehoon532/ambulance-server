/* 여러 화면(보호자·이송단·관리자)이 같이 쓰는 도우미 */
(function () {
  "use strict";
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // 서버와 대화: 실패하면 서버가 보낸 오류 문구로 Error를 던짐 (e.status 에 HTTP 코드)
  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = res.status === 204 ? null : await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error((data && data.error) || `서버 오류 (${res.status})`);
      e.status = res.status;
      e.data = data;
      throw e;
    }
    return data;
  }

  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  const escapeHtml = (str) =>
    String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function formatPhone(value) {
    const d = String(value).replace(/\D/g, "").slice(0, 11);
    if (d.startsWith("02")) {
      if (d.length <= 2) return d;
      if (d.length <= 5) return `${d.slice(0, 2)}-${d.slice(2)}`;
      if (d.length <= 9) return `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}`;
      return `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}`;
    }
    if (d.length <= 3) return d;
    if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
    if (d.length <= 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
    return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  }

  function formatDateTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return String(iso).replace("T", " ");
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function ago(iso) {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
    if (s < 60) return `${s}초 전`;
    if (s < 3600) return `${Math.floor(s / 60)}분 전`;
    return `${Math.floor(s / 3600)}시간 전`;
  }

  const tel = (phone) => `tel:${String(phone || "").replace(/[^\d+]/g, "")}`;
  const mapLink = (geo) => {
    const [lat, lng] = String(geo).split(",");
    return `https://map.kakao.com/link/map/환자위치,${lat},${lng}`;
  };

  // 접수 내용 전체를 글로 정리 (수락한 이송단·관리자용)
  function summarize(r) {
    const lines = [];
    lines.push(`[구급차 이송 요청] ${r.urgency === "긴급" ? "[긴급]" : "일반"}`);
    lines.push(`접수번호: ${r.id}`);
    lines.push(`출동: ${r.when === "예약" ? "예약 " + String(r.reserveAt).replace("T", " ") : "즉시"}${r.roundTrip ? " / 왕복" : ""}`);
    lines.push("");
    lines.push("■ 환자");
    lines.push(`${r.ptName} (${r.ptSex}/${r.ptAge}세${r.ptWeight ? "/" + r.ptWeight + "kg" : ""})` + (r.guardianRide ? " · 보호자 동승" : ""));
    lines.push(`상태: ${r.ptCondition}`);
    lines.push(`의식: ${r.conscious} · 이동: ${r.mobility}`);
    if (r.equip && r.equip.length) {
      lines.push(`장비: ${r.equip.map((e) => (e === "산소" && r.o2Flow ? `산소 ${r.o2Flow}L/min` : e)).join(", ")}`);
    }
    const v = r.vitals || {};
    const vit = [v.bp && `BP ${v.bp}`, v.hr && `HR ${v.hr}`, v.spo2 && `SpO2 ${v.spo2}%`, v.bt && `BT ${v.bt}℃`].filter(Boolean);
    if (vit.length) lines.push(`활력: ${vit.join(" / ")}`);
    lines.push("");
    lines.push(`■ 출발지 (${r.fromType})`);
    lines.push(`${r.fromAddr}${r.fromDetail ? " " + r.fromDetail : ""}`);
    lines.push(`엘리베이터: ${r.elevator}`);
    if (r.fromGeo) lines.push(`위치: ${mapLink(r.fromGeo)}`);
    lines.push("");
    lines.push("■ 도착지");
    lines.push(`${r.toAddr}${r.toDept ? " / " + r.toDept : ""}${r.toTime ? " (예약 " + r.toTime + ")" : ""}`);
    lines.push("");
    lines.push(`■ 요청자: ${r.reqName} (${r.reqRelation}) ${r.reqPhone}`);
    if (r.memo) lines.push(`■ 메모: ${r.memo}`);
    if (r.fee) {
      lines.push("");
      lines.push(`■ 구급차·요금: ${feeLine(r)}`);
    }
    return lines.join("\n");
  }

  // 예상 요금 한 줄 요약 (서버가 저장한 fee 사용)
  const won = (n) => `${Math.round(Number(n) || 0).toLocaleString("ko-KR")}원`;
  function feeLine(r) {
    const f = r.fee;
    if (!f) return "";
    return [
      `${f.type}구급차`,
      f.kmKnown ? `약 ${f.km}km` : "거리 미입력(10km 이내 기준)",
      `예상 ${won(f.total)}${f.kmKnown ? "" : "~"}`,
      f.surchargeReason && `할증: ${f.surchargeReason}`,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  // 브라우저 저장소는 막혀 있을 수 있으므로 항상 try/catch
  const storage = {
    get(k, area = localStorage) {
      try {
        return area.getItem(k);
      } catch {
        return null;
      }
    },
    set(k, v, area = localStorage) {
      try {
        if (v === null || v === undefined || v === "") area.removeItem(k);
        else area.setItem(k, v);
      } catch {}
    },
  };


  // ---------- 아이콘 (선 아이콘, 같은 굵기) ----------
  const ICONS = {
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    truck: '<path d="M3 6h11v10H3zM14 9h4l3 3v4h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/>',
    save: '<path d="M20 6 9 17l-5-5"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  };
  const icon = (name, cls = "") => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ""}</svg>`;

  // ---------- 화면 모드 (밝게/어둡게) ----------
  const THEME_KEY = "ambulance:theme";
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    const b = document.getElementById("themeBtn");
    if (b) {
      b.innerHTML = icon(t === "dark" ? "sun" : "moon");
      b.setAttribute("aria-label", t === "dark" ? "밝은 화면으로" : "어두운 화면으로");
      b.title = b.getAttribute("aria-label");
    }
  }
  function initTheme() {
    let t = null;
    try { t = localStorage.getItem(THEME_KEY); } catch {}
    if (!t) t = document.documentElement.dataset.defaultTheme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    applyTheme(t);
    const b = document.getElementById("themeBtn");
    if (b) b.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch {}
    });
  }
  initTheme();

  // ---------- 연결 끊김 안내 (모든 화면) ----------
  function initOffline() {
    const bar = document.createElement("div");
    bar.className = "offline";
    bar.setAttribute("role", "status");
    bar.hidden = navigator.onLine;
    bar.innerHTML = `${icon("alert")}<span>인터넷 연결이 끊겼어요. 다시 연결되면 자동으로 이어서 확인해요.</span>`;
    const header = document.querySelector(".topbar");
    if (header) header.after(bar);
    addEventListener("offline", () => (bar.hidden = false));
    addEventListener("online", () => {
      bar.hidden = true;
      toast("인터넷이 다시 연결됐어요.");
    });
  }
  initOffline();

  window.U = { icon, $, $$, api, toast, escapeHtml, formatPhone, formatDateTime, ago, tel, mapLink, summarize, storage, won, feeLine };
})();
