import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {STEPS,drawShapes,gainsOf,marksOf,sameShape,terms,withAir} from '../../../solutions/aam/aircraft_design/ui/design_steps.js';
import {FlightDesigner} from '../../../solutions/aam/aircraft_design/ui/designer.js';
import {ControlPage} from '../../../solutions/aam/aircraft_design/ui/control_page.js';
import {CheckPage,fitting} from '../../../solutions/aam/aircraft_design/ui/check_page.js';
import {reach} from '../../../solutions/aam/aircraft_design/ui/shape_page.js';

const repo=new URL('../../../',import.meta.url);
const {ReferenceAircraft,MODEL}=await import(new URL('solutions/aam/aircraft_design/ui/reference_aircraft.js',repo).href);

const CASES=['mission','takeoff','transition','cruise','reverse','landing','oei','gust','step'];
const design={name:'한강',airframe:'vtol-tilt',span_m:10,area_m2:14,mtow_kg:2192,skin:'#fff',accent:'#036',blade_set:'broad',
  response:1,damping:.85,velocity_gain:1.6};
const saved={id:'lab_'+'a'.repeat(24),root:'lab_'+'a'.repeat(24),revision:2,design};
const done=(...values)=>values.join(' ');

test('the four steps have one name each, short enough for the bar',()=>{
  assert.deepEqual(STEPS.map(step=>step.ko),['형상','비행 모델','제어기','검증 비행']);
  assert.deepEqual(FlightDesigner.steps,STEPS.map(step=>step.id));
  assert.equal(terms(ko=>ko).velocity_gain[0],'속도 게인');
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

test('a change is saved by itself, once, and one drag is one step to undo',async()=>{
  const {self,asked,close}=room((action,body)=>action==='save'?{...saved,design:body.design}:action==='controllers'?{jobs:[]}:[],{saved,pages:{}});
  try{
    self.input('span_m',10.5,false);self.input('span_m',11,false);self.input('span_m',11,true);
    assert.deepEqual([self.undo.length,self.d.span_m,self.unsaved],[1,11,true]);
    await new Promise(done=>setTimeout(done,1900));
    assert.deepEqual([asked.filter(([action])=>action==='save').length,self.unsaved],[1,false]);
    assert.equal(asked.find(([action])=>action==='save')[1].id,saved.id,'as the next revision of the same design');
    await self.wind('undo');assert.deepEqual([self.d.span_m,self.redo.length],[10,1]);
    await self.wind('redo');assert.equal(self.d.span_m,11);
  }finally{clearTimeout(self.saver);close();}
});

test('the first change of a reference aircraft makes an own design of it',()=>{
  const {self,close}=room(()=>[],{reference:'KP2A',d:{...design,name:'KP-2A'},pages:{}});
  try{
    self.input('span_m',11,true);
    assert.deepEqual([self.reference,self.saved,self.d.name!=='KP-2A',self.undo.length],[null,null,true,1]);
  }finally{clearTimeout(self.saver);close();}
});

test('a design saved in another window meanwhile is neither overwritten nor lost',async()=>{
  const newest={...saved,id:'lab_'+'c'.repeat(24),revision:3};
  const {self,asked,close}=room((action,body)=>action==='save'?{...saved,id:'lab_'+'d'.repeat(24),root:'lab_'+'d'.repeat(24),revision:1,design:body.design}:
    action==='controllers'?{jobs:[]}:[],{saved,d:{...design,span_m:11},loadShelf:async()=>{self.book.designs=[newest];}});
  const fetched=globalThis.fetch;let first=true;
  globalThis.fetch=async(url,init)=>{
    const response=await fetched(url,init);
    return String(url).endsWith('/save')&&first?(first=false,{...response,ok:false,status:409,json:async()=>({detail:'newer'})}):response;
  };
  try{
    await self.save();
    assert.deepEqual([self.d.name!==design.name,self.d.span_m,self.saved.root,asked.filter(([action])=>action==='save').length],[true,11,'lab_'+'d'.repeat(24),2]);
    assert.equal(self.unsaved,false);
  }finally{close();}
});

test('the blue button is the calculation that is missing, and the flight when none is',()=>{
  const {self,close}=room(()=>[],{saved,stats:{ready:true}});
  try{
    for(const [marks,label] of [[{control:'open',check:'open'},'제어기 조정'],[{control:'again',check:'again'},'제어기 조정'],[{control:'done',check:'again'},'시험 시작'],[{control:'done',check:'done'},undefined]]){
      self.marks=marks;assert.equal(self.next()?.label,label);
    }
    assert.deepEqual(self.owed,{control:false,check:false});
    self.marks={control:'again',check:'again'};assert.deepEqual(self.owed,{control:true,check:true});
    assert.equal(self.whyNotFly(),null,'it can be flown before its tuning');
    self.stats={ready:false};assert.equal(self.whyNotFly(),'설계 조건 미충족');assert.equal(self.next(),null,'an aircraft outside its limits is neither tuned nor flown');
    self.stats={ready:true};self.reference='KP2A';self.twin=null;assert.equal(self.next(),null,'the program brings KP-2A tuned and flown');
    self.twin={owed:{control:false,check:true}};assert.equal(self.next().label,'시험 시작');
  }finally{close();}
});

test('a set-up of KP-2A owes its tuning and its flights after every change',()=>{
  const kept=new Map(),twin=Object.create(ReferenceAircraft.prototype);let chosen={matches:false};
  Object.assign(twin,{window:{localStorage:{getItem:key=>kept.get(key)??null,setItem:(key,value)=>kept.set(key,value)}},controllerFor:()=>'c1',
    models:{data:{},pristine:true,setup:{model:MODEL,values:{}}},controllerPanel:{loadedFor:MODEL,chosen:()=>chosen}});
  assert.deepEqual(twin.owed,{});
  twin.models.pristine=false;twin.models.setup={model:MODEL,values:{motor:600}};
  assert.deepEqual(twin.owed,{control:true,check:true});
  assert.deepEqual(Object.assign(Object.create(twin),{controllerFor:()=>null}).owed.control,true,'the standard controller belongs to the standard aircraft');
  chosen={matches:true};twin.verify(twin.stand);
  assert.deepEqual(twin.owed,{control:false,check:false});
  twin.models.setup={model:MODEL,values:{motor:610}};
  assert.deepEqual(twin.owed,{control:false,check:true});
});

test('the result of the tuning stays when it is applied and goes when the wing changes',async()=>{
  const page=Object.create(ControlPage.prototype),looked=[];
  const after={...gainsOf(design),response:1.35},desk={design:{...design},saved,signal:new AbortController().signal,t:ko=>ko,
    adopt:async gains=>{desk.design={...desk.design,...gains};desk.saved={...saved,id:'lab_'+'b'.repeat(24),revision:3,design:desk.design};return true;}};
  Object.assign(page,{desk,paint(){},look:async()=>looked.push(1),
    pair:{kind:'study',before:{gains:gainsOf(design)},after:{gains:after},kept:false}});
  await desk.adopt(after);page.stands();
  assert.equal(desk.design.response,1.35);
  page.show();
  assert.ok(page.pair.after&&!looked.length,'the curves of before and after are still there');
  page.hide();page.show();
  assert.ok(page.pair.after&&!looked.length,'and after another step');
  const tuned=page.pair,back=desk.design;
  desk.design={...back,response:1.1};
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

test('a slider gives round numbers and holds the value',()=>{
  for(const [key,value,limits,step] of [['length_m',7.63,[.1,20000],.01],['mtow_kg',2192.76,[.1,20000],1],['span_m',18.35,[.1,20000],.1]]){
    const {low,high,step:by}=reach(key,value,limits,step);
    assert.ok(low<value&&value<high,key);assert.ok(Math.abs(low/by-Math.round(low/by))<1e-6,key+' from '+low);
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
