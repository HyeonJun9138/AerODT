import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {readFileSync} from 'node:fs';
import {mapFrame,schemeFor,categoryFor,LAYERS} from '../../../solutions/aam/integrated_operations/ui/comm_studio/comm_map.js';
import {CommStudio,compareCoverage,failure} from '../../../solutions/aam/integrated_operations/ui/comm_studio/comm_studio.js';
import {START,boxAround,boxAt,clipPath,covers,inside,linkMargin,routeBook,spanMetres} from '../../../solutions/aam/integrated_operations/ui/comm_studio/comm_design.js';
import {CLASS_PAINT} from '../../../solutions/aam/integrated_operations/ui/comm_studio/class_paint.js';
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
const page=()=>Object.assign(Object.create(fakeDocument),{body:new FakeElement('body'),shown:[],dispatchEvent(event){this.shown.push(event.detail);return true;},
  createElement:tag=>Object.assign(new FakeElement(tag),{addEventListener(){},showModal(){},close(){},focus(){}})});
// The frame of the studio shell: its bar is told what the page has (page_bar.js), nothing more is known here.
function frameOf(){
  const parts={},frame={scenes:0,parts,bar:{chip:null,set(next){Object.assign(parts,next);}},scene(){this.scenes++;},guard(ask){this.ask=ask;}};
  return frame;
}
function setup(overrides={},more={}){
  const replies=[],document=page(),host=new FakeElement('div'),frame=host.studioFrame=frameOf();
  const api={options:async()=>({areas:[area],presets:[preset],sources:[],routes:[]}),area:async()=>area,studies:async()=>({studies:[]}),
    analyze:async payload=>{
      replies.push(payload);
      return {service:'nr',rows:0,cols:0,bounds:area.bounds,summary:{total:12,known:10,covered:8,coverage_pct:80,unknown:2},cells:[],probe:null};
    },...overrides};
  const studio=new CommStudio({host,document,window:{},api,...more});
  return {studio,replies,frame,document};
}
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
const opened=async(...args)=>{const made=setup(...args);await made.studio.start();await settle();return made;};

