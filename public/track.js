/* 보호자 진행 상황 화면: 5초마다 서버에 상태를 물어봅니다. */
(function () {
  "use strict";
  const { $, $$, api, toast, escapeHtml, formatPhone, formatDateTime, ago, tel, storage } = window.U;
  const qs = new URLSearchParams(location.search);
  const id = qs.get("id");
  const t = qs.get("t");
  const ORDER = ["배차대기", "배차완료", "이송중", "완료"];
  let timer = null;
  let lastStatus = null;

  if (!id || !t) {
    $("#headline").textContent = "주소가 올바르지 않습니다.";
    return;
  }
  $("#ticket").textContent = `접수번호 ${id}`;
  $("#ticketNo").textContent = id;
  $("#ticketNo").classList.remove("skel");

  async function refresh() {
    let r;
    try {
      r = await api(`/api/track/${encodeURIComponent(id)}?t=${encodeURIComponent(t)}`);
    } catch (e) {
      $("#headline").textContent = e.status === 404 ? "접수 건을 찾을 수 없습니다." : "연결이 원활하지 않습니다. 다시 시도 중…";
      if (e.status === 404) {
        storage.set("ambulance:lastTrack", null);
        return stop();
      }
      return;
    }
    render(r);
    if (r.status === "완료" || r.status === "취소") {
      storage.set("ambulance:lastTrack", null);
      stop();
    }
  }

  // 경로 선: 단계에 따라 선이 채워지고 구급차 표시가 움직임
  const ROUTE_P = { 배차대기: 0, 배차완료: 0, 이송중: 0.55, 완료: 1 };
  const short = (a) => String(a || "").replace(/^(서울특별시|서울시|서울)\s*/, "").split(/\s+/).slice(0, 3).join(" ");
  function renderRoute(r) {
    const box = $("#route");
    box.hidden = r.status === "취소";
    if (box.hidden) return;
    const path = $("#routeDone");
    const len = path.getTotalLength();
    const p = ROUTE_P[r.status] ?? 0;
    path.style.strokeDasharray = `${len}`;
    path.style.strokeDashoffset = `${len * (1 - p)}`;
    const car = $("#routeCar");
    car.toggleAttribute("hidden", r.status === "배차대기"); // SVG 요소는 .hidden 속성이 없어 attribute로
    const pt = path.getPointAtLength(len * p);
    car.style.transform = `translate(${pt.x}px, ${pt.y}px)`;
    $(".halo", car).style.display = r.status === "완료" ? "none" : "";
    $("#routeFrom").textContent = short(r.fromAddr) || "출발지";
    $("#routeTo").textContent = short(r.toAddr) || "도착지";
  }

  function render(r) {
    $("#trackCard").classList.remove("loading");
    $("#headline").classList.remove("skel");
    renderRoute(r);
    const idx = ORDER.indexOf(r.status);
    $$(".step-item").forEach((el, i) => {
      el.classList.toggle("done", r.status !== "취소" && i < idx);
      el.classList.toggle("now", r.status !== "취소" && i === idx);
    });
    $("#steps").classList.toggle("canceled", r.status === "취소");
    $("#trackCard").dataset.s = r.status;
    $("#statusPill").className = `status status-${r.status}`;
    $("#statusPill").textContent = r.status;
    $("#searching").hidden = r.status !== "배차대기";

    const head = {
      배차대기: "서울 이송단에 요청을 보냈습니다",
      배차완료: "이송단이 배정되었습니다",
      이송중: "환자를 이송하고 있습니다",
      완료: "이송이 완료되었습니다",
      취소: "요청이 취소되었습니다",
    }[r.status];
    $("#headline").textContent = head || r.status;
    $("#subline").textContent =
      r.status === "배차대기"
        ? `가장 먼저 수락한 이송단이 배정됩니다 · 접수 ${ago(r.createdAt)}`
        : r.status === "배차완료"
        ? `배정 ${formatDateTime(r.assignedAt)} · 이송단이 곧 연락드립니다`
        : "";

    // 오래 대기 중이면 안내
    $("#staleBox").hidden = !r.stale;
    if (r.stale) $("#staleTitle").textContent = `${r.waitingMin}분째 수락한 이송단이 없습니다`;

    const p = r.provider;
    $("#providerBox").hidden = !p;
    if (p) {
      $("#pvName").textContent = p.bizName;
      $("#pvMeta").innerHTML = [
        p.contactName && `담당 ${escapeHtml(p.contactName)}`,
        p.vehicleNo && `차량 ${escapeHtml(p.vehicleNo)}`,
        p.phone && escapeHtml(formatPhone(p.phone)),
      ].filter(Boolean).join(" · ");
      $("#pvCall").href = tel(p.phone);
    }

    $("#info").innerHTML = [
      ["환자", r.ptName],
      ["출동", r.when === "예약" ? `예약 ${String(r.reserveAt).replace("T", " ")}` : r.urgency === "긴급" ? "즉시 (긴급)" : "즉시"],
      ["출발", r.fromAddr],
      ["도착", r.toAddr],
      r.fee && ["예상 요금", `${window.U.feeLine(r)}\n실제 탑승 거리·대기시간으로 정산됩니다. 법정 요금 출처: 「응급의료에 관한 법률 시행규칙」 제11조 및 [별표 3] 이송처치료의 기준 (2026. 7. 13. 개정, 2026. 8. 14. 시행)`],
    ]
      .filter(Boolean)
      .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v).replace(/\n/g, "<br><small class=\"hint\">")}${v.includes("\n") ? "</small>" : ""}</dd>`)
      .join("");

    $("#cancelBtn").hidden = r.status !== "배차대기";

    // 진행 기록 (서버가 남긴 시각만)
    const tl = [
      ["접수", r.createdAt],
      ["이송단 배정", r.assignedAt],
      ["환자 탑승 · 이송 시작", r.departedAt],
      ["이송 완료", r.completedAt],
    ];
    if (r.status === "취소") tl.push(["요청 취소", r.canceledAt]);
    $("#timeline").innerHTML = tl
      .map(([k, at], i) => `<li class="${at ? "on" : ""}${k === "요청 취소" ? " cancel" : ""}"><span>${k}</span><time${at ? ` datetime="${escapeHtml(at)}"` : ""}>${at ? formatDateTime(at) : r.status === "취소" && i > 0 ? "" : "—"}</time></li>`)
      .join("");

    // 배정 뒤에는 화면 아래에 전화 단추 고정
    const showCall = !!p && (r.status === "배차완료" || r.status === "이송중");
    $("#callbar").hidden = !showCall;
    if (showCall) {
      $("#callbarBtn").href = tel(p.phone);
      $("#callbarText").textContent = `${p.bizName}에 전화하기`;
    }

    // 배정되는 순간 알림
    if (lastStatus === "배차대기" && r.status === "배차완료") {
      toast("이송단이 배정되었습니다!");
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
    lastStatus = r.status;
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  // 가족에게 공유: 휴대폰 공유 창, 안 되면 주소 복사
  $("#shareBtn").addEventListener("click", async () => {
    const data = { title: "구급차 이송 진행 상황", text: `접수번호 ${id} 이송 진행 상황`, url: location.href };
    try {
      if (navigator.share) return await navigator.share(data);
      await navigator.clipboard.writeText(location.href);
      toast("주소를 복사했어요. 이 주소를 받은 사람은 진행 상황을 볼 수 있어요.");
    } catch (e) {
      if (e && e.name === "AbortError") return;
      toast("공유하지 못했어요. 주소창의 주소를 복사해 보내 주세요.");
    }
  });

  $("#cancelBtn").addEventListener("click", async () => {
    if (!confirm("이송 요청을 취소할까요?")) return;
    try {
      await api(`/api/track/${encodeURIComponent(id)}/cancel`, { method: "POST", body: { t } });
      toast("요청을 취소했습니다.");
    } catch (e) {
      toast(e.message);
    }
    refresh();
  });

  refresh();
  timer = setInterval(() => {
    if (!document.hidden) refresh();
  }, 5000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && timer) refresh();
  });
})();
