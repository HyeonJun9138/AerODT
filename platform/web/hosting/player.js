// The client has no model loader, database access or bridge to the remote DOM.
const $ = id => document.getElementById(id);
const canvas = $('display');
const paint = canvas.getContext('2d', {alpha:false});
let socket, active = false, slot, refreshTimer, resizeTimer, retryTimer, nextWindow, release;
let leaving = false;
let probe;
const keys = new Map();
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
  value => value.toString(16).padStart(2, '0')).join('');

async function reserve() {
  const preferred = performance.getEntriesByType('navigation')[0]?.type === 'reload'
    ? sessionStorage.getItem('aero.slot') : null;
  if (!navigator.locks) return preferred || random();
  const candidates = Array.from({length:64}, (_, i) => 't' + i);
  if (preferred) candidates.unshift(preferred);
  for (const id of candidates) {
    if (await new Promise((resolve,reject) => {
      navigator.locks.request('aerodt.screen.' + id, {ifAvailable:true}, lock => {
        resolve(!!lock);
        if (lock) return new Promise(done => { release = done; });
      }).catch(reject);
    })) return id;
  }
  return random();
}
function send(data) {
  if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 65536) {
    socket.send(JSON.stringify(data));
  }
}
function size() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const ratio = Math.min(1, 1920/w, 1080/h);
  return {type:'size',width:Math.max(240,Math.round(w*ratio)),height:Math.max(200,Math.round(h*ratio))};
}
function problem(text) {
  active = false;
  clearInterval(refreshTimer);
  $('link').textContent = '연결 끊김';
  $('link').className = '';
  $('opening').hidden = false;
  $('status').textContent = text;
  $('retry').hidden = false;
  paint.clearRect(0,0,canvas.width,canvas.height);
}
async function checkLog() {
  if (document.hidden) return;
  try {
    const reply = await fetch('/api/v1/host/flight-log/status', {cache:'no-store'});
    if (reply.status === 401) { location.replace('/account/login'); return; }
    if (!reply.ok) throw Error();
    const data = await reply.json();
    $('download').hidden = !data.available;
    $('download').title = data.truncated ? '기록 크기 한도로 최근 구간만 포함합니다' : '마지막 비행의 수치 기록';
  } catch { $('download').hidden = true; }
}
async function draw(event) {
  if (typeof event.data === 'string') {
    const msg = JSON.parse(event.data);
    if (msg.type === 'tabs') {
      nextWindow = (msg.index + 1) % msg.count;
      $('other').textContent = nextWindow ? '보조 창 ' + nextWindow : '기본 창';
      $('other').hidden = msg.count < 2;
      $('dismiss').hidden = msg.index === 0;
    }
    return;
  }
  const begin = performance.now();
  probe?.packet();
  try {
    const frame = await createImageBitmap(new Blob([event.data], {type:'image/jpeg'}));
    if (socket.readyState !== WebSocket.OPEN) { frame.close(); return; }
    if (canvas.width !== frame.width || canvas.height !== frame.height) {
      canvas.width = frame.width;
      canvas.height = frame.height;
    }
    paint.drawImage(frame, 0, 0);
    frame.close();
    probe?.frame('stream', begin, undefined, 0, canvas);
    if (!active) {
      active = true;
      $('opening').hidden = true;
      $('link').className = 'live';
      $('link').textContent = '연결됨';
      canvas.focus();
    }
  } finally { send({type:'drawn'}); }
}
async function open() {
  slot = await reserve();
  sessionStorage.setItem('aero.slot', slot);
  const created = await fetch('/api/v1/runtime/workspace', {
    method:'POST', headers:{'X-AeroDT-Workspace':slot}, cache:'no-store',
  });
  if (created.status === 401) { location.replace('/account/login'); return; }
  const handle = created.headers.get('X-AeroDT-Session-Slot');
  if (!created.ok || !handle) {
    problem('실행 공간을 열 수 없습니다. 내 계정에서 사용 중인 공간을 확인해 주세요.');
    return;
  }
  const url = new URL('/ws/display',location.href);
  if (created.headers.get('X-AeroDT-Performance') === 'report') {
    void import('/view/frame_probe.js').then(({installFrameProbe})=>{
      if (!leaving) probe=installFrameProbe(window, 'stream');
    }).catch(()=>{});
  }
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('slot',handle);
  connect(url,0);
  refreshTimer = setInterval(checkLog, 5000);
  checkLog();
}
function connect(url,attempt) {
  if (leaving) return;
  const connection = socket = new WebSocket(url);
  connection.binaryType = 'arraybuffer';
  connection.onopen = () => send({...size(),touch:matchMedia('(pointer: coarse)').matches,route:location.hash.slice(0,96)});
  connection.onmessage = draw;
  connection.onclose = event => {
    if (leaving || connection !== socket) return;
    // Mobile Safari may release the previous socket after the replacement
    // document is already live. Retain its handle instead of allocating a new tab.
    if (!active && attempt < 4 && [1006,1012,1013].includes(event.code)) {
      retryTimer = setTimeout(() => connect(url,attempt+1),350 * 2 ** attempt);
      return;
    }
    problem('화면 연결이 종료됐습니다.');
    checkLog();
  };
}
function point(pointer) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width/canvas.width, rect.height/canvas.height);
  const x = .5 + (pointer.clientX - rect.left - rect.width/2)/(canvas.width*scale);
  const y = .5 + (pointer.clientY - rect.top - rect.height/2)/(canvas.height*scale);
  return {x:Math.max(0,Math.min(1,x)),y:Math.max(0,Math.min(1,y))};
}
let move = null, scheduled = false;
canvas.addEventListener('mousemove', e => {
  move = point(e);
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    if (move) send({type:'move', ...move});
    move = null;
  });
});
for (const type of ['mousedown','mouseup']) canvas.addEventListener(type, e => {
  e.preventDefault();
  canvas.focus();
  move = null;
  send({type:type === 'mousedown' ? 'down' : 'up', button:e.button, double:e.detail === 2, ...point(e)});
});
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  send({type:'wheel',dx:e.deltaX,dy:e.deltaY,...point(e)});
},{passive:false});
for (const type of ['touchstart','touchmove','touchend','touchcancel']) {
  canvas.addEventListener(type, e => {
    e.preventDefault();
    canvas.focus();
    send({type:'touch',points:[...e.touches].map(t => ({id:t.identifier,...point(t)}))});
  },{passive:false});
}
canvas.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.key === 'Process') return;
  e.preventDefault();
  const key = e.key === ' ' ? 'Space' : e.key;
  keys.set(e.code,key);
  send({type:'press',key});
});
canvas.addEventListener('keyup', e => {
  if (!keys.has(e.code)) return;
  send({type:'release',key:keys.get(e.code)});
  keys.delete(e.code);
});
canvas.addEventListener('blur', () => { keys.clear(); send({type:'blur'}); });
$('typing').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  send({type:'text',text:e.target.value.slice(0,128)});
  e.target.value = '';
  canvas.focus();
});
$('full').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
  canvas.focus();
};
document.addEventListener('fullscreenchange', () => {
  $('full').textContent = document.fullscreenElement ? '축소' : '전체 화면';
});
$('other').onclick = () => { send({type:'select',index:nextWindow}); canvas.focus(); };
$('dismiss').onclick = () => { send({type:'close'}); canvas.focus(); };
$('retry').onclick = () => location.reload();
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => send(size()),160);
});
window.addEventListener('pagehide', () => {
  leaving = true;
  clearTimeout(retryTimer);
  socket?.close();
  clearTimeout(resizeTimer);
  clearInterval(refreshTimer);
  release?.();
});
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
open().catch(() => problem('실행 환경에 연결할 수 없습니다.'));
