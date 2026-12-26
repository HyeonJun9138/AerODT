import {platformWebResource} from './web_resource_paths.mjs';
// One way back, one frame, one set of icons and one voice of motion (ADR 20261129_gui_coherence).
// 2026-11-29 user request: back controls in one place and shape, icons of one set, more motion.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {ICON_NAMES,iconSvg} from '../../../platform/web/shell/icons.js';
import {domainWords} from '../../../platform/web/shell/domain_carousel.js';
import {shellWords} from '../../../platform/web/shell/home_language.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=path=>readFileSync(platformWebResource(path),'utf8');

test('home has one way back: the pill beside the logo names where it goes, from the solutions and from the modes',()=>{
  const source=read('shell/domain_carousel.js'),css=read('shell/domain_carousel.css');
  for(const language of ['ko','en']){
    const words=domainWords[language];
    assert.ok(words.back&&words.backSolutions&&words.backLabel&&words.backSolutionsLabel,language);
    assert.notEqual(words.back,words.backSolutions);
  }
  // From the modes it presses the home screen's own control, so the transition and the focus stay the home's.
  assert.match(source,/if\(this\.atModes\)this\.root\.querySelector\('\[data-home-back\]'\)\?\.click\(\);else this\.goBack\(\);/);
  assert.match(source,/attributeFilter:\['data-level','data-picking','data-home-domain'\]/);
  assert.match(source,/this\.atModes&&!this\.active\?\[words\.backSolutions,words\.backSolutionsLabel\]:\s*list\?\[words\.backAam,words\.backAamLabel\]:\[words\.back,words\.backLabel\]/);
  // The modes' own button stands down while the pill is there.
  assert.match(css,/#home:has\(\.domain-back\) \.home-back\.adt-btn\{display:none\}/);
});

test('a map workspace goes up from the first place of its bar, as a studio does',()=>{
  const bar=read('shell/app_topbar.js'),sidebar=read('shell/app_sidebar.js'),app=read('app.js');
  // The back button comes before the title, and is shown only when there is somewhere to go.
  assert.match(bar,/this\.back,this\.title,this\.flightViews,h\('span',\{class:'app-topbar__spacer'\}\)/);
  assert.match(bar,/class:'adt-btn adt-btn--quiet adt-btn--s app-topbar__back',hidden:true/);
  // One flight on the map may stand its own way back there for as long as it has the bar (setFlight).
  assert.match(bar,/const shown=Boolean\(back\?\.label&&\(this\.flight\?\.back\?\.go\|\|this\.onBack\)\);/);
  // A map and a studio in a supported field return to one shared task directory.
  assert.match(sidebar,/return taskBack\(this\.language,this\.context\?\.solution,this\.context\?\.item\);/);
  assert.match(sidebar,/back:this\.wayBack\(\)/);
  assert.match(app,/onBack:showWorkspaceTasks,/);
  assert.match(app,/const showWorkspaceTasks=\(\)=>\{[\s\S]{0,400}?goAbove\(solution,item\);/);
  // Up is the page above: the list of the part, or the three cards for a page that a card opens.
  assert.match(app,/const goAbove=\(solution,item\)=>\{\s*const part=partOf\(solution,item\)\?\?home\.domain;\s*if\(part==='flight_design'\|\|part==='cinema'\)goCards\(part\);\s*else goList\(part,\{modeId:item\?\.id,solution\}\);/);
  for(const language of ['ko','en'])assert.equal(typeof shellWords[language].backSolutions,'function');
  // The studio's back and the map's are the same chevron of the icon set.
  assert.match(iconSvg('back'),/M14\.5 5\.5 8 12l6\.5 6\.5/);
  assert.match(read('index.html'),/data-studio-back>.*M14\.5 5\.5 8 12l6\.5 6\.5/);
});

test('control icons share the same round outline and inherit the current theme',()=>{
  for(const name of ICON_NAMES){
    const svg=iconSvg(name);
    assert.match(svg,/viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1\.6"/,name);
    assert.match(svg,/stroke-linecap="round" stroke-linejoin="round"/,name);
    assert.doesNotMatch(svg.slice(svg.indexOf('>')+1),/\b(?:fill|stroke|stroke-width)="/,name);
  }
});

test('the map rail and layer switches use the same icon set as the task buttons',()=>{
  const html=read('index.html');
  for(const id of ['mode-simulation','mode-analysis','sound-toggle','theme-toggle','layer-aircraft','layer-uam','layer-satellite','selection-restore']){
    const button=html.split('id="'+id+'"')[1]?.split('</button>')[0];
    const name=button?.match(/data-shell-icon="([a-z_]+)"/)?.[1];
    assert.ok(ICON_NAMES.includes(name),id);
  }
  assert.match(iconSvg('sound'),/class="sound-waves"/);
});

test('controls draw the line icons of the shell, not glyph characters',()=>{
  for(const name of ['back','forward','stop','focus','top_view'])assert.ok(ICON_NAMES.includes(name),name);
  const html=read('index.html');
  const camera=html.slice(html.indexOf('<nav id="camera"'),html.indexOf('</nav>',html.indexOf('<nav id="camera"')));
  assert.doesNotMatch(camera,/[⊙⌂−]|>\+</,'the map controls');
  assert.equal(camera.split('<svg class="adt-icon"').length-1,4,'vertical view, zoom in, zoom out, home view');
  const focus=html.slice(html.indexOf('id="focus-exit"'),html.indexOf('</button>',html.indexOf('id="focus-exit"')));
  assert.match(focus,/<svg class="adt-icon"/);assert.doesNotMatch(focus,/[◎◉]/);
  assert.match(read('focus_mode.js'),/iconSvg\('focus', \{size: 16\}\)/);
  // Glyphs that stood before a label are gone from the labels.
  for(const file of ['domains/uam/operations/scenario_control.js','domains/uam/cockpit/manual_flight_panel.js','domains/uam/prediction/risk_radar.js','flight_control_bar.js'])
    assert.doesNotMatch(read(file),/'[◎◉] |◎ 로|\u{1F4F7}/u,file);
});

test('a solution card without a mark of its own is drawn like one with a mark',()=>{
  const home=read('shell/home_screen.js'),css=read('shell/shell.css');
  assert.match(home,/iconNode\(d,solution\.icon\|\|'dot',\{size:164,className:'home-card__ghost home-card__ghost--icon'\}\)/);
  assert.match(css,/#home:not\(\[data-level="modes"\]\) \.home-card>\.adt-card__icon\{box-sizing:border-box;width:54px;height:54px;margin-bottom:16px;/);
});

test('motion: a closing panel leaves as it came, and only where motion is wanted',()=>{
  const panels=read('shell/scene_panels.js'),studio=read('design_system/studio.css'),tokens=read('design_system/tokens.css');
  assert.match(tokens,/--adt-motion-leave:140ms/);
  assert.match(panels,/const LEAVE_MS=140;/);
  assert.match(panels,/matchMedia\?\.\('\(prefers-reduced-motion: no-preference\)'\)\?\.matches/);
  // Without motion (or without a window to time it) the panel is put away at once.
  assert.match(panels,/if\(!moving\)\{panel\.hidden=!open;return;\}/);
  assert.match(panels,/if\(!entry\.open\)panel\.hidden=true;/);
  const wanted=studio.slice(studio.indexOf('@media(prefers-reduced-motion:no-preference){'));
  assert.match(wanted,/\.adt-float\[data-leaving\]\{animation:adt-float-out var\(--adt-motion-leave\) ease-in both;pointer-events:none\}/);
  assert.match(read('shell/app_sidebar.css'),/\.app-sidebar__row\[aria-current="page"\]::before\{opacity:1;transform:none\}/);
});

test('the VehicleTwin flight simulation keeps the frame: its steps and main action in the bar, no second title, no middle dots',()=>{
  // The model desk is a part of the simulation page now (vehicle_flight_sim.test.mjs follows the page through).
  const page=read('domains/uam/vehicle_vdt/flight_sim_studio.js'),desk=read('domains/uam/vehicle_vdt/model_studio.js');
  assert.match(page,/if \(frame\?\.views && frame\?\.tools\) \{frame\.views\.append\(this\.steps\); frame\.tools\.append\(this\.actions\);\}/);
  for(const source of [page,desk]){
    assert.doesNotMatch(source,/this\.el\('h1'/);
    assert.deepEqual(source.split('\n').filter(line=>line.includes('·')&&!line.includes('kg·m')),[]);
  }
});

test('every icon a bar asks for by name exists in the set (an unknown name would draw a dot)',()=>{
  for(const file of ['shell/app_topbar.js','shell/scene_panels.js','shell/app_sidebar.js','focus_mode.js']){
    const names=[...read(file).matchAll(/icon(?:Node|Svg)\((?:this\.document|document|d),?\s*'([a-z_]+)'|iconSvg\('([a-z_]+)'/g)].map(match=>match[1]??match[2]);
    for(const name of names)assert.ok(ICON_NAMES.includes(name),`${file}: ${name}`);
  }
  assert.match(read('shell/app_topbar.js'),/iconNode\(this\.document,'back',/);
});

// 2026-11-29 user request ("운항 화면도 정리"): the screens that only show while a day runs follow the same set.
test('a control keeps its line icon when its word is written again, and a document without markup keeps the word',async()=>{
  const {iconLabel}=await import('../../../platform/web/shell/icons.js');
  const {FakeElement,fakeDocument}=await import('./fake_dom.mjs');
  const button=new FakeElement('button');
  iconLabel(fakeDocument,button,'pause','일시정지');
  assert.equal(button.textContent,'일시정지');
  assert.equal(button.getAttribute('data-line-icon'),'pause');
  assert.equal(button.getAttribute('data-face'),'both');
  iconLabel(fakeDocument,button,'start');
  assert.equal(button.textContent,'');assert.equal(button.getAttribute('data-face'),'icon');
  // The sidebar's theme row keeps a data-icon of its own; the face must not borrow that name.
  const css=read('design_system/base.css');
  assert.match(css,/:where\(\[data-line-icon\]:not\(\[hidden\]\)\)\{display:inline-flex;/);
  assert.doesNotMatch(css,/\[data-icon\]/);
});

test('the operating screens draw their controls from the icon set: no glyph characters on a button',()=>{
  for(const name of ['record','to_start','expand','external','power','start','pause','stop','rotate_left','close','minus','down','camera'])assert.ok(ICON_NAMES.includes(name),name);
  const files=['domains/uam/operations/scenario_control.js','flight_control_bar.js','domains/uam/cockpit/cockpit_panel.js','domains/uam/cockpit/cockpit_instruments.js',
    'aircraft_dashboard.js','domains/uam/operations/decision_panel.js','domains/uam/operations/deck_detail.js','domains/uam/operations/pilot_panel.js',
    'domains/uam/operations/psu_panel.js','domains/uam/operations/psu_operations.js','domains/uam/operations/vertiport_panel.js',
    'domains/uam/prediction/prediction_panel.js','domains/uam/prediction/risk_radar.js'];
  for(const file of files){
    const code=read(file).split('\n').filter(line=>!line.trim().startsWith('//')).join('\n');
    assert.doesNotMatch(code,/[▶⏸⏹⏺⏮↺↻⤢⚙⏻Ⅱ▷]| ↗['`]|'×'|text: ?'×'/u,file);
  }
  const console_=read('domains/uam/operations/scenario_control.js');
  // Every icon the console asks for by name exists in the set.
  for(const [,name] of console_.matchAll(/icon: '([a-z_]+)'/g))assert.ok(ICON_NAMES.includes(name),name);
  assert.match(console_,/this\.button\('scenario-play', '재생', .*icon: 'play'/);
  assert.match(console_,/this\.button\('scenario-pause', '일시정지', .*icon: 'pause'/);
  assert.match(console_,/updateField\(this\.playButton, 'hidden', playing \|\| finished\)/);
  assert.match(console_,/updateField\(this\.pauseButton, 'hidden', !playing\)/);
  // The speeds keep their multiplication sign: that one is a figure, not a control's glyph.
  assert.match(console_,/`×\$\{speed\}/);
});

test('the operating screens speak in noun phrases without middle dots',()=>{
  assert.doesNotMatch(read('domains/uam/operations/scenario_control.js'),/낮춥니다|인원·등화/);
  assert.doesNotMatch(read('domains/uam/operations/stakeholder_panel.js'),/보는 화면:|조정\.'/);
  const root=new URL('../../../',import.meta.url),server=path=>readFileSync(new URL(path,root),'utf8');
  assert.doesNotMatch(server('engine/simulation/decision_policy.py'),/"name": "[^"]* · /);
  assert.doesNotMatch(server('models/uam_operating_profile.py'),/kt · |"상승 · 전환"/);
  assert.doesNotMatch(server('models/flight_plan.py'),/"note": "[^"]* · /);
});

// 2026-11-29 user request ("이어서 정리"): what the server says on screen has no middle dots either.
test('the words the server puts on screen join with commas or 와/과, not with a middle dot',()=>{
  const root=new URL('../../../',import.meta.url);
  const files=['engine/simulation/decision_policy.py','engine/simulation/manual_procedure.py','engine/simulation/scenario_engine.py',
    'models/radio_presets.py','models/flight_plan.py','solutions/aam/integrated_operations/mission/traffic_awareness.py',
    'solutions/aam/integrated_operations/mission/manual_ground.py','platform/server/web_dashboard/library_settings.py','platform/server/web_dashboard/exports.py'];
  for(const file of files){
    const dotted=readFileSync(new URL(file,root),'utf8').split('\n')
      .filter(line=>line.includes('·')&&/[가-힣]/.test(line)&&/["']/.test(line)&&!line.trim().startsWith('#')&&!line.includes('기체·분'));
    assert.deepEqual(dotted.map(line=>line.trim().slice(0,80)),[],file);
  }
  // The cockpit's short phase reads both the old separator and the comma that replaced it.
  assert.match(read('domains/uam/cockpit/cockpit_panel.js'),/phase\.split\(\/\\s\*\[·•\]\\s\*\|, \/\)\[0\]/);
});

test('the words the C++ puts on screen have no middle dot either, only units such as N·m',()=>{
  const root=new URL('../../../',import.meta.url),dotted=[];
  for(const area of ['communication','data','engine','foundation','intelligence','models','platform','solutions'])
    for(const name of readdirSync(new URL(area,root),{recursive:true})){
      if(!/\.[ch]pp$/.test(name)||/(^|[\\/])(tests|node_modules|vendor)[\\/]/.test(name))continue;
      for(const line of readFileSync(new URL(`${area}/${name.replaceAll('\\','/')}`,root),'utf8').split('\n'))
        // also written as an escape; the districts of the demand are named as in the files they came with
        if(/·|\\u00b7|\\xc2\\xb7/i.test(line.replaceAll('N·m','').replaceAll('기체·분',''))&&!/^ {4}\{"[^"]+", "[^"]+", 0\.\d+, 0\.\d+\},$/.test(line))dotted.push(`${name}: ${line.trim().slice(0,80)}`);
    }
  assert.deepEqual(dotted,[]);
});
