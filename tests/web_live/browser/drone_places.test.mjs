// The drone simulator's flying places in the browser: the address a place's catalog is asked at, the shelf of
// places on the drone home, the place carried into the flight room, and what the room and its scene do with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DETAIL} from '../../../visualization/web/detail_grades.js';
import {cityReach} from '../../../visualization/web/building_streaming.js';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {flightCatalogUrl,loadFlightChoices,placeChoices,placePreview,rememberPlace,rememberedPlace} from '../../../solutions/aam/flight_simulation/ui/flight_choices.js';
import {TaskDirectory} from '../../../platform/web/shell/task_directory.js';
import {HomeScreen} from '../../../platform/web/shell/home_screen.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

const root=new URL('../../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const listed=JSON.parse(read('data/simulation/drone/places.json'));
const SITES=[
  {id:'home_field',name:'광나루 한강드론장',name_en:'Gwangnaru Drone Park',short:'광나루',short_en:'Gwangnaru',area:'강동구',area_en:'Gangdong-gu',
    highlight:'한강드론장, 광진교',highlight_en:'Drone park, Gwangjin Bridge',home:true},
  {id:'yeouido_hangang',name:'여의도 한강공원',name_en:'Yeouido Hangang Park',short:'여의도',short_en:'Yeouido',area:'영등포구',area_en:'Yeongdeungpo-gu',
    highlight:'파크원, 63빌딩, 한강',highlight_en:'Parc1, 63 Building, Han River',home:false},
  {id:'seoul_plaza',name:'서울광장',name_en:'Seoul Plaza',short:'서울광장',short_en:'Seoul Plaza',area:'중구',area_en:'Jung-gu',home:false},
];
const storage=(kept={})=>({getItem:key=>kept[key]??null,setItem:(key,value)=>{kept[key]=String(value);},kept});
const task=opens=>({key:opens,open:true,item:{opens}});
const model=id=>({id,name:id,name_en:id,preview_url:'/visual-assets/aircraft/civilian/'+id+'/preview.webp'});
const PORTS=[
  {id:'vertiport_vp002',name:'잠실 버티포트',name_en:'Jamsil Vertiport',vertiport:'VP002',area:'수도권',latitude:37.512246,longitude:127.07181},
  {id:'vertiport_vp021',name:'태화강역 버티포트',name_en:'Taehwagang Station Vertiport',vertiport:'VP021',area:'울산 실증',latitude:35.538984,longitude:129.35643},
  {id:'vertiport_vp022',name:'울산역 버티포트',name_en:'Ulsan Station Vertiport',vertiport:'VP022',area:'울산 실증',latitude:35.555614,longitude:129.13158},
];

test('the photos belong to the catalog location, with short names and localized areas',async()=>{
  const choices=await loadFlightChoices([task('drone_flight')],'en',undefined,
    async()=>({ok:true,json:async()=>({models:[model('camera')],sites:SITES,vertiport_sites:PORTS})}));
  const ports=choices.places.items.filter(item=>item.vertiport);
  assert.deepEqual(ports.map(item=>item.label),['Jamsil','Taehwagang Station','Ulsan Station']);
  assert.equal(ports[1].hint,'Ulsan Demo, VP021');
  assert.ok(ports.every(item=>item.preview.endsWith('.webp')&&!/[가-힣]/.test(item.name+item.hint)));
  assert.notEqual(placePreview({...PORTS[0],latitude:37.55}),ports[0].preview);
  assert.equal(placePreview({...PORTS[0],id:'../vp002'}),null);
  assert.equal(placePreview({...PORTS[0],latitude:null}),null);
});

test('the supplied vertiports and Ulsan locations have individual local WebP captures',()=>{
  const folder=new URL('solutions/aam/flight_simulation/ui/places/vertiports/',root);
  const files=readdirSync(folder).filter(file=>file.endsWith('.webp'));
  const defaults=JSON.parse(read('data/simulation/examples/seoul_uam/vertiports.json')).vertiports;
  for(const site of defaults){
    const path=placePreview({...site,id:'vertiport_'+site.id.toLowerCase(),vertiport:site.id});
    assert.ok(files.includes(path.split('/').pop()),site.id);
  }
  for(const n of [21,22,23,24,25,26,31,32,34,35]){
    assert.ok(files.some(file=>file.startsWith('vertiport_vp0'+n+'_')),String(n));
  }
  const captures=files.map(file=>readFileSync(new URL(file,folder)));
  assert.ok(captures.every(data=>data.toString('ascii',8,12)==='WEBP'&&data.length>1000));
  assert.equal(new Set(captures.map(data=>data.toString('base64'))).size,captures.length);
});

test('a place is asked for by name beside the rotor aircraft, and the runway aircraft keep their field',()=>{
  assert.equal(flightCatalogUrl('multirotor'),'/api/v1/drone/config?include_aam=true');
  assert.equal(flightCatalogUrl('multirotor',null),'/api/v1/drone/config?include_aam=true');
  assert.equal(flightCatalogUrl('multirotor','seoul_plaza'),'/api/v1/drone/config?include_aam=true&site=seoul_plaza');
  assert.equal(flightCatalogUrl('conventional','seoul_plaza'),'/api/v1/drone/config?family=conventional');
  assert.equal(flightCatalogUrl('vdt','seoul_plaza'),'/api/v1/drone/config?family=vdt');
  assert.equal(flightCatalogUrl('multirotor','a b&c'),'/api/v1/drone/config?include_aam=true&site=a%20b%26c');
});

test('the shelf of places opens on the place last chosen in this browser, else on the home field',()=>{
  const kept=storage();
  const shelf=placeChoices(SITES,false,kept);
  assert.equal(shelf.title,'장소 선택');
  assert.equal(shelf.home,'home_field');assert.equal(shelf.selected,'home_field');
  assert.deepEqual(shelf.items.map(item=>[item.id,item.label,item.name]),
    [['home_field','광나루','광나루 한강드론장'],['yeouido_hangang','여의도','여의도 한강공원'],['seoul_plaza','서울광장','서울광장']]);
  assert.equal(shelf.items[1].hint,'영등포구, 파크원, 63빌딩, 한강');
  assert.equal(shelf.items[2].hint,'중구');
  for(const item of shelf.items){
    assert.match(item.preview,new RegExp('/solutions/aam/flight_simulation/ui/places/'+item.id+'\\.webp$'));
    assert.doesNotMatch(item.name+item.label+item.hint,/·/,'no middle dot on the screen');
  }
  shelf.remember('seoul_plaza');
  assert.equal(rememberedPlace(kept),'seoul_plaza');
  assert.equal(placeChoices(SITES,false,kept).selected,'seoul_plaza');
  // A place remembered from an earlier list, or something that is not a place's name at all.
  rememberPlace('gone_place',kept);assert.equal(placeChoices(SITES,false,kept).selected,'home_field');
  assert.equal(rememberedPlace(storage({'aerodt.drone.place':'../x'})),null);
  assert.equal(rememberedPlace({getItem(){throw Error('blocked');}}),null);
  rememberPlace('seoul_plaza',{setItem(){throw Error('blocked');}});
  const english=placeChoices(SITES,true,storage());
  assert.equal(english.title,'Choose a place');
  assert.deepEqual(english.items.map(item=>item.label),['Gwangnaru','Yeouido','Seoul Plaza']);
  assert.ok(english.items.every(item=>!/[가-힣]/.test(item.name+item.label+item.hint)));
});

test('one place, or a list that is not a list of places, makes no shelf',()=>{
  assert.equal(placeChoices([SITES[0]],false,storage()),null);
  assert.equal(placeChoices(undefined,false,storage()),null);
  assert.equal(placeChoices([SITES[0],{id:'Bad Name',name:'x'},{id:'ok_id'},null,7],false,storage()),null);
  const shelf=placeChoices([SITES[1],{id:'../x',name:'x'},SITES[2]],false,storage());
  assert.deepEqual(shelf.items.map(item=>item.id),['yeouido_hangang','seoul_plaza']);
  assert.equal(shelf.home,'yeouido_hangang','with no home marked the first listed is where a flight starts');
});

test('the aircraft choices carry the places of the rotor catalog, and a runway aircraft flies from home only',async()=>{
  const request=async url=>({ok:true,json:async()=>url.includes('conventional')
    ?{models:[model('high_wing')],sites:[{id:'not_these',name:'x'},{id:'nor_these',name:'y'}]}
    :{models:[model('camera'),{...model('joby_s4'),aam_practice:true}],sites:SITES}});
  const choices=await loadFlightChoices([task('drone_flight'),task('drone_conventional')],'ko',undefined,request);
  assert.deepEqual(choices.places.items.map(item=>item.id),SITES.map(site=>site.id));
  const items=choices.groups.flatMap(group=>group.items);
  assert.deepEqual(items.map(item=>[item.modelId,item.homeOnly]),[['joby_s4',false],['camera',false],['high_wing',true]]);
  const alone=await loadFlightChoices([task('drone_conventional')],'ko',undefined,request);
  assert.equal(alone.places,null,'the runway catalog lists no places');
});

function directoryWith(choices){
  const rootNode=new FakeElement('dialog'),actions=new FakeElement('div'),cards=new FakeElement('div');
  const nodes={'.home-title':new FakeElement('h2'),'[data-home-line]':new FakeElement('p'),
    '[data-home-cards]':cards,'[data-task-browse]':new FakeElement('div'),'[data-task-actions]':actions};
  rootNode.querySelector=selector=>nodes[selector]??null;
  rootNode.showModal=()=>{rootNode.open=true;};rootNode.close=()=>{rootNode.open=false;};
  return {rootNode,actions,cards,line:nodes['[data-home-line]'],choices};
}
const catalog={solutions:[{domain:'drone',id:'drone_sim',entry:'modes',state:'ready',label:'DroneSim',order:1,stages:[{items:[
  {id:'fly',opens:'drone_flight',state:'ready',label:'수직 이착륙'},
  {id:'conventional',opens:'drone_conventional',state:'ready',label:'활주 이륙'}]}]}]};

test('Home shows the places under the aircraft, says the choice in its line, and starts the room there',async()=>{
  const kept=storage(),{rootNode,actions,cards,line}=directoryWith();
  const opened=[];
  const home=new HomeScreen({root:rootNode,document:{...fakeDocument,documentElement:{dataset:{}}},
    transitionMs:0,loadCatalog:async()=>catalog,onMode:(_s,item,_p,choice)=>opened.push([item.opens,choice]),
    loadChoices:async(_domain,tasks)=>{
      const of=(opens,id,more={})=>({name:id,hint:'수직 이륙',modelId:id,task:tasks.find(t=>t.item?.opens===opens),
        preview:'/preview/'+id,...more});
      return {title:'기체 선택',placeholder:'기체 검색',places:placeChoices([...SITES,...PORTS],false,kept),groups:[
        {id:'vertical',label:'드론',items:[of('drone_flight','camera'),of('drone_flight','hex_pro')]},
        {id:'runway',label:'고정익',items:[of('drone_conventional','high_wing',{hint:'활주로 이륙',homeOnly:true})]}]};
    }});
  home.domain='drone';await home.load();home.show();await home.directory.choicesReady;
  const places=()=>cards.querySelectorAll('.task-place');
  const pressed=()=>places().filter(node=>node.getAttribute('aria-pressed')==='true').map(node=>node.getAttribute('data-place'));
  const tab=area=>cards.querySelector('[data-port-area='+area+']');
  // One shelf: a tab for the airfield and the landmarks and one for each area of vertiports; the tab of the choice is open.
  assert.deepEqual(cards.querySelectorAll('.task-places').map(s=>s.getAttribute('aria-label')),['장소 선택']);
  assert.deepEqual(cards.querySelector('.task-places').querySelectorAll('.task-choice-tab').map(node=>node.textContent),['비행장과 서울 명소3','수도권 버티포트1','울산 실증2']);
  assert.equal(cards.querySelector('select'),null);
  // A first visit begins at the Jamsil vertiport.
  assert.deepEqual(places().map(node=>node.getAttribute('data-place')),['vertiport_vp002']);
  assert.equal(places()[0].querySelector('img').src,placePreview(PORTS[0]));
  assert.deepEqual(pressed(),['vertiport_vp002']);
  assert.equal(line.textContent,'camera, 잠실 버티포트');
  tab('비행장과 서울 명소').click();
  assert.deepEqual(places().map(node=>node.getAttribute('data-place')),SITES.map(site=>site.id));
  assert.deepEqual(pressed(),[],'looking at another tab moves nothing');
  assert.doesNotMatch(line.textContent,/\u00b7/);
  // Another place: marked, said, kept for the next visit, and no room opened yet.
  places()[2].click();
  assert.deepEqual(pressed(),['seoul_plaza']);
  assert.equal(line.textContent,'camera, 서울광장');
  assert.equal(rememberedPlace(kept),'seoul_plaza');
  assert.deepEqual(opened,[]);
  // Another aircraft keeps the place.
  cards.querySelector('[data-model=hex_pro]').click();
  assert.equal(line.textContent,'hex_pro, 서울광장');
  actions.querySelector('button').click();
  assert.deepEqual(opened.pop(),['drone_flight',{modelId:'hex_pro',exterior:undefined,modelUrl:undefined,name:'hex_pro',preview:'/preview/hex_pro',site:'seoul_plaza'}]);
  // A runway aircraft holds the shelf at the home field; the rotor aircraft get their place back.
  home.show();await home.directory.choicesReady;
  assert.deepEqual(pressed(),['seoul_plaza']);
  cards.querySelector('[data-pick=runway]').click();
  assert.deepEqual(pressed(),['home_field']);
  assert.deepEqual(places().map(node=>Boolean(node.disabled)),[false,true,true]);
  assert.equal(cards.querySelector('.task-ports__note').hidden,false);
  assert.equal(cards.querySelector('.task-ports__note').textContent,'수직 이착륙 기체 전용');
  assert.equal(line.textContent,'high_wing, 광나루 한강드론장');
  places()[1].click();
  assert.deepEqual(pressed(),['home_field'],'a place that is locked is not chosen');
  actions.querySelector('button').click();
  assert.equal(opened.pop()[1].site,'home_field');
  home.show();await home.directory.choicesReady;
  cards.querySelector('[data-pick=vertical]').click();
  assert.deepEqual(pressed(),['seoul_plaza']);
  assert.deepEqual(places().map(node=>Boolean(node.disabled)),[false,false,false]);
  tab('수도권 버티포트').click();
  const old=places()[0];
  old.click();
  assert.deepEqual(pressed(),['vertiport_vp002']);
  assert.match(line.textContent,/잠실 버티포트/);
  tab('울산 실증').click();
  assert.equal(rememberedPlace(kept),'vertiport_vp002','browsing a different region does not move the aircraft');
  const ulsan=cards.querySelector('[data-place=vertiport_vp022]');
  ulsan.querySelector('img').onerror();
  assert.equal(ulsan.querySelector('.task-place__name').textContent,'울산역');
  ulsan.click();old.click();
  assert.deepEqual(pressed(),['vertiport_vp022']);
  assert.equal(rememberedPlace(kept),'vertiport_vp022');
  assert.match(line.textContent,/울산역 버티포트/);
  cards.querySelector('[data-pick=runway]').click();
  assert.equal(line.textContent,'high_wing, 광나루 한강드론장');
  cards.querySelector('[data-pick=vertical]').click();
  assert.deepEqual(pressed(),['vertiport_vp022']);
  actions.querySelector('button').click();
  assert.equal(opened.pop()[1].site,'vertiport_vp022');
  home.show();await home.directory.choicesReady;
  assert.equal(tab('울산 실증').getAttribute('aria-pressed'),'true');
  assert.deepEqual(pressed(),['vertiport_vp022']);
  tab('비행장과 서울 명소').click();places()[1].click();
  assert.deepEqual(pressed(),['yeouido_hangang']);
  home.destroy();
});

test('choices without places leave the home as it was: no shelf, and no place in what the room is given',async()=>{
  const {rootNode,actions,cards,line}=directoryWith();
  const opened=[];
  const home=new HomeScreen({root:rootNode,document:{...fakeDocument,documentElement:{dataset:{}}},
    transitionMs:0,loadCatalog:async()=>catalog,onMode:(_s,item,_p,choice)=>opened.push(choice),
    loadChoices:async(_domain,tasks)=>({title:'기체 선택',placeholder:'기체 검색',groups:[{id:'vertical',label:'드론',
      items:[{name:'camera',hint:'수직 이륙',modelId:'camera',task:tasks.find(t=>t.item?.opens==='drone_flight'),preview:'/p'}]}]})});
  home.domain='drone';await home.load();home.show();await home.directory.choicesReady;
  assert.equal(cards.querySelectorAll('.task-place').length,0);
  assert.equal(line.textContent,'camera');
  assert.equal(home.directory.placeOf(),undefined);
  actions.querySelector('button').click();
  assert.equal(opened.pop(),'camera');
  home.destroy();
});

test('every listed place has its small picture, and the shelf is styled as one row that folds on a narrow screen',()=>{
  for(const {id} of listed.places){
    assert.ok(existsSync(new URL('solutions/aam/flight_simulation/ui/places/'+id+'.webp',root)),id);
  }
  const css=read('platform/web/shell/task_directory.css');
  assert.match(css,/\.task-places__items\{display:grid;grid-template-columns:repeat\(var\(--places,6\),minmax\(0,1fr\)\)/);
  assert.match(css,/@media\(max-width:1100px\)\{\s*\.task-places__items\{grid-template-columns:repeat\(var\(--places-half,6\)/);
  assert.match(css,/\.task-place:disabled\{opacity:\.4;cursor:default\}/);
});

test('the flight room opens where it is told, remembers the place, and moves only between flights',()=>{
  const studio=read('solutions/aam/flight_simulation/ui/drone_studio.js');
  // Where: the place asked for, else the remembered one, else the server's home field. The runway aircraft and VDT take none.
  assert.match(studio,/this\.siteId = family === 'multirotor' && !prepared \? initialModel\?\.site \?\? readPlace\(window\.localStorage\) : undefined;/);
  assert.match(studio,/async loadCatalog\(site = this\.siteId\) \{\s+const request = flightCatalogUrl\(this\.family, site\);/);
  assert.match(studio,/if \(response\.status === 404 && site\) return this\.loadCatalog\(null\);/);
  assert.match(studio,/if \(this\.siteId !== undefined\) this\.siteId = loaded\.site\.id;/);
  // The flight is started at the place the room shows.
  assert.match(studio,/\.\.\.\(this\.siteId \? \{site: this\.siteId\} : \{\}\),/);
  // Moving: the list is the bar's own disclosure, locked by a flight, and the scene is made again at the new place.
  const move=studio.slice(studio.indexOf('async selectSite(id) {'),studio.indexOf('// Display both instruments on connection.'));
  assert.match(move,/if \(this\.siteId === undefined\) return false;\s+if \(id === this\.config\.site\.id\) return true;\s+if \(this\.socket\) return false;/);
  assert.ok(move.indexOf('this.deactivate();')<move.indexOf('this.config = loaded;')&&
    move.indexOf('this.config = loaded;')<move.indexOf('if (active) this.activate();'),'the old scene goes before the new place is taken');
  assert.match(move,/savePlace\(this\.window\.localStorage, id\);/);
  assert.match(move,/if \(!loaded\.scenarios\.some\(item => item\.id === this\.scenarioId\)\) this\.scenarioId = 'free';/);
  assert.match(studio,/for \(const option of p\.places\?\.values\(\) \?\? \[\]\) option\.disabled = locked;/);
  assert.match(studio,/if \(this\.socket \|\| this\.placeChange \|\| id === this\.config\.site\.id\) return;\s+if \(this\.switchPlace\) \{void this\.switchPlace\(id\); return;\}/);
  const list=studio.slice(studio.indexOf('buildPlace(menus) {'),studio.indexOf('async selectSite(id) {'));
  assert.doesNotMatch(list,/ · /,'no middle dot in the place list');
  assert.match(list,/const group = menus\.place = menus\.group\('place', 'map', title, title\);\s+group\.start = true;/);
  const menus=read('solutions/aam/flight_simulation/ui/flight_menus.js');
  assert.match(menus,/const x = group === this\.view \|\| group\.start \? left : right - width;/);
  // The page that opens the room moves a kept room to the place asked for, behind the room's loading screen.
  const app=read('platform/web/app.js');
  assert.match(app,/switchLaunch:selectDroneLaunch,switchPlace:selectDronePlace,initialModel\}\)\.start\(\)/);
  assert.match(app,/if\(initialModel\?\.site&&studio\.selectSite\)\{\s+await studio\.selectSite\(initialModel\.site\);\s+if\(!cover\.active\)return;/);
  assert.match(app,/const selectDronePlace=async site=>\{/);
});

test('the scene of a place draws the national photograph, the far city, and the aircraft on the real ground',()=>{
  const scene=read('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(scene,/this\.sky\.open\(site\.origin, \{terrain: this\.terrain, photo: site\.ground_photo \?\? \(site\.deck \? 'vworld' : 'world'\), place: site\.id\}\)/);
  assert.match(scene,/this\.rides = this\.terrain && !site\.deck && \(Boolean\(site\.terrain\) \|\| this\.flyingField\);/);
  assert.match(scene,/if \(this\.rides\) state = this\.shownOn\(state\);\s+const \{C, map, feed, model\} = this;/);
  const shown=scene.slice(scene.indexOf('shownOn(state) {'),scene.indexOf("// The destination deck's top:"));
  // Never under ground that stands higher; set down onto lower ground within a band; the flight's own height above it.
  assert.match(shown,/let shown = Math\.max\(altitude, rise\);/);
  assert.match(shown,/if \(rise < 0\) \{\s+const band = Math\.min\(LANDING_BAND_M\[1\], Math\.max\(LANDING_BAND_M\[0\], -rise \/ 2\)\);/);
  assert.match(shown,/return shown === altitude \? state : \{\.\.\.state, altitude_m: shown\};/);
  const sky=read('visualization/web/drone_sky.js');
  assert.match(sky,/async open\(origin, \{terrain = true, photo = 'world', place = null\} = \{\}\) \{/);
  // A room that is looked at has the photograph of the whole earth beneath the national one, as the operations map has.
  assert.match(sky,/photo === 'vworld' && !city \? null : bounded\(C\.ArcGisMapServerImageryProvider\.fromUrl\(WORLD_IMAGERY\)\),/);
  const buildings=read('solutions/aam/flight_simulation/ui/drone_buildings.js');
  // Past the photo buildings the relay's plain blocks are kept out to the far reach of every flight, which at a place
  // is never less than its record says on a computer that keeps its pace; the photo houses have limits of a place's own.
  assert.match(scene,/layer\.place = this\.flyingField;/);
  assert.match(buildings,/focus\.place = this\.place;/);
  const {far_buildings_m:far}=JSON.parse(read('data/simulation/drone/places.json')).places[0].site;
  for(const quality of ['auto','high','medium'])assert.equal(DETAIL[quality].city.place.far,far,quality);
  assert.deepEqual(['auto','high','medium','low','slow'].map(name=>DETAIL[name].city.place.circle),[1100,1600,1100,850,850]);
  const at=(quality,seen)=>cityReach(2800,DETAIL[quality].city,{place:true,height:150,...seen});
  assert.deepEqual([at('auto').circle,at('auto').far],[1100,far]);
  assert.ok(at('auto',{visibility:4000}).far<far,'shortened by the weather, as on the map');
  assert.equal(at('low').circle,850);
  // A rig whose pictures are measured keeps the box and the reach of the record.
  assert.match(buildings,/this\.far = Number\.isFinite\(far\) && far > limit && tileset\.aerodtFarError > 0 \? far : 0;/);
  assert.match(buildings,/new C\.ClippingPlane\(new C\.Cartesian3\(x, y, 0\), this\.far \|\| limit\)\),/);
  // The home field and VDT keep the ground and the box they had: none of this is asked for by their records.
  const home=JSON.parse(read('data/simulation/drone/gwangnaru_rotor.json'));
  for(const key of ['terrain','far_buildings_m'])assert.equal(home[key],undefined,key);
});

test('no structures stand on a field: the shelters that read as a bare frame are neither drawn nor listed',()=>{
  const field=read('visualization/web/drone_field.js');
  assert.doesNotMatch(field,/field\.shelters|cylinder:/);
  for(const name of ['gwangnaru_rotor.json','gwangnaru_runway.json']){
    const site=JSON.parse(read('data/simulation/drone/'+name));
    assert.equal(site.field.shelters,undefined,name);assert.deepEqual(site.buildings,[],name);
  }
});
