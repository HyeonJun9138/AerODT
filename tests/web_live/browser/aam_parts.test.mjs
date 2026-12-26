// AAM in three parts (docs/adr/20261226_aam_frame.md): the addresses of before, the ways between the parts, the room that
// holds a step of 설계, and the one list of views and keys.
import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseRoute,formatRoute,requiresSharedGlobe} from '../../../platform/web/shell/route.js';
import {AAM_PARTS,isAam,partOf,sameField} from '../../../platform/web/shell/home_domain.js';
import {roomFor,showRoom} from '../../../platform/web/shell/design_rooms.js';
import {carriedResearch,carryResearch,researchOpen} from '../../../platform/web/shell/research_access.js';
import {taskBack} from '../../../platform/web/domains/workspace_tasks.js';
import {FLIGHT_KEYS,FLIGHT_VIEWS,chaseWay,firstView,flightViews,viewKey,viewLabel} from '../../../visualization/web/flight_views.js';
import {solutionCatalog} from './solution_profiles.mjs';

const read=path=>readFileSync(browserResourceFile(path),'utf8');
const catalog=solutionCatalog();
const find=(domain,id)=>catalog.solutions.find(s=>s.domain===domain&&s.id===id);
const itemsOf=solution=>solution.stages.flatMap(stage=>stage.items);

test('every address of before leads to the screen that took its place',()=>{
  const map=true,light=false;
  for(const [before,now,globe] of [
    ['#/home','#/home',light],['','#/home',light],['#/aam','#/aam',light],['#/aircraft','#/aam',light],
    ['#/uam','#/uam',map],['#/drone','#/drone',light],['#/uam/flight_design','#/uam/flight_design',light],
    ['#/uam/flight_design/shape','#/uam/flight_design',light],['#/uam/flight_design/control','#/uam/flight_design/control',light],
    ['#/drone/flight_sim/fly','#/drone/flight_sim/fly',light],['#/drone/flight_sim/conventional','#/drone/flight_sim/conventional',light],
    ['#/uam/flight_test_twin/vdt','#/uam/flight_test_twin/vdt',light],['#/drone/flight_sim/vdt','#/uam/flight_test_twin/vdt',light],
    ['#/uam/flight_test_twin/vdt/tests','#/uam/flight_design/check',light],
    ['#/flight_design','#/uam/flight_design',light],['#/flight_design/model','#/uam/flight_design/model',light],
    ['#/flight_design/control','#/uam/flight_design/control',light],['#/flight_design/check','#/uam/flight_design/check',light],
    ['#/flight_lab','#/uam/flight_lab/tunnel',light],['#/uam/flight_lab','#/uam/flight_lab',light],
    ['#/uam/flight_lab/tunnel','#/uam/flight_lab/tunnel',light],['#/uam/flight_lab/thrust','#/uam/flight_lab/thrust',light],
    ['#/uam/design_analysis/operations/single','#/drone',light],['#/uam/design_analysis/operations/records','#/uam/flight_map/records',light],
    ['#/uam/flight_map/plan','#/uam/flight_map/plan',light],['#/uam/flight_map/flight','#/uam/flight_map/flight',light],
    ['#/uam/design_analysis/operations','#/uam/design_analysis/operations',map],
    ['#/uam/design_analysis/operations/multi','#/uam/design_analysis/operations/multi',map],
    ['#/uam/design_analysis/operations/analysis','#/uam/design_analysis/operations/analysis',map],
    ['#/uam/design_analysis/operations_watch','#/uam/design_analysis/operations_watch',map],
    ['#/uam/design_analysis/vertiport','#/uam/design_analysis/vertiport',map],['#/uam/design_analysis/psu','#/uam/design_analysis/psu',map],
    ['#/uam/flight_test_twin/link_test','#/uam/flight_test_twin/link_test',light],
    ['#/satellite/orbit_sim/operations','#/satellite/orbit_sim/operations',map],['#/library/cinema','#/library/cinema',light],
  ]){
    assert.equal(formatRoute(parseRoute(before)),now,before);
    if(now.split('/').length>2)assert.equal(requiresSharedGlobe(parseRoute(before)),globe,before);
    assert.deepEqual(parseRoute(formatRoute(parseRoute(now))),{...parseRoute(now),...(now.endsWith('/shape')?{item:undefined}:{})},now);
  }
  assert.equal(parseRoute('#/uam/flight_test_twin/vdt/tests').aircraft,'KP2A');
  // 운항 중 한 대 탑승 is a press, not an address.
  assert.equal(parseRoute('#/uam/design_analysis/operations/ride').panel,undefined);
});

