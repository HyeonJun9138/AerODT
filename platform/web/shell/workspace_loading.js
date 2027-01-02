import {playRotorView, rotorView} from './branding/rotor_views.js';
import {dialogEscape} from './dialog_escape.js';
import {loadingWord, turnWord} from '../loading.js';
import {wakeScene} from './scenes/scene.js';

const OWN_CRAFT = /\/civilian\/kp2a\//;

// How long one picture takes to give way to the next (loading.css portrait-in).
const CROSSED_MS = 420;
// Keep the selected still for slow connections, reduced motion and retries.
// A late canvas from the setup desk cannot replace an already spinning rig.
function aircraftView(dialog, art, runway, active) {
  const doc = dialog.ownerDocument;
  let source, stop, moving, still, photo, shown = null, coming = false;
  // What is flown comes up in an empty sky: while its picture is on its way no other aircraft stands there. The picture
  // after it comes up as the one before goes.
  function paint() {
    if (!active()) return;
    const visible = moving ?? still ?? null, before = shown;
    if (visible || coming) dialog.dataset.portrait = 'true';
    else delete dialog.dataset.portrait;
    if (visible === before) return;
    shown = visible;
    if (!visible) return art.replaceChildren();
    delete visible.dataset?.leaving;
    if (!before) return art.replaceChildren(visible);
    art.replaceChildren(visible, before);
    if (before.dataset) before.dataset.leaving = '';
    setTimeout(() => { if (shown !== before) before.remove?.(); }, CROSSED_MS);
  }
  return {
    preview(url, modelUrl) {
      // The KP-2A flies in the scene itself, in the light of its sky (scenes/scene.css).
      if (OWN_CRAFT.test(url) || OWN_CRAFT.test(modelUrl)) return;
      const next = rotorView(modelUrl, runway);
      if (next !== source) {
        source = next;
        photo = still = null;
        coming = Boolean(url || next);
        stop?.();
        if (!stop) paint();
        stop = playRotorView(doc, source, image => {moving = image; paint();});
      }
      if (!url || photo?.getAttribute?.('src') === url) return;
      const image = photo = doc.createElement('img');
      coming = true;
      image.alt = '';
      image.onload = () => {
        if (photo !== image || !active()) return;
        still = image;
        paint();
      };
      image.onerror = () => {
        if (photo !== image) return;
        coming = false;
        paint();
      };
      image.src = url;
      paint();
    },
    portrait(canvas) {
      still = canvas;
      paint();
    },
    stop() {
      stop?.();
      stop = photo = null;
    },
  };
}

// The first launch downloads the map code before its dialog exists.
// Keep the same aircraft and title above the line during that download.
export function flightHeader(heading, {title, preview, modelUrl, runway}) {
  const doc = heading.ownerDocument;
  const art = doc.createElement('span'), name = doc.createElement('span');
  art.className = 'loading-flight-art';
  name.className = 'loading-flight-name';
  name.textContent = title;
  heading.dataset.flight = 'true';
  heading.replaceChildren(art, name);
  let active = true;
  const view = aircraftView(heading, art, runway, () => active);
  view.preview(preview, modelUrl);
  return () => { active = false; view.stop(); };
}

// How long the cover of the map takes to dissolve (loading.css), and the moment after which nothing of it is left.
const DISSOLVED_MS = 440;

// Completed checks, not elapsed seconds. Provider attachment, tiles on screen
// and the last model/label are separate events. Tiles may queue again later.
function mapSteps(stage, state) {
  // The first eighth covers first use of the shared map. Phones and the
  // regional overview skip the city sweep and join at the quality check.
  if (stage === 'preview') {
    if (state?.pending === 'terrain') return 7 / 8;
    if (state?.pending === 'quality') return 6 / 8;
    if (state?.pending !== 'drawing' || !(state.total > 0)) return 0;
    return (1 + 4 * state.ready / state.total) / 8;
  }
  if (stage === 'routes') return 1;
  if (stage === 'decks') return 1 + state.ready / state.total;
  if (stage === 'drawn') return 7;
  if (stage !== 'map') return 0;
  const imagery = state?.imagery === 'ready', terrain = state?.terrain === 'ready';
  const tiles = Boolean(state?.tilesLoaded);
  const ground = state?.ground;
  const drawing = !tiles && ground?.total > 0
    ? (1 + Number(ground.queued === 0) + Number(ground.covered)) / 4 : 0;
  return 2 + Number(imagery) + Number(terrain) + Number(tiles) + drawing + Number(tiles && imagery && terrain && !state.pending);
}

