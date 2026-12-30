// The vertiport design page: draw a deck, set how it is operated, run it full and read what it can carry. Three steps share
// one drawing (배치, 운영 조건, 결과), and the drawing is seen as a plan, in 3D, or as the passenger floor under it (터미널).
// The server validates, checks, schedules and stores; this module only edits the drawing and shows what comes back.
// The bar, the panel, the strip, opening and saving are design_page.js's, the same as the route page's.
import {History,emptyDesign,findItem,updateItem,removeItem,countsOf,pointsOf,FATO_ROLES,STYLES} from './design_model.js';
import {PlanView,TOOLS} from './plan_view.js';
import {DeckView3d,DECK_CONTROLS} from './deck_view3d.js';
import {DeckScene3d,VIEWS} from './deck_scene3d.js';
import {replayMoment,clock,STATE_LABELS,VISIBLE_HOLDS} from './playback.js';
import {hourlyChart,usageBars,limitBars,gantt,number,money,duration,percent} from './studio_charts.js';
import {failure} from '../studio_kit.js';
import {DesignPage} from './design_page.js';
import {button,dialogWindow,empty} from '../../../../../platform/web/design_system/parts.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {turnaroundFlow,deckSketch,sketchOf,taxiLengths,spell} from './turnaround_flow.js';

const BASE='/api/v1/vertiport-studio';
export function createStudioApi(fetch=globalThis.fetch.bind(globalThis)){
  const call=async(path,options)=>{
    const response=await fetch(`${BASE}${path}`,options?{...options,headers:{'Content-Type':'application/json'}}:undefined);
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw Object.assign(new Error(body.message||`HTTP ${response.status}`),{field:body.field??null,status:response.status});
    return body;
  };
  const send=(method,path,body)=>call(path,{method,body:JSON.stringify(body??{})});
  return {options:()=>call('/options'),template:body=>send('POST','/template',body),check:design=>send('POST','/check',{design}),
    presets:()=>call('/presets'),preset:id=>call(`/presets/${encodeURIComponent(id)}`),
    layout:design=>send('POST','/layout',{design}),
    terminalTemplate:body=>send('POST','/terminal/template',body),terminalCheck:body=>send('POST','/terminal/check',body),
    terminalAnalyze:body=>send('POST','/terminal/analyze',body),
    analyze:body=>send('POST','/analyze',body),studies:()=>call('/studies'),study:id=>call(`/studies/${encodeURIComponent(id)}`),
    create:body=>send('POST','/studies',body),update:(id,body)=>send('PUT',`/studies/${encodeURIComponent(id)}`,body),
    remove:id=>call(`/studies/${encodeURIComponent(id)}`,{method:'DELETE'})};
}

// The aircraft on the deck when the day starts, by stand. A study saved before stands could be named (a count and one
// time) keeps its aircraft on the first stands, where the analysis put them.
export function parkedOn(ops,design){
  if(!ops||Array.isArray(ops.initial_stands))return ops;
  const stands=(design?.stands??[]).slice(0,ops.initial_aircraft??0);
  return {...ops,initial_stands:stands.map(s=>({stand:s.id,ready_s:ops.initial_ready_s??0}))};
}

export const STEPS=Object.freeze([{id:'layout',label:'배치'},{id:'operate',label:'운영 조건'},{id:'result',label:'결과'}]);
const VIEW_CHOICES=[{id:'plan',label:'도면'},{id:'scene',label:'3D'},{id:'terminal',label:'터미널'}];
const SPEEDS=[1,10,30,60,120];
// How many numbers one point of a passenger's track takes (terminal_scene3d.js).
const TRACK_STRIDE=5;
const PARKED=Object.freeze({state:'stand',height:0,heading:0,ready:true});

// Words of the server that this page says its own way (DESIGN.md: 승객 내림, 유도로).
const RULE_WORDS={one_per_link:'유도로마다 한 대'};
const named=operations=>operations?.turnaround?.some(step=>step.label==='하기')?
  {...operations,turnaround:operations.turnaround.map(step=>step.label==='하기'?{...step,label:'승객 내림'}:step)}:operations;

