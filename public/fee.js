/*
 * 구급차 이송처치료(법정요금) 계산 — 서버(Node)와 화면(브라우저)이 같이 씁니다.
 * 근거: 「응급의료에 관한 법률 시행규칙」 제11조 및 [별표 3] 이송처치료의 기준 (2026. 7. 13. 개정, 2026. 8. 14. 시행 — 부칙 제1조 단서: 공포 후 1개월 경과한 날)
 *   - 기본요금: 이송거리 10km 이내
 *   - 추가요금: 10km 초과 1km당
 *   - 할증: 평일 18:00~다음날 09:00, 토요일, 공휴일 → 기본·추가요금에 각각 20% 가산
 *   - 대기요금: 병원 도착 후 30분 경과 시부터 10분당 6,000원 (미리 알 수 없어 예상요금에는 넣지 않음)
 *   - 이송거리 = 환자가 구급차에 실제로 탑승한 거리
 *   - 공휴일 = 「관공서의 공휴일에 관한 규정」 제2조·제3조 (일요일, 국경일, 노동절, 대체공휴일 등)
 *     일요일은 요일로 자동 판단하고, 그 밖의 공휴일은 아래 HOLIDAYS 목록으로 판단합니다.
 *     목록은 우주항공청 「월력요항」(매년 6월 발표) 기준으로 해마다 새해 날짜를 추가해야 합니다.
 *     임시공휴일(제2조 제11호)·선거일은 정해지면 추가합니다.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Fee = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const TABLE = {
    // 법 제44조제1항제1호~제4호: 의료기관·이송업체 등 (이 사이트의 이송단 기준)
    provider: {
      일반: { base: 40000, perKm: 1500 },
      특수: { base: 95500, perKm: 2300 },
    },
    // 법 제44조제1항제5호: 비영리법인
    nonprofit: {
      일반: { base: 26600, perKm: 1000 },
      특수: { base: 63600, perKm: 1500 },
    },
  };
  const BASE_KM = 10;
  const SURCHARGE = 0.2;
  const WAIT_FEE = { afterMin: 30, per10Min: 6000 };
  const SOURCE = "「응급의료에 관한 법률 시행규칙」 제11조 및 [별표 3] 이송처치료의 기준 (2026. 7. 13. 개정, 2026. 8. 14. 시행)";

  // 관공서 공휴일 (일요일 제외, KST 날짜). 출처: 2027년도 월력요항(우주항공청, 2026. 6. 29. 발표)
  const HOLIDAYS = {
    "2026-12-25": "기독탄신일",
    "2027-01-01": "1월 1일",
    "2027-02-06": "설날 연휴", "2027-02-07": "설날", "2027-02-08": "설날 연휴", "2027-02-09": "대체공휴일(설날)",
    "2027-03-01": "삼일절",
    "2027-05-01": "노동절", "2027-05-03": "대체공휴일(노동절)",
    "2027-05-05": "어린이날",
    "2027-05-13": "부처님 오신 날",
    "2027-06-06": "현충일",
    "2027-07-17": "제헌절", "2027-07-19": "대체공휴일(제헌절)",
    "2027-08-15": "광복절", "2027-08-16": "대체공휴일(광복절)",
    "2027-09-14": "추석 연휴", "2027-09-15": "추석", "2027-09-16": "추석 연휴",
    "2027-10-03": "개천절", "2027-10-04": "대체공휴일(개천절)",
    "2027-10-09": "한글날", "2027-10-11": "대체공휴일(한글날)",
    "2027-12-25": "기독탄신일", "2027-12-27": "대체공휴일(기독탄신일)",
  };
  const HOLIDAYS_UNTIL = "2027-12-31"; // 이 날짜 이후는 목록에 없음 → 해마다 추가

  // 한국 시간(KST) 기준 요일·시각
  function kstParts(date) {
    const d = new Date(new Date(date).getTime() + 9 * 3600 * 1000);
    return { day: d.getUTCDay(), hour: d.getUTCHours(), ymd: d.toISOString().slice(0, 10) };
  }

  // 할증 시간대인지: 평일 18~09시, 토요일, 공휴일(일요일 포함)
  function surchargeReason(date, isHoliday) {
    const { day, hour, ymd } = kstParts(date || Date.now());
    if (day === 0) return "일요일(공휴일)";
    if (HOLIDAYS[ymd]) return HOLIDAYS[ymd].startsWith("대체공휴일") ? HOLIDAYS[ymd] : `공휴일(${HOLIDAYS[ymd]})`;
    if (isHoliday) return "공휴일";
    if (day === 6) return "토요일";
    if (hour >= 18 || hour < 9) return "야간(18시~09시)";
    return "";
  }

  /**
   * @param {object} o
   *   type: "일반" | "특수"
   *   km: 예상 이송거리 (없으면 기본요금만)
   *   at: 출동 시각 (Date/ISO, 없으면 지금)
   *   holiday: 목록에 없는 공휴일(임시공휴일 등)을 직접 알릴 때만 true. 일요일·목록 공휴일은 자동
   *   operator: "provider"(기본) | "nonprofit"
   */
  function estimate(o) {
    const type = o.type === "특수" ? "특수" : "일반";
    const rate = TABLE[o.operator === "nonprofit" ? "nonprofit" : "provider"][type];
    const kmRaw = Number(o.km);
    const km = Number.isFinite(kmRaw) && kmRaw > 0 ? kmRaw : 0;
    const extraKm = Math.max(0, Math.ceil(km - BASE_KM)); // 10km 초과분, 1km 단위 올림(추정)
    const base = rate.base;
    const extra = extraKm * rate.perKm;
    const reason = surchargeReason(o.at, o.holiday);
    const surcharge = reason ? Math.round((base + extra) * SURCHARGE) : 0;
    return {
      type,
      km,
      kmKnown: km > 0,
      extraKm,
      base,
      perKm: rate.perKm,
      extra,
      surcharge,
      surchargeReason: reason,
      total: base + extra + surcharge,
    };
  }

  const won = (n) => `${Math.round(n).toLocaleString("ko-KR")}원`;

  return { TABLE, BASE_KM, SURCHARGE, WAIT_FEE, SOURCE, HOLIDAYS, HOLIDAYS_UNTIL, estimate, surchargeReason, won };
});
