import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {STEPS,StepLine,drawShapes,gainsOf,marksOf,nextOf,pressedOnce,sameShape,standOf,withAir} from '../../../solutions/aam/aircraft_design/ui/design_steps.js';
import {FlightDesigner} from '../../../solutions/aam/aircraft_design/ui/designer.js';
import {ControlPage} from '../../../solutions/aam/aircraft_design/ui/control_page.js';
import {CheckPage,fitting} from '../../../solutions/aam/aircraft_design/ui/check_page.js';
import {field} from '../../../solutions/aam/aircraft_analysis/ui/instruments.js';

const repo=new URL('../../../',import.meta.url),three=new URL('data/workspace/environment/visual_assets/node_modules/three/',repo);
const hooks=registerHooks({resolve(id,context,next){
  if(id==='three')return next(new URL('build/three.module.js',three).href,context);
  if(id.startsWith('three/addons/'))return next(new URL('examples/jsm/'+id.slice(13),three).href,context);
  return next(id,context);
}});
const {ReferenceAircraft}=await import(new URL('solutions/aam/aircraft_design/ui/reference_aircraft.js',repo).href);
hooks.deregister();

const CASES=['mission','takeoff','transition','cruise','reverse','landing','oei','gust','step'];
const design={name:'한강',airframe:'vtol-tilt',span_m:10,area_m2:14,mtow_kg:2192,skin:'#fff',accent:'#036',blade_set:'broad',
  response:1,damping:.85,velocity_gain:1.6};
const saved={id:'lab_'+'a'.repeat(24),root:'lab_'+'a'.repeat(24),revision:2,design};
const done=(...values)=>values.join(' ');

test('the four steps lead one after the other and end in the flight simulation',()=>{
  assert.deepEqual(STEPS.map(step=>step.ko),['형상 설계','6자유도 모델','제어기 튜닝','검증 비행']);
  assert.deepEqual(FlightDesigner.steps,STEPS.map(step=>step.id));
  assert.deepEqual(STEPS.map(step=>nextOf(step.id).id),['model','control','check','fly']);
  assert.equal(nextOf('check').ko,'비행 시뮬레이션');
});

test('a mark says whether a step was made with the aircraft as it stands',()=>{
  const study={root:saved.root,status:'done',current:true},flight={case:'mission',current:true};
  const marks=(d,more={})=>done(...Object.values(marksOf({design:d,saved,studies:[study],tests:[flight],...more})));
  assert.equal(marks(design),'done done done done');
  assert.equal(marks({...design,name:'한강 2',skin:'#123456',blade_set:'slim'}),'done done done done','looks change nothing');
  assert.equal(marks({...design,span_m:11}),'open open again again','another wing: tune again, verify again');
  for(const setting of [{response:1.2},{tilt_rate:20}])
    assert.equal(marks({...design,...setting}),'done done done again','other settings: the flights are of another controller');
  // One rule here and on the server, or a mark would change with the save alone.
  const rule=readFileSync(new URL('solutions/aam/aircraft_analysis/aerodynamics.py',repo),'utf8');
  const names=line=>[...rule.match(line)[1].matchAll(/"(\w+)"/g)].map(([,name])=>name);
  const settings=names(/^SETTINGS = \(([^)]*)\)/m),looks=names(/^NO_SHAPE = \{([^}]*)\}/m).filter(name=>name!=='aerodynamics');  // the server's own answer
  assert.ok(settings.length===4&&looks.length===5);
  for(const key of [...settings,...looks])assert.ok(sameShape(design,{...design,[key]:'x'}),key);
  assert.ok(!sameShape(design,{...design,shell:'x'}),'the hull is made of it');
  assert.equal(marks(design,{studies:[],tests:[]}),'done open open open');
  assert.equal(marks(design,{studies:[],tests:[],modelSeen:true}),'done done open open');
  assert.equal(marks(design,{studies:[{...study,root:'other'}]}),'done done open done','the study of another aircraft does not count');
  assert.equal(done(...Object.values(marksOf({design,saved:null,studies:[study],tests:[flight]}))),'open open open open');
  assert.ok(sameShape(design,{...design,damping:1})&&!sameShape(design,{...design,mtow_kg:2193})&&!sameShape(design,null));
});

