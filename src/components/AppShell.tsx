"use client";
import { useCallback, useEffect, useState } from "react";
import { notFound } from "next/navigation";
import type { Session } from "@/lib/auth/session";
import { getData } from "@/lib/data";
import { t, setCurrentLang, type Lang } from "@/lib/i18n";
import { Avatar } from "./Avatar";
import { AdminView, BrandView, CreatorView, AhChannelView, BRAND_ALL, type Bundle } from "./dashboards";
import { Modal, Field, inp } from "./Modal";
import { IgLinkHandler } from "./IgConnect";
import { changePassword } from "@/lib/auth/supabaseAuth";
import { ContractRegistry } from "./ContractRegistry";
import { splitBrands } from "./BrandSelect";
import { splitCreators, hideReason } from "@/lib/creatorState";
import { getContractSummary } from "@/lib/contractRegistry/client";
import type { ContractAlert } from "@/lib/contractRegistry/types";
import { getViewerCreators } from "@/lib/insightViewer/client";
import type { Creator } from "@/lib/types";

type NavItem = [string, string];               // [key, 중분류 라벨]
type NavGroup = { group: string; items: NavItem[] }; // group="" 이면 대분류 헤더 없이 단독 노출
const VA_TOGGLE = "__toggle_hidden__"; // 어드민 전환: 「종료·휴면도 표시」 펼침 항목
const NAV: Record<string, NavGroup[]> = {
  // 운영진 메뉴: 하는 일 순서로 묶음 (화면 내용은 그대로). PR 안건·ah!channel PR 안건·PR 인박스는 「PR 안건」 화면 안의 탭.
  admin: [
    { group: "", items: [["a-matrix", "대시보드"]] },
    { group: "제작", items: [["a-assign", "배정 관리"], ["a-orient", "오리엔시트"], ["a-schedule", "제작 일정"]] },
    { group: "PR 안건", items: [["a-deals", "PR 안건"], ["a-clients", "의뢰사 관리"]] },
    { group: "크리에이터", items: [["a-roster", "크리에이터 관리"], ["a-insights", "크리에이터 인사이트"], ["a-feedback", "CC 피드백"], ["a-score", "평가"]] },
    { group: "브랜드", items: [["a-brands", "브랜드 관리"], ["a-billing", "브랜드 청구 현황"]] },
    { group: "설정", items: [["a-accounts", "계정·권한"], ["a-conn", "연동 상태"]] },
  ],
  brand: [
    { group: "", items: [["b-dash", "대시보드"]] },
    { group: "크리에이터", items: [["b-creators", "크리에이터"]] },
    { group: "콘텐츠", items: [["b-orient", "오리엔시트"], ["b-schedule", "제작 일정"], ["b-archive", "콘텐츠 아카이브"], ["b-secondary", "2차 활용"]] },
  ],
  // 크리에이터: 메뉴 5개 (PR 안건·PR 정산은 한 화면 안 탭 / 콘텐츠 아카이브는 홈 하단 「최근 게시물」, 2차 활용은 동결로 메뉴에서 숨김)
  creator: [
    { group: "", items: [["c-growth", "홈"], ["c-todo", "제작 일정"], ["c-orient", "오리엔시트"], ["c-deals", "PR 안건·정산"], ["c-profile", "내 프로필"]] },
  ],
  ahchannel: [
    { group: "", items: [["ah-dash", "대시보드"]] },
    { group: "미디어 · ah!channel", items: [["ah-audience", "오디언스"], ["ah-content", "콘텐츠"]] },
    { group: "PR", items: [["ah-deals", "PR 안건"]] },
  ],
};
// 메뉴에서만 숨긴 화면 (코드·URL은 그대로 — 메뉴 맨 아래 「숨긴 메뉴 보기」로만 접근)
const HIDDEN_NAV: Record<string, NavItem[]> = {
  admin: [["a-archive", "콘텐츠 아카이브"], ["a-secondary", "2차 활용"], ["a-risk", "계약 리스크"], ["a-revenue", "매출 대시보드"], ["a-payroll", "급여명세서"], ["a-cost", "비용 관리"]],
};
// 메뉴에는 없지만 화면 안 탭으로 들어가는 화면 (링크·뒤로가기로 열 수 있게)
const TAB_NAV: Record<string, NavItem[]> = {
  admin: [["a-deals-ah", "ah!channel PR 안건"], ["a-pr-inbox", "PR 인박스"]],
  creator: [["c-revenue", "PR 안건·정산"], ["c-content", "콘텐츠 아카이브"], ["c-secondary", "2차 활용"], ["c-calendar", "제작 일정"]],
};
// 탭 화면 → 메뉴에서 불이 켜질 항목
const TAB_PARENT: Record<string, string> = { "a-deals-ah": "a-deals", "a-pr-inbox": "a-deals", "c-revenue": "c-deals", "c-calendar": "c-todo" };
// 契約管理: 계약 열람자 3명에게만 메뉴를 붙임 (그 외 계정은 메뉴·해시 이동 모두 없음)
const CONTRACT_NAV: NavGroup = { group: "계약", items: [["a-contracts", "계약 관리"]] };
// 인사이트 열람자(insight_viewers)로 등록된 ah!channel 계정에만 붙는 메뉴 (요청서 ⑧). 그 외 계정은 메뉴·해시 이동 모두 없음
const INSIGHT_NAV: NavGroup = { group: "크리에이터", items: [["ah-insights", "크리에이터 인사이트"], ["ah-feedback", "CC 피드백"]] };
const isInsightPane = (pane: string) => INSIGHT_NAV.items.some(([k]) => k === pane);
// viewer: 운영진이면 계약 열람자, ah!channel이면 인사이트 열람자
const navGroups = (role: string, viewer: boolean): NavGroup[] => {
  if (role === "ahchannel" && viewer) return [...NAV[role], INSIGHT_NAV];
  if (role !== "admin" || !viewer) return NAV[role];
  const g = [...NAV[role]]; g.splice(g.length - 1, 0, CONTRACT_NAV); return g;
};
const flatNav = (role: string): NavItem[] => NAV[role].flatMap((g) => g.items);
const allNav = (role: string, viewer = false): NavItem[] => [...navGroups(role, viewer).flatMap((g) => g.items), ...(HIDDEN_NAV[role] ?? []), ...(TAB_NAV[role] ?? [])];
// 모바일 하단 고정 네비 — 역할별 자주 쓰는 탭. MORE_KEY = 전체 메뉴(☰) 열기
const MORE_KEY = "__more";
const BOT_NAV: Record<string, { key: string; label: string; icon: string }[]> = {
  admin: [
    { key: "a-matrix", label: "대시보드", icon: "🏠" },
    { key: "a-schedule", label: "제작 일정", icon: "🗓" },
    { key: "a-deals", label: "PR 안건", icon: "📥" },
    { key: "a-assign", label: "배정", icon: "🧩" },
    { key: MORE_KEY, label: "더보기", icon: "☰" },
  ],
  brand: [
    { key: "b-dash", label: "대시보드", icon: "🏠" },
    { key: "b-schedule", label: "제작 일정", icon: "🗓" },
    { key: "b-orient", label: "오리엔", icon: "📋" },
    { key: "b-creators", label: "크리에이터", icon: "👥" },
    { key: "b-secondary", label: "2차 활용", icon: "♻️" },
  ],
  creator: [
    { key: "c-growth", label: "홈", icon: "🏠" },
    { key: "c-todo", label: "제작 일정", icon: "🗓" },
    { key: "c-orient", label: "오리엔", icon: "📋" },
    { key: "c-deals", label: "PR", icon: "📥" },
    { key: "c-profile", label: "프로필", icon: "👤" },
  ],
  ahchannel: [
    { key: "ah-dash", label: "대시보드", icon: "🏠" },
    { key: "ah-audience", label: "오디언스", icon: "◐" },
    { key: "ah-content", label: "콘텐츠", icon: "🎬" },
    { key: "ah-deals", label: "PR 안건", icon: "📥" },
  ],
};
const botNav = (role: string, viewer: boolean) => [...(BOT_NAV[role] ?? []), ...(role === "ahchannel" && viewer ? [{ key: "ah-insights", label: "인사이트", icon: "📊" }] : [])];
// 표가 있는 관리자 화면의 PC 폭 (휴대폰은 그대로)
// - 제작 일정: 폭 제한 없음 (content-wide)
// - PR 안건·ah!channel PR 안건·의뢰사 관리·브랜드 관리·연동 상태: 최대 1440px 가운데 정렬, 표는 내용 폭만큼 (content-mid)
// - 브랜드 청구 현황: 기본 1180px 유지
// 위 화면 모두 표 머리글 13px·진하게 (content-tables)
const WIDE_PANES = new Set(["a-schedule", "a-score"]);
const MID_PANES = new Set(["a-clients", "a-deals", "a-deals-ah", "a-brands", "a-conn"]);
const TABLE_PANES = new Set(["a-schedule", "a-clients", "a-deals", "a-deals-ah", "a-brands", "a-billing"]);
const contentClass = (pane: string) => ["content", WIDE_PANES.has(pane) && "content-wide", MID_PANES.has(pane) && "content-mid", TABLE_PANES.has(pane) && "content-tables"].filter(Boolean).join(" ");

