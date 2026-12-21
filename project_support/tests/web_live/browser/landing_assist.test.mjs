// Landing assist's page logic (ADR 20261123_uam_landing_assist): the frame decoding, the pose blend, the grid
// painting and the training curve, and that the mode is wired in the app and the solution.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deflateSync} from 'node:zlib';
import {CURVE_SERIES,FRESH,OFF_DECK,REMEMBERED,UNKNOWN,ageText,blendPose,classBars,clockText,confusionCells,coverageOf,decodeFrame,deckToEnu,
  frameAt,generatedAt,historyByStage,lossCurve,paintGrid,pathData,pipelineRows,sensorTone,stackParts,stackText} from '../../../../user_application/web/domains/uam/landing_assist/landing_frames.js';
import {sensorFootprint} from '../../../../digital_twin/visualization/web/landing_reality_view.js';
import {LandingAssistStudio,trainingShare} from '../../../../user_application/web/domains/uam/landing_assist/landing_assist_studio.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
const pack=bytes=>deflateSync(Buffer.from(bytes)).toString('base64');
const plane=(fill,length=64*64)=>pack(new Uint8Array(length).fill(fill));

test('a wire frame is decoded into its planes and its points come back in metres',async()=>{
  const points=new Int16Array([123,-200,50, 400,0,-10]);
  const wire={i:4,t:.8,pose:{x:1},grid:{state:plane(2),probability:plane(200),height:plane(7),sources:plane(1)},
    points:pack(new Uint8Array(points.buffer)),point_count:2,point_sources:pack(new Uint8Array([1,3])),
    objects:[{track:1}],guidance:{status:'clear'},sensors:[],alerts:[],truth:{pad_occupied:false,objects:[],occupied:plane(0)}};
  const frame=await decodeFrame(wire);
  assert.equal(frame.index,4);assert.equal(frame.state.length,4096);assert.equal(frame.state[100],2);assert.equal(frame.probability[5],200);
  assert.deepEqual([...frame.points],[1.23,-2,.5,4,0,-.1].map(v=>Math.fround(v)));
  assert.deepEqual([...frame.pointSources],[1,3]);assert.equal(frame.objects[0].track,1);
});

test('the vehicle is blended between two frames and turns the short way round',()=>{
  const a={t:0,x:0,y:0,z:10,vx:0,vy:0,vz:-1,yaw_deg:350,pitch_deg:0,roll_deg:0},b={t:.2,x:2,y:0,z:8,vx:0,vy:0,vz:-1,yaw_deg:10,pitch_deg:4,roll_deg:0};
  assert.equal(blendPose(a,b,0),a);assert.equal(blendPose(a,b,1),b);assert.equal(blendPose(a,null,.5),a);
  const mid=blendPose(a,b,.5);
  assert.equal(mid.x,1);assert.equal(mid.z,9);assert.equal(mid.pitch_deg,2);
  assert.ok(Math.abs(((mid.yaw_deg+540)%360)-180)<1e-9,'350 to 10 passes through 0, not 180');
});

test('the frame to show at a time is clamped to what exists, with how far to the next',()=>{
  assert.deepEqual(frameAt(0,5,100),{index:0,blend:0});
  const f=frameAt(1.3,5,100);assert.equal(f.index,6);assert.ok(Math.abs(f.blend-.5)<1e-9);
  assert.deepEqual(frameAt(99,5,10),{index:9,blend:1});assert.equal(frameAt(-1,5,10).index,0);
});

test('the deck frame is turned onto east and north by the vertiport heading',()=>{
  const [e0,n0]=deckToEnu(10,0,0);assert.ok(Math.abs(e0)<1e-9&&Math.abs(n0-10)<1e-9,'heading 0: x is north');
  const [e1,n1]=deckToEnu(10,0,90);assert.ok(Math.abs(e1-10)<1e-9&&Math.abs(n1)<1e-9,'heading 90: x is east');
  const [e2,n2]=deckToEnu(0,5,0);assert.ok(Math.abs(e2+5)<1e-9&&Math.abs(n2)<1e-9,'y is to the left: west');
});

function recorder(){
  const calls=[];
  const ctx=new Proxy({},{get:(_,name)=>name==='calls'?calls:(...args)=>{calls.push([name,...args]);},set:(_,name,value)=>{calls.push(['set:'+name,value]);return true;}});
  return ctx;
}

