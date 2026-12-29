import {playRotorView, rotorView} from './branding/rotor_views.js';
import {dialogEscape} from './dialog_escape.js';

// Keep the selected still for slow connections, reduced motion and retries.
// A late canvas from the setup desk cannot replace an already spinning rig.
function aircraftView(dialog, art, runway, active) {
  const doc = dialog.ownerDocument;
  let source, stop, moving, still, photo;
  function paint() {
    if (!active()) return;
    const visible = moving ?? still;
    if (visible) {
      if (art.firstChild !== visible) art.replaceChildren(visible);
      dialog.dataset.portrait = 'true';
    } else {
      art.replaceChildren();
      delete dialog.dataset.portrait;
    }
  }
  return {
    preview(url, modelUrl) {
      const next = rotorView(modelUrl, runway);
      if (next !== source) {
        source = next;
        photo = still = null;
        stop?.();
        if (!stop) paint();
        stop = playRotorView(doc, source, image => {moving = image; paint();});
      }
      if (!url || photo?.getAttribute?.('src') === url) return;
      const image = photo = doc.createElement('img');
      image.alt = '';
      image.onload = () => {
        if (photo !== image || !active()) return;
        still = image;
        paint();
      };
      image.src = url;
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

// How long the cover of the map takes to dissolve (workspace_tools.css), and the moment after which nothing of it is left.
const DISSOLVED_MS = 440;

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
  // `replay` when a record is read). `back` is the word on the way back.
  open(kind, {title, label, detail = '', language = 'ko', portrait, modelUrl, cancel, back: backLabel, visual = false, runway = false, schedule = false, manual = false, replay = false}) {
    const {dialog, cancel: button} = this, covers = this;
    if (dialog.open) throw new Error('A workspace is already opening');
    this.gone?.();
    const find = selector => dialog.querySelector(selector);
    const bar = find('.operations-loading-bar');
    const number = find('#operations-loading-percent');
    const retry = find('#operations-loading-retry');
    retry.hidden = true;
    retry.textContent = language === 'en' ? 'Try again' : '다시 시도';
    bar.hidden = false;
    let failed = false;
    const caption = find('#operations-loading-detail');
    const art = find('#operations-loading-aircraft');
    const status = find('#operations-loading-label');
    const english = language === 'en';
    const stages = find('#operations-loading-stages');
    stages.hidden = true;
    const captions = schedule
      ? (english ? ['Timetable', 'Aircraft', '3D map'] : ['운항 시간표', '기체 배치', '3D 지도'])
      : kind === 'operations'
      ? (english ? ['Settings', 'Routes', '3D map'] : ['환경 설정', '시설과 항로', '3D 지도'])
      : kind === 'plan'
      ? (english ? [replay ? 'Flight record' : 'Flight plan', manual ? 'Aircraft' : replay ? 'Terrain' : 'Calculation', '3D map']
        : [replay ? '비행 기록' : '비행 계획', manual ? '기체 배치' : replay ? '지형 높이' : '비행 계산', '3D 지도'])
      : (english ? ['Aircraft', 'Takeoff area', 'Surroundings'] : ['기체', '이륙장', '주변 지도']);
    const marks = ['aircraft', 'site', 'map'].map((id, i) => {
      const mark = find('#loading-' + id);
      mark.textContent = captions[i];
      delete mark.dataset.current;
      delete mark.dataset.ready;
      return [id, mark];
    });
    dialog.lang = language;
    dialog.dataset.workspace = kind;
    dialog.dataset.runway = String(runway);
    find('#operations-loading-title').textContent = title;
    status.textContent = label;
    bar.removeAttribute('aria-valuenow');
    number.textContent = '';
    number.hidden = true;
    button.hidden = !cancel;
    button.textContent = backLabel ? backLabel : visual ? (english ? 'Back to conditions' : '시험 조건으로')
      : (english ? 'Back' : '돌아가기');
    let last = 0, planAt = 0;
    // What the map is still waiting for, in words.
    const mapWords = state => {
      if (state?.imagery && state.imagery !== 'ready') return ['지도 영상 불러오는 중…', 'Loading map imagery…'];
      if (state?.terrain && state.terrain !== 'ready') return ['지형 불러오는 중…', 'Loading terrain…'];
      if (state?.pending === 'preparing') return ['기체 모델 준비 중…', 'Preparing aircraft models…'];
      if (state?.pending === 'facilities') return ['버티포트 시설 준비 중…', 'Preparing vertiport facilities…'];
      if (state?.pending === 'buildings') return ['주변 건물 준비 중…', 'Preparing nearby buildings…'];
      if (state?.pending === 'lights') return ['야간 불빛 준비 중…', 'Preparing city lights…'];
      if (state?.pending === 'routes') return ['항로 이름표 준비 중…', 'Preparing route labels…'];
      if (state?.tilesLoaded) return ['지도 화면 확인 중…', 'Checking the map view…'];
      return ['주변 지도 불러오는 중…', 'Loading the local map…'];
    };
    const ticket = {
      get active() {return dialog.open && button.onclick === back;},
      detail(text) {
        if (!this.active) return;
        caption.textContent = text;
        caption.hidden = !text;
      },
      preview(url, selectedUrl = modelUrl) {
        if (this.active && !failed) view.preview(url, selectedUrl);
      },
      fail(message, again) {
        if (!this.active || failed) return;
        view.stop();
        failed = true;
        dialog.dataset.failed = 'true';
        status.textContent = message;
        number.hidden = stages.hidden = bar.hidden = true;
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
        if (phase === 'preparing' && total) {
          this.progress(null, `${english ? 'Aircraft models' : '기체 모델'} ${ready} / ${total}`);
        } else if (phase === 'buildings' || phase === 'facilities') {
          this.mapStage('map', {pending:phase});
        } else if (phase === 'ready') {
          this.progress(null, english ? 'Checking the map view…' : '지도 화면 확인 중…');
        }
      },
      mapStage(stage, state) {
        if (kind !== 'operations' || !this.active || failed) return;
        // The work in each step varies by network and scene. Only completed
        // steps are marked, with an indeterminate bar while the map loads.
        const current = ['setup', 'routes', 'map', 'ready'].indexOf(stage);
        if (current < 0) return;
        stages.hidden = false;
        marks.forEach(([, mark], i) => {
          mark.dataset.ready = String(i < current);
          mark.dataset.current = String(i === current);
        });
        const messages = {
          setup: ['운항 설정 확인 중…', 'Checking flight settings…'],
          routes: ['버티포트와 항로 불러오는 중…', 'Loading vertiports and routes…'],
          map: mapWords(state),
          ready: ['화면 여는 중…', 'Opening the workspace…'],
        };
        if (schedule) {
          messages.setup = ['운항 시간표 확인 중…', 'Checking the timetable…'];
          messages.routes = ['출발지에 기체 배치 중…', 'Positioning aircraft at departure stands…'];
        }
        let text = messages[stage];
        if (schedule && stage === 'routes' && state?.pending === 'preparing')
          text = ['기체 모델 준비 중…', 'Preparing aircraft models…'];
        this.progress(null, text[english ? 1 : 0]);
      },
      // A planned flight: 'plan' (saved), 'fly' or 'record' (computed, or read back; 'wait' while the server computes
      // another one), 'terrain' and 'scene' (stood
      // on the map), 'ready'. How long the flight takes to compute is not known, so only finished steps are marked.
      planStage(stage) {
        if (kind !== 'plan' || !this.active || failed) return;
        const current = (replay ? {plan: 0, fly: 0, record: 0, terrain: 1, scene: 2, ready: 3}
          : {plan: 0, fly: 1, wait: 1, record: 1, terrain: 2, scene: 2, ready: 3})[stage];
        if (current === undefined) return;
        planAt = current;
        stages.hidden = false;
        marks.forEach(([, mark], i) => {
          mark.dataset.ready = String(i < current);
          mark.dataset.current = String(i === current);
        });
        const text = {
          plan: ['비행 계획 확인 중…', 'Checking the flight plan…'],
          fly: ['비행 계산 중…', 'Computing the flight…'],
          wait: ['앞 비행 계산 완료 대기 중…', 'Waiting for the flight before it to be computed…'],
          record: ['비행 기록 불러오는 중…', 'Reading the flight record…'],
          terrain: ['지형 높이 확인 중…', 'Checking terrain heights…'],
          scene: manual ? ['기체 배치와 조종석 준비 중…', 'Placing the aircraft and the cockpit…']
            : ['기체와 주변 장면 준비 중…', 'Preparing the aircraft and the scene…'],
          ready: ['비행 화면 여는 중…', 'Opening the flight view…'],
        }[stage];
        this.progress(null, text[english ? 1 : 0]);
      },
      // The map is made ready beside the calculation. While that still runs its own words stay; afterwards the
      // cover says what the map is waiting for.
      mapProgress(stage, state) {
        if (kind !== 'plan' || !this.active || failed || planAt < (replay ? 1 : 2) || stage !== 'map') return;
        this.progress(null, mapWords(state)[english ? 1 : 0]);
      },
      flightProgress(share, ready) {
        if (!this.active || failed) return;
        if (!ready) return this.progress(share);
        if (ready.slowFrames && !dialog.dataset.slowFrames) dialog.dataset.slowFrames = 'true';
        stages.hidden = false;
        const pending = marks.findIndex(([id]) => !ready[id]);
        marks.forEach(([id, mark], i) => {
          mark.dataset.ready = String(Boolean(ready[id]));
          mark.dataset.current = String(i === pending);
        });
        const message = !ready.aircraft ? (english ? 'Loading aircraft…' : '기체 불러오는 중…')
          : !ready.site ? (english ? 'Preparing the takeoff area…' : '이륙장 준비 중…')
          : !ready.map ? (english ? 'Loading nearby terrain…' : '주변 지형 불러오는 중…')
          : (english ? 'Opening the flight view…' : '비행 화면 여는 중…');
        this.progress(share, message);
      },
      progress(share, message) {
        if (!this.active || failed) return;
        if (message && status.textContent !== message) status.textContent = message;
        if (!Number.isFinite(share)) return;
        const value = Math.min(99, Math.round(share * 100));
        if (value <= last) return;
        last = value;
        bar.setAttribute('aria-valuenow', String(value));
        bar.style.setProperty('--loading-progress', value + '%');
        number.hidden = false;
        number.textContent = value + '%';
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
    const view = aircraftView(dialog, art, runway, () => ticket.active && !failed);
    ticket.detail(detail);
    if (modelUrl) ticket.preview(null, modelUrl);
    // The original canvas stays in the model editor. A missing portrait
    // keeps the flight mark visible and never delays the scene.
    if (portrait) Promise.resolve(portrait).then(source => {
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