// 외부 링크 탭 — 내부 뷰(pane)가 아니라 새 탭으로 여는 바로가기. 역할별로 노출.
const AH_DASHBOARD_URL = "https://script.google.com/a/macros/81degree.com/s/AKfycbx--gbEAOE_ggageEJi7m4exIP_cAt6BBj9WtqkU5EBazPpJua5vxjhP26_QrVtFbzn0w/exec";
const EXTERNAL_NAV: Record<string, { label: string; url: string }[]> = {
  admin: [{ label: "ah!channel 대시보드 ↗", url: AH_DASHBOARD_URL }],
  ahchannel: [{ label: "ah!channel 대시보드 ↗", url: AH_DASHBOARD_URL }],
};
// 코드(BR001/CC001…) 번호순 정렬 — 코드 없으면 뒤로
const codeRank = (code?: string | null) => { const m = code?.match(/\d+/); return m ? +m[0] : Infinity; };
const byCode = (a: { code?: string | null; name: string }, b: { code?: string | null; name: string }) => codeRank(a.code) - codeRank(b.code) || a.name.localeCompare(b.name);
function genMonths(): string[] {
  const out: string[] = [];
  try {
    const cur = new Date(2026, 7, 1); const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth() + 6, 1);
    while (cur <= end) { out.push(cur.toLocaleDateString("sv-SE").slice(0, 7)); cur.setMonth(cur.getMonth() + 1); }
  } catch { /* fallback */ }
  return out.length ? out : ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01"];
}
const MONTHS = genMonths();
function defaultMonth(): string {
  let m = MONTHS[0];
  try { m = new Date().toLocaleDateString("sv-SE").slice(0, 7); } catch { }
  if (MONTHS.includes(m)) return m;
  return m < MONTHS[0] ? MONTHS[0] : MONTHS[MONTHS.length - 1];
}
const ROLE_LABEL: Record<string, string> = { admin: "관리자", brand: "브랜드", creator: "크리에이터", ahchannel: "ah!channel 에디터" };