test('the grid paints remembered cells veiled, unknown ones hatched, obstacles tinted, and leaves fresh free cells and the void alone',()=>{
  const state=new Uint8Array(64*64).fill(OFF_DECK),probability=new Uint8Array(64*64);
  state[0]=FRESH;state[1]=REMEMBERED;state[2]=UNKNOWN;state[3]=FRESH;probability[3]=250;
  const ctx=recorder();paintGrid(ctx,{state,probability});
  const fills=ctx.calls.filter(c=>c[0]==='fillRect');
  assert.equal(fills.length,3,'remembered veil, unknown fill and the obstacle cell; a fresh free cell and the void add nothing');
  assert.ok(ctx.calls.some(c=>c[0]==='stroke'),'unknown cells carry hatching');
  assert.ok(ctx.calls.some(c=>c[0]==='set:fillStyle'&&/255,94,72/.test(String(c[1]))),'an obstacle seen now is red');
  const hidden=recorder();paintGrid(hidden,{state,probability},{showUnknown:false});
  assert.equal(hidden.calls.filter(c=>c[0]==='stroke').length,0);
  assert.equal(recorder().calls.length,0);paintGrid(recorder(),null);
});

test('coverage counts the fresh share of the touchdown area only',()=>{
  const state=new Uint8Array(64*64).fill(UNKNOWN);
  for(let iy=0;iy<64;iy++)for(let ix=0;ix<64;ix++){const x=-32+ix+.5,y=-32+iy+.5;if(x*x+y*y<=36)state[iy*64+ix]=FRESH;}
  assert.equal(coverageOf({state},6),1);
  state[32*64+32]=UNKNOWN;assert.ok(coverageOf({state},6)<1);assert.equal(coverageOf(null,6),0);
});

test('words and tones for the display',()=>{
  assert.equal(ageText(null),'자료 없음');assert.equal(ageText(.01),'방금');assert.equal(ageText(1.26),'1.3초 전');
  assert.equal(clockText(65),'1:05');assert.equal(clockText(NaN),'0:00');
  assert.equal(sensorTone({status:'fault'}),'danger');assert.equal(sensorTone({status:'link_lost'}),'danger');
  assert.equal(sensorTone({status:'ok',onboard:true,age_s:.9}),'caution');assert.equal(sensorTone({status:'ok',onboard:true,age_s:.2}),'ok');
});

test('the training curve scales both series into one box and has a tick at the top and bottom',()=>{
  const history=[1,2,3].map(k=>({stage:'cells',epoch:k,train_loss:.3/k,held_loss:.4/k})).concat([{stage:'objects',epoch:1,train_loss:9}]);
  const curve=lossCurve(historyByStage(history).cells,{width:400,height:200});
  assert.equal(curve.lines.length,2);assert.equal(curve.lines[0].points.length,3);assert.equal(curve.rows.length,3,'object rows are another curve');
  const ys=curve.lines.flatMap(l=>l.points.map(p=>p[1]));
  assert.ok(Math.min(...ys)>=curve.pad.top&&Math.max(...ys)<=200-curve.pad.bottom);
  assert.ok(curve.lines[0].points[0][1]<curve.lines[0].points[2][1],'higher loss is drawn higher');
  assert.equal(curve.ticks.length,5);assert.equal(lossCurve([]),null);
  assert.equal(pathData([[1,2],[3,4.5]]),'M1.0 2.0L3.0 4.5');
});

