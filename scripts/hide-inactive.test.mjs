// 종료·휴면 CC 숨김 규칙 + 지난달 복사 / 카드 생성 제외 테스트 (예시 데이터). 실행: node --test scripts/hide-inactive.test.mjs
// 실제 DB는 건드리지 않음.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hideReason, isHiddenCreator, splitCreators, planCopyLastMonth, canCreateCard, cardShortfall, noNewWorkReason } from "../src/lib/creatorState.ts";

const cc = (name, o = {}) => ({ name, status: "active", dormant: false, contractState: "active", contractEndedOn: null, contractEnd: null, ...o });
const seina = cc("seina", { contractState: "ended", contractEndedOn: "2026-10-31", dormant: true });
const nanako = cc("nanako", { contractState: "ended", contractEndedOn: "2026-10-31", dormant: true });
const rua = cc("rua", { contractState: "ended", contractEndedOn: "2026-11-30", dormant: true });
const ryuoongEnded = cc("ryuoong", { contractState: "ended", contractEndedOn: "2026-12-31" });
const expiring = cc("merumi", { contractEnd: "2026-12-31" }); // 만료일 12/31, 아직 갱신 전 (계약중)
const momo2 = cc("momo2", { dormant: true }); // 휴면만 (계약 유지)
const hina = cc("hina");
const all = [hina, seina, nanako, rua, momo2];

test("월이 없는 화면: 계약종료·휴면은 모두 숨김", () => {
  assert.deepEqual(all.filter((c) => !isHiddenCreator(c)).map((c) => c.name), ["hina"]);
  assert.equal(hideReason(seina), "종료"); // 계약종료가 휴면보다 우선
  assert.equal(hideReason(momo2), "휴면");
  assert.equal(hideReason(hina), null);
});

test("월이 있는 화면: 계약종료는 종료한 달까지 보이고, 휴면만 켠 CC는 숨김", () => {
  const shown = (ym) => all.filter((c) => !isHiddenCreator(c, ym)).map((c) => c.name);
  assert.deepEqual(shown("2026-10"), ["hina", "seina", "nanako", "rua"]);
  assert.deepEqual(shown("2026-11"), ["hina", "rua"]);
  assert.deepEqual(shown("2026-12"), ["hina"]);
});

test("ryuoong 12/31 종료: 12월에는 보이고 1월에는 숨김", () => {
  assert.equal(isHiddenCreator(ryuoongEnded, "2026-12"), false);
  assert.equal(isHiddenCreator(ryuoongEnded, "2027-01"), true);
  assert.equal(isHiddenCreator(ryuoongEnded), true);
});

test("선택·저장된 값은 숨김 대상이어도 보이는 쪽에 남음", () => {
  const { shown, hidden } = splitCreators(all, "2026-12", (c) => c.name === "rua");
  assert.deepEqual(shown.map((c) => c.name), ["hina", "rua"]);
  assert.deepEqual(hidden.map((c) => c.name), ["seina", "nanako", "momo2"]);
});

test("지난달 복사: 대상 월에 계약이 없거나 휴면인 CC는 복사하지 않음", () => {
  const dec = [{ creatorId: "hina", quota: 2 }, ...Array.from({ length: 5 }, () => ({ creatorId: "ryuoong", quota: 1 })), { creatorId: "momo2", quota: 1 }];
  const p = planCopyLastMonth(dec, [hina, ryuoongEnded, momo2], "2027-01");
  assert.deepEqual(p.copy.map((a) => a.creatorId), ["hina"]);
  assert.deepEqual(p.excluded.map((e) => [e.name, e.count]), [["ryuoong", 5], ["momo2", 1]]);
  assert.equal(noNewWorkReason(ryuoongEnded, "2027-01"), "계약종료");
  // 12월로 복사하는 경우에는 ryuoong도 대상
  assert.equal(planCopyLastMonth([{ creatorId: "ryuoong", quota: 1 }], [ryuoongEnded], "2026-12").copy.length, 1);
});

test("만료일이 지났어도 계약중이면 복사·카드 생성·배정을 막지 않음 (갱신 전 전원 차단 방지)", () => {
  assert.equal(noNewWorkReason(expiring, "2027-01"), null);
  assert.equal(planCopyLastMonth([{ creatorId: "merumi", quota: 2 }], [expiring], "2027-01").copy.length, 1);
  assert.equal(canCreateCard([expiring], "merumi", "2027-01"), true);
});

test("카드 생성: 지금 종료·휴면인 CC는 과거 달 배정이 남아 있어도 만들지 않음", () => {
  assert.equal(canCreateCard(all, "rua", "2026-11"), false);
  assert.equal(canCreateCard(all, "nanako", "2026-10"), false);
  assert.equal(canCreateCard(all, "momo2", "2026-12"), false);
  assert.equal(canCreateCard(all, "hina", "2026-12"), true);
  assert.equal(canCreateCard(all, "모르는CC", "2026-12"), true);
  // 「일정 등록」 부족 건수: 종료·휴면 CC 몫은 blocked 로 빠짐
  const asgs = [{ creatorId: "hina", quota: 3 }, { creatorId: "rua", quota: 2 }, { creatorId: "nanako", quota: 1 }];
  const existing = { hina: 1, rua: 0, nanako: 0 };
  assert.deepEqual(cardShortfall(asgs, (n) => existing[n] ?? 0, all, "2026-10"), { gen: 2, blocked: 3 });
});