export class VertiportStudio extends DesignPage{
  constructor({document=globalThis.document,window:win=globalThis.window,host,api=createStudioApi(),checkDelayMs=350,realScene=true,
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    super();
    Object.assign(this,{document,window:win,host,api,checkDelayMs,setTimer,clearTimer,realScene});
    this.history=new History(emptyDesign());this.options=null;this.operations=null;this.fees=null;
    this.terminal=null;this.tycoon=null;this.terminalChecks=null;
    this.studyId=null;this.studies=[];this.presets=[];this.sketches=new Map();
    this.step='layout';this.view='plan';this.selected=null;this.checks=null;this.result=null;this.stale=false;
    this.dirty=false;this.running=false;this.checkTimer=null;this.checkSeq=0;this.disposed=false;
    this.play={t:0,playing:false,speed:30,frame:null,last:null};this.speeds=SPEEDS;
    this.onVisibility=()=>{this.play.last=null;};
    this.document.addEventListener?.('visibilitychange',this.onVisibility);
    this.build();
  }
  get design(){return this.history.present;}
  get inTerminal(){return this.view==='terminal';}
  // The word of the panel's tool in the bar, the panel's own while nothing is chosen on the drawing.
  get panelName(){return this.inTerminal?this.step==='result'?'터미널 결과':'터미널':STEPS.find(step=>step.id===this.step)?.label;}

  build(){
    const h=this.h.bind(this);
    this.board=h('div',{class:'dp-layer'});this.stage3d=h('div',{class:'dp-layer dp-3d',title:DECK_CONTROLS,hidden:true});
    this.terminalHost=h('div',{class:'dp-layer vs-terminal',hidden:true});
    this.lay({className:'vs-vertiport',steps:STEPS,panelId:'vertiport-panel',choices:VIEW_CHOICES,layers:[this.board,this.stage3d,this.terminalHost]});
    this.plan=new PlanView({document:this.document,host:this.board,history:this.history,insets:()=>this.covers(),
      onChange:(design,final)=>this.designChanged(final),onSelect:id=>this.pick(id),onTool:tool=>this.paintTools(tool)});
    this.layMapTools(()=>this.inTerminal?this.terminalView:this.view==='scene'?this.sceneView:this.plan);
    this.paint();
  }
  // Everything that says what the page shows now: the bar, the tools on the stage, the panel, the strip.
  paint(){this.paintBar();this.paintTools();this.paintSide();this.paintStrip();}
  paintTools(active=this.plan?.tool??'select'){
    this.paintPalette(TOOLS,active,id=>this.plan.setTool(id),this.step==='layout'&&this.view==='plan');
  }
  refit(){
    this.plan?.refit?.();this.view3d?.setCover?.(this.view==='scene'?this.covers():null);
    if(this.inTerminal)this.tycoon?.refit();
  }

  async start(){
    try{
      const id=this.lastDocument,previous=id&&this.api.study(id).catch(()=>null);
      this.options=await this.api.options();
      if(this.disposed)return this;
      const frame=this.host.studioFrame;
      frame?.loadProgress?.(.35,frame.loadingWords?.pages);
      this.operations=structuredClone(this.options.operations);this.fees=structuredClone(this.options.fees);
      const last=await previous;if(this.disposed)return this;
      if(last)this.loadStudy(last.study);
      else{
        const drawn=await this.api.template({pattern:'row',stands:4,fatos:1});
        if(this.disposed)return this;
        this.load(drawn.design,drawn.checks);
      }
      frame?.loadProgress?.(.7,frame.loadingWords?.view);
      await this.firstLayout();
    }catch(error){this.fail('열기 실패',error);}
    return this;
  }
  // The buildings and chargers beside the deck change how the plan fits: they are there before the cover goes, unless
  // the server is slow.
  firstLayout(most=2000){
    if(this.layoutTimer==null)return null;
    this.clearTimer(this.layoutTimer);this.layoutTimer=null;
    let timer=null;
    return Promise.race([this.runLayout(),new Promise(done=>{timer=this.setTimer(done,most);})]).finally(()=>this.clearTimer(timer));
  }
  fail(word,error){const {text,detail}=failure(word,error);this.say(text,'danger',detail||text);}
  load(design,checks=null,{studyId=null,operations,fees,terminal=null,source=null}={}){
    this.terminal=terminal;this.source=source;
    if(this.tycoon){if(terminal)this.tycoon.setTerminal(terminal);else this.closeTerminal();}
    this.session=Symbol();this.saveFailed=false;
    this.history.reset(design);this.studyId=studyId;this.checks=checks;this.result=null;this.stale=false;this.dirty=false;this.selected=null;
    // What a drawing is opened with is where its checks start: only a change from there is heard (runCheck).
    // A blank sheet comes with no answer of its own, and the first one it gets is its start.
    this.checkFailing=design.fatos?.length||design.stands?.length?(checks??[]).some(item=>item.level==='error'):null;
    if(operations)this.operations=operations;if(fees)this.fees=fees;
    this.operations=named(parkedOn(this.operations,design));
    this.stopPlayback();this.plan.selected=null;this.layout=null;this.plan.setLayout?.(null);
    if(this.step==='result')this.step='layout';
    this.plan.setReadOnly(this.step!=='layout');
    this.applyOverlay();this.paint();this.scheduleLayout();
    if(this.inTerminal)void this.openTerminal();
    // The board has no size until it is on screen; fit once it does.
    this.next(()=>this.plan.fit());this.holdBoard(this.plan.svg);this.remember();
  }

  // ---- the steps and what the stage shows -------------------------------------------------------------------------
  setStep(step){
    if(this.step===step||(step==='result'&&!this.hasResult))return;
    this.step=step;this.plan.setReadOnly(step!=='layout');
    if(step!=='result')this.stopPlayback();
    if(step!=='layout'){this.selected=null;this.plan.selected=null;}
    this.applyOverlay();this.paint();this.settle();
    if(step==='operate'&&this.view==='plan')this.next(()=>this.plan.fit());
  }
  setView(view){
    if(this.view===view)return;
    this.stopPlayback();this.view=view;this.choice.set(view);
    this.board.hidden=view!=='plan';this.stage3d.hidden=view!=='scene';this.terminalHost.hidden=view!=='terminal';
    if(this.step==='result'&&!this.hasResult)this.step='layout';
    if(view==='scene')this.openScene();
    this.applyOverlay();this.paint();this.settle();
    if(view==='terminal')void this.openTerminal();
    this.next(()=>{if(view==='plan')this.plan.fit();this.view3d?.request?.();});
  }
  // The 3D is made when it is first looked at: a drawing on a canvas at once, and the real scene in its place once the
  // 3D engine is in. The canvas stays if it cannot.
  openScene(){
    if(this.view3d)return;
    const canvas=this.h('canvas',{class:'vs-3d','aria-label':`3D, ${DECK_CONTROLS}`});
    this.stage3d.append(canvas);this.view3d=new DeckView3d({canvas,window:this.window});
    if(!this.realScene)return;
    let scene=null;
    try{scene=new DeckScene3d({host:this.stage3d,document:this.document,window:this.window});}catch{return;}
    scene.ready.then(()=>{
      if(this.disposed){scene.destroy();return;}
      this.view3d.destroy();canvas.remove();this.view3d=scene;scene.setCover(this.covers());this.draw3d();this.paintBar();
    }).catch(()=>scene.destroy());
  }
  get sceneView(){
    const view=this.view3d,camera=view?.controls??view?.camera;
    return {zoomBy:factor=>{if(!camera)return;camera.zoom=Math.max(.2,Math.min(6,camera.zoom*factor));if(view.applyCamera)view.applyCamera();else view.request();},
      fit:()=>{if(!camera)return;camera.zoom=1;camera.offset?.fill?.(0);if(view.look)view.look(view.view,true);else view.request();}};
  }
  viewTool(){
    if(this.view==='scene'&&this.view3d?.setView)return {value:VIEWS[this.view3d.view]?.label??'',menu:()=>Object.entries(VIEWS).map(([id,view])=>
      ({label:view.label,checked:id===this.view3d.view,press:()=>{this.view3d.setView(id);this.paintBar();}}))};
    if(this.inTerminal)return {value:'',menu:()=>[{icon:'rotate_left',label:'왼쪽으로 돌리기',hint:'Q',keep:true,press:()=>this.tycoon?.scene?.turn(-45)},
      {icon:'rotate_right',label:'오른쪽으로 돌리기',hint:'E',keep:true,press:()=>this.tycoon?.scene?.turn(45)}]};
    return null;
  }
  draw3d(aircraft=this.aircraftNow()){
    if(this.view!=='scene')return;
    this.view3d?.set(this.design,{checks:this.checks??[],selected:this.selected,aircraft,replay:this.replayActive,time:this.play.t,layout:this.layout??null});
  }

  // ---- the bar: what it asks for ------------------------------------------------------------------------------------
  get documentName(){return this.design.name;}
  get stored(){return Boolean(this.studyId);}
  get hasResult(){return Boolean(this.inTerminal?this.tycoon?.result:this.result);}
  undoState(){
    if(this.inTerminal){const t=this.tycoon;return {undo:t?.undo.length,redo:t?.redo.length,back:()=>{t.back();this.paintBar();},forward:()=>{t.forward();this.paintBar();}};}
    const go=way=>()=>{this.history[way]();this.designChanged(true);this.plan.render();};
    const editing=this.step==='layout';
    return {undo:editing&&this.history.canUndo,redo:editing&&this.history.canRedo,back:go('undo'),forward:go('redo')};
  }
  checkList(){return this.inTerminal?this.terminalChecks:this.checks;}
  showPlace(item){
    const id=item.ids?.[0];if(!id)return;
    if(this.inTerminal){this.setStep('layout');this.tycoon?.select(id);return;}
    this.setStep('layout');if(this.view!=='plan')this.setView('plan');
    this.plan.selected=null;this.plan.select(id);this.panel.open();
  }
  boardKey(event){if(this.inTerminal)this.tycoon?.key(event);else if(this.view==='plan')this.plan.onKey(event);}
  helpRows(){
    const scene=[['왼쪽 끌기','회전'],['오른쪽 끌기','이동'],['휠','확대, 축소']];
    if(this.inTerminal)return [['시설 고르고 바닥 누르기','놓기'],['끌기','옮기기'],['R, Shift R','회전'],['Delete','지우기'],['Ctrl Z, Ctrl Y','되돌리기, 다시 하기'],
      ['Q, E','돌려 보기'],['0','전체 보기'],['왼쪽 끌기','화면 이동'],['오른쪽 끌기','회전'],['휠','확대, 축소']];
    if(this.view==='scene')return scene;
    return [['V, F, P, T','선택, FATO, 주기장, 유도로'],['누르기','고른 것 놓기'],['차례로 누르기','유도로 잇기, 빈 곳은 연결점'],['끌기','옮기기, 줄 맞춤'],
      ['Shift 끌기','맞춤 없이 옮기기'],['방향키','1 m 이동, Shift는 5 m'],['Ctrl D','복제'],['Delete','지우기'],['Ctrl Z, Ctrl Y','되돌리기, 다시 하기'],['Ctrl S','저장'],
      ['휠, +, −','확대, 축소'],['0','전체 보기'],['빈 곳 끌기','화면 이동'],['Space','재생, 일시정지'],['Esc','도구 끝내기']];
  }

  // ---- the drawing ----------------------------------------------------------------------------------------------------
  pick(id){
    // In 운영 조건 a press on a stand puts an aircraft there, or takes it away.
    if(this.step==='operate'&&id){
      this.plan.selected=null;
      if(findItem(this.design,id)?.kind==='stand')this.togglePark(id);else this.plan.render();
      return;
    }
    if(this.step!=='layout'){this.plan.selected=null;this.plan.render();return;}
    this.selected=id;this.paintSide();this.draw3d();
    // On a phone what is chosen brings up its panel, as a phone's map brings up the card of what was tapped.
    // Not while a tool puts one after the other down.
    if(id&&this.phone&&this.plan.tool==='select')this.panel.open();
  }
  editDesign(change){
    const next=change(this.design);
    if(next===this.design)return;
    this.history.commit(next);this.designChanged(true);this.plan.render();
  }
  removeSelected(){
    if(!this.selected||this.step!=='layout')return;
    const id=this.selected;this.selected=null;this.plan.selected=null;
    // From the panel, the same sound as the Delete key on the drawing (plan_view.js).
    if(findItem(this.design,id))soundCue('ui.remove',{},this.document);
    this.editDesign(design=>removeItem(design,id));
  }
  designChanged(final){
    this.draw3d();
    if(this.selected&&!findItem(this.design,this.selected)){this.selected=null;this.plan.selected=null;}
    if(final)this.changed();else this.paintSide();
    if(final){this.scheduleCheck();this.scheduleLayout();}
  }
  // Anything of the study changed: it is saved in a moment, and what was run before is of another design.
  changed(){
    this.touch();if(this.result)this.stale=true;
    if(this.stale)this.stopPlayback();
    this.applyOverlay();this.paint();
  }
  scheduleCheck(){
    if(this.checkTimer!==null)this.clearTimer(this.checkTimer);
    this.checkTimer=this.setTimer(()=>{this.checkTimer=null;void this.runCheck();},this.checkDelayMs);
  }
  // The vertiport the map would draw for this design (POST /layout): the drawing and the 3D show it built. Display only:
  // until it arrives, or if it cannot be had, they show the plain deck.
  scheduleLayout(){
    if(!this.realScene||typeof this.api.layout!=='function')return;
    if(this.layoutTimer!=null)this.clearTimer(this.layoutTimer);
    this.layoutTimer=this.setTimer(()=>{this.layoutTimer=null;void this.runLayout();},this.checkDelayMs);
  }
  async runLayout(){
    const sequence=this.layoutSeq=(this.layoutSeq??0)+1;
    let layout=null;
    try{layout=(await this.api.layout(this.design))?.layout??null;}catch{layout=null;}
    if(sequence!==this.layoutSeq||this.disposed)return;
    this.layout=layout;this.plan.setLayout?.(layout);this.draw3d();
  }
  async runCheck(){
    const sequence=++this.checkSeq;
    try{
      const drawn=await this.api.check(this.design);
      if(sequence!==this.checkSeq||this.disposed)return;
      this.checks=drawn.checks;
    }catch(error){
      if(sequence!==this.checkSeq||this.disposed)return;
      this.checks=[{level:'error',code:'invalid',message:failure('점검 실패',error).text,ids:[]}];
    }
    // A drawing that passed and now does not is heard, once: not again while it stays wrong, and not for
    // one that was opened wrong (sound plan 10.9).
    const failing=this.checks.some(item=>item.level==='error');
    if(failing&&this.checkFailing===false)soundCue('ui.deny',{},this.document);
    this.checkFailing=failing;
    this.paintCheck();this.applyOverlay();
  }
  get replayActive(){return this.step==='result'&&!!this.result&&!this.stale;}
  // Who stands on the deck in the picture: the replay's aircraft, or those there when the day starts.
  aircraftNow(){
    if(this.replayActive)return replayMoment(this.result,this.play.t).aircraft;
    if(this.step!=='operate')return [];
    const stands=new Map(this.design.stands.map(s=>[s.id,s]));
    return (this.operations?.initial_stands??[]).filter(p=>stands.has(p.stand)).map(p=>({id:p.stand,x:stands.get(p.stand).x,y:stands.get(p.stand).y,...PARKED,facility:p.stand}));
  }
  applyOverlay(){
    const live=this.replayActive,of=key=>new Map(this.result.resources[key].map(r=>[r.id,r.utilization]));
    const aircraft=this.aircraftNow();
    this.plan.setOverlay({checks:this.step==='layout'?this.checks??[]:[],usage:live?{links:of('links'),stands:of('stands'),fatos:of('fatos')}:null,aircraft,replay:live});
    this.draw3d(aircraft);
  }

  // ---- the panel --------------------------------------------------------------------------------------------------------
  paintSide(){
    if(!this.panel)return;
    if(this.inTerminal){this.paintTerminal();return;}
    if(this.step==='operate')this.paintOperate();else if(this.step==='result')this.paintResult();else this.paintChosen();
  }
  // What is chosen on the drawing, or the whole vertiport.
  paintChosen(){
    const design=this.design,found=this.selected&&findItem(design,this.selected);
    if(!found){this.paintPanel('whole','배치',this.wholeParts());return;}
    const {kind,item}=found,set=changes=>this.editDesign(d=>updateItem(d,this.selected,changes));
    const at=(key,label)=>({label,value:item[key],min:-2000,max:2000,step:1,unit:'m',onChange:v=>set({[key]:v})});
    const place=()=>this.part('위치',null,this.numberRow(at('x','동쪽')),this.numberRow(at('y','북쪽')));
    const bearing=(key,label)=>this.slideRow({label,value:item[key],min:0,max:359,step:1,unit:'°',onChange:v=>set({[key]:v})});
    const names={fato:'FATO',stand:'주기장',node:'연결점',link:'유도로'},parts=[];
    if(kind==='fato')parts.push(this.part(null,null,this.segRow('용도',Object.entries(FATO_ROLES),item.role,role=>set({role})),
      item.role!=='takeoff'?bearing('approach_deg','진입 방위'):null,item.role!=='landing'?bearing('departure_deg','출발 방위'):null),place());
    else if(kind==='stand')parts.push(this.part(null,null,this.switchRow('충전기',item.charger,on=>set({charger:on}))),place());
    else if(kind==='node')parts.push(place());
    else{
      const points=pointsOf(design),a=points.get(item.from),b=points.get(item.to);
      parts.push(this.figures([{label:'길이',value:number(Math.hypot(b.x-a.x,b.y-a.y),1),unit:'m'}]),
        this.part(null,null,this.segRow('방향',[['both','양방향'],['forward',`${item.from} → ${item.to}`],['back',`${item.to} → ${item.from}`]],item.direction,
          way=>set(way==='back'?{direction:'forward',from:item.to,to:item.from}:{direction:way}))));
    }
    this.paintPanel(this.selected,kind==='link'?`${names.link} ${item.from} ${item.to}`:`${names[kind]} ${item.id}`,parts,
      [button(this.document,{label:'삭제',icon:'trash',title:'삭제 (Delete)',press:()=>this.removeSelected()})]);
  }
  wholeParts(){
    const design=this.design,c=countsOf(design),classes=this.options?.design?.vehicle_classes??[],styles=this.options?.design?.styles??[];
    const s=this.result&&!this.stale?this.result.summary:null,turn=this.operations?.turnaround?.reduce((sum,step)=>sum+step.seconds,0);
    const like=classes.find(item=>(item.d_m??item.vehicle_d_m)===design.vehicle_d_m)?.label;
    return [this.figures([{label:'FATO',value:c.fatos},{label:'주기장',value:c.stands},{label:'충전기',value:c.chargers}]),
      this.part(null,null,
        this.segRow('형식',Object.entries(STYLES),design.style,style=>this.editDesign(d=>({...d,style,deck_height_m:styles.find(s=>s.id===style)?.deck_height_m??d.deck_height_m}))),
        this.slideRow({label:'데크 높이',value:design.deck_height_m,min:0,max:60,step:1,unit:'m',onChange:v=>this.editDesign(d=>({...d,deck_height_m:v}))}),
        this.slideRow({label:'기체 크기',value:design.vehicle_d_m,min:4,max:30,step:.5,unit:'m',title:like,onChange:v=>this.editDesign(d=>({...d,vehicle_d_m:v}))}),
        this.pickRow('지상 이동장비',[{id:'',label:'자동'},...design.stands.map((_,i)=>({id:String(i+1),label:`${i+1}대`}))],String(design.carrier_count??''),
          v=>this.editDesign(d=>({...d,carrier_count:v?Number(v):undefined})))),
      this.part('처리량',s?'시간당':null,s?this.row('이륙과 착륙',this.h('b',{text:`${number(s.movements_per_hour,1)}회`})):null,
        turn?this.row('주기장 회전',this.h('b',{text:spell(s?.turnaround_s??turn)})):null,
        s?this.row('병목',this.h('b',{text:this.result.limits.limiting_label})):null)];
  }

  // ---- 운영 조건 ----------------------------------------------------------------------------------------------------------
  setOps(changes){this.operations={...this.operations,...changes};this.changed();}
  setFees(changes){this.fees={...this.fees,...changes};this.changed();}
  // In the order an aircraft meets it: the turn, the aircraft already on the deck when the day starts, the demand, the
  // rules and the money.
  paintOperate(){
    const ops=this.operations,fees=this.fees;
    if(!ops||!this.options)return;
    const taxi=taxiLengths(this.design),speed=ops.taxi_speed_mps,steps=ops.turnaround,way=m=>m!=null?spell(m/speed):'길 없음';
    const step=(index,changes)=>this.setOps({turnaround:steps.map((s,i)=>i===index?{...s,...changes}:s)});
    const time=(key,group,kind,label,max,tip,counts=true)=>({key,group,kind,label,value:ops[key],unit:'초',min:counts?5:0,max,step:5,seconds:counts?ops[key]:null,tip,onChange:v=>this.setOps({[key]:v})});
    const flow=turnaroundFlow(this,{items:[
      {key:'hold',group:'도착',kind:'wait',label:'최대 공중 대기',value:ops.max_hold_s==null?null:Math.round(ops.max_hold_s/6)/10,unit:'분',min:0,max:240,step:1,
        blank:'없음',tip:'넘으면 회항, 시간당 도착을 지정했을 때 적용',onChange:v=>this.setOps({max_hold_s:v==null?null:Math.round(v*60)})},
      time('landing_s','도착','landing','착륙',900,'진입부터 접지까지 FATO 점유'),
      time('fato_buffer_s','도착','pad','FATO 간격',600,'다음 기체가 FATO를 쓰기까지',false),
      {key:'taxi_in',group:'도착',kind:'ground',label:'지상 이동',fixed:way(taxi.in_m),seconds:taxi.in_m!=null?taxi.in_m/speed:null,tip:taxi.in_m!=null?`평균 ${number(taxi.in_m)} m`:null},
      {key:'taxi_speed',group:'도착',kind:'ground',label:'지상 이동 속도',value:speed,unit:'m/s',min:.2,max:15,step:.1,onChange:v=>this.setOps({taxi_speed_mps:v})},
      ...steps.map((s,index)=>({key:`step${index}`,group:'주기장',kind:s.charger?'charge':'stand',label:s.label,value:Math.round(s.seconds/6)/10,unit:'분',min:0,max:120,step:.5,
        seconds:s.seconds,rename:text=>step(index,{label:text}),onChange:v=>step(index,{seconds:Math.round(v*60)}),
        remove:steps.length>1?()=>this.setOps({turnaround:steps.filter((_,i)=>i!==index)}):null,charger:{on:s.charger,onChange:on=>step(index,{charger:on})}})),
      {...time('departure_hold_s','주기장','wait','이륙 허가 대기',3600,'준비가 끝난 뒤 출발 전'),min:0},
      {key:'taxi_out',group:'출발',kind:'ground',label:'지상 이동',fixed:way(taxi.out_m),seconds:taxi.out_m!=null?taxi.out_m/speed:null,tip:taxi.out_m!=null?`평균 ${number(taxi.out_m)} m`:null},
      time('takeoff_s','출발','takeoff','이륙',900,'FATO에 올라 벗어날 때까지'),
      time('stand_buffer_s','출발','stand','주기장 교대 여유',600,'다음 기체가 들어오기까지',false),
    ],onAdd:()=>this.setOps({turnaround:[...steps,{id:`step${Date.now()}`,label:'새 단계',seconds:60,charger:false}]}),addDisabled:steps.length>=(this.options.limits?.turnaround_steps??12)});
    const full=ops.demand_per_hour==null,rule=(label,list,key)=>this.pickRow(label,list.map(item=>({...item,label:RULE_WORDS[item.id]??item.label})),ops[key],v=>this.setOps({[key]:v}));
    const fee=(key,label,unit,max=1e9,step=100)=>this.numberRow({label,value:fees[key],min:0,max,step,unit,onChange:v=>this.setFees({[key]:v})});
    this.paintPanel('operate','운영 조건',[flow,this.parkedPart(),
      this.part('수요',null,this.numberRow({label:'운영 시간',value:ops.hours,min:1,max:24,unit:'시간',onChange:v=>this.setOps({hours:v})}),
        this.segRow('도착',[['full','최대로 채우기'],['set','시간당 지정']],full?'full':'set',pick=>this.setOps({demand_per_hour:pick==='full'?null:12})),
        full?null:this.numberRow({label:'시간당 도착',value:ops.demand_per_hour,min:.1,max:600,unit:'대',onChange:v=>this.setOps({demand_per_hour:v})})),
      this.part('규칙',null,rule('FATO 동시 사용',this.options.fato_rules,'fato_rule'),rule('지상 이동',this.options.ground_rules,'ground_rule'),rule('FATO 우선',this.options.priorities,'priority')),
      this.fold('fees','탑승과 요금',`좌석 ${ops.seats}석, 탑승률 ${percent(ops.load_factor)}`,[
        this.numberRow({label:'좌석',value:ops.seats,min:1,max:30,unit:'석',onChange:v=>this.setOps({seats:Math.round(v)})}),
        this.slideRow({label:'탑승률',value:Math.round(ops.load_factor*100),min:0,max:100,step:5,unit:'%',onChange:v=>this.setOps({load_factor:v/100})}),
        fee('landing_fee','착륙료','원/회'),fee('parking_fee_per_min','주기료','원/분'),fee('parking_free_min','무료 주기','분',600,1),
        fee('charging_price_per_kwh','충전 단가','원/kWh'),fee('energy_per_turn_kwh','1회 충전량','kWh',2000,5),fee('passenger_fee','여객 이용료','원/인')])]);
  }
  parked(){const ids=new Set(this.design.stands.map(s=>s.id));return new Map((this.operations.initial_stands??[]).filter(p=>ids.has(p.stand)).map(p=>[p.stand,p.ready_s]));}
  park(map){this.setOps({initial_stands:[...map].map(([stand,ready_s])=>({stand,ready_s})),initial_aircraft:map.size});}
  togglePark(id){const next=this.parked();if(next.has(id))next.delete(id);else next.set(id,0);this.park(next);}
  // The aircraft on the deck when the day starts: a press on a stand, here or on the drawing, puts one there or takes it
  // away, and each says how long until its turnaround is done (0: ready to go).
  parkedPart(){
    const ids=this.design.stands.map(s=>s.id),parked=this.parked();
    if(!ids.length)return this.part('첫 기체',null,empty(this.document,'주기장 없음'));
    const fill=count=>this.park(new Map(ids.slice(0,count).map(id=>[id,parked.get(id)??0]))),half=Math.ceil(ids.length/2);
    const small=(label,press)=>button(this.document,{label,size:'s',kind:'soft',press});
    return this.part('처음 주기한 기체',`${ids.length}곳 중 ${parked.size}대`,
      deckSketch(this.document,sketchOf(this.design),{label:'처음 주기할 주기장',parked:new Set(parked.keys()),onStand:id=>this.togglePark(id)}),
      this.h('div',{class:'dp-buttons'},small('비우기',()=>fill(0)),small('절반',()=>fill(half)),small('모두',()=>fill(ids.length))),
      parked.size?this.fold('ready','남은 턴어라운드',null,ids.filter(id=>parked.has(id)).map(id=>this.numberRow({label:id,value:Math.round(parked.get(id)/6)/10,min:0,max:120,unit:'분',
        onChange:v=>{const next=this.parked();next.set(id,Math.round(v*60));this.park(next);}}))):null);
  }

  // ---- 결과 -----------------------------------------------------------------------------------------------------------------
  async run(){
    if(this.running)return;
    this.running=true;this.paintBar();this.stopPlayback();
    const started=Date.now();
    try{
      if(this.inTerminal){await this.runTerminal();return;}
      const before=this.result?.summary??null,{design,operations,fees}=this;
      const result=await this.api.analyze({design,operations,fees});
      if(this.disposed)return;
      if(design!==this.design||operations!==this.operations||fees!==this.fees){this.say('실행 중 변경, 다시 실행 필요','caution');return;}
      Object.assign(this,{result,previous:before,stale:false,checks:result.checks});this.play.t=0;
      // Heard arriving: the chime after a long run, a short acknowledgement after one over at once (shell/sound decides).
      soundCue('ntf.done',{elapsedMs:Date.now()-started},this.document);
      this.say('');this.showResult();
    }catch(error){this.runFailed(error);}
    finally{this.running=false;if(!this.disposed)this.paintBar();}
  }
  // Asked for, the results are shown: the step, its panel and its replay.
  showResult(){this.step='';this.setStep('result');this.panel.open();this.playButton.focus?.({preventScroll:true});this.next(()=>{if(this.view==='plan')this.plan.fit();});}
  paintResult(){
    const h=this.h.bind(this),result=this.result,doc=this.document;if(!result)return;
    const s=result.summary,limits=result.limits,charges=result.charges,was=this.previous,big=text=>h('b',{text});
    const legend=(...items)=>h('div',{class:'vs-legend'},...items.map(([series,text])=>h('span',{class:'vs-legend__item',dataset:{series},text})));
    // How long arrivals waited for each FATO; a press on a row chooses the place on the drawing.
    const held=new Map(),onPick=row=>this.showPlace({ids:[row.id]});
    for(const f of result.timeline.flights)if(f.landing_s!=null&&f.requested_s!=null&&f.landing_s-f.requested_s>1)held.set(f.arrival_fato,[...(held.get(f.arrival_fato)??[]),f.landing_s-f.requested_s]);
    const waits=new Map([...held].map(([id,list])=>[id,list.reduce((a,b)=>a+b,0)/list.length]));
    const warnings=[s.stands_without_charger.length?`충전기 없어 못 쓴 주기장 ${s.stands_without_charger.join(', ')}`:'',
      s.initial_unplaced?.length?`처음 주기에서 빠진 주기장 ${s.initial_unplaced.join(', ')}`:'',s.diverted?`최대 공중 대기를 넘어 회항 ${number(s.diverted)}대`:''].filter(Boolean);
    this.ganttChart=gantt(doc,result);this.ganttChart.setTime(this.play.t);
    this.nowBox=this.stale?null:h('div',{class:'dp-now'});
    this.paintPanel('result','결과',[
      this.doubt(result.checks),
      this.figures([{label:s.saturated?'시간당 최대':'시간당',value:number(s.movements_per_hour,1),unit:'회',tip:'이륙과 착륙 합계'},
        {label:'시간당 회전',value:number(s.turnarounds_per_hour,1),unit:'대',tip:`턴어라운드 ${duration(s.turnaround_s)}`},{label:'병목',value:limits.limiting_label,tone:'caution'}]),
      was?this.part('지난 실행과 비교',null,this.row('시간당 이륙과 착륙',big(`${number(was.movements_per_hour,1)} → ${number(s.movements_per_hour,1)}회`)),
        this.row('출발 대기',big(`${duration(was.mean_departure_wait_s)} → ${duration(s.mean_departure_wait_s)}`))):null,
      ...warnings.map(text=>h('p',{class:'dp-warn',text})),
      this.nowBox?this.part('지금',null,this.nowBox):null,
      this.part('대기와 처리',null,this.row(`${number(s.hours)}시간 동안`,big(`${number(s.movements)}회, 여객 ${number(s.passengers)}명`)),
        this.row('출발 대기',big(`${duration(s.mean_departure_wait_s)}, 최대 ${duration(s.max_departure_wait_s)}`)),
        s.mean_arrival_hold_s!=null?this.row('도착 대기',big(`${duration(s.mean_arrival_hold_s)}, 최대 ${duration(s.max_arrival_hold_s)}`)):
          this.row('주기장 체류',big(`${duration(s.mean_stand_time_s)}, ${s.stands_in_use}곳 사용`))),
      this.part('자원별 한계','시간당 회전',limitBars(doc,limits,s.turnarounds_per_hour)),
      this.part('시간대별 처리량',null,legend(['arrival','착륙'],['departure','이륙']),hourlyChart(doc,result.hourly)),
      this.part('FATO와 주기장','사용률',usageBars(doc,result.resources.fatos,{note:r=>waits.has(r.id)?`착륙 대기 ${duration(waits.get(r.id))}`:`착륙 ${r.landings}, 이륙 ${r.takeoffs}`,onPick}),
        usageBars(doc,result.resources.stands,{note:r=>r.used?`${r.turns}회전`:'사용 안 함',onPick})),
      this.fold('links','많이 쓴 유도로',null,[usageBars(doc,[...result.resources.links].sort((a,b)=>b.runs-a.runs).slice(0,6),{label:r=>`${r.from}–${r.to}`,note:r=>`${r.runs}회`,onPick})]),
      this.fold('gantt','점유 시간표',null,[legend(['landing','착륙'],['takeoff','이륙'],['turn','턴어라운드'],['wait','출발 대기'],['reserved','예약과 간격']),h('div',{class:'vs-gantt-wrap'},this.ganttChart)]),
      this.fold('charges','시설 사용료',money(charges.total,charges.currency),[...charges.items.map(item=>this.row(`${item.label} ${number(item.quantity,1)} ${item.unit}`,big(money(item.amount,charges.currency)))),
        this.row('시간당',big(money(charges.per_hour,charges.currency))),this.row('회전당',big(money(charges.per_turnaround,charges.currency))),
        this.row('여객 1인당',big(money(charges.per_passenger,charges.currency)))])]);
    this.paintNow();
  }
  // Who is on each FATO, who taxies and who waits in the air, at the replay's moment.
  paintNow(now=this.replayActive?replayMoment(this.result,this.play.t):null){
    if(!now||!this.nowBox)return;
    const {aircraft,waiting,pads}=now,taxi=aircraft.filter(a=>a.state==='taxi_in'||a.state==='taxi_out');
    const rows=[...this.design.fatos.map(f=>{const use=pads.get(f.id);return [f.id,use?`${use.id} ${STATE_LABELS[use.state]}`:'비어 있음'];}),
      ['지상 이동',taxi.length?taxi.map(a=>a.id).join(', '):'없음'],
      ['착륙 대기',waiting.length?`${waiting.slice(0,VISIBLE_HOLDS).map(f=>f.aircraft).join(', ')}${waiting.length>VISIBLE_HOLDS?` 외 ${waiting.length-VISIBLE_HOLDS}대`:''}`:'없음']];
    if(this.nowRows?.box!==this.nowBox||this.nowRows.list.length!==rows.length){
      this.nowRows={box:this.nowBox,list:rows.map(([label])=>{const value=this.h('b');return {value,root:this.row(label,value)};})};
      this.nowBox.replaceChildren(...this.nowRows.list.map(row=>row.root));
    }
    rows.forEach(([,text],i)=>{const {value}=this.nowRows.list[i];if(value.textContent!==text)value.textContent=text;});
  }

  // ---- the replay ------------------------------------------------------------------------------------------------------------
  span(){
    if(this.inTerminal)return this.tycoon?.result&&!this.tycoon.stale?this.tycoon.window_s():null;
    return this.replayActive?[0,this.result.timeline.window_s]:null;
  }
  clockText(t){return clock(t);}
  moment(){
    if(this.inTerminal)return [['터미널 안',String(this.inside??0),'명']];
    const {aircraft,waiting}=replayMoment(this.result,this.play.t),count=states=>String(aircraft.filter(a=>states.includes(a.state)).length);
    return [['주기',count(['stand']),'대'],['지상 이동',count(['taxi_in','taxi_out']),'대'],['착륙 대기',String(waiting.length),'대']];
  }
  showMoment(){
    if(!this.replayActive)return;
    const now=replayMoment(this.result,this.play.t);
    this.plan.setAircraft(now.aircraft);this.draw3d(now.aircraft);this.ganttChart?.setTime?.(this.play.t);
    this.paintMoment();this.paintNow(now);
  }
  seek(t){
    const [from,to]=this.span()??[0,0];this.play.t=Math.max(from,Math.min(to,t));
    if(this.inTerminal)this.tycoon.seek(this.play.t);else this.showMoment();
  }
  // Play and pause are one switch: heard as what it became, and not at all if the replay could not start.
  // A replay that runs out stops unheard.
  togglePlayback(){
    if(this.inTerminal){this.tycoon?.toggle();return;}
    const was=this.play.playing;
    if(was)this.stopPlayback();else this.startPlayback();this.paintStrip();
    if(this.play.playing!==was)soundCue(was?'ui.off':'ui.on',{},this.document);
  }
  startPlayback(){
    if(!this.replayActive||this.play.playing)return;
    const raf=this.window?.requestAnimationFrame?.bind(this.window);
    if(!raf)return;
    if(this.play.t>=this.result.timeline.window_s)this.play.t=0;
    this.play.playing=true;this.play.last=null;
    const tick=now=>{
      if(!this.play.playing||this.disposed)return;
      const elapsed=this.play.last==null?0:Math.max(0,(now-this.play.last)/1000);
      this.play.last=this.document.hidden?null:now;
      this.play.t+=elapsed*this.play.speed;
      if(this.play.t>=this.result.timeline.window_s){
        this.play.t=this.result.timeline.window_s;this.play.playing=false;this.play.frame=null;this.paintStrip();return;
      }
      this.showMoment();this.play.frame=raf(tick);
    };
    this.play.frame=raf(tick);
  }
  stopPlayback(){
    if(this.tycoon?.play.playing)this.tycoon.pause();
    this.play.playing=false;
    if(this.play.frame!=null)this.window?.cancelAnimationFrame?.(this.play.frame);
    this.play.frame=null;
  }

  // ---- 터미널: the passenger floor under the deck (terminal_tycoon.js), loaded when first opened. ------------------------------
  // It keeps its own drawing and its own parts; they stand in this page's one panel, bar and strip.
  async openTerminal(){
    if(this.tycoon||this.openingTerminal){this.tycoon?.activate();return;}
    this.openingTerminal=true;
    const mark=this.icon('vertiport',44);mark?.classList?.add('adt-loader__mark');
    const loading=this.h('div',{class:'vs-loading',role:'status'},this.h('div',{class:'adt-loader'},mark,this.h('p',{class:'adt-loader__label',text:'터미널 준비 중'}),this.h('div',{class:'adt-loader__bar'})));
    this.terminalHost.append(loading);
    try{
      const {TerminalTycoon}=await import('./terminal_tycoon.js');
      if(this.disposed||this.tycoon)return;
      const described=this.options?.terminal??{},session=this.session;
      const tycoon=new TerminalTycoon({host:this.terminalHost,document:this.document,window:this.window,api:this.api,
        kinds:described.kinds??[],areas:described.areas??[],screening:described.screening??[],terminal:this.terminal,
        studio:{design:()=>this.design,operations:()=>this.operations,fees:()=>this.fees},
        // Its own buttons are this page's: they are made, and stay out of sight.
        toggles:this.h('div'),primary:this.h('div'),
        onStatus:(text,level,tip)=>{if(this.inTerminal&&!(this.tycoon?.stale&&level==='caution'))this.say(text,level,tip||text);},
        onChecks:checks=>{this.terminalChecks=checks;if(this.inTerminal)this.paintBar();},
        onChange:(terminal,edited)=>{this.terminal=terminal;if(edited)this.touch();if(this.inTerminal)this.paintBar();}});
      tycoon.panels.root.hidden=true;tycoon.toolsRow.hidden=true;
      tycoon.refit=()=>tycoon.scene?.setCover?.(this.covers());
      const frame=tycoon.frameAt.bind(tycoon),bar=tycoon.renderPlaybar.bind(tycoon),select=tycoon.select.bind(tycoon);
      tycoon.frameAt=t=>{frame(t);this.play.t=t;this.inside=this.passengersIn(t);if(this.inTerminal&&this.step==='result')this.paintMoment();};
      tycoon.renderPlaybar=()=>{bar();if(this.inTerminal){this.play.playing=tycoon.play.playing;this.paintStrip();}};
      tycoon.select=id=>{
        select(id);if(!this.inTerminal)return;
        if(id){this.setStep('layout');if(this.phone)this.panel.open();}
        if(this.step==='layout')this.paintSide();
      };
      this.tycoon=tycoon;await tycoon.start();
      if(this.disposed||session!==this.session)return;
      if(this.inTerminal){this.paint();this.settle();}
    }catch(error){this.fail('터미널 열기 실패',error);}
    finally{this.openingTerminal=false;loading.remove();}
  }
  passengersIn(t){return (this.tycoon.result?.replay.passengers??[]).filter(p=>p.track[0]<=t&&p.track.at(-TRACK_STRIDE)>t).length;}
  closeTerminal(){this.tycoon?.destroy();this.tycoon=null;this.terminalChecks=null;}
  paintTerminal(){
    const t=this.tycoon,doc=this.document;
    if(!t){this.paintPanel('terminal','터미널',[empty(doc,'준비 중')]);return;}
    if(this.step==='result'){
      this.paintPanel('terminal-result','터미널 결과',[this.doubt(t.result?.checks),this.switchRow('혼잡도 색',t.heat,on=>{t.heat=on;t.frameAt(t.play.t);}),t.resultBox]);
      return;
    }
    // What the passengers do belongs to 운영 조건; here stand the facilities, or the one that is chosen.
    this.paintPanel('terminal','터미널',this.step==='operate'?[t.side]:[t.selected?t.side:t.palette],
      this.step==='layout'?[button(doc,{label:'데크 크기에 맞춤',icon:'fit',press:()=>void t.fitToDeck()})]:[]);
  }
  async runTerminal(){
    const t=this.tycoon;if(!t)return;
    if(this.step==='operate')t.select(null);
    await t.run();
    if(!this.disposed&&t.result&&!t.stale)this.showResult();
  }

  // ---- opening, saving --------------------------------------------------------------------------------------------------------
  async loadDocuments(){
    const [studies,presets]=await Promise.all([this.api.studies(),this.presets.length?null:this.api.presets()]);
    this.studies=studies.studies;if(presets)this.presets=presets.presets;
  }
  documentGroups(){
    const doc=this.document;
    const saved=this.studies.map(s=>({id:s.id,name:s.name,note:`FATO ${s.fatos}, 주기장 ${s.stands}`,current:s.id===this.studyId,picture:()=>this.studySketch(s),open:()=>this.openStudy(s.id)}));
    const regions=[...new Set(this.presets.map(p=>p.region))].map(region=>({id:region,label:region,none:'설치된 버티포트 없음',items:this.presets.filter(p=>p.region===region).map(p=>({id:p.id,name:p.name,
      note:`FATO ${p.fatos}, 주기장 ${p.stands}`,current:!this.studyId&&this.source?.id===p.id,picture:()=>deckSketch(doc,p.sketch,{label:p.name}),open:()=>this.openPreset(p)}))}));
    return [{id:'saved',label:'저장한 설계',none:'저장한 설계 없음',items:saved},...regions];
  }
  studySketch(study){
    const key=`${study.id}/${study.updated_at??study.revision??''}`;
    if(!this.sketches.has(key))this.sketches.set(key,this.api.study(study.id).then(({study:full})=>sketchOf(full.design)));
    return this.sketches.get(key).then(sketch=>deckSketch(this.document,sketch,{label:study.name}));
  }
  // An installed vertiport, whole: its deck, the procedure with half its stands holding an aircraft, the passenger floor.
  async openPreset(item){
    try{
      const preset=await this.api.preset(item.id);if(this.disposed)return;
      this.load(preset.design,preset.checks,{operations:preset.operations,fees:preset.fees,terminal:preset.terminal,source:preset.source});
      soundCue('ui.on',{},this.document);
    }catch(error){this.fail('열기 실패',error);}
  }
  async openStudy(id){
    try{
      const {study}=await this.api.study(id);if(this.disposed)return;
      this.loadStudy(study);
    }catch(error){this.fail('열기 실패',error);}
  }
  loadStudy(study){this.load(study.design,study.checks,{studyId:study.id,operations:study.operations,fees:study.fees,terminal:study.terminal??null});}
  fileBody(){return {design:this.design,operations:this.operations,fees:this.fees,...(this.terminal?{terminal:this.terminal}:{})};}
  async readFile(body){
    const design=body?.design??body;
    if(!Array.isArray(design?.fatos)||!Array.isArray(design?.stands))throw Object.assign(new Error('버티포트 파일 아님'),{status:0});
    const {checks}=await this.api.check(design);
    this.load(design,checks,{operations:body.operations??this.operations,fees:body.fees??this.fees,terminal:body.terminal??null});
  }
  async store(body){return (this.studyId?await this.api.update(this.studyId,body):await this.api.create(body)).study.id;}
  rename(name){this.keepResult(()=>this.editDesign(d=>({...d,name})));}
  async duplicate(){
    if(!await this.leave())return;
    this.studyId=null;this.source=null;this.session=Symbol();this.rename(`${this.documentName} 복사`);this.say('복제됨','ok');
  }
  async removeDocument(){
    const gone=this.studyId;await this.api.remove(gone);
    this.studies=this.studies.filter(s=>s.id!==gone);
    const drawn=await this.api.template({pattern:'row',stands:4,fatos:1});this.load(drawn.design,drawn.checks);
  }
  // 새로 만들기: how many, and the arrangements drawn with that many. A press on one starts it.
  async createNew(){
    if(!await this.leave())return;
    const h=this.h.bind(this),d=this.document,limits=this.options?.design?.limits??{},patterns=this.options?.design?.patterns??[];
    const ask={stands:4,fatos:1},grid=h('div',{class:'adt-tiles dp-new'});
    const win=dialogWindow(d,{title:'새 버티포트',width:'640px',onClose:()=>win.root.remove()});
    const go=(design,checks)=>{win.close();this.load(design,checks);if(!checks)this.scheduleCheck();};
    const tile=(label,picture,press)=>h('button',{type:'button',class:'adt-tile dp-doc',onclick:press},h('span',{class:'dp-doc__picture'},picture),h('span',{text:label}));
    let turn=0;
    const draw=async()=>{
      const mine=++turn;
      const made=await Promise.all(patterns.map(p=>this.api.template({pattern:p.id,...ask,vehicle_d_m:this.design.vehicle_d_m}).then(drawn=>({p,drawn}),()=>null)));
      if(mine!==turn)return;
      grid.replaceChildren(...made.filter(Boolean).map(({p,drawn})=>tile(p.label??p.id,deckSketch(d,sketchOf(drawn.design),{label:p.label??p.id}),()=>go(drawn.design,drawn.checks))),
        tile('빈 도면',this.icon('plus',28),()=>{go(emptyDesign(),null);this.plan.setTool('fato');}));
    };
    const count=(key,label,max)=>this.slideRow({label,value:ask[key],min:1,max,step:1,unit:'곳',onChange:v=>{ask[key]=v;void draw();}});
    win.body.append(h('div',{class:'dp-new__counts'},count('fatos','FATO',limits.fatos??8),count('stands','주기장',limits.template_stands??20)),grid);
    win.open();await draw();
  }

  activate(){
    this.active=true;this.view3d?.theme?.();
    if(this.inTerminal)this.tycoon?.activate();
    this.next(()=>{this.plan.render();this.view3d?.request();this.settle();});
  }
  deactivate(){this.active=false;this.stopPlayback();this.paintStrip();void this.save();}
  destroy(){
    if(this.dirty)void this.save();
    this.disposed=true;this.stopPlayback();
    for(const timer of [this.checkTimer,this.layoutTimer,this.noticeTimer,this.saveTimer])if(timer!=null)this.clearTimer(timer);
    this.closeTerminal();
    this.document.removeEventListener?.('visibilitychange',this.onVisibility);
    this.plan.destroy();this.view3d?.destroy();this.unlay();
  }
}
