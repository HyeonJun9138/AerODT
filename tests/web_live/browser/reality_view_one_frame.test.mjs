// AI Labs' reality view as one page in the studio frame (ADR 20261211_ai_labs_one_frame): every route is set, flown
// and ended in the same windows, nothing opens in a tab or a window of its own, and the pages that go with the
// flight are views in the bar.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {FakeElement, fakeDocument} from './fake_dom.mjs';

const repo = new URL('../../../', import.meta.url);
registerHooks({resolve(id, context, next) {
  if (id.startsWith('/visualization/')) return next(new URL('visualization/web/' + id.slice(15), repo).href, context);
  return next(id, context);
}});
const folder = 'solutions/aam/flight_simulation/ui/reality_view/';
const read = name => readFileSync(new URL(folder + name, repo), 'utf8');
const studio = read('studio.js'), windows = read('block_comparison.js'), css = read('reality_view.css');
const {BlockComparison} = await import(new URL(folder + 'block_comparison.js', repo).href);

test('the page opens nothing in a tab, a pop-up or a window over the frame', () => {
  for (const [name, source] of [['studio.js', studio], ['block_comparison.js', windows]]) {
    assert.doesNotMatch(source, /\.open\(\s*(url|new URL|['"`])/, name + ': no window.open');
    assert.doesNotMatch(source, /showModal\(/, name + ': no modal dialog');
    assert.doesNotMatch(source, /setAttribute\('popover'|popovertarget|showPopover/, name + ': no pop-over of settings');
    assert.doesNotMatch(source, /_blank/, name + ': no link to a new tab');
  }
  assert.doesNotMatch(css, /reality-flight-window|reality-options/, 'the full-screen flight window and the settings pop-over are gone');
  // The flight windows are a dialog shown inside the page, under the bar and beside the sidebar.
  assert.match(windows, /studio\.host\.append\(dialog\);flightPane\.append\(studio\.stage\);dialog\.show\(\);/);
});

test('every route the studio flies can be chosen in the flight window, and only there', () => {
  const known = studio.match(/export const ROUTES = Object\.freeze\(\[([^\]]+)\]\)/)[1].match(/'[a-z_]+'/g).map(id => id.slice(1, -1));
  const rows = [...windows.match(/const ROUTES=\[([\s\S]*?)\n\];/)[1].matchAll(/\['([a-z_]+)','([a-z_]+)','([^']+)','([^']+)'\]/g)];
  assert.deepEqual([...new Set(rows.map(row => row[2]))].sort(), [...known].sort());
  assert.equal(new Set(rows.map(row => row[1])).size, rows.length, 'each choice has its own value');
  assert.ok(rows.every(row => !/[·•|→]/.test(row[3])), 'names without ornament');
  // The bar holds the page's views and the windows' buttons, no flight control of its own.
  assert.doesNotMatch(studio, /startButton|stopButton|receiverButton|sceneButton|blockButton|optionsButton/);
  assert.match(studio, /await this\.activate\(\);\s*\/\/[^\n]*\n\s*await this\.openBlock\(false\);/, 'the windows open for whatever route the page starts with');
});

test('the pages that go with the flight are views in the bar, shown inside the frame', () => {
  const views = [...studio.match(/const VIEWS = Object\.freeze\(\[([\s\S]*?)\]\);/)[1].matchAll(/\['([a-z]+)', '([^']+)', '([^']+)'\]/g)].map(row => row[1]);
  assert.deepEqual(views, ['flight', 'recordings', 'sample', 'photos', 'training']);
  assert.ok(views.length <= 5, 'a segmented choice holds five at most');
  for (const page of ['receiver.html', 'street.html', 'field_photo.html', 'urban_report.html']) assert.ok(studio.includes(`'${page}'`), page);
  assert.match(studio, /frame\.contentDocument\.body\.dataset\.embedded = 'true'/, 'the page is told it stands in the frame');
  assert.match(css, /\.reality-sheet \{ position:absolute; inset:0;/);
  assert.match(css, /body\[data-embedded\] :is\(#last-recording,#replay-link,#open-field-photos,a\[href="\.\/urban_report\.html"\],\.street-live-link\) \{ display:none; \}/);
  // A flight under way is not left by a view: the other views wait for its end.
  assert.match(studio, /button\.disabled = flying && button\.dataset\.view !== 'flight';/);
  assert.match(studio, /if \(view === this\.view \|\| \(this\.flight && view !== 'flight'\)/);
});

// The windows without their page: the parts a flight report touches.
function flightWindows(more = {}) {
  const fields = new Map(), dialog = new FakeElement('dialog');
  dialog.hasAttribute = name => name in dialog.attributes;
  const doc = {...fakeDocument, defaultView: {CustomEvent: globalThis.CustomEvent}, dispatchEvent: () => true};
  const studioStub = {doc, session: 'one', text: ko => ko, send() {}, latest: null,
    win: {location: {origin: 'https://aerodt.test'}, performance: {now: () => 1000}, setTimeout: () => 1, clearTimeout() {}}};
  const view = Object.assign(Object.create(BlockComparison.prototype), {studio: studioStub, dialog, run: new FakeElement('button'),
    exit: new FakeElement('button'), split: new FakeElement('div'), frames: new Map(), exposures: [], arrivals: [], draws: [], cameraTimes: [],
    el: name => {if (!fields.has(name)) fields.set(name, new FakeElement('span')); return fields.get(name);}, ...more});
  return {view, field: name => fields.get(name)?.textContent};
}
const free = (time_s, more = {}) => ({time_s, phase: 'flying', paused: false, altitude_m: 12.34, north_mps: 3, east_mps: 4,
  climb_mps: 0, heading_deg: -90, north_m: 30, east_m: 40, ...more});

test('a flight with no course to be along shows where it stands', () => {
  const {view, field} = flightWindows({solo: true});
  view.flightState(free(75));
  assert.equal(field('[data-time]'), '1:15');
  assert.equal(field('[data-height]'), '12.3');
  assert.equal(field('[data-groundspeed]'), '18', '5 m/s over the ground');
  assert.equal(field('[data-heading]'), '270°');
  assert.equal(field('[data-distance]'), '50 m', 'from where it lifted off');
  assert.equal(field('[data-phase]'), '비행 중');
  assert.equal(view.run.disabled, false, 'its run is the pilot\'s from the first report');
  view.flightState(free(76, {paused: true}));
  assert.equal(field('[data-phase]'), '일시정지');
});

test('away from the campus the pass ends on its own landing, and the same window flies it again', () => {
  const {view, field} = flightWindows({solo: true, trial: new FakeElement('select')});
  assert.equal(view.paired, false);
  view.flightState(free(40));
  view.flightState(free(52, {phase: 'ready', street_pass: {leg: 5, legs: 5, manual: false, complete: true}}));
  assert.equal(view.finished, true);
  assert.equal(field('[data-phase]'), '착륙 완료');
  assert.equal(view.run.disabled, false);
  assert.equal(view.trial.disabled, false, 'another route can be chosen again');
  assert.equal(view.exit.hidden, true, 'there is no flight left to end');
});

test('beside a campus course nothing of the free flight\'s reading is taken', () => {
  const {view, field} = flightWindows();
  assert.equal(view.paired, true, 'made without a word about its kind, it is the map\'s');
  view.flightState({...free(10), urban_course: {segment: 0, progress_m: 20, planned_m: 490, complete: false}, urban_actors: []});
  assert.equal(field('[data-distance]'), '20 / 490 m');
  assert.equal(view.finished, undefined);
});

test('an exposure the server refuses is asked for again, and said, instead of ending the map\'s observation', () => {
  // Every campus course is flown beside the map now, and the courses away from the lake are read by the surface
  // model alone: one 503 from it (the model not loaded, the machine under load) must not leave the flight waiting.
  const worker = read('live_street_worker.js'), perception = read('urban_perception.js');
  assert.match(worker, /if\(res\.status===408\|\|res\.status>=500\)\{await res\.arrayBuffer\(\);preview\.close\(\);return \{busy:true,notice:'Camera inference '\+res\.status\};\}/);
  assert.match(worker, /if\(ready\.busy\)\{self\.postMessage\(\{sequence:data\.sequence,busy:true,notice:ready\.notice\}\);return;\}/, 'the detail worker passes the refusal on');
  assert.match(worker, /if\(context\.busy&&context\.notice\)contextRetryAt=performance\.now\(\)\+10000;/, 'the optional landmark survey still backs off');
  assert.match(perception, /const notice=code\?this\.text\('카메라 인식 서버 응답 '\+code,data\.notice\):data\.notice;/, 'said in the viewer\'s language');
});

test('every campus course is photographed the same way beside the map', () => {
  // A course without scripted traffic used to be flown with the receiver in a window of its own, over the
  // camera stream. Beside the map its pictures are taken on the page, and each one names its pass: the receiver
  // gives its credit for the next picture back only for a picture that does (2026-12-11: without it the arts
  // course ran at 0.6 to 5 exposures a second and stopped; with it 16 to 23).
  const flight = read('urban_flight.js');
  assert.match(studio, /const liveStreet=local&&format\.startsWith\('street'\)&&Boolean\(this\.urban\?\.course\);/);
  assert.match(studio, /const pass=liveStreet\?\(traffic\?'traffic':'detail'\):null;/);
  assert.match(flight, /this\.clearance,2,Boolean\(course\),true\);/, 'the rig\'s canvas can be handed over for every campus course');
  assert.match(read('receiver.js'), /if\(data\?\.pass\)streetCredits=Math\.max\(0,streetCredits-1\);/);
});

test('the pages that go with the flight show no middle dot between words', () => {
  // DESIGN.md "글": lists take commas or 와/과, a name and its detail a colon or brackets (2026-12-12 sweep).
  for (const name of ['receiver.html', 'receiver.js', 'camera_recording_player.js', 'surround_panel.js', 'surface_photo_inspector.js',
    'street_panel.js', 'street_replay.js', 'pedestrian_view.js', 'street.html', 'field_photo.html', 'field_photo.js',
    'urban_perception.js', 'urban_report.html', 'urban_report.js', 'landing_overlay.js']) {
    assert.deepEqual(read(name).split('\n').filter(line => line.includes('·')), [], name);
  }
});

test('recorded footage with nothing recorded is one short line and one press to record the next flight', () => {
  const page = read('receiver.html'), player = read('camera_recording_player.js');
  assert.match(page, /<section class="recording-empty" id="recording-empty" hidden[^>]*>\s*<p class="adt-empty" title="[^"]+" data-en="No camera recordings">저장한 카메라 기록 없음<\/p>/);
  assert.match(page, /<button type="button" class="adt-btn adt-btn--primary" id="record-next-flight" hidden/);
  assert.match(player, /document\.body\.toggleAttribute\('data-no-recordings', !records\.length\);/);
  assert.match(player, /next\.onclick = \(\) => frame\?\.dispatchEvent\(new CustomEvent\('reality-view:record-flight'\)\);/);
  assert.match(css, /body\[data-no-recordings\] :is\(#camera-playback,\.reality-tabs,\[role=tabpanel\],\.reality-readouts\) \{ display:none; \}/);
  // The studio ticks 원본 기록 in the flight window and opens the flight view.
  assert.match(studio, /frame\.addEventListener\('reality-view:record-flight', \(\) => \{\s*this\.blockRecord = true;\s*if \(this\.block\?\.record\) this\.block\.record\.checked = true;\s*this\.show\('flight'\);/);
});

test('the camera windows inside the companion views float over the page instead of a modal over a dimmed page', () => {
  for (const name of ['receiver.js', 'street_panel.js', 'surface_photo_inspector.js', 'camera_recording_player.js', 'urban_perception.js',
    'street_replay.js', 'field_photo.js', 'urban_report.js']) assert.doesNotMatch(read(name), /showModal\(/, name);
  assert.match(css, /#raw-inspector\[open\] \{ position: fixed; inset: 0; z-index: 10; margin: auto;/);
  assert.doesNotMatch(css, /#raw-inspector::backdrop/);
  const street = read('street_view.css');
  assert.match(street, /\.street-inspect \{\n  position:fixed; inset:0; z-index:10; margin:auto;/);
  assert.doesNotMatch(street, /\.street-inspect::backdrop/);
  // No record button that never shows (the flight window's 원본 기록 records), no second way to the 리얼리티 뷰 tab,
  // and no lines of explanation under the views (DESIGN.md: guidance goes to the bar's help).
  assert.doesNotMatch(read('receiver.html'), /capture-record|open-object-view|surround-method|urban-surface/);
  assert.match(css, /\.reality-receiver\[data-embedded\] \.reality-receiver-bar:not\(:has\(#record-feedback:not\(:empty\)\)\)/,
    'inside the frame the bar shows while it says how the recording goes');
});

test('how the recording of a flight goes is said beside the flight window\'s 원본 기록 tick', () => {
  // Beside the map the receiver's own bar is hidden (body[data-comparison]); it marks its state for the window.
  const receiver = read('receiver.js').replaceAll('\r\n', '\n'), block = windows.replaceAll('\r\n', '\n');
  assert.match(receiver, /recordFeedback\.dataset\.state=state==='recording-error'\?'error':recordingId\?'recording':'closed';/);
  assert.match(receiver, /recordFeedback\.dataset\.state = 'closed';/, 'a recording cut off by the link is closed too');
  assert.match(block, /const said=\{recording:this\.studio\.text\('저장 중','saving'\),closed:this\.studio\.text\('저장됨','saved'\),error:this\.studio\.text\('저장 실패','not saved'\)\};/);
  assert.match(block, /const named=recordName\.dataset\.name\?\?=recordName\.textContent;/, 'the tick keeps its own name');
  assert.match(block, /recordName\.textContent=state\?named\+', '\+state:named;/);
  assert.match(block, /this\.recordObserver\?\.disconnect\(\);\n\s*this\.toolEvents\?\.abort\(\);/, 'let go with the windows');
});

test('the training view shows the detectors the server has and answers with, not training runs that are gone', () => {
  const page = read('urban_report.html'), script = read('urban_report.js');
  assert.match(script, /fetch\('\/api\/v1\/drone\/urban\/detectors'/);
  assert.doesNotMatch(page + script, /urban\/training|urban\/schedule|campus_status|schedule-form|2048 원본/);
  assert.match(page, /href="\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/platform\/web\/design_system\/base\.css"/, 'the design system parts are loaded');
  assert.match(script, /el\('detector-rows'\)\.replaceChildren/);
  // Which graph answers from 27 m up (2026-12-12: v8's own instead of the one built on v6).
  assert.match(script, /current\.high_altitude\.minimum_height_m\+' m 이상',\s*'v'\+\(current\.high_altitude\.graph\?\.match\(\/_v\(\\d\+\)\/\)\?\.\[1\]\?\?current\.version\)\+' 그래프'/);
  // And the heights a graph trained for them was trained on (2026-12-12: v8's own, on views 25 to 45 m).
  assert.match(script, /\(current\.high_altitude\.heights_m\?', '\+current\.high_altitude\.heights_m\.join\('~'\)\+' m 학습':''\)/);
});

test('a recording opens where it has a pose and is answered as the flight was, without the surface views', () => {
  // 2026-12-12: recordings opened at their first exposure (on the ground, navigation not yet settled) and asked the
  // surface model, which is no longer kept, so 리얼리티 뷰 said HTTP 422 and 도심 인지 HTTP 503.
  const player = read('camera_recording_player.js'), perception = read('urban_perception.js');
  const receiver = read('receiver.js').replaceAll('\r\n', '\n');
  assert.match(player, /await this\.seek\(time==null\?await this\.firstPosed\(this\.run,request\.signal\):nearestExposure\(index\.frames,time\)\);/);
  assert.match(player, /async firstPosed\(run, signal\) \{\n    for \(let i=0; i<Math\.min\(run\.frames\.length,128\); i\+\+\) if \(await this\.poseAt\(run,i,signal\)\) return i;/);
  assert.match(perception, /if\(\(sample\.liveStreet\|\|sample\.physical\)&&this\.streetOnly&&!this\.liveFailed/, 'a replay goes to the six-lens traffic detector');
  assert.match(receiver, /if\(registry\?\.campus\?\.surface!==false\)return;\n  surfaceModel=false;\n  document\.getElementById\('tab-urban'\)\.hidden=true;materialButton\.hidden=true;\n  if\(activeTab==='urban'\)selectTab\('street'\);/);
  assert.match(receiver, /materialButton\.hidden=!surfaceModel\|\|observation\?\.version!==2/);
  assert.match(receiver, /const shown = tabs\.filter\(tab => !tab\.button\.hidden\)/, 'the arrow keys pass over a tab not offered');
  // A paused replay sent to another moment showed no road user (one exposure, a fresh tracker): that exposure is
  // also taken as the two before it, with nothing more fetched.
  assert.match(perception, /still:Boolean\(sample\.replay&&!this\.isReplayPlaying\?\.\(\)\)/);
  const worker = read('street_camera_worker.js');
  assert.match(worker, /const STILL_BEFORE_S=\[\.08,\.04\];/);
  assert.match(worker, /if\(data\.still&&fresh\)\{\n    for\(const back of STILL_BEFORE_S\)\{/);
});

test('a short screen keeps the flight windows on it and the camera window clear of the readings', () => {
  // 2026-12-12 at 1280 x 720: the flight picture window ran off the screen under the flight window, the camera window
  // stood under the readings strip with dark bands beside its lenses, and the training facts left a grey empty cell.
  assert.match(css, /\.block-settings select:disabled \{ appearance:none; height:auto; padding:0; border-color:transparent; background:transparent; opacity:1;/,
    'in flight the settings read as values, a short line each');
  assert.match(css, /:is\(#studio-shell,\.mw-root,#home,\.ww-shell\) \.block-settings select:disabled:not\(\[multiple\]\):not\(\[size\]\) \{ padding-right:0!important; background-image:none!important; \}/,
    'the shared caret, set with weight, goes too');
  assert.match(css, /\.block-comparison \.adt-float\[data-panel=picture\] \{ flex:0 1 auto; min-height:120px; \}/);
  assert.match(css, /\.block-picture \{ flex:0 1 auto; min-height:0; aspect-ratio:16 \/ 10;/, 'the picture gets lower rather than running off');
  const street = read('street_view.css');
  assert.match(street, /body\[data-comparison=true\] \.street-inspect \{\n  inset:0 0 82px; width:min\(850px,calc\(100vw - 24px\),calc\(\(min\(660px,100dvh - 106px\) - 139px\) \* 1\.5 \+ 26px\)\); height:min\(660px,calc\(100dvh - 106px\)\);/,
    'above the readings strip, as wide as its lenses need');
  assert.match(street, /width:min\(850px,calc\(100vw - 24px\),calc\(\(min\(660px,100dvh - 24px\) - 139px\) \* 1\.5 \+ 26px\)\);/);
  assert.match(css, /\.urban-report dl \{ display: flex; flex-wrap: wrap; gap: 1px;/);
  assert.match(css, /\.urban-report dl div \{ flex: 1 1 170px;/, 'the last line of facts widens to the end of the row');
});