// A room with its rules and without its page.
function room(answer,more={}){
  const asked=[],shown=[],kept=globalThis.fetch;
  globalThis.fetch=async(url,init)=>{
    const action=String(url).split('/flight-lab/')[1],body=init?.body?JSON.parse(init.body):null;asked.push([action,body]);
    return {ok:true,status:200,headers:new Headers({'content-type':'application/json'}),json:async()=>answer(action,body)};
  };
  const self=Object.create(FlightDesigner.prototype);
  Object.assign(self,{lang:'ko',t:ko=>ko,alive:true,step:'shape',busy:false,reference:null,review:null,d:{...design},base:{...design},saved:null,
    book:{can_save:true,designs:[],presets:[]},events:new AbortController(),undo:[],redo:[],history:[],studies:[],options:{elevation:0,temp:15},
    window:{localStorage:{setItem(){},getItem:()=>null}},library(){},waiting(){},panel(){},paintBar(){},refresh:async()=>{},notify(){},
    show:async step=>{self.step=step;shown.push(step);},...more});
  return {self,asked,shown,close:()=>{globalThis.fetch=kept;}};
}

test('going on saves once and an unchanged design is not saved again',async()=>{
  const {self,asked,shown,close}=room((action,body)=>action==='save'?{...saved,design:body.design}:action==='controllers'?{jobs:[]}:[]);
  try{
    assert.equal(self.unsaved,true);
    await self.act('next');
    assert.deepEqual([shown,asked.filter(([action])=>action==='save').length],[['model'],1]);
    assert.equal(self.unsaved,false);
    await self.act('next');await self.act('next');
    assert.deepEqual(shown,['model','control','check']);
    await self.go('shape');self.d={...self.d,span_m:11};
    await self.go('control');
    assert.equal(asked.filter(([action])=>action==='save').length,2,'a changed wing is saved when another step is opened');
    assert.deepEqual(asked.filter(([action])=>action==='save')[1][1].id,saved.id,'as the next revision of the same design');
  }finally{close();}
});

test('what cannot be saved stays on its step',async()=>{
  const {self,shown,close}=room(()=>{throw Error('offline');});
  try{await self.act('next');assert.deepEqual(shown,[]);assert.equal(self.unsaved,true);}finally{close();}
});

test('a design saved in another window meanwhile is neither overwritten nor lost',async()=>{
  for(const [answer,left] of [[0,{name:'한강 02',revision:1,saves:2}],[1,{name:'한강',revision:3,saves:1}],[2,{name:'한강',revision:2,saves:1}]]){
    const newest={...saved,id:'lab_'+'c'.repeat(24),revision:3};
    const {self,asked,close}=room((action,body)=>action==='save'?{...saved,id:'lab_'+'d'.repeat(24),root:'lab_'+'d'.repeat(24),revision:1,design:body.design}:
      action==='catalog'?{designs:[newest]}:action==='controllers'?{jobs:[]}:[],{saved,d:{...design,span_m:11}});
    const fetched=globalThis.fetch;let first=true;
    globalThis.fetch=async(url,init)=>{
      const response=await fetched(url,init);
      return String(url).endsWith('/save')&&first?(first=false,{...response,ok:false,status:409,json:async()=>({detail:'newer'})}):response;
    };
    let said;self.question=async(anchor,asks)=>{said=asks.answers.map(([word])=>word);return answer;};
    self.select=async item=>{self.saved=item;self.d={...item.design};self.base={...item.design};};
    self.loadShelf=async()=>{self.book.designs=[newest];};
    try{
      await self.save();
      assert.deepEqual(said,['새 설계로 저장','새 버전 열기','취소']);
      assert.deepEqual({name:self.d.name,revision:self.saved.revision,saves:asked.filter(([action])=>action==='save').length},left);
      assert.equal(self.unsaved,answer===2,'the drawing is still there after 취소');
    }finally{close();}
  }
});