test('the training share moves through data, the small models, the deck-wide ones and the comparison',()=>{
  const share=(stage,step,steps=10,state='running')=>trainingShare({stage,step,steps,state});
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} is not ${b}`);
  near(share('data',0),0);near(share('data',10),.35);near(share('cells',10),.5);near(share('objects',10),.55);
  near(share('bev',5),.65);near(share('flow',10),.95);near(share('evaluate',10),1);near(share('flow',99),.95);
  assert.equal(share('x',1,1,'done'),1);
  let last=-1;
  for(const stage of ['data','cells','objects','bev','flow','evaluate'])for(const step of [0,5,10]){const s=share(stage,step);assert.ok(s>=last,'progress never goes back');last=s;}
});

test('a sensor looks at the deck: its corner rays meet the deck or stop at the reach',()=>{
  const pose={x:0,y:0,z:30,yaw_deg:0,pitch_deg:0,roll_deg:0};
  const belly={mount_m:[.2,0,-.9],yaw_deg:0,pitch_deg:-90,fov_deg:[84,84]};
  const corners=sensorFootprint(pose,belly);
  assert.equal(corners.length,4);
  for(const c of corners)assert.ok(c[2]<.2,'straight down: every corner reaches the deck');
  const spread=Math.hypot(corners[0][0]-corners[2][0],corners[0][1]-corners[2][1]);
  assert.ok(spread>70&&spread<85,`an 84° view from 30.5 m covers 55 m a side, 78 m across; got ${spread}`);
  const up=sensorFootprint(pose,{...belly,pitch_deg:20,fov_deg:[30,20]});
  for(const c of up)assert.ok(c[2]>29,'a sensor looking level or up never reaches the deck');
});

test('the mode is on the OperationalTwin solution, opens the studio, and the studio is wired',()=>{
  const solution=JSON.parse(read('user_application/solutions/uam/operations_twin/solution.json'));
  const item=solution.stages.flatMap(stage=>stage.items).find(entry=>entry.id==='landing_assist');
  assert.equal(item.opens,'landing_assist');assert.equal(item.module,'landing_assist');assert.ok(solution.requires.includes('landing_assist'));
  const app=read('user_application/web/app.js');
  assert.match(app,/landing_assist:\(\)=>import\('\.\/domains\/uam\/landing_assist\/landing_assist_studio\.js'\)/);
  assert.match(app,/landing_assist:host=>pageModules\.landing_assist\(\)\s+\.then\(\(\{LandingAssistStudio\}\)=>new LandingAssistStudio\(\{document,window,host\}\)\.start\(\)\)/);
  const studio=read('user_application/web/domains/uam/landing_assist/landing_assist_studio.js');
  assert.match(studio,/\/api\/landing-assist\/catalog/);assert.match(studio,/\/api\/landing-assist\/training/);assert.match(studio,/\/api\/landing-assist\/verification/);
  const module=JSON.parse(read('user_application/solutions/modules/landing_assist.module.json'));
  assert.ok(module.owns.includes('digital_twin/visualization/web/landing_reality_view.js'));
});

test('a frame from a stack with the deck-wide networks carries the evidence, the estimate and the stage figures',async()=>{
  const wire={i:1,t:.2,pose:{x:0},grid:{state:plane(1),probability:plane(0),height:plane(0),sources:plane(0),evidence:plane(60),
    generated_height:plane(12),generated_share:plane(255)},points:pack(new Uint8Array(0)),point_count:0,point_sources:pack(new Uint8Array(0)),
    objects:[],guidance:{},sensors:[],alerts:[],ai:{returns:5},truth:{objects:[],occupied:plane(0)}};
  const frame=await decodeFrame(wire);
  assert.equal(frame.evidence[7],60);assert.equal(frame.generatedHeight[7],12);assert.equal(frame.generatedShare[7],255);assert.equal(frame.ai.returns,5);
  const old=await decodeFrame({...wire,grid:{state:plane(1),probability:plane(0),height:plane(0),sources:plane(0)},ai:undefined});
  assert.equal(old.evidence,null);assert.equal(old.generatedShare,null);assert.equal(old.ai,null,'a frame from the rule alone has none of them');
});

test('the estimate is drawn only where nothing is being seen and nothing was found, as an outline and not a solid cell',()=>{
  const state=new Uint8Array(64*64).fill(OFF_DECK),probability=new Uint8Array(64*64),generatedShare=new Uint8Array(64*64),evidence=new Uint8Array(64*64);
  state[0]=FRESH;state[1]=REMEMBERED;state[2]=UNKNOWN;state[3]=REMEMBERED;state[4]=FRESH;
  generatedShare.fill(200);probability[3]=250;evidence[4]=120;
  const frame={state,probability,generatedShare,evidence};
  assert.deepEqual([0,1,2,3,5].map(k=>generatedAt(frame,k)),[false,true,true,false,false],'not over a fresh cell, a found obstacle or the void');
  assert.equal(generatedAt({state,probability,generatedShare:null},1),false);
  const ctx=recorder();paintGrid(ctx,frame,{showGenerated:true,showEvidence:true});
  assert.equal(ctx.calls.filter(c=>c[0]==='strokeRect').length,2,'two cells carry the estimate\'s outline');
  assert.ok(ctx.calls.some(c=>c[0]==='set:fillStyle'&&/240,180,41/.test(String(c[1]))),'the model\'s unsettled evidence is amber');
  const plain=recorder();paintGrid(plain,frame);
  assert.equal(plain.calls.filter(c=>c[0]==='strokeRect').length,0,'neither layer is on unless asked for');
  assert.ok(!plain.calls.some(c=>/240,180,41|176,140,255/.test(String(c[1]))));
});

test('the perception is listed as stages with what each made of the frame',()=>{
  const frame={ai:{returns:9031,cells_fresh:2140,cells_blind:310,cells_evidence:14,cells_obstacle:12,objects:3,cells_generated:86,
    ms:{sensors:14.42,grid:2.7,cells:16,objects:.4,generate:121.3}}};
  const rows=pipelineRows(frame,{flow:true});
  assert.deepEqual(rows.map(row=>row.id),['sensors','grid','cells','objects','generate']);
  assert.equal(rows[0].value,'9,031');assert.equal(rows[2].value,'근거 14 → 확정 12');assert.equal(rows[4].value,'86칸');
  assert.equal(rows[0].time,'14 ms');assert.equal(rows[1].time,'2.7 ms');assert.equal(rows[4].time,'121 ms');
  assert.equal(pipelineRows(frame,{flow:false}).length,4,'no generative stage without the generative model');
  assert.deepEqual(pipelineRows({},{}),[]);assert.deepEqual(pipelineRows(null,null),[]);
  assert.equal(stackText({cells:'학습 모델 + BEV 합성곱',class_mode:'combined',flow:true,flow_steps:4,flow_samples:8}),
    '학습 모델 + BEV 합성곱, 종류: 형상 × 칸 투표, 생성 4단계 × 8표본');
  assert.equal(stackText({cells:'규칙',class_mode:'cluster',flow:false}),'규칙, 종류: 형상');assert.equal(stackText(null),'');
});

test('the model on the display is said in short parts: who judges a cell, who names a kind, how the estimate is drawn',()=>{
  const parts=model=>stackParts(model).map(part=>[part.label,part.value]);
  assert.deepEqual(parts({id:'m1',label:'학습 모델 11-23 04:07',cells:'학습 모델 11-23 04:07 + BEV 합성곱',cell_mode:'ensemble',class_mode:'vote',flow:true,flow_steps:4,flow_samples:8}),
    [['칸 판정','MLP + BEV 평균'],['종류','칸 투표'],['생성','4단계 × 8표본']],'the model\'s name is its picker\'s, not said again');
  assert.deepEqual(parts({id:'m2',cells:'BEV 합성곱',cell_mode:'bev',class_mode:'combined',flow:false}),[['칸 판정','BEV 합성곱'],['종류','형상 × 칸 투표']]);
  assert.deepEqual(parts({id:'rule',label:'규칙',cells:'규칙',cell_mode:'cell',class_mode:'cluster',flow:false}),[['칸 판정','규칙'],['종류','형상']]);
  assert.deepEqual(parts({id:'m3',cells:'학습 모델',cell_mode:'cell',class_mode:'cluster'}),[['칸 판정','MLP'],['종류','형상']]);
  assert.deepEqual(stackParts(null),[]);
});

test('in the studio frame the cabin display fills the page: the views and what it shows in the bar, the panels float, the playback stays under it',async()=>{
  const host=new FakeElement('div'),views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  // The studio shell's frame (shell/studio_shell.js): two slots in its one bar, and scene().
  host.studioFrame={views,tools,key:'landing_assist',scene:()=>{scene++;}};
  const frames=[];
  const window={requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame:()=>{},setTimeout:()=>0,clearTimeout:()=>{}};
  const s=new LandingAssistStudio({document:fakeDocument,window,host,style:async()=>{},fetch:async()=>({ok:true,status:200,json:async()=>({})})});
  // The catalog, the episode and the trainer are other tests' business: only the frame is looked at here.
  s.loadCatalog=async()=>{};s.readTrainer=async()=>{};
  assert.equal(await s.start(),s);
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.equal(s.root.querySelector('.la-bar'),null,'no second bar inside the page');
  assert.deepEqual(views.children.map(node=>node.className),['adt-seg la-tabs']);
  assert.deepEqual(views.children[0].children.map(tab=>[tab.textContent,tab.getAttribute('aria-selected')]),[['객실 화면','true'],['학습','false'],['검증','false']]);
  assert.deepEqual(tools.querySelectorAll('.adt-float-toggle').map(node=>node.title),['인식','시나리오']);
  assert.deepEqual(['ai','scenarios'].map(id=>s.panels.isOpen(id)),[true,true],'the perception and the approaches are open at first');
  assert.ok(s.panels.docks.bottom.children.includes(s.transport),'the playback floats under the display');
  assert.equal(s.transport.querySelector('.adt-float__close'),null,'and is never put away');
  const showing=tools.querySelector('.la-showing');
  assert.ok(showing);assert.equal(showing.hidden,true,'nothing is said of an approach before one is shown');
  // The display's credits are not on it: their box is handed to the frame's 출처, never placed in the page.
  assert.ok(s.creditBox);assert.equal([...s.root.walk()].includes(s.creditBox),false);
  // Training and verification are laid out on the ground: the display's buttons leave the bar.
  views.children[0].children[1].click();
  assert.equal(s.view,'train');assert.equal(s.root.dataset.view,'train');assert.equal(s.panels.group.hidden,true);assert.equal(s.divider.hidden,true);
  assert.deepEqual(views.children[0].children.map(tab=>tab.getAttribute('aria-selected')),['false','true','false']);
  views.children[0].children[0].click();assert.equal(s.panels.group.hidden,false);
  // The views are one tab stop, and the arrows move between them.
  views.children[0].children[0].onkeydown({key:'ArrowLeft',preventDefault(){}});
  assert.equal(s.view,'verify');assert.deepEqual(views.children[0].children.map(tab=>tab.tabIndex),[-1,-1,0]);
  views.children[0].children[2].onkeydown({key:'ArrowRight',preventDefault(){}});assert.equal(s.view,'cabin');
  s.destroy();
  assert.deepEqual([views.children.length,tools.children.length,host.children.length],[0,0,0]);
});

test('in the browser\'s full screen the credits keep to the display\'s corner, and go back to the 출처 after; 멈춤 works only on a running job',async()=>{
  const sent=[],listeners={};
  // The document's full screen and the credits handed to the sidebar (shell/scene_credits.js) are what is looked at here.
  const document={...fakeDocument,fullscreenElement:null,addEventListener:(type,fn)=>{listeners[type]=fn;},removeEventListener:type=>{delete listeners[type];},
    dispatchEvent:event=>{sent.push(event.detail);return true;}};
  const window={requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{},setTimeout:()=>0,clearTimeout:()=>{}};
  const host=new FakeElement('div');
  const s=new LandingAssistStudio({document,window,host,style:async()=>{},fetch:async()=>({ok:true,status:200,json:async()=>({})})});
  s.loadCatalog=async()=>{};
  await s.start();
  assert.equal(s.root.querySelector('.cd-status__text').children[0].textContent,'대기','before the first frame the display waits; 준비 중 is for what is not built');
  // Cesium's list of the providers it credits off screen (the imagery's "Source: Esri, …") lives in the display's map.
  const home=new FakeElement('div'),list=new FakeElement('ul');home.append(list);list.parentNode=home;
  s.screen.querySelector=selector=>selector==='.cesium-credit-lightbox-overlay ul'?list:null;
  s.reality={resize(){},destroy(){}};s.paintCredits();
  assert.deepEqual(sent.at(-1),{owner:'landing_assist',shown:true,nodes:[s.creditBox,list],ion:false,lines:[]},
    'the display\'s map is in sight: its credits, the providers\' own words among them, are in the 출처');
  document.fullscreenElement=s.screen;listeners.fullscreenchange();
  assert.ok(s.screen.children.includes(s.creditBox),'the sidebar is out of sight: the credits keep to the display\'s corner');
  assert.ok(s.creditBox.children.includes(list),'with the providers\' words beside the logo');
  assert.equal(sent.at(-1).shown,false);assert.equal(s.fullButton.title,'화면 가득 보기 끝내기');
  document.fullscreenElement=null;listeners.fullscreenchange();
  assert.equal(s.screen.children.includes(s.creditBox),false);assert.equal(home.children.at(-1),list,'the list goes back to its place in the map');
  assert.equal(sent.at(-1).shown,true);assert.equal(s.fullButton.title,'화면 가득 보기');
  // 멈춤 is switched off with nothing running, and says why.
  assert.deepEqual([s.trainStop.disabled,s.trainStop.title,s.verifyStop.disabled],[true,'진행 중인 학습 없음',true]);
  s.job={id:'j',kind:'training',state:'running'};s.paintStops();
  assert.deepEqual([s.trainStop.disabled,s.verifyStop.disabled],[false,true]);
  s.job={...s.job,state:'stopped'};s.paintStops();assert.equal(s.trainStop.disabled,true);
  s.destroy();
  assert.equal(listeners.fullscreenchange,undefined,'nothing is left listening');assert.equal(sent.at(-1).shown,false);
});

test('kinds are ranked, a confusion row is shares of its own total, and history is taken apart by stage',()=>{
  assert.deepEqual(classBars([.1,.7,.2],['a','b','c']).map(row=>row.label),['b','c','a']);assert.deepEqual(classBars(undefined,[]),[]);
  const cells=confusionCells([[8,2],[0,0]]);
  assert.deepEqual(cells[0].map(c=>c.share),[.8,.2]);assert.deepEqual(cells[1].map(c=>c.share),[0,0]);
  const job=historyByStage([{stage:'bev',epoch:1,train_loss:1},{stage:'flow',epoch:1,train_loss:2},{stage:'bev',epoch:2,train_loss:.5},{stage:'data'}]);
  assert.equal(job.bev.length,2);assert.equal(job.flow.length,1);assert.equal(job.cells.length,0);
  const card=historyByStage({cells:[{epoch:1,train_loss:1}],bev:[{epoch:1,train_loss:1}]});
  assert.equal(card.cells.length,1);assert.equal(card.flow.length,0);assert.deepEqual(historyByStage(null).objects,[]);
  const curve=lossCurve(job.bev,{series:CURVE_SERIES.bev});
  assert.equal(curve.lines.length,2);assert.equal(curve.lines[0].points.length,2);assert.equal(curve.lines[1].points.length,0,'no held loss yet');
  assert.equal(lossCurve(job.flow,{series:CURVE_SERIES.objects}).lines.length,1);
});

// ---- 2026-12-09 sound plan, table 10.9 ---------------------------------------------------------------------------
// What the studio asks to be heard arrives at its document as events (shell/sound/cue.js); what a press makes by
// itself is written on the button (shell/sound/press_cues.js). `heard` empties as it is read.
async function soundStudio(){
  // The page tells its document other things too (whose credits are in sight): only the sounds are kept.
  const events=[];class Heard{constructor(type,init){this.type=type;this.detail=init?.detail;}}
  const document={...fakeDocument,defaultView:{CustomEvent:Heard},dispatchEvent:event=>{if(event.type==='aerodt:sound-cue')events.push(event.detail);return true;}};
  const window={requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{},setTimeout:()=>0,clearTimeout:()=>{}};
  const s=new LandingAssistStudio({document,window,host:new FakeElement('div'),style:async()=>{},fetch:async()=>({ok:true,status:200,json:async()=>({})})});
  s.loadCatalog=async()=>{};s.readTrainer=async()=>{};
  await s.start();
  return {s,heard:()=>events.splice(0)};
}

test('on the cabin display the things to show are switches, the speeds a ladder, and play is heard as what it became',async()=>{
  const {s,heard}=await soundStudio();
  const buttons=[...s.root.walk()].filter(node=>node.tagName==='BUTTON');
  // The things to show are so many switches and the views a choice of one. Both are rows of pressed-or-not
  // buttons, and the press tells which by what it did (pressing a view lets another go): nothing is written on them.
  const layers=buttons.filter(node=>node.dataset.layer);
  assert.equal(layers.length,6);
  assert.ok(layers.every(node=>node.getAttribute('aria-pressed')!==null&&node.getAttribute('data-sound')===null));
  const cameras=buttons.filter(node=>node.dataset.camera);
  assert.equal(cameras.length,4);
  assert.ok(cameras.every(node=>node.getAttribute('aria-pressed')!==null&&node.getAttribute('data-sound')===null));
  assert.ok(s.tabs.children.every(tab=>tab.getAttribute('role')==='tab'&&tab.getAttribute('data-sound')===null));
  const transport=[...s.transport.walk()];
  assert.deepEqual(transport.filter(node=>node.getAttribute('data-sound')==='ui.step').map(node=>node.textContent),['0.5×','1×','2×','4×']);
  assert.equal(transport.find(node=>node.dataset.part==='play').getAttribute('data-sound'),'none','its press is silent: play is heard from togglePlay');
  s.togglePlay();
  assert.deepEqual(heard(),[],'no approach, nothing to play');
  s.episode={duration_s:20};s.togglePlay();s.togglePlay();
  assert.deepEqual(heard(),[{kind:'ui.on'},{kind:'ui.off'}]);
  s.destroy();
});

test('an alert that joins the cabin display while the approach plays is heard; what it opens with, a count going on, a data-age note and scrubbing are not',async()=>{
  const {s,heard}=await soundStudio();
  const box=new FakeElement('div');s.part=name=>name==='alerts'?box:null;
  const show=(...alerts)=>{s.paintAlerts({alerts:alerts.map(([level,text])=>({level,text}))});return heard().map(detail=>detail.kind);};
  s.episode={id:'a'};s.playing=true;
  assert.deepEqual(show(['caution','패드 관측 40%, 미확인 구역 있음']),[],'what the approach opens with');
  assert.deepEqual(show(['caution','패드 관측 41%, 미확인 구역 있음']),[],'the same alert, counting on');
  assert.deepEqual(show(['caution','패드 관측 41%, 미확인 구역 있음'],['advisory','전방 자료 1.2초 전']),[],'a note of how old the data is');
  assert.deepEqual(show(['warning','패드에 작업자, 복행'],['caution','패드 관측 42%, 미확인 구역 있음']),['ntf.caution']);
  assert.deepEqual(show(['caution','패드 관측 43%, 미확인 구역 있음']),[],'one fewer is not news');
  s.playing=false;
  assert.deepEqual(show(['caution','패드 관측 43%, 미확인 구역 있음'],['caution','전방 센서 고장']),[],'scrubbed to while paused');
  s.playing=true;
  assert.deepEqual(show(['caution','패드 관측 44%, 미확인 구역 있음'],['caution','전방 센서 고장']),[],'and it is not new once playing again');
  s.episode={id:'b'};
  assert.deepEqual(show(['caution','좌측 링크 끊김']),[],'another approach opens with its own');
  assert.deepEqual(show(['caution','좌측 링크 끊김'],['caution','패드에 물체 있음']),['ntf.caution']);
  assert.equal(box.children.length,2);
  // Played again from its end: the first frame is where it starts again, and what follows is news as before.
  const at=(index,...alerts)=>{s.paintAlerts({index,alerts:alerts.map(([level,text])=>({level,text}))});return heard().map(detail=>detail.kind);};
  at(50);
  assert.deepEqual(at(0,['caution','패드에 물체 있음']),[],'taken back, it starts from there');
  assert.deepEqual(at(1,['caution','패드에 물체 있음'],['warning','패드에 작업자, 복행']),['ntf.caution']);
  s.destroy();
});

test('a training or verification run is heard finishing or failing, with the time it took, and not when the viewer stopped it',async()=>{
  const {s,heard}=await soundStudio();
  s.paintVerifyResult=()=>{};s.refreshModels=async()=>{};s.showCard=()=>{};
  s.job={kind:'verification',state:'done',elapsed_s:42,result:{}};await s.jobFinished();
  assert.deepEqual(heard(),[{elapsedMs:42000,kind:'ntf.done'}]);
  s.job={kind:'training',state:'done',elapsed_s:1.5,result:{}};await s.jobFinished();
  assert.deepEqual(heard(),[{elapsedMs:1500,kind:'ntf.done'}],'over at once: the player makes it a short acknowledgement by this');
  s.job={kind:'training',state:'failed',elapsed_s:3};await s.jobFinished();
  assert.deepEqual(heard(),[{kind:'ntf.error'}]);
  s.job={kind:'training',state:'stopped',elapsed_s:3};await s.jobFinished();
  assert.deepEqual(heard(),[],'stopped by the viewer');
  s.call=async()=>{throw new Error('학습 환경 없음');};s.flash=()=>{};s.trainForm={};
  await s.startTraining();await s.startVerification();
  assert.deepEqual(heard().map(detail=>detail.kind),['ntf.error','ntf.error'],'refused at its start');
  s.destroy();
});