// The map, piloted flights and automatic tests share a cover. Each opening
// owns its callbacks, so an aborted flight cannot repaint the one after it.
export class WorkspaceLoading {
  constructor(dialog) {
    this.dialog = dialog;
    this.cancel = dialog.querySelector('#operations-loading-return');
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      this.cancel.onclick?.();
    });
    dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      dialogEscape(event);
    });
  }

  // `kind`: 'operations' (the map), 'drone' and 'vdt' (a flight room), 'plan' (a planned flight stood on the map:
  // its plan, its flight and the map, `manual` when the pilot is seated instead of the flight being computed,
  // `replay` when a record is read).
  open(kind, {title, label, language = 'ko', portrait, modelUrl, cancel, runway = false, schedule = false, manual = false, replay = false, initialShare = 0}) {
    const {dialog, cancel: button} = this, covers = this;
    if (dialog.open) throw new Error('A workspace is already opening');
    this.gone?.();
    const find = selector => dialog.querySelector(selector);
    const bar = find('.operations-loading-bar');
    const retry = find('#operations-loading-retry');
    retry.hidden = true;
    retry.textContent = language === 'en' ? 'Try again' : '다시 시도';
    bar.hidden = false;
    let failed = false;
    const art = find('#operations-loading-aircraft');
    const status = find('#operations-loading-label');
    const english = language === 'en';
    dialog.lang = language;
    dialog.dataset.workspace = kind;
    dialog.dataset.runway = String(runway);
    find('#operations-loading-title').textContent = title;
    status.textContent = loadingWord(label);
    bar.removeAttribute('aria-valuenow');
    bar.style.setProperty('--loading-progress', '0%');
    button.hidden = !cancel;
    button.textContent = english ? 'Cancel' : '취소';
    let last = 0, planAt = 0, mapAt = 0, received = 0, modelShare = 0;
    const start = Number.isFinite(initialShare) ? Math.min(.99, Math.max(0, initialShare)) : 0;
    // On a single flight the map and flight record are prepared in parallel.
    // Reserve the last check for the scene's own signal, including on replay.
    // A large aircraft file can take as long as several map steps. A cache
    // hit has no transfer events and earns its share when the mesh arrives.
    const planShare = () => (mapAt + planAt + 4 * modelShare) / ((replay ? 14 : 15) + (manual ? 0 : 3));
    // What the map is still waiting for, in words.
    const mapWords = state => {
      if (state?.pending === 'drawing') {
        const count = `${state.ready} / ${state.total}`;
        return [`지도 화면 준비 중 ${count}`, `Preparing map views ${count}`];
      }
      if (state?.pending === 'quality') return ['화면 품질 조정 중', 'Calibrating display quality'];
      if (state?.pending === 'terrain') return ['버티포트 지형 확인 중', 'Checking vertiport terrain'];
      if (state?.pending === 'imagery') return ['지도 영상 불러오는 중', 'Loading map imagery'];
      if (state?.total > 0) {
        if (state.ready === state.total) return ['항로 배치 중', 'Placing routes'];
        const count = `${state.ready} / ${state.total}`;
        return [`버티포트 배치 중 ${count}`, `Placing vertiports ${count}`];
      }
      if (state?.imagery && state.imagery !== 'ready') return ['지도 영상 불러오는 중', 'Loading map imagery'];
      if (state?.terrain && state.terrain !== 'ready') return ['지형 불러오는 중', 'Loading terrain'];
      if (state?.pending === 'preparing') return ['기체 모델 준비 중', 'Preparing aircraft models'];
      if (state?.pending === 'facilities') return ['버티포트 시설 준비 중', 'Preparing vertiport facilities'];
      if (state?.pending === 'buildings') return state.tiles > 0
        ? [`건물 타일 ${state.tiles}개 수신`, state.tiles === 1 ? '1 building tile loaded' : `${state.tiles} building tiles loaded`]
        : ['주변 건물 준비 중', 'Preparing nearby buildings'];
      if (state?.pending === 'lights') return ['야간 불빛 준비 중', 'Preparing city lights'];
      if (state?.pending === 'routes') return ['항로 이름표 준비 중', 'Preparing route labels'];
      if (state?.tilesLoaded) return ['지도 화면 확인 중', 'Checking the map view'];
      const ground = state?.ground;
      if (ground?.queued > 0) return [`지도 타일 대기 ${ground.queued}개`,
        ground.queued === 1 ? '1 map tile queued' : `${ground.queued} map tiles queued`];
      if (ground?.total > 0) {
        const count = `${ground.ready} / ${ground.total}`;
        return [`지형 그리는 중 ${count}`, `Drawing terrain ${count}`];
      }
      return ['주변 지도 불러오는 중', 'Loading the local map'];
    };
    const ticket = {
      get active() {return dialog.open && button.onclick === back;},
      preview(url, selectedUrl = modelUrl) {
        if (this.active && !failed) view.preview(url, selectedUrl);
      },
      fail(message, again) {
        if (!this.active || failed) return;
        view.stop();
        failed = true;
        dialog.dataset.failed = 'true';
        status.textContent = message;
        bar.hidden = true;
        retry.hidden = false;
        retry.onclick = () => {
          if (!this.active) return;
          this.close();
          return again();
        };
        retry.focus?.({preventScroll: true});
      },
      destination({phase,ready,total}) {
        if (!schedule || !this.active || failed) return;
        if (phase === 'preparing' && total > 0 && Number.isFinite(total) && Number.isFinite(ready)) {
          const share = Math.max(0, Math.min(1, ready / total));
          this.progress((1 + share) / 8, `${english ? 'Aircraft models' : '기체 모델'} ${ready} / ${total}`);
        } else if (phase === 'buildings' || phase === 'facilities') {
          this.mapStage('map', {pending:phase});
        } else if (phase === 'ready') {
          this.progress(2 / 8, english ? 'Checking the map view' : '지도 화면 확인 중');
        }
      },
      mapStage(stage, state) {
        if (kind !== 'operations' || !this.active || failed) return;
        const messages = {
          setup: ['운항 설정 확인 중', 'Checking flight settings'],
          preview: mapWords(state),
          routes: ['버티포트와 항로 불러오는 중', 'Loading vertiports and routes'],
          decks: mapWords(state),
          map: mapWords(state),
          drawn: ['운항 화면 준비 중', 'Preparing the operations view'],
          ready: ['화면 여는 중', 'Opening the workspace'],
        };
        if (schedule) {
          messages.setup = ['운항 시간표 확인 중', 'Checking the timetable'];
          messages.routes = ['출발지에 기체 배치 중', 'Positioning aircraft at departure stands'];
        }
        let text = messages[stage];
        if (!text) return;
        if (schedule && stage === 'routes' && state?.pending === 'preparing')
          text = ['기체 모델 준비 중', 'Preparing aircraft models'];
        const done = stage === 'ready';
        this.progress(done ? 1 : mapSteps(stage, state) / 8, text[english ? 1 : 0], done);
      },
      modelProgress({loaded, total}) {
        if (kind !== 'plan' || !this.active || failed || modelShare >= 1 || !Number.isFinite(loaded) || loaded <= received) return;
        const mb = Math.floor(loaded / 1e6), known = Number.isFinite(total) && total >= loaded;
        if (mb === Math.floor(received / 1e6) && !(known && loaded === total)) return;
        received = loaded;
        if (known) modelShare = loaded / total;
        let word;
        if (planAt >= (replay ? 2 : 3)) {
          const volume = mb + (known ? ' / ' + Math.ceil(total / 1e6) : '') + ' MB';
          word = modelShare === 1 ? (english ? 'Placing the aircraft model' : '기체 모델 배치 중')
            : (english ? 'Loading aircraft ' : '기체 수신 중 ') + volume;
        }
        this.progress(planShare(), word);
      },
      // A planned flight: 'plan' (saved), 'fly' or 'record' (computed, or read back; 'wait' while the server computes
      // another one), 'terrain' and 'scene' (stood on the map), 'ready'. How long the flight takes to compute is not known.
      planStage(stage, state) {
        if (kind !== 'plan' || !this.active || failed) return;
        const current = (replay ? {plan: 0, fly: 0, record: 0, terrain: 1, scene: 2, mesh: 3, materials: 4, aircraft: 5, ready: 6}
          : {plan: 0, fly: 1, wait: 1, record: 1, terrain: 2, scene: 3, mesh: 4, materials: 5, aircraft: 6, ready: 7})[stage];
        if (current === undefined) return;
        if (current >= (replay ? 3 : 4)) modelShare = 1;
        const programs = stage === 'materials' && state?.total > 0 && state.ready >= 0 && state.ready <= state.total;
        planAt = Math.max(planAt, current + (programs ? state.ready / state.total : 0));
        const text = {
          plan: ['비행 계획 확인 중', 'Checking the flight plan'],
          fly: ['비행 계산 중', 'Computing the flight'],
          wait: ['앞 비행 계산 완료 대기 중', 'Waiting for the flight before it to be computed'],
          record: ['비행 기록 불러오는 중', 'Reading the flight record'],
          terrain: ['지형 높이 확인 중', 'Checking terrain heights'],
          scene: manual ? ['기체 배치와 조종석 준비 중', 'Placing the aircraft and the cockpit']
            : ['기체와 주변 장면 준비 중', 'Preparing the aircraft and the scene'],
          mesh: ['기체 모델 배치 중', 'Placing the aircraft model'],
          materials: ['기체 재질 준비 중', 'Preparing aircraft materials'],
          aircraft: mapWords(state),
          ready: ['비행 화면 여는 중', 'Opening the flight view'],
        }[stage];
        const done = stage === 'ready';
        const count = programs ? ' ' + state.ready + ' / ' + state.total
          : stage === 'materials' && state?.ready > 0 ? ' ' + state.ready + (english ? ' ready' : '개 완료') : '';
        this.progress(done ? 1 : planShare(), text[english ? 1 : 0] + count, done);
      },
      // The map is made ready beside the calculation. While that still runs its own words stay; afterwards the
      // cover says what the map is waiting for.
      mapProgress(stage, state) {
        if (kind !== 'plan' || !this.active || failed) return;
        mapAt = Math.max(mapAt, mapSteps(stage, state));
        const showMap = planAt >= (replay ? 1 : 2) && (stage === 'map' || stage === 'decks' || stage === 'preview');
        this.progress(planShare(), showMap ? mapWords(state)[english ? 1 : 0] : null);
      },
      flightProgress(share, ready) {
        if (!this.active || failed) return;
        if (!ready) return this.progress(share);
        if (ready.slowFrames && !dialog.dataset.slowFrames) dialog.dataset.slowFrames = 'true';
        const counts = ready.tiles > 0 ? (english ? 'Building tiles ready ' + ready.tiles : '건물 타일 ' + ready.tiles + '개 준비 완료') : null;
        const message = !ready.aircraft ? (english ? 'Loading aircraft' : '기체 불러오는 중')
          : !ready.site ? (english ? 'Preparing the takeoff area' : '이륙장 준비 중')
          : !ready.map && ready.pending === 'buildings' ? counts || mapWords(ready)[english ? 1 : 0]
          : !ready.map && ready.pending === 'facilities' ? mapWords(ready)[english ? 1 : 0]
          : !ready.map && ready.pending === 'surround' ? (english ? 'Preparing the panorama' : '주변 시야 준비 중')
          : !ready.map ? (english ? 'Loading nearby terrain' : '주변 지형 불러오는 중')
          : (english ? 'Opening the flight view' : '비행 화면 여는 중');
        this.progress(share, message);
      },
      progress(share, message, done = false) {
        if (!this.active || failed || last === 100) return;
        const word = message && loadingWord(message);
        if (word) turnWord(status, word);
        if (!Number.isFinite(share)) return;
        const value = done ? 100 : Math.min(99, Math.round((start + (1 - start) * share) * 100));
        if (value <= last) return;
        last = value;
        bar.setAttribute('aria-valuenow', String(value));
        bar.style.setProperty('--loading-progress', value + '%');
      },
      close() {
        if (!this.active) return;
        view.stop();
        retry.onclick = button.onclick = null;
        retry.hidden = true;
        delete dialog.dataset.failed;
        // The map behind it is whole, and it is uncovered softly; what a flight room shows starts moving at once.
        const dissolves = kind === 'operations' || kind === 'plan';
        if (dissolves) dialog.dataset.leaving = 'true';
        dialog.close();
        let timer;
        const gone = covers.gone = () => {
          clearTimeout(timer);
          if (covers.gone === gone) covers.gone = null;
          delete dialog.dataset.leaving;
          art.replaceChildren();
          delete dialog.dataset.portrait;
          delete dialog.dataset.workspace;
          delete dialog.dataset.runway;
          delete dialog.dataset.slowFrames;
        };
        if (dissolves) timer = setTimeout(gone, DISSOLVED_MS);
        else gone();
      },
    };
    const back = () => {
      if (!ticket.active || !cancel) return;
      ticket.close();
      cancel();
    };
    button.onclick = back;
    dialog.showModal();
    void wakeScene(dialog.querySelector('.scene'));
    if (start > 0) ticket.progress(0);
    const view = aircraftView(dialog, art, runway, () => ticket.active && !failed);
    if (modelUrl) ticket.preview(null, modelUrl);
    // The original canvas stays in the model editor. A missing portrait
    // keeps the flight mark visible and never delays the scene.
    if (portrait && !OWN_CRAFT.test(modelUrl)) Promise.resolve(portrait).then(source => {
      if (!ticket.active || failed || !source?.width || !source.height) return;
      const copy = dialog.ownerDocument.createElement('canvas');
      copy.width = source.width;
      copy.height = source.height;
      copy.getContext('2d').drawImage(source, 0, 0);
      view.portrait(copy);
    }).catch(() => {});
    return ticket;
  }
}
