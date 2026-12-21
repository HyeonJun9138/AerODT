// Hardware-accelerated dashboard clients. One private cookie jar per user.
// Starts real flights and creates private workspaces. Use an empty test dashboard.
import { chromium } from '../../data/workspace/environment/visual_assets/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
const { values } = parseArgs({
  options: {
    output: { type: 'string' },
    port: { type: 'string', default: '18916' },
    'single-vdt': { type: 'boolean' },
  },
});
const port = Number(values.port);
if (!values.output || !Number.isInteger(port) || port <= 0 || port > 65535)
  throw Error('Specify --output <directory> and a valid --port');
const dir = path.resolve(values.output),
  solo = values['single-vdt'],
  id = solo ? 'singleVdt' : 'chrome16';
fs.mkdirSync(path.join(dir, 'output/playwright'), { recursive: true });
const url = 'http://127.0.0.1:' + port + '/';
const csv = fs
  .readFileSync('data/simulation/examples/seoul_uam/examples/fpl_all.csv', 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(0, 13)
  .join('\n');
const modes = solo
  ? ['vdt']
  : [
      'multi',
      'drone',
      'vdt',
      'sdc',
      'multi',
      'vdt',
      'drone',
      'vdt',
      'drone',
      'multi',
      'vdt',
      'sdc',
      'drone',
      'vdt',
      'multi',
      'drone',
    ];
const route = {
  drone: 'drone/flight_sim/fly',
  vdt: 'uam/flight_test_twin/vdt',
  sdc: 'satellite/orbit_sim/operations',
  multi: 'uam/design_analysis/operations/multi',
};
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const stat = (values) => {
  const v = values.slice().sort((a, b) => a - b);
  return Object.fromEntries([
    ['count', v.length],
    ...Object.entries({ p50: 0.5, p95: 0.95, p99: 0.99, max: 1 }).map(([k, q]) => [
      k,
      Number((v[Math.ceil(q * v.length) - 1] || 0).toFixed(1)),
    ]),
  ]);
};
const start = Date.now();
function log(...s) {
  console.log(Math.round((Date.now() - start) / 100) / 10, ...s);
}
async function main() {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--enable-gpu',
      '--use-angle=d3d11',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  });
  const users = [];
  async function status(u) {
    return u.p.evaluate(async (mode) => {
      if (mode === 'multi') {
        const r = await (await fetch('/api/simulation/scenario/status')).json();
        const raw = await (await fetch('/api/live/snapshot?scope=uam')).json();
        return {
          state: r.state,
          scenario: r.scenario_id,
          stamp: r.epoch_time,
          entities: raw.entities.filter((x) => x.source === 'scenario').map((x) => x.entity_id),
        };
      }
      if (mode === 'sdc') {
        const r = (await (await fetch('/api/sdc')).json()).run;
        return { state: r.state, stamp: r.sequence };
      }
      return {
        active: !!document.querySelector('[data-flight=active]'),
        info: document.body.innerText.split('지상고').at(-1).slice(0, 66),
      };
    }, u.kind);
  }
  const step = async (u, fn) => {
    try {
      await fn(u);
    } catch (e) {
      u.error = String(e.message).split('\n').slice(0, 3).join(' ').slice(0, 257);
      log('FAIL', u.i, u.kind, u.error);
      if (u.p)
        try {
          log(u.i, 'screen', (await u.p.locator('body').innerText({ timeout: 2300 })).slice(-112));
        } catch {}
    }
  };
  async function load(u) {
    const ctx = (u.ctx = await browser.newContext({
      viewport: solo ? { width: 1920, height: 1080 } : { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    }));
    const p = (u.p = await ctx.newPage());
    p.setDefaultTimeout(120000);
    p.on('pageerror', (e) => u.jsErrors.push(String(e.message).slice(0, 121)));
    p.on('response', (r) => {
      if (r.url().startsWith(url + 'api/') && !r.url().includes('visualization') && r.status() >= 400)
        u.httpErrors.push([r.status(), new URL(r.url()).pathname.split('/').slice(0, 5).join('/')]);
    });
    p.on('websocket', (ws) => {
      const uri = new URL(ws.url());
      if (
        uri.pathname.endsWith('/flight') ||
        (u.kind === 'multi' && uri.pathname === '/ws/live' && uri.searchParams.get('scope') === 'uam')
      ) {
        u.channels.push(uri.pathname);
        ws.on('framereceived', () => {
          if (u.sample) u.rx.push(performance.now());
        });
      }
    });
    await p.addInitScript(() => {
      const obs = (window.flightsProbe = {
        active: false,
        lost: 0,
        frames: [],
        draw: [],
        long: [],
        renderer: null,
      });
      document.addEventListener('webglcontextlost', () => obs.lost++, true);
      try {
        new PerformanceObserver((list) => {
          if (obs.active) for (const item of list.getEntries()) obs.long.push(item.duration);
        }).observe({ type: 'longtask', buffered: false });
      } catch {}
      function tick(t) {
        if (obs.active) obs.frames.push(t);
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
      for (const proto of [WebGL2RenderingContext.prototype, WebGLRenderingContext.prototype]) {
        const clear = proto.clear;
        let prev = -1;
        proto.clear = function (...args) {
          if (!obs.renderer) {
            const ext = this.getExtension('WEBGL_debug_renderer_info');
            obs.renderer = ext ? this.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'WebGL';
          }
          if (obs.active && prev !== obs.frames.length && this.drawingBufferWidth > 300) {
            prev = obs.frames.length;
            obs.draw.push(performance.now());
          }
          return clear.apply(this, args);
        };
      }
    });
    const began = Date.now();
    await p.goto(url + '#/' + route[u.kind], { waitUntil: 'domcontentloaded', timeout: 90000 });
    await p.waitForFunction(() => !!window.aerodtWorkspace);
    if (u.kind === 'vdt') {
      await p.getByRole('button', { name: /직접 조종하기/ }).click();
      await p.getByRole('button', { name: '비행 화면 열기', exact: true }).click();
    }
    if (['drone', 'vdt'].includes(u.kind)) {
      await p.locator('#drone-start').waitFor({ state: 'visible' });
      await p.locator('#operations-loading[open]').waitFor({ state: 'hidden' });
      await p.locator('#drone-start').click({ trial: true });
    } else if (u.kind === 'sdc') {
      await p.locator('.so-run__controls button').first().waitFor({ state: 'attached' });
    } else {
      await p.waitForFunction(
        () =>
          !!sessionStorage.getItem('aerodt.scenario.console') &&
          document.body.innerText.includes('운용 도구'),
      );
      const assigned = csv.replaceAll('UAM00', 'R' + String(u.i).padStart(2, '0') + '00');
      u.scenario = await p.evaluate(async (data) => {
        const b = '/api/simulation/scenario';
        const l = await fetch(b, { method: 'POST', body: data, headers: { 'content-type': 'text/csv' } });
        if (!l.ok) throw Error('flight load ' + l.status);
        return (await l.json()).scenario_id;
      }, assigned);
    }
    u.readyMs = Date.now() - began;
    log('ready', u.i, u.kind, u.readyMs);
  }
  async function action(u, cmd) {
    return u.p.evaluate(
      async ({ kind, cmd, sc }) => {
        const path = kind === 'multi' ? '/api/simulation/scenario/control' : '/api/sdc/run/' + cmd;
        const r = await fetch(path, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-AeroDT-Console': sessionStorage.getItem('aerodt.scenario.console') || 'test',
          },
          body: JSON.stringify(kind === 'multi' ? { action: cmd, scenario_id: sc } : {}),
        });
        if (!r.ok) throw Error('control ' + cmd + ' ' + r.status);
        return r.status;
      },
      { kind: u.kind, cmd, sc: u.scenario },
    );
  }
  async function run(u) {
    if (u.kind === 'multi') {
      await action(u, 'open_control');
      await action(u, 'play');
    } else if (u.kind === 'sdc') {
      await action(u, 'start');
    } else {
      await u.p.locator('#drone-start').click();
      await u.p.locator('#drone-takeoff').click();
    }
    log('started', u.i, u.kind);
  }
  async function measure(u) {
    u.first = await status(u);
    await u.p.evaluate(() => Object.assign(window.flightsProbe, { at: performance.now(), active: true }));
    u.sample = true;
  }
  async function finish(u) {
    u.sample = false;
    const rep = await u.p.evaluate(() => {
      const m = window.flightsProbe;
      m.active = false;
      return { ...m, dt: performance.now() - m.at, vis: document.visibilityState };
    });
    const gaps = (arr) => arr.slice(1).map((x, i) => x - arr[i]);
    u.last = await status(u);
    const hz = (arr) => Math.round((arr.length * 10000) / rep.dt) / 10;
    u.result = {
      ms: Math.round(rep.dt),
      vis: rep.vis,
      renderer: rep.renderer,
      lost: rep.lost,
      raf: hz(rep.frames),
      draw: hz(rep.draw),
      frameMs: stat(gaps(rep.frames)),
      drawMs: stat(gaps(rep.draw)),
      long: stat(rep.long),
      ws: hz(u.rx),
      recv: stat(gaps(u.rx)),
    };
    if (
      u.kind === 'multi' &&
      (!(u.last.stamp > u.first.stamp) ||
        u.last.scenario !== u.scenario ||
        u.last.entities.length !== 12 ||
        !u.last.entities.every((x) => x.startsWith('scenario:R' + String(u.i).padStart(2, '0'))))
    )
      throw new Error('scenario isolation or progression failed');
    if (u.kind === 'sdc' && !(u.last.stamp > u.first.stamp)) throw new Error('SDC clock stopped');
    if (['drone', 'vdt'].includes(u.kind) && (!u.last.active || !u.result.draw))
      throw new Error('flight inactive');
    log(
      'result',
      u.i,
      u.kind,
      'draw',
      u.result.draw,
      'RAF',
      u.result.raf,
      'p95',
      u.result.frameMs.p95,
      'max',
      u.result.frameMs.max,
      'WS',
      u.result.ws,
      'lost',
      rep.lost,
      'js',
      u.jsErrors.length,
      'http',
      u.httpErrors.length,
    );
  }
  const batch = (fn) => Promise.all(users.filter((u) => !u.error).map((u) => step(u, fn)));
  try {
    for (let i = 0; i < modes.length; i++) {
      const u = { i, kind: modes[i], jsErrors: [], httpErrors: [], rx: [], channels: [] };
      users.push(u);
      u.loading = step(u, load);
      await sleep(750);
    }
    await Promise.all(users.map((u) => u.loading));
    log('LOADED', users.filter((u) => !u.error).length);
    await batch(run);
    await sleep(6000);
    await batch(measure);
    await sleep(25000);
    await batch(finish);
    for (const kind of new Set(modes)) {
      const u = users.find((x) => x.kind === kind && x.p);
      if (u)
        await u.p.screenshot({
          path: path.join(dir, 'output/playwright/', id + '_' + kind + '.png'),
          timeout: 12000,
        });
    }
    const report = users.map(({ p, ctx, loading, sample, rx, ...rest }) => rest);
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(report, null, 2));
    log('hardware', report.find((u) => u.result?.renderer)?.result?.renderer);
    log('done', users.filter((u) => !u.error).length, 'of', users.length);
    if (
      users.some(
        (u) =>
          u.error ||
          u.result?.lost ||
          u.jsErrors.length ||
          u.httpErrors.length ||
          (u.kind !== 'sdc' && !u.result?.ws),
      )
    )
      process.exitCode = 1;
  } finally {
    await Promise.allSettled(
      users.map(async (u) => {
        if (u.scenario) await action(u, 'close_control');
        else if (u.kind === 'sdc') await action(u, 'pause');
      }),
    );
    for (const u of users) if (u.ctx) await u.ctx.close().catch(() => {});
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
