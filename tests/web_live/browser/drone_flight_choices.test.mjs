import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFlightChoices,rememberPlace} from '../../../solutions/aam/flight_simulation/ui/flight_choices.js';

const task=opens=>({key:opens,open:true,item:{opens}});
const vertical=task('drone_flight'),runway=task('drone_conventional');
const model=id=>({id,name:id,name_en:id,preview_url:'/visual-assets/aircraft/civilian/'+id+'/preview.webp'});

test('the aircraft shelf is drawn only from available flight families, with both paths for the Mini',async()=>{
  const calls=[];
  const request=async url=>{
    calls.push(url);
    const models=url.includes('conventional')?[model('kp2_mini'),model('high_wing')]:
      [model('camera'),model('kp2_mini'),{...model('joby_s4'),name:'Joby S4',aam_practice:true}];
    return {ok:true,json:async()=>({models})};
  };
  const {groups}=await loadFlightChoices([vertical,runway,task('model_gallery')],'ko',undefined,request);
  assert.deepEqual(calls.sort(),['/api/v1/drone/config?family=conventional','/api/v1/drone/config?include_aam=true']);
  assert.deepEqual(groups.map(g=>g.label),['AAM','드론','고정익']);
  const all=groups.flatMap(g=>g.items);
  assert.equal(all.length,5);
  assert.deepEqual(all.filter(x=>x.modelId==='kp2_mini').map(x=>x.task),[vertical,runway]);
  assert.equal(all.find(x=>x.modelId==='joby_s4').task,vertical);
  calls.length=0;
  const one=await loadFlightChoices([vertical,{...runway,open:false}],'en',undefined,request);
  assert.equal(calls.length,1);assert.equal(one.groups.length,2);
  calls.length=0;
  assert.equal(await loadFlightChoices([task('model_gallery')],'en',undefined,request),null);
  assert.equal(calls.length,0);
});

test('an unavailable family, duplicate id, invalid image or late response does not create a broken choice',async()=>{
  const controller=new AbortController();
  const request=async url=>{
    if(url.includes('conventional'))throw Error('runway unavailable');
    return {ok:true,json:async()=>({models:[model('camera'),model('camera'),{},model(9),{...model('bad'),preview_url:4},model('valid'), {...model('other'),preview_url:'https://invalid.example/preview'}]})};
  };
  const {groups}=await loadFlightChoices([vertical,runway],'en',controller.signal,request);
  assert.equal(groups.length,1);
  assert.deepEqual(groups[0].items.map(x=>x.modelId),['camera','valid']);
  controller.abort();
  assert.equal(await loadFlightChoices([vertical,runway],'en',controller.signal,request),null);
  assert.equal(await loadFlightChoices([runway],'en',undefined,request),null);
});

test('two KP2A exteriors have different previews but keep one physical aircraft id',async()=>{
  const base={...model('kp2a'),aam_practice:true,exteriors:[
    {exterior:'wheels',name:'KP2A',preview_url:model('kp2a').preview_url},
    {exterior:'skid',name:'KP2A-SKID',preview_url:model('kp2a_skid').preview_url},
  ]};
  const request=async()=>({ok:true,json:async()=>({models:[base]})});
  const {groups}=await loadFlightChoices([vertical],'ko',undefined,request);
  const rows=groups[0].items;
  assert.deepEqual(rows.map(({modelId,exterior,name})=>[modelId,exterior,name]),
    [['kp2a','wheels','KP-2A'],['kp2a','skid','KP-2A 스키드']]);
  assert.notEqual(rows[0].preview,rows[1].preview);
});

// The catalog as the server gives it, as far as the ways of flying need it: KP2A with its flight at 잠실, and Joby.
const kp2a={...model('kp2a'),name:'KP2A',aam_practice:true,dynamics:{engine:'vdt_jsbsim',model:'kp2a_v04'},exteriors:[
  {exterior:'wheels',name:'KP2A',preview_url:model('kp2a').preview_url},{exterior:'skid',name:'KP2A-SKID',preview_url:model('kp2a_skid').preview_url}]};
const joby={...model('joby_s4'),name:'Joby S4',aam_practice:true},volo={...model('volocity'),name:'VoloCity',aam_practice:true};
const PLACES=[{id:'home_field',name:'광나루 한강드론장',home:true},{id:'seoul_plaza',name:'서울광장'}];
const PORTS=[{id:'vertiport_vp002',name:'잠실 버티포트',vertiport:'VP002',area:'수도권',latitude:37.51,longitude:127.07}];
const open=[vertical,runway,task('flight_plan'),{...task('vehicle_vdt'),key:'free'},{...task('vehicle_vdt'),key:'together',panel:'together'}];
const store=()=>{const kept=new Map();return {getItem:key=>kept.get(key)??null,setItem:(key,value)=>kept.set(key,value)};};
const server=(asked=[])=>async url=>{
  asked.push(url);
  if(url.includes('/plans/options'))return {ok:true,json:async()=>({visual_models:[{id:'kp2a',name:'KP-2A'},{id:'kp2a_skid',name:'KP2A-SKID'},{id:'joby_s4',name:'Joby S4'},{id:'x_57',name:'X-57'},{id:'nasa_qsmr',name:'NASA QSMR (연동)'}]})};
  if(url.includes('/together'))return {ok:true,json:async()=>({count:2,capacity:12,pilots:[{gate:'G5'}]})};
  return {ok:true,json:async()=>url.includes('conventional')?{models:[model('high_wing')]}:{models:[kp2a,joby,volo,model('camera')],sites:PLACES,vertiport_sites:PORTS}};
};