test('while the server is away the aircraft before stays with its name and its numbers',async()=>{
  const stats={ready:true,geometry:{wing:true,tilt_count:4}},noted=[],shown=[];
  const {self,close}=room(()=>[],{saved,d:{...design},base:{...design},stats,part:'wing',undo:[{...design}],redo:[],history:[{case:'mission'}],studies:[]});
  const fetched=globalThis.fetch;globalThis.fetch=async()=>{throw new TypeError('Failed to fetch');};
  Object.assign(self,{notify:text=>noted.push(text),library(){},present:async step=>shown.push([step,self.d.name,self.stats===stats])});
  Object.defineProperty(self,'root',{value:{querySelectorAll:()=>[]},configurable:true});
  delete self.refresh;self.generation=0;self.portrait='blob:before';
  try{
    await self.select({id:'lab_'+'e'.repeat(24),root:'lab_'+'e'.repeat(24),revision:1,design:{...design,name:'다른 기체',span_m:8}},true);
    assert.deepEqual([self.d.name,self.saved.id,self.d.span_m,self.part,self.undo.length,self.history.length],[design.name,saved.id,design.span_m,'wing',1,1]);
    assert.deepEqual(shown,[[self.step,design.name,true]],'the page is drawn with the aircraft whose numbers it has');
    assert.ok(noted.length&&noted.every(text=>text==='서버 연결 확인 필요'),noted.join());
  }finally{globalThis.fetch=fetched;close();}
});

test('the result of the tuning stays when it is applied and goes when the wing changes',async()=>{
  const page=Object.create(ControlPage.prototype),looked=[];
  const after={...gainsOf(design),response:1.35},desk={design:{...design},saved,signal:new AbortController().signal,t:ko=>ko,
    adopt:async gains=>{desk.design={...desk.design,...gains};desk.saved={...saved,id:'lab_'+'b'.repeat(24),revision:3,design:desk.design};return true;}};
  Object.assign(page,{desk,paint(){},look:async()=>looked.push(1),
    pair:{kind:'study',before:{gains:gainsOf(design)},after:{gains:after},kept:false}});
  page.stands();
  await page.apply();
  assert.equal(desk.design.response,1.35);
  page.show();
  assert.ok(page.pair.after&&!looked.length,'the curves of before and after are still there');
  page.hide();page.show();
  assert.ok(page.pair.after&&!looked.length,'and after another step');
  const tuned=page.pair,back=desk.design;
  desk.design={...back,response:1};
  page.show();
  assert.deepEqual([page.pair,looked.length],[null,1],'another controller: its own answer is asked for');
  desk.design=back;page.stands();page.pair=tuned;
  desk.design={...back,span_m:11};
  page.show();
  assert.deepEqual([page.pair,looked.length],[null,2],'the curves of the wing before do not stand under the new one');
});

// A page without its drawing and a desk with a second aircraft that can be opened at any moment.
const other={id:'lab_'+'f'.repeat(24),root:'lab_'+'f'.repeat(24),revision:1,design:{...design,name:'다른 기체',span_m:8,mtow_kg:900}};
function bench(Page,answer,more={}){
  const asked=[],said=[],page=Object.create(Page.prototype);
  const desk={design:{...design},saved,studies:[],tests:[],options:{elevation:0,temp:15},signal:new AbortController().signal,t:ko=>ko,marks:{},
    book:{cases:CASES,can_save:true},stats:{ready:true,geometry:{tilt_count:4}},window:{setTimeout:done=>setTimeout(done,0)},records:async()=>{},keep:async()=>true,
    say:text=>said.push(text),paint(){},ask:async(action,body)=>{asked.push([action,body]);return answer(action,body,desk);},...more};
  Object.assign(page,{desk,flights:new Map(),pair:null,chosen:null,conditions:withAir({height:20,wind_speed_mps:0,wind_azimuth_deg:0,motor:1},desk),
    paint(){},paintState(){},paintRows(){},paintPlayer(){},load(flight){this.loaded=flight;},run(){},stand(){}});
  return {page,desk,asked,said,open:(next=other)=>{desk.saved=next;desk.design={...next.design};}};
}
const report=(name,response)=>({kind:name,runs:320,evaluations:30,selected:true,design:{...design,response},candidates:[{gains:gainsOf(design)}],
  comparisons:[{case:'step',before:{plot:[]},after:{plot:[]}}]});

