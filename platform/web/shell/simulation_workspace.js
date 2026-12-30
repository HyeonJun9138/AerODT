// Each top-level dashboard reserves its own slot. A camera viewer joins the
// launching tab. The profile cookie is HttpOnly and never part of a link.
const STORAGE = 'aerodt.simulation.slot';
const HEADER = 'X-AeroDT-Workspace';
const QUERY = 'adt_workspace';

function randomSlot(win) {
  return Array.from(win.crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

async function reserveSlot(win) {
  let preferred;
  try {
    const type = win.performance.getEntriesByType('navigation')[0]?.type;
    // Duplicating a tab can clone sessionStorage. Only a reload gets priority.
    if (type === 'reload' || type === 'back_forward') preferred = win.sessionStorage.getItem(STORAGE);
  } catch { /* storage may be disabled */ }
  if (!win.navigator.locks) {
    // Insecure LAN origins have no Web Locks. Never guess a free slot.
    return /^[a-f0-9]{32}$/.test(preferred) ? preferred : randomSlot(win);
  }
  const candidates = Array.from({length: 64}, (_, i) => 't' + i);
  if (/^t\d{1,4}$/.test(preferred)) candidates.unshift(preferred);
  for (const slot of new Set(candidates)) {
    const reserved = await new Promise((resolve, reject) => {
      win.navigator.locks.request('aerodt.simulation.' + slot, {ifAvailable:true}, lock => {
        resolve(Boolean(lock));
        if (!lock) return;
        return new Promise(release => {
          win.addEventListener('pagehide', event => {
            if (!event.persisted) release();
          });
        });
      }).catch(reject);
    });
    if (reserved) return slot;
  }
  return randomSlot(win);
}

export function workspaceUrl(url, win = globalThis) {
  if (win.aerodtWorkspace) url.searchParams.set(QUERY, win.aerodtWorkspace);
  return url;
}

function localApi(input, scope) {
  const url = new URL(input?.url ?? input, scope.location.href);
  return url.origin === scope.location.origin && url.pathname.startsWith('/api/')
    && !url.pathname.startsWith('/api/visualization/') ? url : null;
}

function bindRequests(scope, slot) {
  if (!/^(t\d{1,4}|[a-f0-9]{32})$/.test(slot)) throw new Error('잘못된 시뮬레이션 창 정보');
  Object.defineProperty(scope, 'aerodtWorkspace', {value:slot});
  // Install before domain clients capture fetch. Preserve the console lease,
  // abort signal, upload body and any headers supplied by a Request.
  const send = scope.fetch.bind(scope);
  scope.fetch = (input, init) => {
    if (!localApi(input, scope)) return send(input, init);
    const headers = new Headers(init?.headers ?? input?.headers);
    headers.set(HEADER, slot);
    return send(input, {...init, headers});
  };
}

// A worker sends its own requests and sees nothing of the page that started it. The page starts it at
// workspaceUrl(new URL(its file, import.meta.url)); called first, this gives its requests the page's slot.
export function joinWorkspace(scope = globalThis) {
  const slot = new URLSearchParams(scope.location?.search).get(QUERY);
  if (slot && !scope.aerodtWorkspace) bindRequests(scope, slot);
}

export function bindWorkspace(win, slot) {
  if (win.aerodtWorkspace) return;
  bindRequests(win, slot);
  function download(event) {
    // A window with a shadow root shows its host as the target: the link is the first one on the way of the click.
    const link = (event.composedPath?.() ?? [event.target]).find(node => node.matches?.('a[href]'))
      ?? event.target.closest?.('a[href]');
    const url = link && localApi(link.href, win);
    if (url) link.href = workspaceUrl(url, win).href;
  }
  win.document.addEventListener('click', download, true);
  win.document.addEventListener('auxclick', download, true);
}

export async function startWorkspace(win) {
  if (win.aerodtWorkspace) return;
  const slot = win.aerodtRenderSlot || await reserveSlot(win);
  try { win.sessionStorage.setItem(STORAGE, slot); } catch { /* this visit only */ }
  // Files can update while the old server is still running. Never send a
  // simulation command until the server confirms the isolated instance.
  const response = await win.fetch('/api/health', {headers:{[HEADER]:slot}, cache:'no-store'});
  if (!response.ok || response.headers.get(HEADER) !== slot) {
    const say = (ko, en) => win.document?.documentElement?.lang === 'en' ? en : ko;
    const message = response.status === 503
      ? say('새 시뮬레이션을 열 수 없습니다. 잠시 후 다시 시도해 주세요.', 'Cannot open a new simulation. Please try again shortly.')
      : response.status === 403
        ? say('쿠키를 허용하고 새로고침해 주세요.', 'Allow cookies and reload the page.')
        : say('개별 시뮬레이션을 연결하려면 AerODT 서버를 다시 실행해 주세요.', 'Restart the AerODT server to connect to an individual simulation.');
    throw Object.assign(new Error(message), {name:'WorkspaceConnectionError'});
  }
  const developer = response.headers.get('X-AeroDT-Developer') === 'local';
  if (developer || response.headers.get('X-AeroDT-Member') === 'native') {
    Object.defineProperty(win, 'aerodtHosted', {value:true});
    if (developer && response.headers.get('X-AeroDT-Monitor') === 'available') {
      Object.defineProperty(win, 'aerodtMonitor', {value:true});
    }
  }
  bindWorkspace(win, slot);
  if (response.headers.get('X-AeroDT-Performance') === 'report' && !win.aerodtRenderSlot) {
    try {
      const {installFrameProbe} = await import('./frame_probe.js');
      win.aerodtFrameProbe = installFrameProbe(win);
    } catch { /* An optional diagnostic must never block entry to the dashboard. */ }
  }
}