test('what an address names is in the catalogue and belongs to one part',()=>{
  const parts=new Map();
  for(const solution of catalog.solutions.filter(s=>s.domain!=='library'&&s.stages))
    for(const item of itemsOf(solution).filter(entry=>entry.opens)){
      const route=parseRoute(formatRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item.id}));
      assert.equal(route.solution,solution.id);assert.equal(route.item??solution.default_mode,item.id);
      const part=partOf(solution,item);
      parts.set(part,[...parts.get(part)??[],solution.id+'/'+item.id]);
    }
  assert.deepEqual(parts.get('flight_design').sort(),['flight_design/check','flight_design/control','flight_design/model','flight_design/shape']);
  assert.ok(['flight_map/plan','flight_map/records','flight_test_twin/vdt','flight_sim/fly'].every(name=>parts.get('drone').includes(name)));
  assert.ok(['flight_lab/thrust','flight_lab/tunnel'].every(name=>parts.get('flight_lab').includes(name)));
  assert.ok(parts.get('uam').includes('design_analysis/operations_watch'));
});

test('between the parts of AAM nothing is asked, to another field it is',()=>{
  for(const a of [...AAM_PARTS,'flight_lab'])for(const b of [...AAM_PARTS,'flight_lab'])assert.ok(sameField(a,b),a+' '+b);
  for(const field of ['satellite','cinema']){
    assert.ok(!isAam(field));
    assert.ok(AAM_PARTS.every(part=>!sameField(part,field)));
  }
  const app=read('/static/app.js');
  assert.match(app,/confirmSwitch:domain=>openField\(\)&&!sameField\(openField\(\),domain\)/);
  assert.doesNotMatch(app.slice(app.indexOf('const openMode=async'),app.indexOf('const home=new HomeScreen')),/confirm\(/);
});

test('연구실 opened by its address asks for the number before it loads anything',()=>{
  const entry=read('/solutions/aam/aircraft_analysis/ui/entry.js');
  const asked=entry.indexOf('await requestResearch('),start=entry.indexOf('await startWorkspace('),list=entry.indexOf("fetch('/api/v1/solutions')");
  assert.ok(asked>0&&start>asked&&list>start);
  assert.match(entry,/if\(designing\|\|await requestResearch\([^\n]*\)\)await open\(\);\s*else leave\(\);/,'refused, the cards of AAM');
  assert.match(entry,/const leave=\(\)=>\{history\.replaceState\(null,'','#\/aam'\);location\.reload\(\);\};/);
  // Its button back names 연구실, as in the program, and leads to that list: the number of a moment ago holds this once.
  assert.match(entry,/const back=taskBack\(shell\.language,solution,item\);/);
  assert.match(entry,/returnTo:leaveRoom,backLabel:back\.label,backTitle:back\.title\}/);
  assert.match(entry,/const leaveRoom=\(\)=>\{if\(designing\)return leave\(\);carryResearch\(history,'#\/aam'\);location\.reload\(\);\};/);
  for(const [language,words] of [['ko',['연구실','연구실로 돌아가기']],['en',['Research Lab','Back to Research Lab']]])for(const item of itemsOf(find('uam','flight_lab')))
    assert.deepEqual(Object.values(taskBack(language,find('uam','flight_lab'),item)),words);
  assert.deepEqual(Object.values(taskBack('ko',find('uam','flight_design'),itemsOf(find('uam','flight_design'))[0])),['AAM','AAM으로 돌아가기']);
  const kept={state:null,replaceState(state){this.state=state;}};
  carryResearch(kept,'#/aam');
  assert.equal(carriedResearch(kept),false,'never opened, nothing to carry');
  kept.state={research:Date.now()-1000};
  assert.deepEqual([carriedResearch(kept),researchOpen()],[false,false],'its time is over');
  kept.state={research:Date.now()+60000};
  assert.deepEqual([carriedResearch(kept),researchOpen(),kept.state,carriedResearch(kept)],[true,true,null,false],'and once only');
  const html=read('/static/index.html');
  const light=html.match(/startStudio|start-studio/i);
  assert.ok(light,'the page of its own is chosen before the program is asked for');
});