test('the study of one aircraft is not drawn on another one that was opened meanwhile',async()=>{
  let ready;const waiting=new Promise(done=>{ready=done;});
  const {page,desk,asked,said,open}=bench(ControlPage,async action=>{
    if(action==='qualify')return {id:'job'};
    if(action==='controllers'){await waiting;return {jobs:[{id:'job',status:'done'}]};}
    if(action==='controllers/job')return {report:report('A',1.35),response:null};
    return {scenes:[],response:null};
  });
  page.show();
  const study=page.start();
  await new Promise(done=>setTimeout(done,5));
  open();page.show();
  assert.equal(page.running,null,'the page of the other aircraft is free');
  ready();await study;await new Promise(done=>setTimeout(done,5));
  assert.deepEqual([page.pair.kind,page.pair.before.gains,said],['now',gainsOf(other.design),[]],'its own answer stands there, nothing to apply');
  assert.deepEqual(asked.filter(([action])=>action==='response').at(-1)[1].design,other.design);
  assert.ok(!asked.some(([action])=>action==='controllers/job'));
  desk.stats=null;desk.design=null;desk.saved=null;  // KP2A: no design of this kind at all
  await page.look();
  assert.deepEqual(said,[]);
});

test('a study under way is waited for when the page comes back or is loaded again',async()=>{
  let polls=0;
  const {page,said}=bench(ControlPage,async action=>
    action==='controllers'?{jobs:[{id:'job',status:++polls<3?'running':'done',progress:{completed:1,total:2}}]}:
    action==='controllers/job'?{report:report('A',1.35),response:null}:{scenes:[],response:null},
    {studies:[{id:'job',root:saved.root,status:'running',current:true},{id:'old',root:saved.root,status:'queued',current:false}]});
  page.show();
  assert.ok(page.running,'its progress stands there at once');
  while(page.running)await new Promise(done=>setTimeout(done,2));
  assert.deepEqual([polls,page.pair.kind,page.pair.after.gains.response,said,page.job],[3,'study',1.35,[],null],'the next study begins with an empty bar');
});

test('curves that did not arrive are asked for again',async()=>{
  let away=true;
  const {page,said}=bench(ControlPage,async()=>{if(away)throw Error('서버 연결 확인 필요');return {scenes:[],response:null};});
  page.show();await new Promise(done=>setTimeout(done,2));
  assert.deepEqual([page.pair,said],[null,['서버 연결 확인 필요']]);
  away=false;page.hide();page.show();await new Promise(done=>setTimeout(done,2));
  assert.equal(page.pair.kind,'now');
});

test('a tuning refused because of another window leads to the question, not to a bare message',async()=>{
  const asks=[];
  const {page,said}=bench(ControlPage,async action=>{
    if(action==='qualify')throw Object.assign(Error('최신 개정본을 열어 주세요.'),{status:409});
    return {scenes:[],response:null};
  },{elsewhere:async anchor=>{asks.push(anchor);}});
  page.find=css=>css;
  page.show();await page.start();
  assert.deepEqual([asks,said,page.running],[['[data-control="start"]'],[],null],'beside the button that was pressed');
});

test('a verification flies one aircraft under one set of conditions to its end or not at all',async()=>{
  const {page,desk,asked,open}=bench(CheckPage,async(action,body)=>{
    if(asked.length===2)desk.options.elevation=1500;
    if(asked.length===4)open();
    return {case:body.options.case,result:{passed:true,duration_s:9}};
  });
  await page.start();
  const flown=asked.filter(([action])=>action==='trial').map(([,body])=>body);
  assert.deepEqual(flown.map(body=>[body.id,body.design.span_m,body.options.elevation]),Array(4).fill([saved.id,10,0]),'none under the other aircraft, none in other air');
  assert.equal(page.running,null);
  page.show();
  assert.deepEqual([page.flights.size,page.aircraft],[0,other.root]);
});

