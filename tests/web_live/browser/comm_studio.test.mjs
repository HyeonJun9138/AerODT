import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {readFileSync} from 'node:fs';
import {mapFrame,schemeFor,categoryFor} from '../../../solutions/aam/integrated_operations/ui/comm_studio/comm_map.js';
import {CommStudio,compareCoverage,failure} from '../../../solutions/aam/integrated_operations/ui/comm_studio/comm_studio.js';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';

test('late studio startup obeys back navigation and page disposal',async()=>{
  const body=new FakeElement('div');
  const root={dataset:{},querySelector:key=>key==='[data-studio-body]'?body:null,addEventListener(){}};
  let finish,paused=0,disposed=0;
  const shell=new StudioShell({document:fakeDocument,root,pages:{infrastructure:()=>new Promise(resolve=>{finish=resolve;})}});
  const mode={opens:'infrastructure',label:'CommSim'},solution={label:'OpsSim'};
  const first=shell.open(solution,mode);await Promise.resolve();
  const again=shell.open(solution,mode);shell.close();
  const studio={deactivate(){paused++;},destroy(){disposed++;}};
  finish(studio);assert.equal(await first,studio);assert.equal(await again,studio);assert.equal(paused,1);
  shell.destroy();assert.equal(disposed,1);
  const next=shell.open(solution,mode);await Promise.resolve();shell.destroy();finish(studio);
  assert.equal(await next,null);assert.equal(disposed,2);
});

const area={id:'test',name:'시험 지역',bounds:[127,37,127.02,37.01],cols:8,rows:5,
  terrain_m:Array(40).fill(45),building_m:Array(40).fill(0)};
const preset={id:'nr',service:'nr',label:'5G NR',height_m:30,frequency_mhz:3500,bandwidth_mhz:20,
  eirp_dbm:51,azimuth_deg:0,tilt_deg:4,h_beam_deg:90,v_beam_deg:16,sensitivity_dbm:-100,min_sinr_db:5,noise_figure_db:7};
function setup(overrides={}){
  const options={areas:[area],presets:[preset],sources:[],routes:[]};
  const replies=[];
  const api={options:async()=>options,area:async()=>area,studies:async()=>({studies:[]}),
    analyze:async payload=>{
      replies.push(payload);
      return {summary:{total:12,known:10,covered:8,coverage_pct:80,unknown:2},cells:[],probe:null};
    },...overrides};
  const studio=new CommStudio({host:new FakeElement('div'),document:fakeDocument,window:{},api});
  return {studio,replies};
}
test('terrain map has equal east/north distance scale, north-first edges and reversible placement',()=>{
  const frame=mapFrame(area.bounds,780,360);
  const a=frame.xy([127,37.01]),b=frame.xy([127.02,37]);
  assert.ok(a[0]<b[0]&&a[1]<b[1]&&a[0]>=0&&a[1]>=0);
  const mid=[127.011,37.006];assert.deepEqual(frame.geo(frame.xy(mid)).map(n=>+n.toFixed(6)),mid);
  assert.equal(frame.geo([-50,-50]),null);
  assert.ok(Math.abs((b[0]-a[0])/(b[1]-a[1])-2*Math.cos(37*Math.PI/180))<.01);
});

test('zooming to the national map and panning outside the work area preserve the study',async()=>{
  const {studio,replies}=setup();await studio.start();
  const map=studio.map;map.w=850;map.h=480;
  map.frame=map.makeFrame();const pixel=[360,240],anchor=map.frame.geo(pixel,false),zoom=map.zoom;
  map.zoomBy(.25,pixel);
  assert.equal(map.zoom,zoom*.25);
  assert.deepEqual(map.makeFrame().geo(pixel,false).map(n=>n.toFixed(8)),anchor.map(n=>n.toFixed(8)));
  map.setCenter([129.3,35.5]);
  assert.deepEqual(map.makeFrame().geo([425,240],false),[129.3,35.5]);
  map.fitCountry();
  assert.ok(map.makeFrame().scale < .003);
  assert.equal(studio.area.id,'test');assert.equal(replies.length,0);assert.equal(studio.dirty,false);
  map.fit();assert.equal(map.zoom,1);studio.destroy();
});