test('the four steps of 설계 open in its one page, the rows of 연구실 on their tab of the analysis room',async()=>{
  const design=itemsOf(find('uam','flight_design')),lab=itemsOf(find('uam','flight_lab'));
  const row=id=>lab.find(item=>item.id===id);
  assert.deepEqual(design.map(item=>roomFor(item)).map(({item,step,tab})=>[item.id,item.opens,step,tab]),
    ['shape','model','control','check'].map(id=>[id,'flight_design',id,undefined]));
  assert.deepEqual([row('tunnel'),row('thrust')].map(item=>roomFor(item).tab),['tunnel','thrust']);
  const shown=[];
  await showRoom({openStep:(...args)=>shown.push(args)},{step:'check',aircraft:'KP2A'});
  assert.deepEqual(shown,[['check',{aircraft:'KP2A'}]]);
  // The analysis room is pressed only when it is not calculating.
  const studio={busy:true,tab:'tunnel',acts:[],act(name){this.acts.push(name);this.tab=name.slice(4);}};
  const waits=[];
  assert.equal(await showRoom(studio,roomFor(row('thrust')),{wait:async ms=>{waits.push(ms);if(waits.length===3)studio.busy=false;}}),true);
  assert.deepEqual([studio.acts,waits.length],[['tab:thrust'],3]);
  assert.equal(await showRoom(studio,roomFor(row('thrust'))),true);assert.equal(studio.acts.length,1,'already there');
  assert.equal(await showRoom(null,{step:'shape'}),false);
});

test('one list of views and keys for every flight',()=>{
  assert.deepEqual(FLIGHT_VIEWS.map(view=>[view.key,view.id,view.ko]),
    [['1','pilot','조종석'],['2','chase','추적'],['3','fpv','기체 카메라'],['4','ground','육안'],['5','top','상공']]);
  const drone=['chase','fpv','ground','top'];
  assert.equal(viewKey('Digit2',drone),'chase');assert.equal(viewKey('Numpad5'),'top');
  assert.equal(viewKey('Digit1',drone),null,'the number of a view that is missing stays free');
  assert.deepEqual(flightViews(drone).map(view=>view.key),['2','3','4','5']);
  assert.equal(viewLabel('fpv','en'),'Aircraft camera');assert.equal(viewLabel('none'),'');
  assert.equal(chaseWay('free'),'free');assert.equal(chaseWay('gone'),'heading');
  assert.equal(firstView({seat:true}),'pilot');
  assert.ok([firstView(),firstView({seat:true,automatic:true})].every(id=>id==='chase'));
  const codes=FLIGHT_KEYS.flatMap(row=>row.codes);
  assert.equal(codes.length,new Set(codes).size,'a key does one thing');
  for(const row of FLIGHT_KEYS)for(const way of ['vertical','wing'])for(const name of row[way])assert.ok(name.ko&&name.en&&!/[가-힣]/.test(name.en),row.id);
});

test('계획 비행 and 비행 기록 are pages without the map; the map is prepared when a flight is started there',()=>{
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  for(const at of ['plan','records','flight'])assert.equal(requiresSharedGlobe(parseRoute('#/uam/flight_map/'+at)),false,at);
  assert.doesNotMatch(app,/mapPanels/,'neither opens in the window of 다수 비행 any more');
  assert.match(app,/flight_plan:\(\)=>import\(/);assert.match(app,/flight_records:\(\)=>import\(/);
  const onMap=app.slice(app.indexOf('const flightOnMap='),app.indexOf('const startPlannedFlight='));
  assert.match(onMap,/readyMap\('uam'/);assert.match(onMap,/cover\.mapProgress\(/);
});