test('a kept flight that comes late does not fly on the stage of another aircraft',async()=>{
  const {page,open,said}=bench(CheckPage,async(action,body)=>{open();return {case:body.options.case,result:{duration_s:9}};},
    {tests:[{case:'mission',current:true,result:{passed:true},options:{}}]});
  page.show();await new Promise(done=>setTimeout(done,2));
  assert.deepEqual([page.loaded,said],[undefined,[]]);
  // The stage waits for the numbers of an aircraft that is still being opened.
  const {page:early,desk,asked}=bench(CheckPage,async()=>new ArrayBuffer(0),{stats:null});
  Object.assign(early,{stage:{load(){throw Error('without numbers');}}});
  await early.aircraftOnStage();
  assert.deepEqual([asked.length,early.model],[0,undefined]);
  desk.stats={geometry:{}};early.stage.load=(...given)=>{early.given=given;};
  await early.aircraftOnStage();
  assert.deepEqual(early.given.slice(1),[desk.design,desk.stats]);
});

test('after a change of the layout an old motor is not failed, and flights of the shape before are numbers only',async()=>{
  const row=(id,current)=>({case:id,current,result:{passed:true,duration_s:9},options:{}});
  const motors=n=>({ready:true,geometry:{tilt_count:4,motors:Array(n).fill({})}});
  const {page,desk,asked,said}=bench(CheckPage,async(action,body)=>({case:body.options.case,result:{passed:true,duration_s:9}}),{stats:motors(8)});
  page.conditions.motor=7;
  assert.equal(page.options.motor,7);
  desk.stats=motors(4);
  assert.equal(page.options.motor,1,'as the select shows it');
  // Two rows of the aircraft before its last change, one of now: only that one is opened, and drawn.
  desk.tests=[row('mission',false),row('takeoff',false),row('landing',true)];
  page.show();await new Promise(done=>setTimeout(done));
  assert.deepEqual([page.flights.size,page.chosen,asked.map(([,body])=>body.options.case)],[3,'landing',['landing']]);
  await page.open('mission',true);
  assert.deepEqual([page.chosen,asked.length,said],['landing',1,[]]);
  const nodes={};
  delete page.paintRows;page.find=css=>nodes[css]??={dataset:{},replaceChildren(){}};
  page.paintRows();
  const rows=Object.values(nodes).map(node=>node.innerHTML??'').join('');
  assert.deepEqual([...rows.matchAll(/<tr data-flight="(\w+)"([^>]*)>/g)].filter(([,,more])=>more.includes('data-open')).map(([,id])=>id),['landing']);
  assert.equal([...rows.matchAll(/<button type="button">/g)].length,1);
});

test('what cannot be tuned or verified says why',()=>{
  for(const [Page,act] of [[ControlPage,'start'],[CheckPage,'start']])for(const ready of [true,false]){
    const {page}=bench(Page,async()=>({}),{stats:{ready,geometry:{tilt_count:4}}}),nodes={};
    delete page.paintState;
    page.find=css=>nodes[css]??={dataset:{}};
    page.paintState();
    assert.equal(/ disabled/.test(nodes.footer.innerHTML),!ready);
    assert.equal(nodes.footer.innerHTML.includes('title="설계 조건 미충족"'),!ready);
    assert.equal(nodes['.fd-chip'].innerHTML.includes('설계 조건 미충족'),!ready,'and on a phone, where nothing hovers');
    assert.ok(nodes.footer.innerHTML.includes(act));
  }
});

test('a slider gives round numbers',()=>{
  for(const [key,value,step] of [['length_m',7.63,.01],['mtow_kg',2192.76,1],['span_m',18.35,.1],['mtow_kg',1.4,.001]]){
    const html=field({t:ko=>ko,d:{airframe:'vtol-tilt',area_m2:14,[key]:value},options:{},book:{limits:{[key]:[.1,20000]}}},key);
    const [min,max,by]=['min','max','step'].map(name=>Number(html.match(new RegExp(' '+name+'="([^"]+)"'))[1]));
    assert.equal(by,step);
    assert.ok(Math.abs(min/step-Math.round(min/step))<1e-6,`${key} from ${min}`);
    assert.ok(min<value&&value<max);
  }
});

test('a double press goes one step',()=>{
  const once=pressedOnce(),press=(timeStamp,detail=1)=>once({timeStamp,detail});
  assert.deepEqual([press(1000),press(1120,2),press(1130),press(1700),press(1900),press(2100)],[true,false,false,true,false,true]);
  assert.equal(pressedOnce()({timeStamp:5,detail:0}),true,'the keyboard counts no presses');
});