export function AppShell({ session, onLogout, contractsPage }: { session: Session; onLogout: () => void; contractsPage?: boolean }) {
  const [d, setD] = useState<Bundle | null>(null);
  const [pane, setPane] = useState(contractsPage ? "a-contracts" : flatNav(session.role)[0][0]);
  // 계약 열람자 여부 (null = 확인 중). 열람자면 CC 보수·계약 알림도 함께 받음
  const [cViewer, setCViewer] = useState<boolean | null>(session.role === "admin" ? null : false);
  // 인사이트 열람 권한이 있는 ah!channel 계정이면 CC 목록, 아니면 null
  const [insCreators, setInsCreators] = useState<Creator[] | null>(null);
  const [cAlerts, setCAlerts] = useState<ContractAlert[]>([]);
  const [lang, setLang] = useState<Lang>("ja"); // 기본 언어: 일본어 (한국어로 전환 가능)
  const [theme, setTheme] = useState<string>("");
  const [month, setMonth] = useState(defaultMonth());
  const [navOpen, setNavOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  // 관리자 전용: 다른 브랜드/크리에이터 어드민으로 들어가 보기 (View as)
  const [viewAs, setViewAs] = useState<{ role: "brand" | "creator"; scope: string } | null>(null);
  const [vaShowAll, setVaShowAll] = useState(false); // 어드민 전환: 종료·휴면도 표시 (기본 숨김)
  // 여러 브랜드를 보는 브랜드 계정: 「全ブランド」(기본) ↔ 브랜드 1개 전환
  const myBrands = session.role === "brand" ? (session.scopes ?? [session.scope]) : [];
  const multiBrand = myBrands.length >= 2;
  const [brandSel, setBrandSel] = useState<string>(multiBrand ? BRAND_ALL : session.scope);
  // 운영진: 숨긴 메뉴 보기 (이 PC에만 기억)
  const [showHidden, setShowHidden] = useState(false);
  useEffect(() => { try { setShowHidden(localStorage.getItem("creatoros.showHidden") === "1"); } catch { } }, []);
  function toggleHidden() { setShowHidden((v) => { try { localStorage.setItem("creatoros.showHidden", v ? "0" : "1"); } catch { } return !v; }); }
  const effRole = viewAs ? viewAs.role : session.role;
  const isViewer = (session.role === "ahchannel" ? !!insCreators : cViewer === true) && !viewAs;
  const effScope = viewAs ? viewAs.scope : session.role === "brand" ? brandSel : session.scope;

  // 화면 전환 → URL 해시 반영 (공유 가능한 링크)
  const go = (key: string) => {
    setPane(key); setNavOpen(false);
    try { if (decodeURIComponent(location.hash.replace(/^#/, "")) !== key) location.hash = key; } catch { }
  };
  // 전환 시작/종료 → 해당 역할 첫 화면으로 이동, 해시 초기화
  function enterViewAs(v: { role: "brand" | "creator"; scope: string } | null) {
    setViewAs(v);
    const role = v ? v.role : session.role;
    setPane(flatNav(role)[0][0]);
    try { history.replaceState(null, "", location.pathname + location.search); } catch { }
    setNavOpen(false);
  }
  // 딥링크: URL 해시로 진입/뒤로가기 시 해당 화면 복원
  useEffect(() => {
    const keys = allNav(effRole, isViewer).map((n) => n[0]);
    const apply = () => { try { const h = decodeURIComponent(location.hash.replace(/^#/, "")); if (keys.includes(h)) setPane(h); } catch { } };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, [effRole, isViewer]);
  function copyLink() {
    try { navigator.clipboard.writeText(location.href); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { }
  }

  const [reloading, setReloading] = useState(false);
  const [reloadN, setReloadN] = useState(0); // 증가 시 현재 화면 리마운트 → 탭 자체 로드(오리엔/2차활용/계정)도 재조회
  const reload = useCallback(async () => {
    setReloading(true);
    try {
      // ah!channel 에디터는 내부 bundle을 로드하지 않음(전용 API로 격리). 빈 번들로 게이트 통과.
      if (session.role === "ahchannel") {
        setD({ brands: [], creators: [], contents: [], deals: [], contracts: [], assignments: [] }); setReloadN((n) => n + 1);
        const cc = await getViewerCreators(); // 권한이 없거나 SQL 실행 전이면 null → 지금 화면 그대로
        setInsCreators(cc); if (!cc) setPane((p) => (isInsightPane(p) ? "ah-dash" : p));
        return;
      }
      const api = getData();
      // 통합 페치(bundle)로 중복 조회 제거 + 요청 수 축소. 미지원 provider는 개별 메서드로 폴백.
      let b: Bundle;
      if (api.bundle) {
        b = await api.bundle();
      } else {
        const [brands, creators, contents, deals, contracts, assignments] = await Promise.all(
          [api.brands(), api.creators(), api.contents(), api.deals(), api.contracts(), api.assignments()]);
        b = { brands, creators, contents, deals, contracts, assignments };
      }
      // CC 보수는 creators 가 아니라 계약 관리(열람자 전용 API)에서 받아 합침. 열람자가 아니면 보수 칸 자체를 비움 → 화면은 「—」
      const sum = session.role === "admin" ? await getContractSummary() : null;
      for (const c of b.creators) {
        const fee = sum?.fees[c.id];
        if (fee) { c.fixedCost = fee.fixedAmount ?? undefined; c.fixedCostTax = fee.taxMode; c.payCycle = fee.payCycle; }
        else if (!sum) { delete c.fixedCost; delete c.fixedCostTax; delete c.payCycle; }
      }
      setCViewer(!!sum); setCAlerts(sum?.alerts ?? []);
      setD(b);
      setReloadN((n) => n + 1);
    } finally { setReloading(false); }
  }, [session.role]);
  useEffect(() => { reload(); }, [reload]);

  useEffect(() => {
    try { const l = localStorage.getItem("creatoros.lang"); if (l === "ja" || l === "ko") setLang(l); } catch { }
    try { const th = localStorage.getItem("creatoros.theme"); if (th) { setTheme(th); document.documentElement.setAttribute("data-theme", th); } } catch { }
  }, []);

  // /contracts 로 직접 들어왔는데 열람자가 아니면 404 (계약 메뉴가 있다는 것 자체를 드러내지 않음)
  if (contractsPage && (session.role !== "admin" || cViewer === false)) notFound();
  setCurrentLang(lang); // 렌더 시 전역 언어 반영 → 하위 트리의 T()가 현재 언어로 동작
  const groups = navGroups(effRole, isViewer);
  const currentLabel = allNav(effRole, isViewer).find((n) => n[0] === (TAB_PARENT[pane] ?? pane))?.[1] ?? "";
  const navActive = TAB_PARENT[pane] ?? pane;
  const hiddenItems = HIDDEN_NAV[effRole] ?? [];
  const scopeLabel = effScope === BRAND_ALL ? t("전체 브랜드", lang) : effScope;
  // 여러 브랜드 계정용 전환 선택칸 (PC·휴대폰 모두 헤더에 표시)
  const brandSwitch = multiBrand && !viewAs ? (
    <select value={brandSel} onChange={(e) => setBrandSel(e.target.value)} title={t("볼 브랜드", lang)} aria-label={t("볼 브랜드", lang)}
      style={{ fontFamily: "var(--body)", fontSize: 12.5, fontWeight: 700, padding: "0 8px", height: 34, borderRadius: 9, border: "1px solid var(--accent)", background: "var(--accent-weak)", color: "var(--accent-ink)", maxWidth: 150 }}>
      <option value={BRAND_ALL}>{t("전체 브랜드", lang)}</option>
      {myBrands.map((b) => <option key={b} value={b}>{b}</option>)}
    </select>
  ) : null;
  const titleText = t(currentLabel, lang);
  // 모바일: 긴 제목(일본어 등)은 글자를 조금 줄이고 2줄까지 허용 (PC에는 영향 없음 — CSS가 모바일 폭에서만 적용)
  const titleLong = titleText.length > 8;
  // 모바일 월 선택: ◀ ▶ 로 한 달씩 이동 + 짧은 라벨 (올해면 "11월", 다른 해면 "2027. 1월")
  const monthIdx = MONTHS.indexOf(month);
  const thisYear = new Date().getFullYear();
  const shortMonth = (m: string) => (+m.slice(0, 4) === thisYear ? "" : `${m.slice(0, 4)}. `) + `${+m.slice(5)}${t("월", lang)}`;
  // 관리자 전용 '어드민 전환' 선택 — PC 헤더와 모바일 ☰ 메뉴에서 같이 씀
  // 이번 달 기준으로 계약이 끝난 브랜드와 종료·휴면 CC는 숨기고, 맨 아래 「종료·휴면도 표시」로 펼침 (BrandSelect와 같은 방식)
  const nowYm = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
  const vaBrands = d ? splitBrands(d.brands, nowYm) : { active: [], ended: [] };
  const vaCreators = d ? splitCreators(d.creators) : { shown: [], hidden: [] };
  const vaHiddenN = vaBrands.ended.length + vaCreators.hidden.length;
  const viewAsSelect = (className: string) => session.role === "admin" && !viewAs && d ? (
    <select className={className} value="" onChange={(e) => { const v = e.target.value; if (!v) return; if (v === VA_TOGGLE) { setVaShowAll((x) => !x); return; } const i = v.indexOf(":"); enterViewAs({ role: v.slice(0, i) as "brand" | "creator", scope: v.slice(i + 1) }); }}
      style={{ fontFamily: "var(--body)", fontSize: 12.5, fontWeight: 600, padding: "0 10px", height: 34, borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)", maxWidth: 180 }} title={t("다른 어드민으로 보기", lang)}>
      <option value="">🔀 {t("어드민 전환", lang)}</option>
      <optgroup label={t("브랜드", lang)}>{[...vaBrands.active].sort(byCode).map((b) => <option key={b.id} value={"brand:" + b.name}>{b.code ? b.code + " · " : ""}{b.name}</option>)}</optgroup>
      <optgroup label={t("크리에이터", lang)}>{[...vaCreators.shown].sort(byCode).map((c) => <option key={c.id} value={"creator:" + c.name}>{c.code ? c.code + " · " : ""}{c.name}</option>)}</optgroup>
      {vaShowAll && vaBrands.ended.length > 0 && <optgroup label={t("종료된 브랜드", lang)}>{[...vaBrands.ended].sort(byCode).map((b) => <option key={b.id} value={"brand:" + b.name}>{b.code ? b.code + " · " : ""}{b.name}</option>)}</optgroup>}
      {vaShowAll && vaCreators.hidden.length > 0 && <optgroup label={t("종료·휴면 크리에이터", lang)}>{[...vaCreators.hidden].sort(byCode).map((c) => <option key={c.id} value={"creator:" + c.name}>{c.code ? c.code + " · " : ""}{c.name} ({t(hideReason(c) ?? "", lang)})</option>)}</optgroup>}
      {vaHiddenN > 0 && <option value={VA_TOGGLE}>{vaShowAll ? "☑" : "☐"} {t("종료·휴면도 표시", lang)}{vaShowAll ? "" : ` (${vaHiddenN})`}</option>}
    </select>
  ) : null;

  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme");
    const sysDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const next = cur ? (cur === "dark" ? "light" : "dark") : (sysDark ? "light" : "dark");
    document.documentElement.setAttribute("data-theme", next); setTheme(next);
    try { localStorage.setItem("creatoros.theme", next); } catch { }
  }
  function toggleLang() {
    const next: Lang = lang === "ko" ? "ja" : "ko"; setLang(next);
    try { localStorage.setItem("creatoros.lang", next); } catch { }
  }

  return (
    <div className="app">
      <div className={`nav-scrim ${navOpen ? "show" : ""}`} onClick={() => setNavOpen(false)} />
      <aside className={`sidebar ${navOpen ? "open" : ""}`}>
        <div className="brandmark"><b className="logo">81'<span>DEGREE</span></b>
          <button className="iconbtn nav-close" title={t("닫기", lang)} onClick={() => setNavOpen(false)}>✕</button></div>
        <div className="navlabel">{t(ROLE_LABEL[effRole], lang)}{viewAs ? ` · ${viewAs.scope}` : ""}</div>
        {groups.map((g, gi) => (
          <div key={gi} className="navgroup">
            {g.group && <div className="navgroup-h">{t(g.group, lang)}</div>}
            {g.items.map(([key, label]) => (
              <button key={key} className={`navitem ${g.group ? "sub" : ""} ${navActive === key ? "active" : ""}`} onClick={() => go(key)}>
                {t(label, lang)}
              </button>
            ))}
          </div>
        ))}
        {hiddenItems.length > 0 && (
          <div className="navgroup">
            <button className="navitem sub" style={{ color: "var(--faint)", fontSize: 12.5 }} onClick={toggleHidden}>{showHidden ? "▾ " + t("숨긴 메뉴 닫기", lang) : "▸ " + t("숨긴 메뉴 보기", lang)}</button>
            {showHidden && hiddenItems.map(([key, label]) => (
              <button key={key} className={`navitem sub ${pane === key ? "active" : ""}`} style={{ opacity: 0.8 }} onClick={() => go(key)}>{t(label, lang)}</button>
            ))}
          </div>
        )}
        {(EXTERNAL_NAV[effRole] ?? []).length > 0 && (
          <div className="navgroup">
            <div className="navgroup-h">{t("바로가기", lang)}</div>
            {EXTERNAL_NAV[effRole].map((x) => (
              <a key={x.url} className="navitem sub" href={x.url} target="_blank" rel="noopener noreferrer" onClick={() => setNavOpen(false)}>
                {t(x.label, lang)}
              </a>
            ))}
          </div>
        )}
        {/* 모바일 전용: 헤더에서 옮겨온 화면 설정 버튼들 (PC에선 숨김 — PC는 헤더에 그대로 있음) */}
        <div className="drawer-tools">
          <div className="navgroup-h">{t("화면 설정", lang)}</div>
          {viewAsSelect("dt-select")}
          <div className="dt-grid">
            <button className="dt-btn" onClick={() => { setNavOpen(false); reload(); }} disabled={reloading}>{reloading ? "⏳" : "🔄"} {t("데이터 새로고침", lang)}</button>
            <button className="dt-btn" onClick={copyLink}>{copied ? "✓ " + t("복사됨", lang) : "🔗 " + t("링크 복사", lang)}</button>
            <button className="dt-btn" onClick={toggleLang}>🌐 {lang === "ko" ? "日本語" : "한국어"}</button>
            <button className="dt-btn" onClick={toggleTheme}>◐ {t("테마 바꾸기", lang)}</button>
          </div>
        </div>
        <div className="sidebar-foot">
          <Avatar name={session.role === "creator" ? session.scope : session.scope[0]} size={32} radius={8} />
          <div className="who"><b>{session.role === "admin" ? "81degree" : session.scope}</b>
            <small>{t(ROLE_LABEL[session.role], lang)} · {session.email}</small></div>
          <button className="iconbtn" title={t("비밀번호 변경", lang)} style={{ marginLeft: "auto" }} onClick={() => setPwOpen(true)}>🔑</button>
          <button className="iconbtn" title={t("로그아웃", lang)} onClick={onLogout}>⎋</button>
        </div>
      </aside>
      {pwOpen && <PasswordModal lang={lang} onClose={() => setPwOpen(false)} />}

      <div className="main">
        <div className={viewAs ? "topbar tb-viewas" : "topbar"}>
          <button className="iconbtn nav-open" title={t("메뉴", lang)} onClick={() => setNavOpen(true)}>☰</button>
          <div className="tb-title" style={{ minWidth: 0 }}><h1 className={`${titleLong ? "tb-long" : ""} ${lang === "ko" ? "tb-ko" : ""}`.trim() || undefined}>{titleText}</h1><div className="sub">{month} · {effRole === "admin" ? "81degree" : scopeLabel}</div></div>
          <div className="spacer" />
          <div className="tb-controls">
          {/* 관리자 전용: 다른 어드민으로 전환 (모바일에선 ☰ 메뉴 안으로) / 복귀 (모바일에서도 헤더에 그대로) */}
          {viewAsSelect("tb-pc")}
          {brandSwitch}
          {viewAs && <button className="iconbtn tb-back" style={{ width: "auto", padding: "0 12px", fontSize: 12.5, fontWeight: 700, background: "var(--accent-weak)", color: "var(--accent-ink)" }} onClick={() => enterViewAs(null)}>← {t("관리자로", lang)}</button>}
          {/* PC용 월 선택 (모바일에선 아래 tb-mob 으로 대체) */}
          <select className="tb-pc" value={month} onChange={(e) => setMonth(e.target.value)} title={t("기준 월", lang)}
            style={{ fontFamily: "var(--body)", fontSize: 12.5, fontWeight: 600, padding: "0 10px", height: 34, borderRadius: 9, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--ink)" }}>
            {MONTHS.map((m) => <option key={m} value={m}>{m.slice(0, 4)}. {+m.slice(5)}{t("월", lang)}</option>)}
          </select>
          {/* 모바일용 월 선택: ◀ 11월 ▶ (PC에선 숨김) */}
          <div className="tb-mob tb-month">
            <button className="iconbtn" title={t("이전 달", lang)} disabled={monthIdx <= 0} onClick={() => setMonth(MONTHS[monthIdx - 1])}>◀</button>
            <select value={month} onChange={(e) => setMonth(e.target.value)} title={t("기준 월", lang)}>
              {MONTHS.map((m) => <option key={m} value={m}>{shortMonth(m)}</option>)}
            </select>
            <button className="iconbtn" title={t("다음 달", lang)} disabled={monthIdx < 0 || monthIdx >= MONTHS.length - 1} onClick={() => setMonth(MONTHS[monthIdx + 1])}>▶</button>
          </div>
          <button className="iconbtn tb-pc" title={t("데이터 새로고침", lang)} onClick={reload} disabled={reloading}>{reloading ? "⏳" : "🔄"}</button>
          <button className="iconbtn tb-pc" style={{ width: "auto", padding: "0 12px", fontSize: 12.5, fontWeight: 600 }} title={t("이 화면 링크 복사", lang)} onClick={copyLink}>{copied ? "✓ " + t("복사됨", lang) : "🔗 " + t("링크", lang)}</button>
          <button className="iconbtn tb-pc" style={{ width: "auto", padding: "0 12px", fontSize: 12.5, fontWeight: 600 }} onClick={toggleLang}>{lang === "ko" ? "日本語" : "KO"}</button>
          <button className="iconbtn tb-pc" title={t("테마", lang)} onClick={toggleTheme}>◐</button>
          </div>
        </div>
        <IgLinkHandler role={session.role} ready={!!d} myCreatorId={session.role === "creator" ? d?.creators.find((x) => x.name === session.scope)?.id : null} />
        <div className={contentClass(pane)}>
          {viewAs && <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", marginBottom: 14, borderRadius: 10, background: "var(--accent-weak)", borderLeft: "3px solid var(--accent)", fontSize: 13 }}>
            <span>🔎 <b>{t(ROLE_LABEL[effRole], lang)}</b> {t("어드민으로 보는 중", lang)}: <b>{viewAs.scope}</b></span>
            <button className="btn sm" style={{ marginLeft: "auto" }} onClick={() => enterViewAs(null)}>← {t("관리자로 돌아가기", lang)}</button>
          </div>}
          {!d ? <div className="placeholder">불러오는 중…</div>
            : effRole === "admin" && pane === "a-contracts" ? (isViewer ? <ContractRegistry key={reloadN} creators={d.creators.filter((c) => c.category !== "media")} onForbidden={() => setCViewer(false)} /> : <div className="placeholder">불러오는 중…</div>)
            : effRole === "admin" ? <AdminView key={reloadN} pane={pane} d={d} month={month} email={session.email} onNav={go} contractAlerts={isViewer ? cAlerts : undefined} />
            : effRole === "brand" ? <BrandView key={reloadN} pane={pane} d={d} scope={effScope} scopes={viewAs ? undefined : myBrands} month={month} />
            : effRole === "ahchannel" ? <AhChannelView key={reloadN} pane={pane} session={{ email: session.email, scope: session.scope }} month={month} onNav={go} viewerCreators={insCreators} />
            : <CreatorView key={reloadN} pane={pane} d={d} scope={effScope} month={month} onNav={go} />}
        </div>
        <nav className="botnav">
          {botNav(effRole, isViewer).map((it) => (
            <button key={it.key} className={`botnav-item ${navActive === it.key || (it.key === MORE_KEY && navOpen) ? "active" : ""}`} onClick={() => it.key === MORE_KEY ? setNavOpen(true) : go(it.key)}>
              <span className="bi">{it.icon}</span><span className="bl">{t(it.label, lang)}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}

function PasswordModal({ lang, onClose }: { lang: Lang; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function submit() {
    if (pw.length < 8) { setMsg(t("8자 이상 입력하세요", lang)); return; }
    if (pw !== pw2) { setMsg(t("비밀번호가 일치하지 않습니다", lang)); return; }
    setBusy(true); setMsg("");
    const { error } = await changePassword(pw);
    setBusy(false);
    if (error) { setMsg(t("변경 실패", lang) + ": " + error.message); return; }
    setMsg("✓ " + t("변경되었습니다", lang)); setTimeout(onClose, 1200);
  }
  return (
    <Modal title={t("비밀번호 변경", lang)} onClose={onClose} width={420}
      footer={<><button className="btn" onClick={onClose}>{t("취소", lang)}</button><button className="btn acc" disabled={busy} onClick={submit}>{busy ? "…" : t("변경", lang)}</button></>}>
      <Field label={t("새 비밀번호 (8자 이상)", lang)}><input style={inp} type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
      <Field label={t("새 비밀번호 확인", lang)}><input style={inp} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
      {msg && <div style={{ fontSize: 12.5, color: msg.startsWith("✓") ? "var(--accent-ink)" : "var(--critical)" }}>{msg}</div>}
    </Modal>
  );
}
