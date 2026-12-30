// The look of the program, light or dark, as it was chosen there (design_system/theme.js); without a choice the device's.
let theme = null;
try { theme = localStorage.getItem('aerodt.theme.v1'); } catch { /* a browser that keeps nothing */ }
document.documentElement.dataset.theme = theme === 'light' || theme === 'dark' ? theme : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

const field = id => document.getElementById(id);
const gib = n => n == null ? '—' : (n / 2 ** 30).toFixed(2) + ' GiB';

async function get(url) {
  const reply = await fetch(url, {cache:'no-store'});
  if (reply.status === 401) location.replace('/account/login');
  if (!reply.ok) throw new Error('상태 확인 실패, 새로고침 필요');
  return reply.json();
}

async function release(handle, button) {
  button.disabled = true;
  try {
    const response = await fetch('/api/v1/runtime/workspace', {
      method:'DELETE', headers:{'X-AeroDT-Workspace':handle},
    });
    if (response.status === 401) return location.replace('/account/login');
    if (response.status === 409) {
      field('status').textContent = '연결된 창이나 실행 중인 작업 있음';
      return;
    }
    if (!response.ok) throw new Error();
    await refresh();
    field('status').textContent = '반납 완료';
  } catch {
    field('status').textContent = '반납 실패, 사용 중인 창 확인 필요';
  } finally {
    button.disabled = false;
  }
}

async function refresh() {
  field('refresh').disabled = true;
  field('status').textContent = '';
  try {
    const user = await get('/api/v1/host/session');
    field('name').textContent = user.username;
    field('monitor').hidden = !user.monitor;
    field('monitor').textContent=user.master?'관리자 센터 열기':'접속과 성능 모니터 열기';
    const minutes = Math.ceil(user.remaining_seconds / 60);
    field('time').textContent = '자동 로그아웃까지 ' + Math.floor(minutes / 60) + '시간 ' + (minutes % 60) + '분';
    const [{usage,workspaces,graphics},recent] = await Promise.all([
      get('/api/v1/runtime'),get('/api/v1/host/flight-log/status'),
    ]);
    field('recent').hidden = !recent.available;
    field('graphics').textContent = ({cpu:'서버 CPU',gpu:'서버 GPU',wsl:'서버 GPU (WSL)'})[graphics] || '이 PC';
    field('cpu').textContent = usage.cpu_limit == null ? '—' : usage.cpu_limit + ' vCPU';
    field('memory').textContent = gib(usage.memory_used_bytes) + ' / ' + gib(usage.memory_limit_bytes);
    field('capacity').textContent = workspaces.allocated + ' / ' + workspaces.limit;
    field('slots').replaceChildren(...user.slots.map(({slot,handle}, index) => {
      const row = document.createElement('li');
      const label = /^t\d+$/.test(slot) ? Number(slot.slice(1)) + 1 : index + 1;
      const button = document.createElement('button');
      button.textContent = '반납';
      button.setAttribute('aria-label', '창 ' + label + ' 반납');
      button.onclick = () => release(handle, button);
      row.append('창 ' + label, button);
      return row;
    }));
    if (!user.slots.length) field('slots').textContent = '연 창 없음';
  } catch (error) {
    field('status').textContent = error.message;
  } finally {
    field('refresh').disabled = false;
  }
}

field('refresh').onclick = refresh;
refresh();