test('while an aircraft is opened the steps take no press, and an unsaved name stands in the select',()=>{
  const parts=[{inert:false},{inert:false}],draft={textContent:'KP-2A'},texts={};
  const {self,close}=room(()=>[]);
  try{
    delete self.waiting;delete self.paintBar;
    const button=()=>({querySelector:()=>texts,classList:{toggle(){}},dataset:{}});
    Object.assign(self,{shelf:{querySelector:css=>css==='option[value="draft"]'?draft:null},stats:{ready:true,geometry:{}},pages:{},
      line:{paint(){}},actions:{querySelector:button},query:()=>null,bottom(){this.paintBar();}});
    Object.defineProperty(self,'root',{value:{querySelectorAll:css=>css.includes('.fd-page:not(.fd-shape)')?parts:[]},configurable:true});
    self.waiting('기체 준비 중');
    assert.deepEqual([parts.map(part=>part.inert),self.shelf.disabled],[[true,true],true]);
    self.waiting('');
    assert.deepEqual([parts.map(part=>part.inert),draft.textContent],[[false,false],design.name]);
    self.saved=saved;self.paintBar();
    assert.equal(self.marks.model,'open');
    self.stats={...self.stats,model:{source:'avl'}};self.paintBar();
    assert.equal(self.marks.model,'done','the lattice of this shape is kept on the server, also after F5');
  }finally{close();}
});

test('a design deleted in another window can still be saved, and nothing is saved unasked',async()=>{
  for(const [changed,left,words,answer,saves] of [[true,false,['새 설계로 저장','취소'],1,0],[true,false,['새 설계로 저장','취소'],0,1],[false,true,['새 버전 열기','취소'],0,0]]){
    const newest={...saved,id:'lab_'+'c'.repeat(24),revision:3},opened=[];
    const {self,asked,close}=room((action,body)=>action==='save'?{...other,design:body.design}:action==='controllers'?{jobs:[]}:[],
      {saved,d:{...design,...(changed?{span_m:11}:{})}});
    self.loadShelf=async()=>{self.book.designs=left?[newest]:[];};
    self.select=async item=>{opened.push(item.revision);};
    let said;self.question=async(anchor,asks)=>{said=asks;return answer;};
    try{
      await self.savedElsewhere();
      assert.deepEqual([said.answers.map(([word])=>word),said.answers.filter(([,,main])=>main).length],[words,1]);
      assert.equal(said.text,left?'다른 화면에서 저장된 새 버전':'다른 화면에서 삭제된 설계');
      assert.deepEqual([asked.filter(([action])=>action==='save').length,opened],[saves,left?[3]:[]]);
    }finally{close();}
  }
});

test('back in 설계 a design saved elsewhere stands there in its newest revision, or the page asks',async()=>{
  const newer={...saved,id:'lab_'+'b'.repeat(24),revision:3,design:{...design,span_m:12}};
  for(const changed of [false,true]){
    const opened=[],shelf={innerHTML:'',value:''};
    const {self,close}=room(action=>action==='designs'?[newer]:action==='controllers'?{jobs:[]}:[],
      {saved,d:{...design,...(changed?{span_m:11}:{})},shelf,pages:{},book:{can_save:true,designs:[saved],presets:[]},
        select:async item=>{opened.push(item.revision);},savedElsewhere:async()=>{opened.push('asks');}});
    delete self.library;
    try{
      self.activate();await new Promise(done=>setTimeout(done,5));
      assert.deepEqual(opened,[changed?'asks':3]);
      const offered=[...shelf.innerHTML.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)/g)].map(([,id,name])=>[id,name]);
      assert.deepEqual(offered.find(([id])=>id===shelf.value),[saved.id,'한강 R2'],'until then the select has the one in sight');
      // Hidden again before the list came: the page that is not in sight neither opens nor asks.
      opened.length=0;self.activate();self.suspended=true;await new Promise(done=>setTimeout(done,5));
      assert.deepEqual(opened,[]);
    }finally{close();}
  }
});