test('the map opens on the surrounding river, and switching to analysis preserves both cameras and results',async()=>{
  const yeouido={...area,id:'yeouido',bounds:[126.919,37.52,126.938,37.533]};
  const {studio}=setup({options:async()=>({areas:[yeouido],presets:[preset]}),area:async()=>yeouido});
  await studio.start();
  const map=studio.map;
  const result=studio.result;
  assert.equal(map.mode,'map');
  assert.equal(studio.mapTools.hidden,true);
  for(const [width,height] of [[1020,650],[355,265]]) {
    map.w=width;map.h=height;
    const opening=map.makeFrame();
    for(const point of [[126.905,37.515],[126.949,37.543]]) {
      const [x,y]=opening.xy(point);
      assert.ok(x>=0&&x<=width&&y>=0&&y<=height,'surrounding map remains visible on entry');
    }
  }
  const overviewZoom=map.zoom;
  studio.showView('analysis');
  assert.equal(map.mode,'analysis');
  assert.equal(studio.root.dataset.view,'analysis');
  // The panels float over the map and stay as the operator leaves them. Both start shut: 분석 결과 waits for a result,
  // 분석 설정 is a button away.
  assert.equal(studio.resultsDrawer.hidden,true);
  assert.equal(studio.settingsDrawer.hidden,true);
  assert.equal(map.zoom,overviewZoom);
  assert.equal(studio.mapTools.hidden,false);
  map.frame=map.makeFrame();
  map.zoomBy(.5);
  assert.equal(map.zoom,overviewZoom*.5);
  map.setCenter([126.912,37.524]);
  assert.deepEqual(map.center,[126.912,37.524]);
  studio.panels.toggle('results');studio.panels.toggle('settings');
  assert.equal(studio.settingsDrawer.hidden,false);
  assert.equal(studio.resultsDrawer.hidden,false,'opening one panel leaves the other as it was');
  studio.panels.toggle('results');
  assert.equal(studio.resultsDrawer.hidden,true);
  assert.equal(studio.settingsDrawer.hidden,false);
  studio.showView('map');
  assert.equal(studio.settingsDrawer.hidden,false,'changing the view does not shut a panel');
  assert.equal(map.zoom,overviewZoom*.5);
  assert.deepEqual(map.center,[126.912,37.524]);
  assert.equal(studio.mapTools.hidden,true);
  assert.equal(studio.result,result);
  studio.destroy();
});

test('in the studio frame the map fills the page: the bar holds the design, the views and the main action, the panels float, the credits go to 출처',async()=>{
  // The studio shell's frame (shell/studio_shell.js): two slots in its one bar, and scene().
  const views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  const host=new FakeElement('div');host.studioFrame={views,tools,key:'infrastructure',scene:()=>{scene++;}};
  const shown=[];const document=Object.assign(Object.create(fakeDocument),{dispatchEvent(event){shown.push(event.detail);return true;}});
  const api={options:async()=>({areas:[area],presets:[preset],sources:[],routes:[]}),area:async()=>area,studies:async()=>({studies:[]}),
    analyze:async()=>({summary:{},cells:[]})};
  const studio=new CommStudio({host,document,window:{},api});
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.equal(studio.root.querySelector('.cs-bar'),null,'no second bar inside the page');
  assert.deepEqual(views.children.map(node=>node.className),['cs-frame cs-frame--views']);
  assert.ok(views.querySelector('.cs-study')&&views.querySelector('.cs-views'),'the design (its name opens its file menu) and the views beside the title');
  const toggles=tools.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(node=>node.title),['분석 결과','분석 설정']);
  const end=tools.querySelector('.cs-frame--end');
  assert.deepEqual(end.querySelectorAll('.adt-btn--primary').map(node=>node.textContent),['전파 분석'],'one main action, at the end');
  // Both start shut, so the map is clear: 분석 결과 has nothing in it yet, 분석 설정 is a button away. Each opens and
  // shuts on its own.
  assert.deepEqual([studio.panels.isOpen('results'),studio.panels.isOpen('settings')],[false,false]);
  toggles[1].click();assert.deepEqual([studio.resultsDrawer.hidden,studio.settingsDrawer.hidden],[true,false]);
  toggles[0].click();assert.deepEqual([studio.resultsDrawer.hidden,studio.settingsDrawer.hidden],[false,false]);
  toggles[0].click();assert.equal(studio.resultsDrawer.hidden,true);
  // Nothing analysed yet: the results panel is one line, not a column of dashes.
  assert.equal(studio.metrics.hidden,true);assert.equal(studio.detail.textContent,'분석 전');
  await studio.start();
  assert.equal(studio.settingsDrawer.querySelector('.adt-float__meta').textContent,'지상국 2개','the count stands at the head of 분석 설정');
  // The receiver line in the bar opens 분석 설정 at its 수신 조건.
  studio.panels.set('settings',false);studio.rxContext.click();
  assert.equal(studio.panels.isOpen('settings'),true);assert.equal(studio.panel,'radio');
  // The map's credits are listed by the frame's 출처; nothing of them stands on the map.
  assert.equal(studio.root.querySelector('.adt-sources'),null);
  studio.updateMapCredit(true,true);
  assert.deepEqual(shown.at(-1),{owner:'infrastructure',shown:true,nodes:[studio.credit],ion:false,lines:[]});
  assert.equal(studio.credit.textContent,'국토교통부 브이월드');
  studio.deactivate();assert.deepEqual(shown.at(-1),{owner:'infrastructure',shown:false});
  studio.destroy();
  assert.deepEqual([views.children.length,tools.children.length],[0,0],'leaving for good takes its parts out of the bar');
});