test('the communication studio reports the area and first calculation on one loading screen',async()=>{
  const {studio,frame}=setup(),progress=[];
  frame.loadProgress=value=>progress.push(value);
  await studio.start();studio.destroy();
  assert.ok(progress.length>=2);
  assert.ok(progress.every((v,i)=>v>0&&v<1&&(!i||v>progress[i-1])));
  const error=setup({options:async()=>{throw Error('not available');}});
  error.frame.loadProgress=()=>assert.fail('the catalog failed');
  await error.studio.start();error.studio.destroy();
  const code=readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/comm_studio/entry.js',import.meta.url),'utf8');
  assert.match(code,/await shell\.open\(solution,\s*mode,\s*\{\s*covered:\s*true/);
  assert.ok(code.indexOf('await shell.open(')<code.indexOf('loading.close('));
});

test('terrain map has equal east/north distance scale, north-first edges and reversible placement',()=>{
  const frame=mapFrame(area.bounds,780,360);
  const a=frame.xy([127,37.01]),b=frame.xy([127.02,37]);
  assert.ok(a[0]<b[0]&&a[1]<b[1]&&a[0]>=0&&a[1]>=0);
  const mid=[127.011,37.006];assert.deepEqual(frame.geo(frame.xy(mid)).map(n=>+n.toFixed(6)),mid);
  assert.equal(frame.geo([-50,-50]),null);
  assert.ok(Math.abs((b[0]-a[0])/(b[1]-a[1])-2*Math.cos(37*Math.PI/180))<.01);
});

test('zooming to the whole country and moving off the area leave the design alone',async()=>{
  const {studio,replies}=await opened(),map=studio.map,asked=replies.length;map.w=850;map.h=480;
  map.frame=map.makeFrame();const pixel=[360,240],anchor=map.frame.geo(pixel,false),zoom=map.zoom;
  map.zoomBy(.25,pixel);assert.equal(map.zoom,zoom*.25);
  assert.deepEqual(map.makeFrame().geo(pixel,false).map(n=>n.toFixed(8)),anchor.map(n=>n.toFixed(8)));
  map.setCenter([129.3,35.5]);assert.deepEqual(map.makeFrame().geo([425,240],false),[129.3,35.5]);
  map.fitCountry();assert.ok(map.makeFrame().scale<.003);
  assert.equal(studio.area.id,'test');assert.equal(replies.length,asked);assert.equal(studio.dirty,false);studio.destroy();
});
test('the whole design is fitted into the part of the stage that no panel, card or strip covers',async()=>{
  const {studio}=await opened(),map=studio.map;
  studio.insets=()=>({top:12,right:368,bottom:116,left:64});studio.canvas.clientWidth=1400;studio.canvas.clientHeight=840;map.w=1400;map.h=840;
  map.fit(area.bounds);const frame=map.makeFrame();
  for(const point of [[127,37],[127.02,37.01]]){const [x,y]=frame.xy(point);assert.ok(x>=63&&x<=1400-367&&y>=11&&y<=840-115,`${x}, ${y}`);}
  studio.destroy();
});
test('the page opens with an example already worked out: a bar with a document, its tools and no button to calculate',async()=>{
  const {studio,replies,frame}=setup();
  assert.equal(replies.length,0,'nothing is asked before the page is opened');
  await studio.start();await settle();
  assert.equal(frame.scenes,1);assert.equal(studio.sites.length,2);assert.equal(replies.length,1,'the example is worked out by itself');
  assert.equal(frame.parts.doc.label,'새 배치');assert.deepEqual(frame.parts.tools.map(tool=>tool.id),['display','panel']);
  assert.equal(frame.parts.primary,undefined);assert.deepEqual([frame.parts.state.text,frame.parts.state.tone],['계산됨','ok']);
  assert.match(studio.panel.body.textContent,/수신 가능.*80/);
  assert.equal(frame.ask(),null,'nothing to lose');
  studio.destroy();
});
test('a station on a building stands on its roof, and one the picture cannot be worked out for says why',async()=>{
  const building_m=Array(40).fill(0);building_m[8]=null;building_m[0]=building_m[1]=52;
  const {studio}=await opened({area:async()=>({...area,building_m})}),row=()=>studio.panel.body.querySelectorAll('.cs-item').find(node=>node.getAttribute('data-site')===studio.selected);
  const at=(col,r)=>[127+.02*col/7,37.01-.01*r/4];
  studio.addSite(at(.4,0));assert.equal(studio.sites.at(-1).height_m,57);
  studio.editSite(studio.selected,{height_m:20});await studio.run();
  assert.match(row().textContent,/건물 안/);
  studio.addSite(at(5,2));assert.equal(studio.sites.at(-1).height_m,30,'open ground keeps the usual mast');await studio.run();
  assert.match(row().textContent,/30 m/);
  studio.addSite(at(0,1));await studio.run();assert.match(row().textContent,/자료 없음/);
  studio.destroy();
});
test('every change is worked out at once, can be taken back, and an old answer never paints a newer design',async()=>{
  const {studio,replies,frame}=await opened(),first=studio.sites[0];
  studio.addSite([127.015,37.005]);
  assert.deepEqual([studio.sites.length,studio.sites[2].lon,studio.sites[2].frequency_mhz],[3,127.015,3500]);assert.equal(studio.sites[0],first);
  await studio.run();assert.equal(replies.at(-1).sites.length,3);
  assert.equal(frame.ask().title,'저장하지 않은 변경');
  studio.undo();assert.equal(studio.sites.length,2);studio.redo();assert.equal(studio.sites.length,3);
  studio.removeSite(studio.sites[2].id);assert.equal(studio.sites.length,2,'no question: one step back brings it again');studio.undo();assert.equal(studio.sites.length,3);
  await studio.run();
  let finish;studio.api.analyze=()=>new Promise(resolve=>{finish=resolve;});
  const before=studio.result,pending=studio.run();await settle();
  studio.editSite(studio.sites[0].id,{azimuth_deg:45});
  finish({service:'nr',cells:[],summary:{coverage_pct:77}});await pending;
  assert.equal(studio.result,before);assert.equal(studio.stale,true);studio.destroy();
});
test('a failure to load stays in sight and the next opening tries again',async()=>{
  let attempts=0;const {studio,frame}=setup({area:async()=>{if(++attempts===1)throw new Error('자료 연결 실패');return area;}});
  await studio.start();assert.match(frame.parts.state.text,/자료 연결 실패/);assert.equal(frame.parts.state.tone,'danger');
  await studio.start();assert.equal(studio.area.id,area.id);studio.destroy();
});
test('a saved layout comes back whole without its results; changes that are not saved are asked about first',async()=>{
  let saved;
  const {studio,document}=await opened({save:async(_,body)=>{saved={...body,id:'CS001'};return {study:saved};},
    studies:async()=>({studies:saved?[saved]:[]}),study:async()=>({study:saved})});
  studio.appendRoute([127.005,37.005]);studio.appendRoute([127.012,37.009]);await studio.save(false);
  assert.equal(studio.studyId,'CS001');assert.equal(saved.settings.route.length,2);assert.equal('cells' in saved,false);assert.equal(studio.dirty,false);
  studio.removeSite(studio.sites[0].id);
  const question=()=>document.body.querySelector('dialog'),opening=studio.openStudy('CS001');await settle();
  assert.deepEqual(question().querySelectorAll('button').map(button=>button.textContent),['취소','버리고 열기']);
  question().querySelectorAll('button')[0].click();await opening;assert.equal(studio.sites.length,1,'취소 keeps the layout');
  const again=studio.openStudy('CS001');await settle();question().querySelectorAll('button')[1].click();await again;await settle();
  assert.equal(studio.sites.length,2);assert.deepEqual(studio.settings.route,saved.settings.route);assert.equal(studio.dirty,false);studio.destroy();
});
test('the 3D is a view of the stage: made when chosen, told of changes, let go for the map, credited by 출처',async()=>{
  const made=[],openCommGlobe=({host,area,sites,settings,probe})=>{
    const node=new FakeElement('section');host.append(node);
    const globe={area,credits:[new FakeElement('div')],inputs:[{sites,settings,probe}],closed:false,update(next){this.inputs.push(next);},close(){this.closed=true;node.remove();}};
    made.push(globe);return globe;};
  const {studio,document}=setup({}, {loadGlobe:async()=>({openCommGlobe})}),globeButton=()=>studio.choice.root.children[1];
  assert.equal(globeButton().getAttribute('aria-disabled'),'true','no area yet, no 3D');globeButton().click();assert.equal(studio.view,'map');
  await studio.start();await settle();
  assert.equal(globeButton().getAttribute('aria-disabled'),null);
  studio.showView('globe');await settle();assert.equal(made.length,1);assert.equal(studio.globeHost.children.length,1);
  assert.ok(document.shown.at(-1).nodes.includes(made[0].credits[0]));
  studio.editSite(studio.sites[0].id,{height_m:45});assert.equal(made[0].inputs.at(-1).sites[0].height_m,45);
  studio.showView('map');assert.deepEqual([made[0].closed,studio.globeHost.children.length],[true,0]);
  studio.showView('globe');await settle();studio.deactivate();assert.equal(made[1].closed,true,'leaving the page lets it go');
  studio.activate();await settle();assert.equal(made.length,3);studio.destroy();assert.equal(made[2].closed,true);
});
test('a route is chosen by its two vertiports, along links that are really flown, in either direction',()=>{
  const network={vertiports:[{id:'A',name:'가',longitude:127,latitude:37},{id:'B',name:'나',longitude:127.02,latitude:37},{id:'C',name:'다',longitude:128,latitude:38}],
    nodes:[{id:'n1',longitude:127.005,latitude:37.002},{id:'n2',longitude:127.015,latitude:37.002}],
    links:[{from:'fato:A:1',to:'n1'},{from:'n2',to:'n1'},{from:'n2',to:'fato:B:1'},{from:'n1',to:'fato:A:1'},{from:'fato:B:1',to:'n2'}]};
  const book=routeBook(network);
  assert.deepEqual(book.path('A','B'),[[127,37],[127.005,37.002],[127.015,37.002],[127.02,37]],'a link between two points serves both ways');
  assert.equal(book.reaches('A','B'),true);assert.equal(book.reaches('A','C'),false);assert.deepEqual(book.path('A','C'),[]);
});
test('the area that is worked out holds the design and stays within what the server takes',()=>{
  const points=[[127,37],[127.02,37.01]],box=boxAround(points);
  assert.ok(points.every(point=>inside(point,box)));assert.ok(covers(box,[127.001,37.001,127.01,37.005]));
  const [w,h]=spanMetres(boxAt([127,37],50000));assert.ok(w<=12000&&h<=12000);
  assert.ok(START.sites.every(site=>inside(site.at,START.bounds))&&inside(START.probe,START.bounds));
  const cut=clipPath([[126.9,37.005],[127.01,37.005],[127.2,37.005]],area.bounds);assert.ok(cut.every(point=>inside(point,area.bounds)));
});
test('the classes of the painted map: the margin over what the receiver needs, the power, the line of sight; never a guess',()=>{
  const settings={sensitivity_dbm:-98,min_sinr_db:5};
  assert.deepEqual(LAYERS.map(layer=>layer.id),['margin','rx','los']);
  for(const {id} of LAYERS){
    const scheme=schemeFor(id,settings);assert.equal(categoryFor({covered:null,reason:'unknown_terrain'},id,settings),'unknown');
    assert.equal(scheme.at(-1).id,'unknown');for(const item of scheme)assert.ok(CLASS_PAINT[item.id],item.id);
  }
  assert.notEqual(categoryFor({covered:false,los:false},'los',settings),categoryFor({covered:false,los:true},'los',settings));
  assert.equal(linkMargin({covered:true,rx_dbm:-88,sinr_db:9},settings),4,'the smaller of the two margins');
  assert.notEqual(categoryFor({covered:false,rx_dbm:-60,sinr_db:4.9},'margin',settings),categoryFor({covered:true,rx_dbm:-60,sinr_db:5},'margin',settings));
  assert.notEqual(categoryFor({covered:false,rx_dbm:-98.1,sinr_db:9},'rx',settings),categoryFor({covered:true,rx_dbm:-98,sinr_db:9},'rx',settings));
});

test('a failure is one short Korean line; words that are not the server\'s own go to the tooltip',()=>{
  assert.deepEqual(failure('분석 실패',new Error('지도 확대 필요, 가로와 세로 12 km 이내')),
    {text:'분석 실패: 지도 확대 필요, 가로와 세로 12 km 이내',title:'분석 실패: 지도 확대 필요, 가로와 세로 12 km 이내'});
  assert.deepEqual(failure('통신 분석 연결 실패',new TypeError('Failed to fetch')),{text:'통신 분석 연결 실패',title:'통신 분석 연결 실패: Failed to fetch'});
  assert.deepEqual(failure('분석 실패',null),{text:'분석 실패',title:'분석 실패'});
});

test('the stylesheet is built from the design tokens alone, and nothing of the credits stands on the map',()=>{
  const css=readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/comm_studio/comm_studio.css',import.meta.url),'utf8');
  const tokens=readFileSync(new URL('../../../platform/web/design_system/tokens.css',import.meta.url),'utf8');
  assert.doesNotMatch(css,/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/,'no colour of its own: both themes come from the tokens');
  assert.doesNotMatch(css,/@keyframes|animation:/);
  // The frame's dock widths (design_system/studio.css) and a folding phone's strip (screen_edges.js) are the only --adt- names
  // that are not tokens.
  for(const name of new Set([...css.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(match=>match[1])))
    if(!/^--adt-(dock-(left|right)|edge-right)$/.test(name))assert.ok(tokens.includes(`${name}:`),name);
  for(const size of [...css.matchAll(/font(?:-size)?:\s*(?:[0-9]+ )?([0-9.]+)px/g)].map(match=>Number(match[1])))assert.ok(size>=11,`${size}px`);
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

test('the 3D\'s sky is the theme\'s, as the map beside it is',()=>{
  const read=name=>readFileSync(new URL(`../../../solutions/aam/integrated_operations/ui/comm_studio/${name}`,import.meta.url),'utf8');
  const globe=read('comm_globe.js'),globeCss=read('comm_globe.css');
  assert.match(globeCss,/--cs-globe-ground/);assert.match(globe,/getPropertyValue\('--cs-globe-ground'\)/);
  assert.match(globe,/document\.addEventListener\?\.\('aerodt-theme',onTheme\)/);
  assert.match(globe,/document\.removeEventListener\?\.\('aerodt-theme',onTheme\)/);
  assert.doesNotMatch(globe,/showModal|<dialog|'dialog'/,'the 3D is not a dialog');
});

test('losing data coverage does not turn failed cells into a reception improvement',()=>{
  const grid=states=>({rows:1,cols:states.length,bounds:area.bounds,service:'nr',cells:states.map(covered=>({covered}))});
  const before=grid([true,false,false,null]),after=grid([true,null,false,true]);
  assert.deepEqual(compareCoverage(before,after),{both:2,gained:0,lost:0,newUnknown:1,newKnown:1});
  assert.equal(compareCoverage(before,{...after,service:'vhf'}),null);
  assert.equal(compareCoverage(before,{...after,bounds:[0,0,1,1]}),null);
});

test('without a stored region the area around the design is prepared; the whole country is never asked for',async()=>{
  const asked=[],prepared={...area,id:'view_1',bounds:START.bounds};
  const {studio,replies}=await opened({options:async()=>({areas:[],presets:[preset],routes:[],sources:[]}),
    prepareView:async bounds=>{asked.push(bounds);return {job:{state:'ready',area_id:prepared.id}};},area:async()=>prepared});
  assert.equal(asked.length,1);const [w,h]=spanMetres(asked[0]);assert.ok(w<=12000&&h<=12000);
  assert.equal(studio.area.id,'view_1');assert.equal(replies[0].area_id,'view_1');studio.destroy();
});