test('one drag of a gain is one step to undo',async()=>{
  const {self,close}=room(()=>[]);
  try{
    self.document={};
    const page=Object.create(ControlPage.prototype);
    Object.assign(page,{desk:self.desk(),root:{querySelectorAll:()=>[]},conditions:{},pair:{kind:'now',before:{gains:gainsOf(design)},after:null},
      stands(){},paintFolds(){},paintGraphs(){},paintTables(){},paintState(){},answer:async()=>({})});
    const field=value=>({dataset:{gain:'response'},value:String(value),valueAsNumber:value,validity:{valid:true}});
    const drag=(...values)=>{for(const value of values)page.typed(field(value),false);page.typed(field(values.at(-1)),true);};
    drag(1.1,1.2,1.3);
    assert.deepEqual([self.undo.map(d=>d.response),self.d.response],[[1],1.3]);
    drag(1.3,1.4,1.5);
    assert.deepEqual([self.undo.map(d=>d.response),self.d.response],[[1,1.3],1.5]);
    page.typed(field(2),true);
    assert.deepEqual(self.undo.map(d=>d.response),[1,1.3,1.5],'a typed value, too');
    page.typed(field(3),false);page.typed(field(''),false);page.typed(field(''),true);drag(1.6,1.7);
    assert.deepEqual([self.undo.map(d=>d.response),self.d.response],[[1,1.3,1.5,2,3],1.7],'and one that is emptied and left');
  }finally{close();}
});

test('a step whose program cannot be fetched leaves the one before on the screen',async()=>{
  const {self,close}=room(()=>[],{saved,d:{...design},base:{...design},stats:{ready:true},step:'control'}),selected=[],noted=[],shown=[];
  try{
    delete self.show;
    const hidden=Object.fromEntries(['shape','model','control','check','reference'].map(page=>[page,{dataset:{page},hidden:true}]));
    Object.assign(self,{host:{studioFrame:{select:step=>selected.push(step)}},notify:text=>noted.push(text),bottom(){},
      pages:{control:{show(){shown.push('control');},hide(){}}},query:css=>hidden[css.match(/"(\w+)"/)[1]],code:async()=>{self.notify('서버 연결 확인 필요');return null;}});
    Object.defineProperty(self,'root',{value:{querySelectorAll:()=>Object.values(hidden)},configurable:true});
    await self.show('check');
    assert.deepEqual([self.step,selected,noted,shown],['control',['check','control'],['서버 연결 확인 필요'],['control']]);
    assert.deepEqual(Object.values(hidden).filter(page=>!page.hidden).map(page=>page.dataset.page),['control']);
  }finally{close();}
});

test('a changed set-up of KP2A is not lost when a phone closes the page',()=>{
  for(const [closing,modified,kept] of [[false,true,1],[false,false,0],[true,true,0]]){
    let stowed=0;
    const reference=Object.assign(Object.create(ReferenceAircraft.prototype),{studio:{models:{data:{},edited:modified,stow(){stowed++;}}},destroy(){}});
    const self=Object.assign(Object.create(FlightDesigner.prototype),{alive:true,closing,reference,d:null,pages:{},events:new AbortController()});
    const base=Object.getPrototypeOf(FlightDesigner.prototype),destroy=base.destroy;base.destroy=()=>{};
    try{self.destroy();}finally{base.destroy=destroy;}
    assert.equal(stowed,kept,closing?'whoever closes the window has been asked':'');
  }
});