test('분석 결과 waits shut until the first result opens it, and then the operator\'s choice stands; unknown values are a dash alone',async()=>{
  const {studio}=setup({analyze:async()=>({summary:{total:12,known:10,covered:8,coverage_pct:80,unknown:2},cells:[],
    probe:{site_id:'GS-01',reason:'covered',rx_dbm:-71.2,sinr_db:null,diffraction_db:0,fspl_db:null}})});
  await studio.start();
  assert.equal(studio.panels.isOpen('results'),false,'nothing to show before an analysis');
  await studio.analyze();
  assert.equal(studio.panels.isOpen('results'),true,'the first result opens it');
  const values=studio.detail.querySelectorAll('dd').map(node=>node.textContent);
  assert.deepEqual(values,['-71.2 dBm','—','0 dB','—']);
  studio.panels.toggle('results');
  await studio.analyze();
  assert.equal(studio.panels.isOpen('results'),false,'shut by the operator, it stays shut');
  studio.destroy();
});

test('a failure is one short Korean line; words that are not the server\'s own go to the tooltip',()=>{
  assert.deepEqual(failure('분석 실패',new Error('지도 확대 필요, 가로와 세로 12 km 이내')),
    {text:'분석 실패: 지도 확대 필요, 가로와 세로 12 km 이내',title:'분석 실패: 지도 확대 필요, 가로와 세로 12 km 이내'});
  assert.deepEqual(failure('통신 분석 연결 실패',new TypeError('Failed to fetch')),{text:'통신 분석 연결 실패',title:'통신 분석 연결 실패: Failed to fetch'});
  assert.deepEqual(failure('분석 실패',null),{text:'분석 실패',title:'분석 실패'});
  // The direct link has no workspace sidebar: its bar keeps a quiet 출처 (entry.js).
  const entry=readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/comm_studio/entry.js',import.meta.url),'utf8');
  assert.match(entry,/CREDITS_EVENT/);assert.match(entry,/creditsInBar\(document, document\.getElementById\('studio-shell'\)\)/);
});

test('the stylesheet is built from the design tokens alone, and nothing of the credits stands on the map',()=>{
  const css=readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/comm_studio/comm_studio.css',import.meta.url),'utf8');
  const tokens=readFileSync(new URL('../../../platform/web/design_system/tokens.css',import.meta.url),'utf8');
  assert.doesNotMatch(css,/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/,'no colour of its own: both themes come from the tokens');
  assert.doesNotMatch(css,/@keyframes|animation:/);
  // The frame's dock widths (design_system/studio.css) are the only --adt- names that are not tokens.
  for(const name of new Set([...css.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(match=>match[1])))
    if(!/^--adt-dock-(left|right)$/.test(name))assert.ok(tokens.includes(`${name}:`),name);
  for(const size of [...css.matchAll(/font(?:-size)?:\s*(?:[0-9]+ )?([0-9.]+)px/g)].map(match=>Number(match[1])))assert.ok(size>=11,`${size}px`);
  const source=readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/comm_studio/comm_studio.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/adt-sources/,'no 출처 button on the map');
});

