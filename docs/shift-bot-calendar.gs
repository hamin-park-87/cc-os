// 출근봇 → 구글 캘린더 (10분마다). 봇이 만든 일정(표시가 붙은 것)만 고치고, 사람이 직접 넣은 일정은 건드리지 않음.
// 준비: 프로젝트 설정 → 스크립트 속성에 SHIFT_SYNC_SECRET 추가 (Vercel에 넣은 값과 같게), 시간대는 Asia/Tokyo
const CALENDAR_ID = 'c_ea67babfe0446c1bc2add4474325f3c37040d3228118530f95b2af936f55a592@group.calendar.google.com';
const SYNC_URL = 'https://cc-os.81degree.com/api/shift/sync';
const TAG = 'ccosShiftKey';
const MAX_DELETE = 40; // 한 번에 이보다 많이 지우게 되면 이상한 상황으로 보고 멈춤

function preview() { run_(true); }  // 바꾸지 않고 로그만
function sync() { run_(false); }
function install() {                // 처음 한 번만 실행
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'sync').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(10).create();
}

function run_(dry) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const secret = PropertiesService.getScriptProperties().getProperty('SHIFT_SYNC_SECRET');
    if (!secret) throw new Error('SHIFT_SYNC_SECRET 이 없습니다');
    const res = UrlFetchApp.fetch(SYNC_URL, { headers: { 'x-shift-secret': secret }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('cc-os 응답 오류: ' + res.getResponseCode());
    const data = JSON.parse(res.getContentText());
    if (data.ok !== true || !Array.isArray(data.shifts)) throw new Error('cc-os 응답 형식 오류');

    const cal = CalendarApp.getCalendarById(CALENDAR_ID);
    if (!cal) throw new Error('캘린더를 열 수 없습니다');
    const want = {};
    data.shifts.forEach(s => { want[s.key] = s; });
    const end = day_(data.to); end.setDate(end.getDate() + 1);
    const remove = [], rename = [], move = [];
    cal.getEvents(day_(data.from), end).forEach(ev => {
      const key = ev.getTag(TAG);
      if (!key) return; // 사람이 넣은 일정
      const s = want[key];
      if (!s) { remove.push(ev); return; } // 취소됐거나 중복
      if (when_(ev) !== whenWanted_(s)) move.push([ev, s]); // 시간이 바뀌었거나 손으로 옮겨짐
      if (ev.getTitle() !== s.title) rename.push([ev, s.title]);
      delete want[key];
    });
    const add = Object.keys(want).map(k => want[k]);
    console.log('추가 ' + add.length + ' / 시간 변경 ' + move.length + ' / 이름 변경 ' + rename.length + ' / 삭제 ' + remove.length + (dry ? ' (미리보기)' : ''));
    if (remove.length > MAX_DELETE) throw new Error('삭제 대상이 너무 많아 멈췄습니다: ' + remove.length);
    if (dry) return;
    add.forEach(s => (s.start ? cal.createEvent(s.title, at_(s.date, s.start), at_(s.date, s.end)) : cal.createAllDayEvent(s.title, day_(s.date))).setTag(TAG, s.key));
    move.forEach(m => { const s = m[1]; if (s.start) m[0].setTime(at_(s.date, s.start), at_(s.date, s.end)); else m[0].setAllDayDate(day_(s.date)); });
    rename.forEach(r => r[0].setTitle(r[1]));
    remove.forEach(ev => ev.deleteEvent());
  } finally { lock.releaseLock(); }
}
function day_(d) { const p = d.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
function at_(d, t) { const x = day_(d), p = t.split(':').map(Number); x.setHours(p[0], p[1], 0, 0); return x; }
function when_(ev) {
  if (ev.isAllDayEvent()) return Utilities.formatDate(ev.getAllDayStartDate(), 'Asia/Tokyo', 'yyyy-MM-dd');
  return Utilities.formatDate(ev.getStartTime(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm') + '-' + Utilities.formatDate(ev.getEndTime(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm');
}
function whenWanted_(s) { return s.start ? s.date + ' ' + s.start + '-' + s.date + ' ' + s.end : s.date; }