test('three ways of flying stand on the shelf; what an aircraft cannot do is grey there with its reason',async()=>{
  const kept=store(),asked=[],choices=await loadFlightChoices(open,'ko',undefined,server(asked),kept);
  assert.deepEqual(choices.ways,[{id:'free',label:'자유 비행'},{id:'plan',label:'계획 비행'},{id:'together',label:'동시 접속 비행'}]);
  const item=name=>choices.groups.flatMap(g=>g.items).find(x=>x.name===name);
  const limits=way=>['KP-2A','KP-2A 스키드','Joby S4','VoloCity','camera','high_wing'].map(name=>choices.limitOf(way,item(name)));
  assert.deepEqual(limits('free'),['','','','','','']);
  assert.deepEqual(limits('plan'),['','','','계획 비행 미지원','계획 비행 미지원','계획 비행 미지원']);
  assert.deepEqual(limits('together'),['','','KP-2A, KP-2A 스키드 전용','KP-2A, KP-2A 스키드 전용','KP-2A, KP-2A 스키드 전용','KP-2A, KP-2A 스키드 전용']);
  // The first visit: free flight, KP2A, 잠실.
  assert.equal(choices.way,'free');assert.equal(choices.first,item('KP-2A'));assert.equal(choices.places.selected,'vertiport_vp002');
  assert.ok(!asked.some(url=>/plans|together/.test(url)),'neither the plans nor the gates are asked for before their way is chosen');
  // KP2A flies from its gate at 잠실, and like the rest of the shelf at every other place.
  assert.equal(choices.taskFor('free',item('KP-2A'),'vertiport_vp002').key,'free');
  assert.equal(choices.taskFor('free',item('KP-2A'),'seoul_plaza'),vertical);
  assert.equal(choices.taskFor('free',item('Joby S4'),'vertiport_vp002'),vertical);
  assert.equal(choices.taskFor('free',item('high_wing'),'home_field'),runway);
  assert.equal(choices.taskFor('plan',item('Joby S4')).item.opens,'flight_plan');
  assert.equal(choices.taskFor('together',item('KP-2A 스키드')).key,'together');
  // Afterwards the last choice.
  choices.remember('plan',item('Joby S4'));
  const again=await loadFlightChoices(open,'en',undefined,server(),kept);
  assert.equal(again.way,'plan');assert.equal(again.first.modelId,'joby_s4');
  assert.deepEqual(again.ways.map(way=>way.label),['Free flight','Planned flight','Shared flight']);
});

test('a room opened by its address or a reload takes the last choice, or the first aircraft that belongs to it',async()=>{
  const kept=store(),shelf=()=>loadFlightChoices(open,'ko',undefined,server(),kept);
  let choices=await shelf();
  const item=name=>choices.groups.flatMap(g=>g.items).find(x=>x.name===name);
  const first=choices.opening('free','vehicle_vdt');
  assert.deepEqual([first.name,first.site,first.vdt.id],['KP-2A','vertiport_vp002','kp2a_v04']);
  choices.remember('free',item('Joby S4'));rememberPlace('seoul_plaza',kept);choices=await shelf();
  const last=choices.opening('free','drone_flight');
  assert.deepEqual([last.modelId,last.site,last.way],['joby_s4','seoul_plaza','free']);
  assert.equal(choices.opening('free','drone_conventional').site,'home_field','the runway aircraft from their field');
  choices.remember('together',item('KP-2A 스키드'));choices.together.remember('철수');choices=await shelf();
  const shared=choices.opening('together','vehicle_vdt');
  assert.deepEqual([shared.exterior,shared.site,shared.nickname],['skid','vertiport_vp002','철수'],'at its gates whatever place was chosen last');
  assert.equal(choices.opening('free','nothing'),null);
});

test('concept aircraft come with the planned flight only, and the gates of a shared flight say who is there',async()=>{
  const choices=await loadFlightChoices(open,'ko',undefined,server(),store());
  const concepts=await choices.concepts();
  assert.deepEqual(concepts.map(row=>[row.name,row.concept,choices.limitOf('plan',row)]),[['X-57',true,''],['저소음 헬기',true,'']]);
  for(const way of ['free','together'])assert.ok(concepts.every(row=>choices.limitOf(way,row)),way+' names the reason');
  const now=await choices.together.summary();
  assert.equal(choices.together.say(now),'접속 2명');assert.equal(choices.together.say(null),'접속 확인 불가');
  assert.equal(choices.together.say({count:12,capacity:12,pilots:[]}),'빈 주기장 없음');
  assert.equal(choices.together.remember('  철수   김  '),'철수 김');
  // What this installation does not have is not offered.
  const alone=await loadFlightChoices([vertical],'ko',undefined,server(),store());
  assert.deepEqual(alone.ways.map(way=>way.id),['free']);
});
