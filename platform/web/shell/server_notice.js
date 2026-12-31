// One idle, receive-only connection per document. No polling on the flight loop.
let socket, retry, tick, panel, pending, deadline, placing;
let delay = 1000;
let met = false; // this page has spoken with a server before

function showNotice() {
  const box = document.createElement('div');
  box.className = 'server-notice';
  box.setAttribute('role', 'alert');
  // Shown above every window without taking the keyboard: whoever is flying or typing keeps the keys.
  box.setAttribute('popover', 'manual');
  box.innerHTML = '<section><strong></strong><b role="timer"></b><small></small><div><button type="button">닫기</button><a hidden>다시 로그인</a></div></section>';
  box.querySelector('button').onclick = () => { box.dataset.folded = ''; };
  place(box);
  clearInterval(placing);
  placing = setInterval(place, 1000, box);
  const link = box.querySelector('a');
  link.href = '/';
  return {box, link, count: box.querySelector('b'), title: box.querySelector('strong'), detail: box.querySelector('small')};
}

// A modal window (home, a cover) hides and locks whatever stands outside it: the notice goes with the one in front.
function place(box) {
  const front = document.elementFromPoint(window.innerWidth / 2, 1)?.closest('dialog') ?? document.body;
  if (box.parentNode !== front && !box.contains(front)) front.append(box);
  if (box.showPopover && !box.matches(':popover-open')) box.showPopover();
}

// What the window says. `stage` is soon (a few seconds left to save), away (no server) or back (sign in again). Closed,
// it stays as one line at the upper edge; the next stage opens it again.
function say(stage, title, detail = '') {
  panel ??= showNotice();
  if (panel.stage !== stage) delete panel.box.dataset.folded;
  panel.box.dataset.stage = panel.stage = stage;
  panel.title.textContent = title;
  panel.detail.textContent = detail;
  panel.count.hidden = stage === 'back';
  panel.link.hidden = stage !== 'back';
  place(panel.box);
}

function countdown() {
  clearTimeout(tick);
  const left = Math.max(0, deadline - performance.now());
  const seconds = Math.ceil(left / 1000);
  panel.count.textContent = seconds ? seconds + '초' : '';
  if (!seconds) {
    if (pending === 'restart') say('away', '서버 업데이트 중', '완료 후 다시 로그인');
    else say('away', '서버 종료');
    return;
  }
  tick = setTimeout(countdown, left - (seconds - 1) * 1000 + 5);
}

// Only the program itself (the page that holds home) asks for the summaries of the updates; 설정 > 정보 shows them
// (shell/update_list.js).
const program = document.getElementById('home');

function signInAgain(version, title = pending === 'restart' || pending === 'maintenance' ? '서버 업데이트 완료' : '서버 준비 완료') {
  if (panel?.stage === 'back') title = panel.title.textContent;
  clearTimeout(tick);
  pending = null;
  met = true;
  say('back', title, version ? 'v' + version : '');
}

// A server that went without a word (a crash, the computer started again) comes back without this page's sign-in, and
// every press would fail with a reason of its own. Asked once for each connection found again.
async function askSignIn(version) {
  const generation = visit;
  try {
    const response = await fetch('/api/v1/host/session', {cache:'no-store', signal:AbortSignal.timeout(4000)});
    if (response.status === 401 && generation === visit && !pending) signInAgain(version);
  } catch { /* Gone again: the next connection asks. */ }
}

function update({version, state, remaining_ms, updates}) {
  document.querySelectorAll('[data-server-version]').forEach(el => { el.textContent = 'v' + version; });
  if (state === 'ready') {
    if (program) {
      window.aerodtUpdates = {version, updates: Array.isArray(updates) ? updates : []};
      document.dispatchEvent(new Event('aerodt-updates'));
    }
    if (!pending) {
      if (met && program) void askSignIn(version);
      met = true;
      return;
    }
    signInAgain(version);
    return;
  }
  if (state !== 'restart' && state !== 'shutdown') return;
  const end = performance.now() + remaining_ms;
  deadline = pending ? Math.min(deadline, end) : end;
  pending = state;
  say('soon', state === 'restart' ? '서버 업데이트 예정' : '서버 종료 예정', '작업 저장 필요');
  countdown();
}

const health = () => fetch('/healthz', {cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(4000)});
const updating = response => response.status === 503 && response.headers.get('X-AeroDT-Maintenance') === '1';

// The time counts from the moment the server went, whenever this page heard of it.
function maintain({elapsed_ms}) {
  pending = 'maintenance';
  const since = performance.now() - elapsed_ms;
  clearTimeout(tick);
  say('away', '서버 업데이트 중', '완료 후 다시 로그인');
  (function elapsed() {
    const s = Math.floor((performance.now() - since) / 1000);
    panel.count.textContent = [...(s < 3600 ? [] : [Math.floor(s/3600)]), Math.floor(s/60)%60, s%60].map(n => String(n).padStart(2,'0')).join(':');
    tick = setTimeout(elapsed, 1000);
  })();
}

// Keep an open workspace intact, even when the server stops without warning.
// Only check HTTP while the notice channel is disconnected.
async function reconnect() {
  const generation = visit;
  try {
    const response = await health();
    if (updating(response)) {
      const info = await response.json();
      if (generation !== visit) return;
      maintain(info);
      retry = setTimeout(reconnect, 3000);
      return;
    }
  } catch { /* Brief gap while the listener changes hands. */ }
  if (generation === visit) connect();
}

// Asked by a page whose press has just failed (shell/home.js): is it the server? The window opens at once, not at the
// next look of this file. Answers what stands in the way: 'update', 'login', 'lost' (nothing answers), or null.
async function check() {
  const generation = visit;
  try {
    const response = await health();
    if (updating(response)) {
      const info = await response.json();
      if (generation === visit) maintain(info);
      return 'update';
    }
    const session = await fetch('/api/v1/host/session', {cache:'no-store', signal:AbortSignal.timeout(4000)});
    if (session.status !== 401) return null;
    if (generation === visit && panel?.stage !== 'back') signInAgain('', pending ? undefined : '로그인 만료');
    return 'login';
  } catch { return 'lost'; }
}
window.aerodtServer = {check};

let visit = 0;
function connect() {
  if (socket || !/^https?:$/.test(location.protocol)) return;
  clearTimeout(retry);
  const url = new URL('/ws/server-notice', location.href);
  if (program) url.searchParams.set('updates', '1');
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const client = socket = new WebSocket(url);
  client.onmessage = event => {
    if (socket !== client) return;
    delay = 1000;
    update(JSON.parse(event.data));
  };
  client.onclose = () => {
    if (socket !== client) return;
    socket = null;
    retry = setTimeout(reconnect, delay);
    delay = Math.min(delay * 2, pending ? 5000 : 30000);
  };
}

window.addEventListener('pageshow', connect);
window.addEventListener('pagehide', () => {
  visit++;
  clearTimeout(retry);
  clearTimeout(tick);
  clearInterval(placing);
  socket?.close();
  socket = null;
  panel?.box.remove();
  panel = pending = null;
  met = false;
});
