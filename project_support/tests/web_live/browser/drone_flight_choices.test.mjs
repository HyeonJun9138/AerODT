import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFlightChoices} from '../../../../user_application/web/domains/drone/flight_choices.js';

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
  assert.deepEqual(groups.map(g=>g.label),['드론','AAM 비행체','고정익']);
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
    [['kp2a','wheels','KP2A'],['kp2a','skid','KP2A-SKID']]);
  assert.notEqual(rows[0].preview,rows[1].preview);
});