test('one press flies every manoeuvre that fits, a wingless aircraft without the conversions',async()=>{
  assert.deepEqual(fitting(CASES,{geometry:{tilt_count:4}}),CASES);
  assert.deepEqual(fitting(CASES,{geometry:{tilt_count:0}}),CASES.filter(id=>!['transition','reverse'].includes(id)));
  for(const tilts of [4,0]){
    const page=Object.create(CheckPage.prototype),flown=[],options={elevation:300,temp:25};let records=0;
    const desk={design,saved,options,signal:new AbortController().signal,book:{cases:CASES,can_save:true},stats:{geometry:{tilt_count:tilts}},
      keep:async()=>true,records:async()=>{records++;},say(){},
      ask:async(action,body)=>{assert.equal(action,'trial');assert.equal(body.id,saved.id,'kept with the design');flown.push(body.options.case);
        return {case:body.options.case,result:{passed:body.options.case!=='oei',duration_s:9},options:body.options};}};
    Object.assign(page,{desk,flights:new Map(),conditions:withAir({height:20,wind_speed_mps:3,wind_azimuth_deg:90,motor:2},desk),paint(){},load(){},run(){}});
    await page.start();
    assert.deepEqual(flown,fitting(CASES,desk.stats));
    assert.equal(records,1);
    assert.equal([...page.flights.values()].filter(f=>f.result.passed).length,flown.length-1);
    assert.deepEqual(page.flights.get('gust').options,{height:20,elevation:300,temp:25,wind_speed_mps:3,wind_azimuth_deg:90,wind_elevation_deg:0,motor:2});
  }
});

test('the air of the flights is one for all steps',()=>{
  const heard=[],desk={options:{elevation:0,temp:15},air(values){Object.assign(this.options,values);heard.push(values);}};
  const control=withAir({height:20,wind:0},desk),check=withAir({height:20,motor:1},desk);
  check.elevation=1200;
  assert.deepEqual([control.elevation,heard],[1200,[{elevation:1200}]]);
  assert.deepEqual(JSON.parse(JSON.stringify(control)),{height:20,wind:0,elevation:1200,temp:15},'and goes to the server with the rest');
});

test('on a phone the steps are one select that goes there',()=>{
  const heard={},went=[],node={dataset:{},setAttribute(){},addEventListener(name,call){heard[name]=call;}};
  const line=new StepLine({createElement:()=>node},'ko',step=>went.push(step));
  line.paint('model',{shape:'done',model:'open',control:'again',check:'open'});
  const options=[...node.innerHTML.matchAll(/<option value="(\w+)"( selected)?>([^<]+)/g)].map(([,id,now,name])=>[id,!!now,name]);
  assert.deepEqual(options,[['shape',false,'1 형상 설계'],['model',true,'2 6자유도 모델'],['control',false,'3 제어기 튜닝'],['check',false,'4 검증 비행']]);
  assert.match(node.innerHTML,/data-step="control" data-mark="again"/);
  // The step may not be left (a save refused): the select says the one in sight and hears the same step again.
  const select={value:'check'};
  heard.change({target:select});
  assert.equal(select.value,'model');
  heard.click({target:{closest:()=>({dataset:{step:'shape'}})}});
  assert.deepEqual(went,['check','shape']);
});

test('KP2A goes on to the flights with its own exterior',async()=>{
  for(const [id,exterior] of [['KP2A','wheels'],['KP2A-SKID','skid']]){
    const heard=[],own=Object.create(ReferenceAircraft.prototype);
    const window={sessionStorage:{setItem(){}},CustomEvent:class{constructor(type,init){Object.assign(this,{type},init);}},
      dispatchEvent(event){heard.push([event.type,event.detail]);return false;}};
    Object.assign(own,{id,step:'check',window,room:{show(){throw Error('the last step');}}});
    await own.next();
    assert.deepEqual(heard,[['aerodt-open-design',{target:'drone',id:'kp2a',exterior}]]);
  }
});

test('the pictures of the starting shapes are asked for one after the other, as long as the page is there',async()=>{
  const asked=[];let open=0,most=0,there=true;
  class Picture{decode(){most=Math.max(most,++open);return new Promise((done,no)=>setImmediate(()=>{open--;asked.push(this.src);asked.length===2?no(new Error('not drawn')):done();}));}}
  await drawShapes({Image:Picture},[{id:'kp2a'},{id:'orion'},{id:'terra'}]);
  assert.deepEqual(asked.map(src=>src.split('/').at(-1)),['kp2a.png','orion.png','terra.png']);
  assert.equal(most,1);
  await drawShapes({Image:class extends Picture{decode(){there=false;return super.decode();}}},[{id:'kp2a'},{id:'orion'}],()=>there);
  assert.equal(asked.length,4,'a page that has gone asks for nothing more');
  await drawShapes({},[{id:'kp2a'}]);
});
