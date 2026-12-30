/* 보호자 화면: 이송 요청 접수
 * 접수하면 서버가 서울 이송단들에게 콜을 띄우고, 이 화면은 진행 상황 화면(track.html)으로 넘어갑니다. */
(function () {
  "use strict";
  const { $, $$, api, toast, escapeHtml, formatPhone, mapLink, storage, icon } = window.U;
  const form = $("#requestForm");

  // 진행 중인 접수가 있으면 바로가기 표시
  const last = storage.get("ambulance:lastTrack");
  if (last) {
    const box = $("#lastTrack");
    box.innerHTML = `${icon("clock")}<span>진행 중인 요청이 있나요? <a href="${escapeHtml(last)}">내 이송 요청 진행 상황 보기</a></span>`;
    box.hidden = false;
  }

  // ---------- 폼 동작 ----------
  $("#reqPhone").addEventListener("input", (e) => (e.target.value = formatPhone(e.target.value)));

  form.addEventListener("change", (e) => {
    if (e.target.name === "scene") applyScene(e.target.value);
    if (e.target.name === "when" || e.target.name === "scene") $("#reserveField").hidden = form.when.value !== "예약";
    if (e.target.name === "equip") {
      $("#o2Field").hidden = !$$('input[name="equip"]').some((c) => c.value === "산소" && c.checked);
    }
    e.target.classList.remove("invalid");
    const lab = e.target.closest("label.check");
    if (lab) lab.classList.remove("invalid");
    const group = e.target.closest(".field");
    if (group) group.classList.remove("invalid-group");
    clearErr(e.target);
    syncBand();
    updateProgress();
    saveDraft();
  });
  form.addEventListener("input", (e) => {
    e.target.classList.remove("invalid");
    clearErr(e.target);
    updateProgress();
    saveDraft();
  });

  // 현재 위치 (GPS)
  $("#geoBtn").addEventListener("click", () => {
    const status = $("#geoStatus");
    if (!navigator.geolocation) {
      status.textContent = "이 기기는 위치 확인을 지원하지 않습니다.";
      return;
    }
    status.textContent = "위치 확인 중…";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        const geo = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
        $("#fromGeo").value = geo;
        const mapA = `<a href="${mapLink(geo)}" target="_blank" rel="noopener">지도에서 확인</a>`;
        status.innerHTML = `좌표 첨부됨 (오차 약 ${Math.round(accuracy)}m) · ${mapA} · 주소 찾는 중…`;
        api(`/api/geocode/reverse?lat=${latitude}&lng=${longitude}`)
          .then(({ address }) => {
            const addrInput = $("#fromAddr");
            if (address && !addrInput.value.trim()) addrInput.value = address;
            status.innerHTML = `좌표 첨부됨 (오차 약 ${Math.round(accuracy)}m) · ${mapA} — 자동 입력된 주소를 꼭 확인해 주세요.`;
          })
          .catch(() => {
            status.innerHTML = `좌표 첨부됨 (오차 약 ${Math.round(accuracy)}m) · ${mapA} — 주소를 직접 적어 주세요.`;
          });
      },
      (err) => {
        status.textContent =
          err.code === err.PERMISSION_DENIED
            ? "위치 권한이 거부되었습니다. 주소를 직접 입력해 주세요."
            : "위치를 가져오지 못했습니다. 주소를 직접 입력해 주세요.";
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  const resetForm = () => {
    if (!confirm("입력한 내용을 모두 지울까요?")) return;
    form.reset();
    $("#reserveField").hidden = true;
    $("#o2Field").hidden = true;
    $("#fromGeo").value = "";
    $("#geoStatus").textContent = "";
    $$(".invalid", form).forEach((el) => el.classList.remove("invalid"));
    $$(".invalid-group", form).forEach((el) => el.classList.remove("invalid-group"));
    $$(".err:not(.warn-line)", form).forEach((el) => el.remove());
    clearDraft();
    seen.clear();
    setTimeout(() => { syncBand(); updateProgress(); openSec("s1", true); }, 0);
  };
  $$("[data-reset]").forEach((b) => b.addEventListener("click", resetForm));

  // ---------- 검증 ----------
  function labelOf(el) {
    const field = el.closest(".field");
    const lab = field && field.querySelector(":scope > label, :scope > .label");
    return lab ? (lab.firstChild.textContent || "").trim() : "";
  }
  function showErr(el, msg) {
    const host = el.closest(".field") || el.closest("label") || el;
    if (host.querySelector(":scope > .err:not(.warn-line)") || (host.nextElementSibling && host.nextElementSibling.classList.contains("err"))) return;
    const e = document.createElement("p");
    e.className = "err";
    e.innerHTML = `${icon("alert")}<span>${escapeHtml(msg)}</span>`;
    if (host.classList.contains("field")) host.appendChild(e);
    else host.after(e);
  }
  function clearErr(el) {
    const host = el.closest(".field") || el.closest("label");
    if (!host) return;
    const e = host.classList.contains("field") ? host.querySelector(":scope > .err:not(.warn-line)") : host.nextElementSibling;
    if (e && e.classList.contains("err")) e.remove();
  }
  function validate(root = form) {
    let firstBad = null;
    $$(".err:not(.warn-line)", root).forEach((el) => el.remove());
    const mark = (el, msg) => {
      el.classList.add("invalid");
      showErr(el, msg || `${labelOf(el) || "이"} 칸을 채워 주세요.`);
      if (!firstBad) firstBad = el;
    };
    $$("[required]", root).forEach((el) => {
      if (el.type === "radio") {
        if (!form[el.name].value) {
          el.closest(".field").classList.add("invalid-group");
          showErr(el, `${labelOf(el)}을 골라 주세요.`);
          if (!firstBad) firstBad = el.closest(".field");
        }
      } else if (el.type === "checkbox") {
        if (!el.checked) mark(el.closest("label"), "접수하려면 동의가 필요해요.");
      } else if (!el.value.trim()) {
        mark(el);
      }
    });
    const phoneDigits = form.reqPhone.value.replace(/\D/g, "");
    if (root.contains(form.reqPhone) && phoneDigits && (phoneDigits.length < 9 || phoneDigits.length > 11)) mark(form.reqPhone, "전화번호 자릿수를 확인해 주세요. (예: 010-1234-5678)");
    if (root.contains(form.reserveAt) && form.when.value === "예약" && !form.reserveAt.value) mark(form.reserveAt, "예약 일시를 골라 주세요.");
    updateProgress();

    if (firstBad) {
      openSec(firstBad.closest("fieldset").id); // 접힌 칸이면 펼친 뒤 보여 준다
      firstBad.scrollIntoView({ behavior: "smooth", block: "center" });
      if (firstBad.focus) firstBad.focus({ preventScroll: true });
      const n = $$(".err:not(.warn-line)", root).length;
      toast(`빠진 칸이 ${n}곳 있어요. 빨간 안내를 확인해 주세요.`);
      return false;
    }
    return true;
  }

  // ---------- 접수 ----------
  function collect() {
    const f = form;
    return {
      urgency: f.urgency.value,
      when: f.when.value,
      reserveAt: f.when.value === "예약" ? f.reserveAt.value : "",
      roundTrip: f.roundTrip.checked,
      reqName: f.reqName.value.trim(),
      reqPhone: f.reqPhone.value.trim(),
      reqRelation: f.reqRelation.value,
      ptName: f.ptName.value.trim(),
      ptAge: f.ptAge.value,
      ptSex: f.ptSex.value,
      ptWeight: f.ptWeight.value,
      guardianRide: f.guardianRide.checked,
      fromType: f.fromType.value,
      fromAddr: f.fromAddr.value.trim(),
      fromDetail: f.fromDetail.value.trim(),
      fromGeo: f.fromGeo.value,
      elevator: f.elevator.value,
      ptCondition: f.ptCondition.value.trim(),
      conscious: f.conscious.value,
      mobility: f.mobility.value,
      equip: $$('input[name="equip"]:checked').map((c) => c.value),
      o2Flow: f.o2Flow.value,
      vitals: { bp: f.bp.value.trim(), hr: f.hr.value, spo2: f.spo2.value, bt: f.bt.value },
      toAddr: f.toAddr.value.trim(),
      toDept: f.toDept.value.trim(),
      toTime: f.toTime.value,
      memo: f.memo.value.trim(),
      ambType: f.ambType.value,
      distanceKm: f.distanceKm.value,
      holiday: false,
    };
  }

  // 숫자가 굴러가듯 바뀌기 (움직임 줄이기 설정이면 바로)
  function countTo(el, target, suffix) {
    const from = Number(el.dataset.v || target);
    el.dataset.v = target;
    const fmt = (n) => `${Math.round(n).toLocaleString("ko-KR")}${suffix}`;
    if (from === target || matchMedia("(prefers-reduced-motion: reduce)").matches) return (el.textContent = fmt(target));
    cancelAnimationFrame(el._raf);
    const t0 = performance.now(), dur = 550;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(from + (target - from) * e);
      if (k < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
  }

  // ---------- 예상 요금 (법정 이송처치료) ----------
  const { estimate, won } = window.Fee;
  function departureTime() {
    if (form.when.value === "예약" && form.reserveAt.value) return new Date(form.reserveAt.value);
    return new Date();
  }
  function updateFee() {
    const f = estimate({
      type: form.ambType.value,
      km: form.distanceKm.value,
      at: departureTime(),
      holiday: false,
    });
    const rows = [
      [`${f.type}구급차 기본요금 (10km 이내)`, won(f.base)],
      f.extraKm ? [`추가 ${f.extraKm}km × ${won(f.perKm)}`, won(f.extra)] : null,
      f.surcharge ? [`할증 20% · ${f.surchargeReason}`, won(f.surcharge)] : null,
    ].filter(Boolean);
    countTo($("#stubFee"), f.total, f.kmKnown ? "원" : "원~");
    const when = form.when.value === "예약" && form.reserveAt.value ? "예약일" : "지금 출동";
    const why = f.surchargeReason ? ` · ${when} ${f.surchargeReason.replace(/\(.*\)/, "")} 할증 20%` : "";
    $("#stubLabel").textContent = `예상 요금 · ${f.kmKnown ? `${f.km}km` : "10km 이내"}${why}`;
    $("#feeBox").innerHTML = `
      <div class="fee-total"><span>예상 요금${f.kmKnown ? "" : " (10km 이내 기준)"}</span><strong>${won(f.total)}${f.kmKnown ? "" : " ~"}</strong></div>
      <ul class="fee-lines">${rows.map(([k, v]) => `<li><span>${escapeHtml(k)}</span><span>${v}</span></li>`).join("")}</ul>
      <p class="hint">실제 요금은 환자가 실제 탑승한 거리로 정산되며, 병원 도착 후 30분이 넘게 대기하면 10분당 6,000원이 더해집니다.${
        f.kmKnown ? "" : " 거리를 입력하면 더 정확해집니다."
      }</p>`;
    // 장비·의식 상태를 보고 특수구급차 권유
    // 통증에만 반응(P)·반응 없음(U)이면 119 안내 + 특수구급차 권유
    const low = /^[PU]/.test(form.conscious.value);
    $("#consciousWarn").hidden = !low;
    const heavy = $$('input[name="equip"]:checked').some((c) => c.value === "인공호흡기") || low;
    $("#ambSuggest").hidden = !(heavy && form.ambType.value !== "특수");
    $("#ambSuggest").textContent = "인공호흡기를 쓰거나 의식이 떨어진(P·U) 환자는 특수구급차가 필요할 수 있습니다.";
  }
  form.addEventListener("change", updateFee);
  form.addEventListener("input", (e) => {
    if (e.target.name === "distanceKm") {
      $("#distanceRange").value = Math.min(60, Number(e.target.value) || 0);
      updateFee();
    }
    if (e.target.id === "distanceRange") {
      const v = Number(e.target.value);
      form.distanceKm.value = v ? String(v) : "";
      updateFee();
    }
  });
  form.addEventListener("reset", () => setTimeout(updateFee, 0));
  updateFee();
  setInterval(updateFee, 60000); // 시간이 지나 야간 할증 구간에 들어가면 반영

  // 출발지·도착지가 있으면 카카오맵 길찾기로 연결 (거리 확인용)
  $("#distanceLink").addEventListener("click", (e) => {
    const from = form.fromAddr.value.trim();
    const to = form.toAddr.value.trim();
    if (from && to) e.currentTarget.href = `https://map.kakao.com/?sName=${encodeURIComponent(from)}&eName=${encodeURIComponent(to)}`;
  });

  // ---------- 접수 전 확인 시트 ----------
  const sheet = $("#confirmSheet");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    // 덜 쓴 칸이 있으면 접수 대신 그 칸으로 데려간다
    const cur = secs.find((f) => f.classList.contains("open"));
    if (cur) seen.add(cur.id);
    const next = secs.find((f) => !secDone(f));
    if (next) {
      updateProgress();
      if (next === cur || next.id === "s8") { openSec(next.id); validate(next); }
      else openSec(next.id, true);
      return;
    }
    if (!validate()) return;
    const d = collect();
    const rows = [
      ["긴급도", `${d.urgency}${d.when === "예약" ? ` · 예약 ${d.reserveAt.replace("T", " ")}` : " · 즉시 출동"}${d.roundTrip ? " · 왕복" : ""}`],
      ["환자", `${d.ptName} (${d.ptSex}/${d.ptAge}세) · ${d.mobility}`],
      ["출발", `${d.fromAddr}${d.fromDetail ? " " + d.fromDetail : ""}`],
      ["도착", d.toAddr],
      d.equip.length && ["장비", d.equip.join(", ")],
      ["연락처", `${d.reqName} ${d.reqPhone}`],
    ].filter(Boolean);
    $("#confirmList").innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join("");
    $("#confirmFee").textContent = $("#stubFee").textContent;
    $("#confirmFeeLabel").textContent = $("#stubLabel").textContent;
    $("#confirmErr").hidden = true;
    $("#confirmGo").textContent = "이송 요청 접수";
    if (sheet.showModal) sheet.showModal();
    else sheet.setAttribute("open", "");
    $("#confirmGo").focus();
  });
  $("#confirmBack").addEventListener("click", () => sheet.close());
  sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });
  $("#confirmGo").addEventListener("click", async () => {
    const go = $("#confirmGo");
    go.disabled = true;
    go.textContent = "접수 중…";
    try {
      const saved = await api("/api/requests", { method: "POST", body: collect() });
      const url = `track.html?id=${encodeURIComponent(saved.id)}&t=${encodeURIComponent(saved.trackToken)}`;
      storage.set("ambulance:lastTrack", url);
      clearDraft();
      sheet.classList.add("tear");
      setTimeout(() => (location.href = url), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 450);
    } catch (err) {
      // 실패해도 쓴 내용은 이 기기에 남아 있음 (자동 저장)
      saveDraft();
      const offline = !navigator.onLine || err instanceof TypeError;
      const box = $("#confirmErr");
      box.innerHTML = `<strong>${offline ? "인터넷 연결이 끊겨 접수하지 못했어요." : `접수하지 못했어요: ${escapeHtml(err.message)}`}</strong>
        <span>쓴 내용은 이 기기에 그대로 남아 있어요. ${offline ? "연결되면 다시 눌러 주세요." : "잠시 뒤 다시 눌러 주세요."} 급하면 바로 전화하세요.</span>
        <span class="row"><a class="btn danger sm" href="tel:119">${icon("phone")}119 신고</a></span>`;
      box.hidden = false;
      go.disabled = false;
      go.textContent = "다시 접수하기";
    }
  });

  // ---------- 긴급도 띠 색 ----------
  function syncBand() {
    document.body.dataset.urgency = form.urgency.value === "긴급" ? "긴급" : form.when.value === "예약" ? "예약" : "일반";
  }

  // ---------- 8칸 여닫기 (지금 쓸 칸 하나만 펼친다) ----------
  const secs = $$("fieldset[id^='s']", form);
  const seen = new Set(); // 한 번이라도 펼쳐 본 뒤 넘어간 칸
  const HINTS = {
    s1: "상황, 출발 시간", s2: "이름, 연락처, 환자와의 관계", s3: "이름, 나이, 성별", s4: "주소, 엘리베이터",
    s5: "증상, 의식, 이동 방법, 장비", s6: "병원명, 진료과, 예약 시간", s7: "일반 또는 특수, 이송거리", s8: "전할 말, 개인정보 동의",
  };
  function summary(id) {
    const d = collect();
    const join = (...a) => a.filter(Boolean).join(" · ");
    switch (id) {
      case "s1": return join(d.urgency === "긴급" ? "긴급" : "일반 이송", d.when === "예약" ? `예약 ${d.reserveAt.replace("T", " ")}` : "즉시 출동", d.roundTrip && "왕복");
      case "s2": return join(d.reqName, d.reqPhone, d.reqRelation);
      case "s3": return join(d.ptName, `${d.ptAge}세`, d.ptSex, d.ptWeight && `${d.ptWeight}kg`, d.guardianRide && "보호자 동승");
      case "s4": return join(`${d.fromAddr}${d.fromDetail ? " " + d.fromDetail : ""}`, `엘리베이터 ${d.elevator}`);
      case "s5": return join(d.ptCondition, `의식 ${d.conscious}`, d.mobility, d.equip.join(", "));
      case "s6": return join(d.toAddr, d.toDept, d.toTime);
      case "s7": return join(`${d.ambType}구급차`, d.distanceKm ? `${d.distanceKm}km` : "거리 미정");
      default: return join("개인정보 동의함", d.memo);
    }
  }
  // 필수 칸이 다 찼는지
  function secFilled(f) {
    if (f.id === "s1") return form.when.value !== "예약" || !!form.reserveAt.value;
    if (f.id === "s2") {
      const n = form.reqPhone.value.replace(/\D/g, "").length;
      if (n < 9 || n > 11) return false;
    }
    return $$("[required]", f).every((el) => {
      if (el.type === "radio") return !!form[el.name].value;
      if (el.type === "checkbox") return el.checked;
      return !!el.value.trim();
    });
  }
  // 기본값만 있는 칸(긴급도·요금)은 직접 보고 넘어가야 '다 쓴 칸'으로 센다
  const secDone = (f) => secFilled(f) && (seen.has(f.id) || !["s1", "s7"].includes(f.id));

  function openSec(id, move) {
    secs.forEach((f) => {
      const on = f.id === id;
      f.classList.toggle("open", on);
      $(".sec-btn", f).setAttribute("aria-expanded", String(on));
      $(".sec-b", f).hidden = !on;
    });
    updateProgress();
    if (move) {
      const f = document.getElementById(id);
      f.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      $(".sec-btn", f).focus({ preventScroll: true });
    }
  }
  function updateProgress() {
    const left = [];
    secs.forEach((f) => {
      const done = secDone(f), on = f.classList.contains("open");
      const miss = !done && !on && (seen.has(f.id) || !!$(".err:not(.warn-line)", f));
      if (!done) left.push(f);
      f.classList.toggle("done", done);
      f.classList.toggle("miss", miss);
      $(".sec-sum", f).textContent = done && !on ? summary(f.id) : HINTS[f.id];
      $(".sec-st", f).textContent = on ? "작성 중" : done ? "고치기" : miss ? "덜 썼어요" : "";
    });
    const n = secs.length - left.length;
    $("#progBar").style.width = `${(n / secs.length) * 100}%`;
    $("#stubProg").textContent = left.length ? `${secs.length}칸 중 ${n}칸 썼어요` : "모두 썼어요";
    $("#stubLeft").textContent = left.length ? `남은 칸: ${left.map((f) => f.dataset.short).join(", ")}` : "내용을 확인하고 접수하세요.";
    // 지금 칸만 마치면 끝나는 경우도 '접수하기'
    const rest = left.filter((f) => !(f.classList.contains("open") && secFilled(f)));
    $("#ctaBtn").textContent = rest.length ? "이어서 쓰기" : "접수하기";
  }
  secs.forEach((f) =>
    $(".sec-btn", f).addEventListener("click", () => {
      const cur = secs.find((x) => x.classList.contains("open"));
      if (cur) seen.add(cur.id);
      openSec(f === cur ? null : f.id, f !== cur);
    })
  );
  $$(".next[data-next]", form).forEach((b) =>
    b.addEventListener("click", () => {
      seen.add(b.closest("fieldset").id);
      openSec(b.dataset.next, true);
    })
  );

  // ---------- 자동 저장 (이 기기에만, 12시간) ----------
  const DRAFT_KEY = "ambulance:draft";
  let saveT = null;
  function saveDraft() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const data = {};
      $$("input, select, textarea", form).forEach((el) => {
        if (!el.name || el.name === "consent" || el.type === "hidden") return;
        if (el.type === "radio") { if (el.checked) data[el.name] = el.value; }
        else if (el.type === "checkbox") { (data[el.name] = data[el.name] || []); if (el.checked) data[el.name].push(el.value); }
        else data[el.name] = el.value;
      });
      storage.set(DRAFT_KEY, JSON.stringify({ at: Date.now(), data }));
      const note = $("#savedNote");
      note.innerHTML = `${icon("save")}<span>작성 중인 내용을 이 기기에만 임시 저장했어요. 접수하면 지워져요.</span>`;
      note.hidden = false;
    }, 500);
  }
  function clearDraft() {
    clearTimeout(saveT);
    storage.set(DRAFT_KEY, null);
    $("#savedNote").hidden = true;
  }
  function loadDraft() {
    let d = null;
    try { d = JSON.parse(storage.get(DRAFT_KEY) || "null"); } catch {}
    if (!d || Date.now() - d.at > 12 * 3600 * 1000) return storage.set(DRAFT_KEY, null);
    const data = d.data || {};
    $$("input, select, textarea", form).forEach((el) => {
      if (!(el.name in data)) return;
      const v = data[el.name];
      if (el.type === "radio") el.checked = el.value === v;
      else if (el.type === "checkbox") el.checked = Array.isArray(v) ? v.includes(el.value) : false;
      else el.value = v;
    });
    if (!("scene" in data)) form.scene.value = form.urgency.value === "긴급" ? "urgent" : form.when.value === "예약" ? "reserve" : "transfer";
    if (data.reqName || data.ptName || data.fromAddr) seen.add("s1");
    // 예전 저장본의 값이 지금 선택지에 없으면 기본값으로 (예: 옛 의식 상태 '명료' → 'A(명료)')
    ["conscious", "mobility"].forEach((n) => {
      if (!form[n].value) { const first = form.querySelector(`input[name="${n}"][checked]`) || form.querySelector(`input[name="${n}"]`); if (first) first.checked = true; }
    });
    $("#reserveField").hidden = form.when.value !== "예약";
    $("#o2Field").hidden = !$$('input[name="equip"]').some((c) => c.value === "산소" && c.checked);
    const note = $("#savedNote");
    note.innerHTML = `${icon("save")}<span>지난번에 쓰던 내용을 불러왔어요. 처음부터 쓰려면 '처음부터 다시 쓰기'를 누르세요.</span>`;
    note.hidden = false;
  }
  // ---------- 상황 고르기 → 긴급도·출동 시간 채우기 ----------
  const SCENES = {
    urgent: { urgency: "긴급", when: "즉시" },
    transfer: { urgency: "일반", when: "즉시" },
    reserve: { urgency: "일반", when: "예약" },
  };
  function applyScene(key) {
    const sc = SCENES[key];
    if (!sc) return;
    form.urgency.value = sc.urgency;
    form.when.value = sc.when;
  }

  loadDraft();
  $("#distanceRange").value = Math.min(60, Number(form.distanceKm.value) || 0);
  syncBand();
  updateFee();
  // 처음엔 1번 칸, 쓰던 내용이 있으면 덜 쓴 첫 칸을 펼친다. 주소 끝에 #s2처럼 적혀 있으면 그 칸
  const hashSec = secs.find((f) => `#${f.id}` === location.hash);
  openSec((hashSec || secs.find((f) => !secDone(f)) || secs[0]).id);
  addEventListener("hashchange", () => {
    const f = secs.find((x) => `#${x.id}` === location.hash);
    if (f) openSec(f.id, true);
  });

  // ---------- 응급실 실시간 남은 병상 (우리 서버 → 국립중앙의료원) ----------
  const SIDO = [
    "서울특별시", "부산광역시", "대구광역시", "인천광역시", "광주광역시", "대전광역시",
    "울산광역시", "세종특별자치시", "경기도", "강원특별자치도", "충청북도", "충청남도",
    "전북특별자치도", "전라남도", "경상북도", "경상남도", "제주특별자치도",
  ];
  $("#erSido").innerHTML = SIDO.map((s) => `<option>${s}</option>`).join("");

  $(".er-box").addEventListener("toggle", (e) => {
    if (!e.target.open || $("#erSigungu").value) return;
    const addr = $("#fromAddr").value;
    const gu = addr.match(/(\S+[구군])(?=\s|,|$)/) || addr.match(/(\S+시)(?=\s|,|$)/);
    if (gu) $("#erSigungu").value = gu[1].replace(/,$/, "");
    const sido = SIDO.find((s) => addr.includes(s) || addr.startsWith(s.slice(0, 2)));
    if (sido) $("#erSido").value = sido;
  });

  async function searchEr() {
    const status = $("#erStatus");
    const box = $("#erList");
    status.textContent = "조회 중…";
    box.innerHTML = "";
    try {
      const qs = new URLSearchParams({ sido: $("#erSido").value, sigungu: $("#erSigungu").value.trim() });
      const list = await api(`/api/er/beds?${qs}`);
      if (!list.length) {
        status.textContent = "해당 지역에 조회된 응급실이 없습니다. 구·시·군 이름을 확인해 주세요.";
        return;
      }
      status.textContent = `${list.length}곳 · 병원이 알려 온 시각 기준이며, 출발 전 전화로 꼭 확인하세요.`;
      box.innerHTML = list
        .map(
          (h) => `
        <li>
          <div class="er-info">
            <strong>${escapeHtml(h.name)}</strong>
            <span>${h.phone ? `<a href="tel:${escapeHtml(h.phone.replace(/[^\d]/g, ""))}">${escapeHtml(h.phone)}</a> · ` : ""}${escapeHtml(h.updatedAt)} 기준</span>
          </div>
          <span class="er-beds ${h.erBeds > 0 ? "" : "full"}">${h.erBeds > 0 ? `여유 ${h.erBeds}` : "포화"}</span>
          <button type="button" class="btn ghost sm" data-er-name="${escapeHtml(h.name)}">선택</button>
        </li>`
        )
        .join("");
    } catch (err) {
      status.textContent = err.message;
    }
  }
  $("#erBtn").addEventListener("click", searchEr);
  $("#erSigungu").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      searchEr();
    }
  });
  $("#erList").addEventListener("click", (e) => {
    const name = e.target.dataset.erName;
    if (!name) return;
    $("#toAddr").value = `${name} 응급실`;
    $("#toAddr").classList.remove("invalid");
    clearErr($("#toAddr"));
    updateProgress();
    saveDraft();
    toast(`도착지: ${name}`);
  });
})();