test('replay uses modeled reflection geometry and travel time, reverses ADS-B and stops at a blocked direct path',async()=>{
  const {replayPaths,propagationFrame}=await import('../../../solutions/aam/integrated_operations/ui/comm_studio/link_replay.js');
  const site={id:'GS-01',lon:127.004,lat:37.004,height_m:30};
  const probe={site_id:site.id,lon:127.014,lat:37.007,los:false,distance_m:950,
    obstacle:{distance_m:360},profile:[{ray_m:75},{ray_m:165}],
    reflection:{paths:[{point:[127.011,37.008],height_agl_m:60,distance_m:1520,excess_delay_ns:1901.3}]}};
  const paths=replayPaths(area,[site],{service:'nr'},probe);
  assert.equal(paths.direct.stop,360);assert.ok(Math.abs(paths.direct.timeNs-3169)<1);
  const bounced=paths.reflections[0];
  assert.deepEqual(bounced.points[1],[127.011,37.008,105]);
  assert.deepEqual(propagationFrame(bounced,bounced.length).head,bounced.points.at(-1));
  assert.notDeepEqual(propagationFrame(paths.direct,950).head,paths.direct.points.at(-1));
  const uplink=replayPaths(area,[site],{service:'adsb'},probe);
  assert.deepEqual(uplink.reflections[0].points,[...bounced.points].reverse());
  assert.equal(uplink.direct.stop,590);
  assert.equal(replayPaths(area,[site],{service:'nr'},{...probe,distance_m:null}),null);
});
test('legend and raster distinguish unknown data, obstructed paths, and interference thresholds',()=>{
  for(const key of ['coverage','sinr','los','rx']){
    const scheme=schemeFor(key,5,-98);
    assert.equal(categoryFor({covered:null,reason:'unknown_terrain'},key,5,-98),'unknown');
    assert.ok(scheme.some(item=>item.id==='unknown'));
  }
  assert.notEqual(categoryFor({covered:false,los:false},'los'),categoryFor({covered:false,los:true},'los'));
  assert.notEqual(categoryFor({sinr_db:4.9},'sinr',5),categoryFor({sinr_db:5},'sinr',5));
  assert.notEqual(categoryFor({rx_dbm:-98.1},'rx',5,-98),categoryFor({rx_dbm:-98},'rx',5,-98));
});
test('studio only loads on activation, starts with two editable hypothetical sites, and accepts pointer-free placement',async()=>{
  const {studio,replies}=setup();
  assert.equal(replies.length,0);await studio.start();
  assert.equal(studio.sites.length,2);assert.ok(studio.root.textContent.includes('가상'));
  const first=studio.sites[0],point=[127.015,37.005];
  studio.addSite(point);
  assert.equal(studio.sites.length,3);assert.equal(studio.sites[2].lon,point[0]);assert.equal(studio.sites[2].frequency_mhz,3500);
  assert.equal(studio.sites[0],first);
  await studio.analyze();
  assert.equal(replies.at(-1).sites.length,3);assert.ok(studio.root.textContent.includes('80'));
  studio.editSite(studio.sites[2].id,{height_m:45});
  assert.equal(studio.stale,true);await studio.analyze();assert.equal(studio.stale,false);
  assert.ok(studio.previous);studio.destroy();
});
test('edits during computation prevent an old response from painting the edited layout',async()=>{
  const {studio}=setup();await studio.start();await studio.analyze();
  let finish;studio.api.analyze=()=>new Promise(resolve=>{finish=resolve;});
  const before=studio.result,pending=studio.analyze();
  studio.editSite(studio.sites[0].id,{azimuth_deg:45});
  finish({summary:{coverage_pct:77}});await pending;
  assert.equal(studio.result,before);assert.equal(studio.stale,true);studio.destroy();
});
test('failure to load geographic data remains visible and a later activation can retry',async()=>{
  let attempts=0;
  const {studio}=setup({area:async()=>{if(++attempts===1)throw new Error('자료 연결 실패');return area;}});
  await studio.start();assert.match(studio.root.textContent,/자료 연결 실패/);
  await studio.start();assert.equal(studio.area.id,area.id);studio.destroy();
});
test('saved configurations round-trip separately from radio results, including route and numeric coordinates',async()=>{
  let saved;
  const {studio}=setup({save:async(_,body)=>{saved={...body,id:'CS001'};return {study:saved};},
    studies:async()=>({studies:saved?[saved]:[]}),study:async()=>({study:saved})});
  await studio.start();studio.appendRoute([127.005,37.005]);studio.appendRoute([127.012,37.009]);
  await studio.save(false);assert.equal(studio.studyId,'CS001');
  assert.equal(saved.settings.route.length,2);assert.equal('cells' in saved,false);
  // Removing a station and opening the saved design over that change are both asked in the page and answered yes.
  const yes=()=>studio.root.querySelector('.vs-ask').querySelectorAll('button')[0].click();
  studio.removeSite();yes();assert.equal(studio.sites.length,1);
  await studio.openStudy('CS001');yes();await settle();assert.equal(studio.sites.length,2);
  assert.deepEqual(studio.settings.route,saved.settings.route);studio.destroy();
});
const settle=async()=>{for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));};
test('a station\'s removal and an unsaved layout are asked under what asked, never in a browser dialog',async()=>{
  let saved;
  const {studio}=setup({save:async(_,body)=>{saved={...body,id:'CS001'};return {study:saved};},
    studies:async()=>({studies:saved?[saved]:[]}),study:async()=>({study:saved})});
  studio.window.confirm=()=>assert.fail('no browser dialog');
  await studio.start();await studio.save(false);
  const first=studio.sites[0].id;
  // 삭제: in 분석 설정, under the station's own button.
  const remove=studio.inspector.querySelectorAll('button').find(button=>button.textContent==='이 지상국 삭제');
  const section=remove.parent;
  remove.click();
  const ask=()=>section.querySelector('.vs-ask');
  assert.equal(section.children.at(-1),ask(),'under the button that asked');
  assert.equal(ask().querySelector('.vs-warn').textContent,`${first} 지상국 삭제`);
  assert.deepEqual(ask().querySelectorAll('button').map(button=>button.textContent),['삭제','취소']);
  assert.equal(studio.sites.length,2,'nothing goes while asking');
  let focused=null;remove.focus=()=>{focused=remove;};
  ask().querySelectorAll('button')[1].click();
  assert.deepEqual([studio.sites.length,ask()],[2,null],'취소 keeps the station and takes the question away');
  assert.equal(focused,remove,'and gives the keyboard back to the button that asked');
  remove.click();ask().querySelectorAll('button')[0].click();
  assert.deepEqual([studio.sites.length,studio.sites.some(site=>site.id===first),studio.dirty],[1,false,true],'삭제 takes that station out');
  // The saved design over the unsaved layout: asked in the design's menu, under its list.
  await studio.openStudy('CS001');
  const question=()=>studio.studyContent.querySelector('.vs-ask');
  assert.equal(studio.studyContent.children.at(-1),question());
  assert.equal(question().querySelector('.vs-warn').textContent,'저장하지 않은 변경 있음');
  assert.deepEqual(question().querySelectorAll('button').map(button=>button.textContent),['버리고 열기','취소']);
  assert.equal(studio.sites.length,1,'nothing opens while asking');
  studio.studySelect.value='CS001';question().querySelectorAll('button')[1].click();
  assert.deepEqual([studio.sites.length,question(),studio.studySelect.value],[1,null,''],'취소 keeps the layout and the list');
  await studio.openStudy('CS001');question().querySelectorAll('button')[0].click();await settle();
  assert.deepEqual([studio.sites.length,studio.dirty,question()],[2,false,null],'버리고 열기 opens the design');
  studio.destroy();
});
test('the 3D is a view of the scene chosen in the bar: made when chosen, told of changes, let go for another view, credited by 출처',async()=>{
  const opened=[];
  const openCommGlobe=({host,area,sites,settings,probe})=>{
    const node=new FakeElement('section');host.append(node);
    const globe={area,credits:[new FakeElement('div')],inputs:[{sites,settings,probe}],closed:false,
      update(next){this.inputs.push(next);},close(){this.closed=true;node.remove();}};
    opened.push(globe);return globe;
  };
  const shown=[];const document=Object.assign(Object.create(fakeDocument),{dispatchEvent(event){shown.push(event.detail);return true;}});
  const api={options:async()=>({areas:[area],presets:[preset],sources:[],routes:[]}),area:async()=>area,studies:async()=>({studies:[]}),
    analyze:async()=>({summary:{},cells:[]})};
  const studio=new CommStudio({host:new FakeElement('div'),document,window:{},api,loadGlobe:async()=>({openCommGlobe})});
  assert.deepEqual(studio.root.querySelector('.cs-views').children.map(button=>button.textContent),['일반 지도','분석 화면','3D']);
  assert.equal(studio.viewButtons.globe.disabled,true,'no area yet, no 3D');
  studio.showView('globe');assert.equal(studio.view,'map');
  await studio.start();
  assert.equal(studio.viewButtons.globe.disabled,false);
  studio.showView('globe');await settle();
  assert.equal(opened.length,1);
  assert.deepEqual([studio.root.dataset.view,studio.viewButtons.globe.getAttribute('aria-pressed'),studio.analysisTools.hidden],['globe','true',true]);
  assert.equal(studio.globeHost.children.length,1,'in the scene, in the map\'s place');
  assert.equal(studio.root.querySelector('dialog'),null,'no window over the page');
  assert.deepEqual(shown.at(-1),{owner:'infrastructure',shown:true,nodes:opened[0].credits,ion:false,lines:[]},'its credits in 출처');
  studio.editSite(studio.sites[0].id,{height_m:45});
  assert.equal(opened[0].inputs.at(-1).sites[0].height_m,45,'a change of the design is drawn in it');
  studio.showView('analysis');
  assert.deepEqual([opened[0].closed,studio.globeHost.children.length,studio.analysisTools.hidden],[true,0,false],'another view lets it go');
  studio.showView('globe');await settle();assert.equal(opened.length,2);
  studio.deactivate();assert.equal(opened[1].closed,true,'leaving the page lets it go');
  studio.activate();await settle();assert.equal(opened.length,3,'coming back makes it again');
  studio.destroy();assert.equal(opened[2].closed,true);
  const source=readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/comm_studio/comm_globe.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/showModal|<dialog|'dialog'/,'the 3D is not a dialog');
});
// comm_globe.js imports the server's /visualization/ modules, so it is read here as text, as the test above does.
test('the 3D\'s sky is the theme\'s, as the map under it is; 분석 결과\'s one line stays whole beside a long 분석 설정',()=>{
  const read=name=>readFileSync(new URL(`../../../solutions/aam/integrated_operations/ui/comm_studio/${name}`,import.meta.url),'utf8');
  const globe=read('comm_globe.js'),globeCss=read('comm_globe.css'),css=read('comm_studio.css');
  // 2026-11-24: the 3D stayed a dark slate under the light theme's bar and panels once it was the page's own scene.
  assert.match(globeCss,/\.cs-globe\{--cs-globe-ground:#23343f;[^}]*background:var\(--cs-globe-ground\)\}/,'dark: the slate it always had');
  assert.match(globeCss,/:root\[data-theme="light"\] \.cs-globe\{--cs-globe-ground:var\(--adt-color-bg\)\}/,'light: the page\'s own ground');
  assert.match(globe,/getPropertyValue\('--cs-globe-ground'\)/);
  assert.match(globe,/scene\.backgroundColor=sky\(\)/,'the scene is painted with it');
  assert.doesNotMatch(globe,/backgroundColor=C\.Color\.fromCssColorString\(GLOBE_COLOURS\.sky\)/,'not with one colour for both themes');
  assert.match(globe,/document\.addEventListener\?\.\('aerodt-theme',onTheme\)/,'painted again when the theme changes');
  assert.match(globe,/if\(!style\.sheet\)style\.addEventListener\?\.\('load',onTheme,\{once:true\}\)/,'and once its stylesheet is in');
  assert.match(globe,/const close=\(\)=>\{[^}]*document\.removeEventListener\?\.\('aerodt-theme',onTheme\)/,'not after it is let go');
  // 분석 결과 before any analysis is one line; it was cut in half when 분석 설정 grew in the same dock.
  assert.match(css,/\.cs-body \.adt-float\[data-panel="results"\]:has\(\.cs-metrics\[hidden\]\)\{flex-shrink:0\}/);
});
test('profile shows separate reflection power and route failures with unknown samples',async()=>{
  const {studio}=setup();await studio.start();
  studio.result={...studio.result,route:[{distance_m:0,covered:true},{distance_m:40,covered:false},{distance_m:100,covered:null}],
    route_summary:{total:3,known:2,covered:1,unknown:1,coverage_pct:50},
    probe:{site_id:'GS-01',reason:'covered',reflection:{paths:[{relative_db:-8.4,excess_delay_ns:35.2}],loss_db:10}}};
  studio.renderResults();
  assert.match(studio.root.textContent,/반사.*-8.4 dB/);assert.match(studio.root.textContent,/35.2 ns/);
  assert.match(studio.root.textContent,/경유 거리별 수신 판정/);studio.destroy();
});
test('losing data coverage does not turn failed cells into a reception improvement',()=>{
  const grid=states=>({rows:1,cols:states.length,bounds:area.bounds,service:'nr',cells:states.map(covered=>({covered}))});
  const before=grid([true,false,false,null]),after=grid([true,null,false,true]);
  assert.deepEqual(compareCoverage(before,after),{both:2,gained:0,lost:0,newUnknown:1,newKnown:1});
  assert.equal(compareCoverage(before,{...after,service:'vhf'}),null);
  assert.equal(compareCoverage(before,{...after,bounds:[0,0,1,1]}),null);
});
test('numeric longitude and latitude preserve focusable controls and each preceding field edit',async()=>{
  const {studio}=setup();await studio.start();
  const fields=studio.inspector.querySelectorAll('input');
  fields[0].value='127.006';fields[0].onchange();
  assert.equal(studio.inspector.querySelectorAll('input')[1],fields[1]);
  fields[1].value='37.009';fields[1].onchange();
  assert.deepEqual([studio.sites[0].lon,studio.sites[0].lat],[127.006,37.009]);studio.destroy();
});

test('a new install can add a station off the initial viewport and analyze the screen without choosing a region',async()=>{
  const view=[129.30,35.54,129.34,35.58],prepared={...area,id:'view_0123456789abcdef',bounds:view};
  let requested;
  const {studio,replies}=setup({options:async()=>({areas:[],presets:[preset],routes:[],sources:[]}),
    prepareView:async(bounds)=>{requested=bounds;return {job:{state:'ready',area_id:prepared.id}};},
    area:async id=>{assert.equal(id,prepared.id);return prepared;}});
  await studio.start();
  assert.equal(studio.area,null);
  assert.doesNotMatch(studio.root.textContent,/전국에서 지역 선택/);
  studio.map.visibleBounds=()=>view;
  studio.addSite([129.32,35.56]);
  await studio.analyze(true,{overview:true});
  assert.deepEqual(requested,view);
  assert.equal(studio.map.mode,'analysis');
  assert.equal(studio.area.id,prepared.id);
  assert.equal(replies[0].area_id,prepared.id);
  assert.equal(replies[0].sites.length,1);
  studio.destroy();
});

test('a national viewport remains visible and asks for zoom before starting precise calculations',async()=>{
  const {studio,replies}=setup({prepareView:async()=>assert.fail('nationwide request should be avoided')});
  await studio.start();
  studio.map.visibleBounds=()=>[124,33,131,38];
  await studio.analyze(true,{overview:true});
  assert.equal(replies.length,0);
  assert.match(studio.status.textContent,/지도 확대 필요/);
  assert.equal(studio.map.mode,'analysis');
  studio.destroy();
});
