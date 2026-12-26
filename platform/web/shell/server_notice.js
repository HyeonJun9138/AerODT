// One idle, receive-only connection per document. No polling on the flight loop.
let socket, retry, tick, panel, pending, deadline, placing;
let delay = 1000;
let met = false; // this page has spoken with a server before

function showNotice() {
  const box = document.createElement('div');
  box.className = 'server-notice';
  box.setAttribute('role', 'alert');
  box.innerHTML = '<b role="timer"></b><div><strong></strong><small></small><a hidden>다시 접속</a></div>';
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
}

function countdown() {
  clearTimeout(tick);
  const left = Math.max(0, deadline - performance.now());
  const seconds = Math.ceil(left / 1000);
  panel.count.textContent = seconds ? seconds + '초' : '···';
  if (!seconds) {
    panel.title.textContent = pending === 'restart' ? '서버를 재시작하고 있습니다' : '서버 연결이 종료됩니다';
    panel.detail.textContent = '서버가 준비되면 다시 접속할 수 있습니다.';
    return;
  }
  tick = setTimeout(countdown, left - (seconds - 1) * 1000 + 5);
}

// Only home requests the public summaries. Render lazily and always as plain text.
const trigger = document.getElementById('home-updates');
const historyDialog = document.getElementById('release-history');
let releases = [];

function showHistory() {
  const en = document.getElementById('home').lang === 'en';
  historyDialog.lang = en ? 'en' : 'ko';
  historyDialog.querySelector('h2').textContent = en ? 'Update history' : '업데이트 내역';
  historyDialog.querySelector('button').setAttribute('aria-label', en ? 'Close' : '닫기');
  const list = historyDialog.querySelector('.release-list');
  list.replaceChildren();
  const add = (parent, tag, text) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  };
  for (const [index, entry] of releases.entries()) {
    const item = add(list, 'article');
    const heading = add(item, 'h3', 'v' + entry.version);
    if (!index) add(heading, 'span', en ? 'Current' : '현재 버전');
    add(heading, 'time', entry.date).dateTime = entry.date;
    const changes = add(item, 'ul');
    for (const text of entry[historyDialog.lang]) add(changes, 'li', text);
  }
  if (!releases.length) add(list, 'p', en ? 'No updates recorded yet.' : '아직 기록된 업데이트가 없습니다.');
  list.scrollTop = 0;
  if (!historyDialog.open) historyDialog.showModal();
}

if (trigger && historyDialog) {
  trigger.onclick = showHistory;
  historyDialog.querySelector('button').onclick = () => historyDialog.close();
  historyDialog.addEventListener('click', event => {
    if (event.target !== historyDialog) return;
    const rect = historyDialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) historyDialog.close();
  });
  historyDialog.addEventListener('keydown', event => event.stopPropagation());
}

function signInAgain(version) {
  clearTimeout(tick);
  pending = null;
  met = true;
  panel ??= showNotice();
  panel.count.hidden = false;
  panel.count.textContent = '✓';
  panel.title.textContent = '서버가 준비되었습니다';
  panel.detail.textContent = 'AeroDT v' + version + ', 다시 로그인해 주세요.';
  panel.link.hidden = false;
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
    if (trigger && historyDialog) {
      releases = Array.isArray(updates) ? updates : [];
      trigger.disabled = false;
      if (historyDialog.open) showHistory();
    }
    if (!pending) {
      if (met && trigger) void askSignIn(version);
      met = true;
      return;
    }
    signInAgain(version);
    return;
  }
  if (state !== 'restart' && state !== 'shutdown') return;
  historyDialog?.close();
  panel ??= showNotice();
  const end = performance.now() + remaining_ms;
  deadline = pending ? Math.min(deadline, end) : end;
  pending = state;
  panel.count.hidden = false;
  panel.link.hidden = true;
  panel.title.textContent = state === 'restart' ? '잠시 후 서버가 재시작됩니다' : '잠시 후 서버가 종료됩니다';
  panel.detail.textContent = (state === 'restart' ? '사유: 업데이트' : '사유: 운영자 종료') +
    '　|　현재 v' + version + ', 작업을 저장해 주세요.';
  countdown();
}

// Keep an open workspace intact, even when the server stops without warning.
// Only check HTTP while the notice channel is disconnected.
async function reconnect() {
  const generation = visit;
  try {
    const response = await fetch('/healthz', {cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(4000)});
    if (response.status === 503 && response.headers.get('X-AeroDT-Maintenance') === '1') {
      const info = await response.json();
      if (generation !== visit) return;
      panel ??= showNotice();
      panel.title.textContent = '서버 업데이트 중입니다';
      panel.link.hidden = panel.count.hidden = true;
      pending = 'maintenance';
      const since = performance.now() - info.elapsed_ms;
      function elapsed() {
        const s = Math.floor((performance.now() - since) / 1000);
        const duration = [Math.floor(s/3600), Math.floor(s/60)%60, s%60].map(n => String(n).padStart(2,'0')).join(':');
        panel.detail.textContent = '시작 ' + info.started.slice(11,19) + ' KST, 경과 ' + duration;
        tick = setTimeout(elapsed, 1000);
      }
      clearTimeout(tick);
      elapsed();
      retry = setTimeout(reconnect, 3000);
      return;
    }
  } catch { /* Brief gap while the listener changes hands. */ }
  if (generation === visit) connect();
}

let visit = 0;
function connect() {
  if (socket || !/^https?:$/.test(location.protocol)) return;
  clearTimeout(retry);
  const url = new URL('/ws/server-notice', location.href);
  if (trigger) url.searchParams.set('updates', '1');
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
  historyDialog?.close();
  panel?.box.remove();
  panel = pending = null;
  met = false;
});
