// The route design page: place vertiports, join them into a route network, then run a day of simple traffic over it.
// Three steps share one map: 항로 (edit), 교통 (demand and spacing), 결과 (figures and replay). The server validates,
// checks, timetables and stores; this module edits and shows. The bar, the panel, the strip, opening and saving are
// design_page.js's, the same as the vertiport page's. The map's credits go to the frame's 출처 (shell/scene_credits.js).
import {failure} from '../studio_kit.js';
import {DesignPage} from '../vertiport_studio/design_page.js';
import {button,closeMenu,dialogWindow} from '../../../../../platform/web/design_system/parts.js';
import {showCredits,hideCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {go} from '../../../../../platform/web/shell/route.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {History,emptyNetwork,starterNetwork,projector,SEOUL,findItem,updateItem,removeItem,partsOf,countsOf,positionOf,distanceM,
  FATO_PRESETS,clone,isCriterion,fitFixes,knowFixes,turnFix,bearingDeg} from './network_model.js';
import {MapView,TOOLS,backdropFrom} from './map_view.js';
import {areasOf,footprint,openFacilities} from './facility_catalog.js';
import {networkSketch,pathThrough,profileChart} from './route_pictures.js';
import {positionsAt,clockOfDay,waysOf} from './traffic_playback.js';
import {trafficParts,pagedRows} from './traffic_editor.js';
import {hourlyChart,usageBars,number,duration,percent} from '../vertiport_studio/studio_charts.js';

const BASE='/api/v1/route-studio';
const EXISTING='existing';
export function createRouteApi(fetch=globalThis.fetch.bind(globalThis)){
  const call=async(path,options)=>{
    const response=await fetch(`${BASE}${path}`,options?{...options,headers:{'Content-Type':'application/json'}}:undefined);
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw Object.assign(new Error(body.message||`HTTP ${response.status}`),{field:body.field??null,status:response.status});
    return body;
  };
  const send=(method,path,body)=>call(path,{method,body:JSON.stringify(body??{})});
  return {options:()=>call('/options'),existing:()=>call('/existing'),check:network=>send('POST','/check',{network}),
    catalog:source=>call('/catalog?source='+encodeURIComponent(source)),importFacilities:body=>send('POST','/catalog/import',body),
    footprint:body=>send('POST','/footprint',body),
    analyze:body=>send('POST','/analyze',body),exported:network=>send('POST','/export',{network}),
    studies:()=>call('/studies'),study:id=>call(`/studies/${encodeURIComponent(id)}`),
    create:body=>send('POST','/studies',body),update:(id,body)=>send('PUT',`/studies/${encodeURIComponent(id)}`,body),
    remove:id=>call(`/studies/${encodeURIComponent(id)}`,{method:'DELETE'})};
}

export const STEPS=Object.freeze([{id:'layout',label:'항로'},{id:'operate',label:'교통'},{id:'result',label:'결과'}]);
const SEGMENT_NAMES={C:'출항 경로',F:'항로',G:'입항 경로'};
const SPEEDS=[1,10,60,300,900];
const BOUNDARIES='/solutions/aam/integrated_operations/ui/planning/geography/korea_cities_20260701.json';
// The design criteria, each with the findings of the server that speak of it (route_design_graph.cpp).
const CRITERIA=[['상승 구간',['criteria_departure','criteria_arrival']],['선회각',['criteria_turn']],['간격',['criteria_spacing']]];
const REASON_LABELS={no_aircraft:'출발지 기체 부족',destination_full:'도착 주기장 부족',no_route:'이어진 항로 없음',
  operating_window:'운영 시간 초과',hold_limit:'공중 대기 한도',aircraft_turnaround:'기체 턴어라운드',
  departure_fato:'출발 FATO',corridor:'앞뒤 기체 간격',arrival_fato:'도착 FATO',stand:'주기장 대기',
  ground_taxi:'유도로 점유',no_taxi_path:'주기장과 FATO 사이 유도로 없음',seat_capacity:'좌석 부족'};

export class RouteStudio extends DesignPage{
  constructor({document=globalThis.document,window:win=globalThis.window,host,api=createRouteApi(),fetch=globalThis.fetch?.bind(globalThis),
    checkDelayMs=350,setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    super();
    Object.assign(this,{document,window:win,host,api,fetch,checkDelayMs,setTimer,clearTimer});
    this.proj=projector(SEOUL);this.history=new History(emptyNetwork());this.options=null;this.traffic=null;
    this.studyId=null;this.locked=false;this.studies=[];this.areas=null;this.sketches=new Map();
    this.step='layout';this.selected=null;this.checks=null;this.result=null;this.stale=false;
    this.dirty=false;this.running=false;this.checkTimer=null;this.checkSeq=0;this.disposed=false;this.backdropReady=false;
    this.play={t:0,playing:false,speed:300,frame:null,last:0};this.speeds=SPEEDS;
    this.build();
  }
  get network(){return this.history.present;}
  get panelName(){return this.step==='layout'?'항로망':STEPS.find(step=>step.id===this.step)?.label;}

  build(){
    const h=this.h.bind(this);
    this.board=h('div',{class:'dp-layer rs-board'});
    this.profileBox=h('div',{class:'dp-profile',hidden:true,role:'group','aria-label':'항로 고도'});
    this.lay({className:'rs-root',steps:STEPS,panelId:'route-panel',choices:[],layers:[this.board,this.profileBox]});
    this.map=new MapView({document:this.document,host:this.board,history:this.history,proj:this.proj,insets:()=>this.covers(),
      onChange:(network,final)=>this.networkChanged(final),onSelect:id=>this.pick(id),onTool:tool=>this.paintTools(tool)});
    this.map.partOf=()=>this.parts?.find(part=>part.name===this.partName);
    this.layMapTools(()=>this.map);
    // The city outlines are open data: their credit goes to the frame's 출처 while the map shows them, never onto the map.
    const link=(href,text)=>h('a',{href,target:'_blank',rel:'noopener',text});
    this.sources=h('p',{class:'rs-sources'},'시군 경계: ',link('https://sgis.kostat.go.kr','통계청 SGIS'),' (공공누리 제1유형), ',
      link('https://github.com/vuski/admdongkor','vuski/admdongkor'),' (',link('https://creativecommons.org/licenses/by/4.0/','CC BY 4.0'),
      '), 2026-07-01, AeroDT 통합 및 단순화');
    this.paint();
  }
  paint(){this.paintBar();this.paintTools();this.paintSide();this.paintStrip();this.paintProfile();}
  paintTools(active=this.map?.tool??'select'){this.paintPalette(TOOLS,active,id=>this.map.setTool(id),this.step==='layout'&&!this.locked);}
  refit(){this.map?.refit?.();}
  covers(){
    const cover=super.covers(),box=this.stage.getBoundingClientRect?.(),low=this.profileBox.hidden?null:this.profileBox.getBoundingClientRect?.();
    if(box?.height&&low?.height)cover.bottom=Math.max(cover.bottom,box.bottom-low.top+12);
    cover.bottom+=24;  // the name of the lowest vertiport stands under it
    return cover;
  }
  credit(){
    if(this.active&&this.backdropReady)showCredits(this.document,'routes',{nodes:[this.sources]});else hideCredits(this.document,'routes');
  }

  async start(){
    this.activate();
    try{
      const land=this.loadBackdrop(),frame=this.host.studioFrame;
      this.options=await this.api.options();this.traffic=clone(this.options.traffic);
      if(this.disposed)return this;
      frame?.loadProgress?.(.35,frame.loadingWords?.pages);
      const last=this.lastDocument;
      if(last)await this.openStudy(last);
      if(this.disposed)return this;
      if(!this.network.vertiports.length&&!this.studyId){this.say('');this.load(starterNetwork());}
      frame?.loadProgress?.(.7,frame.loadingWords?.map);
      // The cover goes when the land lies under the routes; a slow answer does not hold it.
      await this.soon(land);
    }catch(error){this.fail('열기 실패',error);}
    return this;
  }
  soon(work,most=2000){
    let timer=null;
    return Promise.race([work,new Promise(done=>{timer=this.setTimer(done,most);})]).finally(()=>this.clearTimer(timer));
  }
  fail(word,error){const {text,detail}=failure(word,error);this.say(text,'danger',detail||text);}
  async loadBackdrop(){
    try{
      const response=await this.fetch(BOUNDARIES);if(!response.ok)return;
      const features=backdropFrom(await response.json(),this.proj);
      if(!this.disposed){this.map.setBackdrop(features);this.backdropReady=true;this.credit();}
    }catch{/* the map works without outlines */}
  }
  // checks: null while nobody has checked this network yet; it is then asked for. locked: the network that is flown with.
  load(network,checks=null,{studyId=null,locked=false,traffic}={}){
    this.session=Symbol();this.saveFailed=false;
    if(this.checkTimer!==null){this.clearTimer(this.checkTimer);this.checkTimer=null;}this.checkSeq++;
    this.history.reset(knowFixes(network));Object.assign(this,{studyId,locked,checks,result:null,previous:null,stale:false,dirty:false,selected:null});
    this.customFleet=null;this.trafficPages?.clear();
    if(traffic)this.traffic=traffic;
    this.stopPlayback();this.map.selected=null;
    if(this.step==='result')this.step='layout';
    this.map.setReadOnly(locked||this.step!=='layout');
    this.applyOverlay();this.paint();
    if(!checks)this.scheduleCheck();
    this.findParts();this.next(()=>this.map.fit());this.holdBoard(this.map.svg);this.remember(locked?EXISTING:studyId);
  }

  // Areas far apart are chosen at the upper left; the whole of both would be a map of the country.
  findParts(){
    const parts=partsOf(this.network);this.parts=parts.length>1?parts:null;this.partName=this.parts?.[0].name??null;
    this.choice.root.hidden=!this.parts;
    if(this.parts){this.choice.fill([...parts.map(({name})=>({id:name,label:name})),{id:'all',label:'전체'}]);this.choice.set(this.partName);}
  }
  setView(name){this.partName=name;this.choice.set(name);this.map.fit();}
  setStep(step){
    if(this.step===step||(step==='result'&&!this.hasResult))return;
    this.step=step;this.map.setReadOnly(this.locked||step!=='layout');
    if(step!=='result')this.stopPlayback();
    this.selected=null;this.map.selected=null;
    this.applyOverlay();this.paint();this.settle();
  }

  // ---- the bar: what it asks for ------------------------------------------------------------------------------------
  get documentName(){return this.network.name;}
  get stored(){return Boolean(this.studyId);}
  get hasResult(){return Boolean(this.result);}
  undoState(){
    const go=way=>()=>{this.history[way]();this.networkChanged(true);this.map.render();},editing=this.step==='layout'&&!this.locked;
    return {undo:editing&&this.history.canUndo,redo:editing&&this.history.canRedo,back:go('undo'),forward:go('redo')};
  }
  checkList(){return this.checks;}
  showPlace(item){
    const id=item.ids?.[0];if(!id)return;
    this.setStep('layout');this.map.selected=null;this.map.select(id);this.centre(id);this.panel.open();
  }
  // Points outside the criteria that turning them to their traffic puts right: one press.
  checkRows(list){
    const fitted=this.locked?null:this.fitted(list.filter(isCriterion));
    return fitted?['rule',{icon:'route',label:'고치기: 입출항 방향 맞춤',press:()=>this.edit(()=>fitted)}]:[];
  }
  boardKey(event){this.map.onKey(event);}
  helpRows(){
    return [['V, P, N, T','선택, 버티포트, 경유점, 항로'],['누르기','고른 것 놓기'],['차례로 누르기','항로 잇기, 빈 곳은 경유점'],['끌기','버티포트와 경유점 옮기기'],
      ['손잡이 끌기','출항과 입항 방위, Shift는 5° 맞춤 없이'],['Delete','지우기, 항로는 양방향 함께'],['Ctrl Z, Ctrl Y','되돌리기, 다시 하기'],['Ctrl S','저장'],
      ['휠, +, −','확대, 축소'],['0','전체 보기'],['빈 곳 끌기','지도 이동'],['Space','재생, 일시정지'],['Esc','도구 끝내기']];
  }
  // A place picked from a list stands in the middle of what the panel leaves in sight.
  centre(id){this.map.centreOn(id,this.covers());}

  // ---- the network ----------------------------------------------------------------------------------------------------
  pick(id){
    this.selected=id;
    if(this.step==='operate')return;
    this.paintSide();this.paintProfile();this.settle();
    if(id&&this.phone&&this.map.tool==='select')this.panel.open();
  }
  edit(change){const next=change(this.network);if(next===this.network)return;this.history.commit(next);this.networkChanged(true);this.map.render();}
  removeSelected(){
    if(!this.selected||this.step!=='layout'||this.locked)return;
    const id=this.selected;this.selected=null;this.map.selected=null;this.edit(network=>removeItem(network,id));
  }
  networkChanged(final){
    if(this.selected&&!findItem(this.network,this.selected)){this.selected=null;this.map.selected=null;}
    if(final){this.changed();this.scheduleCheck();}else this.paintSide();
  }
  // Anything of the study changed: it is saved in a moment, and what was run before is of another plan.
  changed(){
    if(this.locked)this.dirty=false;else this.touch();
    if(this.result){this.stale=true;this.stopPlayback();}
    this.applyOverlay();this.paint();
  }
  scheduleCheck(){
    if(this.checkTimer!==null)this.clearTimer(this.checkTimer);
    this.checkTimer=this.setTimer(()=>{this.checkTimer=null;void this.runCheck();},this.checkDelayMs);
  }
  async runCheck(){
    const sequence=++this.checkSeq;
    try{const drawn=await this.api.check(this.network);if(sequence!==this.checkSeq||this.disposed)return;this.checks=drawn.checks;}
    catch(error){if(sequence!==this.checkSeq||this.disposed)return;this.checks=[{level:'error',code:'invalid',message:failure('점검 실패',error).text,ids:[]}];}
    this.paintCheck();this.applyOverlay();if(this.step==='layout')this.paintSide();
  }
  get replayActive(){return this.step==='result'&&!!this.result&&!this.stale;}
  applyOverlay(){
    const live=this.replayActive;
    this.map.setOverlay({checks:this.step==='layout'?this.checks??[]:[],load:live?new Map(this.result.links.map(row=>[row.id,row.occupied_fraction??row.peak_utilization])):null,
      aircraft:live?positionsAt(this.result,this.play.t):[],ways:live?waysOf(this.result):null});
  }
  // The network with the points turned to their traffic at every vertiport that has one outside the criteria; nothing when
  // that changes none.
  fitted(outside){
    const network=this.network,ports=new Set(outside.flatMap(item=>item.ids??[]).map(id=>findItem(network,id)?.item.fix?.vertiport).filter(Boolean));
    const next=ports.size?fitFixes(network,ports):network;return next===network?null:next;
  }

  // ---- the panel --------------------------------------------------------------------------------------------------------
  paintSide(){
    if(!this.panel||!this.map)return;
    if(this.step==='operate'){if(this.traffic&&this.options)this.paintPanel('operate','교통',trafficParts(this));}
    else if(this.step==='result')this.paintResult();
    else this.paintChosen();
  }
  renderOperate(){this.paintSide();}
  paintChosen(){
    const network=this.network,found=this.selected&&findItem(network,this.selected);
    if(!found){this.paintPanel('whole','항로망',this.wholeParts(),this.wholeFoot());return;}
    const {kind,item}=found,h=this.h.bind(this),set=changes=>this.edit(n=>updateItem(n,this.selected,changes)),parts=[];
    const name=()=>{const input=h('input',{type:'text',class:'adt-input dp-name',value:item.name,maxLength:80,'aria-label':'이름'});
      input.onchange=()=>{const text=input.value.trim();if(text)set({name:text});else input.value=item.name;};return this.row('이름',input);};
    const altitude=()=>this.numberRow({label:'고도',value:Math.round(item.altitude_m),min:0,max:10000,step:10,unit:'m',onChange:a=>set({altitude_m:a})});
    let title=item.name,removable=true;
    if(kind==='vertiport'){
      const preset=Object.entries(FATO_PRESETS).find(([,p])=>JSON.stringify(p.fatos)===JSON.stringify(item.fatos))?.[0]??'';
      const patterns=(this.options?.network?.patterns??[]).map(p=>({id:p.id,label:p.label??p.id}));
      parts.push(footprint(this,item),this.part(null,null,name(),
        this.numberRow({label:'주기장',value:item.stands,min:1,max:40,unit:'곳',onChange:n=>set({stands:Math.round(n)})}),
        this.pickRow('FATO',[...Object.entries(FATO_PRESETS).map(([id,p])=>({id,label:p.label})),...(preset?[]:[{id:'',label:`직접 구성 ${item.fatos.length}곳`}])],preset,
          id=>{if(id)set({fatos:clone(FATO_PRESETS[id].fatos)});}),
        patterns.length?this.pickRow('형태',patterns,item.pattern,pattern=>set({pattern})):null),
        this.part('방위',null,...this.bearingRows(item)));
    }else if(kind==='node'||kind==='fix'){
      removable=kind==='node';
      if(kind==='fix')title=`${findItem(network,item.fix.vertiport)?.item.name??''} ${item.fix.role==='exit'?'출항점':'입항점'}`;
      parts.push(this.part(null,null,kind==='node'?name():null,altitude()));
    }else{
      title=`${this.nameOf(network,item.from)} – ${this.nameOf(network,item.to)}`;
      parts.push(this.figures([{label:'종류',value:SEGMENT_NAMES[item.segment]},{label:'길이',value:number(distanceM(positionOf(network,item.from),positionOf(network,item.to))/1000,1),unit:'km'}]),
        item.segment==='F'?this.part(null,null,this.slideRow({label:'항로 폭',value:item.width_m??300,min:20,max:5000,step:10,unit:'m',onChange:w=>set({width_m:w})})):null);
    }
    this.paintPanel(this.selected,title,parts,!this.locked&&removable?[button(this.document,{label:'삭제',icon:'trash',title:'삭제 (Delete)',press:()=>this.removeSelected()})]:[]);
    if(this.locked)for(const control of this.panel.body.querySelectorAll('input,select'))control.disabled=true;
  }
  nameOf(network,id){return findItem(network,String(id).startsWith('fato:')?id.split(':')[1]:id)?.item.name??id;}
  wholeParts(){
    const network=this.network,c=countsOf(network),checks=this.checks??[],h=this.h.bind(this);
    const ports=network.vertiports;
    return [this.figures([{label:'버티포트',value:c.vertiports},{label:'항로',value:c.cruise},{label:'길이',value:number(c.km),unit:'km'}]),
      c.cruise?this.part('항로 기준',null,...CRITERIA.map(([label,codes])=>{
        const found=checks.filter(item=>codes.includes(item.code));
        return h('button',{type:'button',class:'dp-verdict',dataset:{tone:found.length?'caution':'ok'},disabled:!found.length,title:found[0]?.message,onclick:()=>this.showPlace(found[0])},
          h('span',{text:label}),h('b',{text:found.length?`${found.length}곳 벗어남`:'충족'}));}),this.repair(checks)):null,
      this.part('버티포트',null,ports.length?pagedRows(this,'ports','버티포트 찾기',ports,v=>v.name+' '+v.id,v=>h('button',{type:'button',class:'dp-item',
        onclick:()=>{this.map.select(v.id);this.centre(v.id);}},h('span',{text:v.name}),h('small',{text:`FATO ${v.fatos.length}, 주기장 ${v.stands}`}))):h('p',{class:'dp-none',text:'버티포트 없음'}))];
  }
  repair(checks){
    const next=this.locked?null:this.fitted(checks.filter(isCriterion));
    return next?button(this.document,{label:'고치기: 입출항 방향 맞춤',icon:'route',kind:'soft',press:()=>this.edit(()=>next)}):null;
  }
  wholeFoot(){
    return this.locked?[button(this.document,{label:'복제해서 설계',icon:'copy',kind:'soft',press:()=>void this.duplicate()})]:
      [button(this.document,{label:'시설에서 추가',icon:'plus',press:()=>void openFacilities(this)})];
  }
  // The bearing of each departure and arrival point; of a facility without them (a stored one) those of the facility.
  bearingRows(v){
    const points=['exit','entry'].map(role=>this.network.nodes.filter(node=>node.fix?.vertiport===v.id&&node.fix.role===role));
    const row=(label,value,change)=>this.slideRow({label,value,min:0,max:359,step:1,unit:'°',onChange:d=>this.edit(n=>change(n,d))});
    return [['출항','departure_deg'],['입항','approach_deg']].flatMap(([label,key],i)=>points[i].length?
      points[i].map((node,k)=>row(points[i].length>1?`${label} ${k+1}`:label,Math.round(bearingDeg(v,node))%360,(n,d)=>turnFix(n,node.id,d))):
      [row(label,Math.round(v[key]),(n,d)=>updateItem(n,v.id,{[key]:d}))]);
  }
  // The heights along the chosen route: under the map while drawing (the strip's place), in the panel beside the replay.
  profile(network){
    const found=this.selected&&findItem(network,this.selected);if(found?.kind!=='link')return null;
    const path=pathThrough(network,this.selected);
    return path?profileChart(this.document,path):null;
  }
  paintProfile(){
    const chart=this.step==='layout'?this.profile(this.network):null;
    this.profileBox.hidden=!chart;this.profileBox.replaceChildren(...(chart?[chart]:[]));
  }

  // ---- 교통 -----------------------------------------------------------------------------------------------------------------
  setTraffic(changes){
    this.traffic={...this.traffic,...changes};
    if(!this.locked)this.touch();
    if(this.result){this.stale=true;this.stopPlayback();}
    this.paintBar();
  }

  // ---- 결과 -----------------------------------------------------------------------------------------------------------------
  async run(){
    if(this.running)return;
    this.running=true;this.paintBar();this.stopPlayback();
    const started=Date.now();
    try{
      const before=this.result?.totals??null,{network,traffic}=this;
      const result=await this.api.analyze({network,traffic});
      if(this.disposed)return;
      if(network!==this.network||traffic!==this.traffic){this.say('실행 중 변경, 다시 실행 필요','caution');return;}
      Object.assign(this,{result,previous:before,stale:false,checks:result.checks});this.play.t=result.replay.start_s;
      soundCue('ntf.done',{elapsedMs:Date.now()-started},this.document);
      this.say('');this.step='';this.setStep('result');this.panel.open();this.playButton.focus?.({preventScroll:true});this.next(()=>this.map.fit());
    }catch(error){this.runFailed(error);}
    finally{this.running=false;if(!this.disposed)this.paintBar();}
  }
  paintResult(){
    const h=this.h.bind(this),result=this.result,doc=this.document;if(!result)return;
    const t=result.totals,was=this.previous,name=id=>this.nameOf(result.network,id),big=text=>h('b',{text}),live=!this.stale;
    const show=id=>{this.map.selected=null;this.map.select(id);this.centre(id);};
    const reasons=(map,unit='편')=>Object.entries(map??{}).filter(([,count])=>count>0).sort((a,b)=>b[1]-a[1]).map(([key,count])=>this.row(REASON_LABELS[key]??key,big(`${number(count)}${unit}`)));
    const lines=(head,...small)=>h('div',{class:'dp-entry'},h('b',{text:head}),...small.filter(Boolean).map(text=>typeof text==='string'?h('small',{text}):text));
    const jump=(label,time)=>time!=null&&live?h('button',{type:'button',class:'dp-time',title:`${label} 시각으로`,onclick:()=>{this.stopPlayback();this.seek(time);this.paintStrip();}},`${label} ${clockOfDay(time,true)}`):null;
    const unresolved=result.unresolved_requests??[],flights=result.replay.flights??[],occupied=row=>row.occupied_fraction??row.peak_utilization;
    const busiest=[...result.links].filter(row=>row.flights>0).sort((a,b)=>occupied(b)-occupied(a)||b.flights-a.flights).slice(0,8);
    const every=Math.max(1,result.delay_bins.reduce((sum,row)=>sum+row.count,0)),layers=result.traffic.altitude_layers??1;
    let missed=null;
    if(t.unmet_passengers){const canceled=unresolved.reduce((sum,r)=>sum+r.passengers,0);
      missed=t.unmet_passenger_reasons??{'미운항편의 여객':canceled,seat_capacity:t.unmet_passengers-canceled};}
    this.paintPanel('result/'+(this.selected??''),'결과',[
      this.doubt(result.checks),
      this.figures([{label:'비행편',value:number(t.completed),unit:'편'},{label:'정시 도착',value:number(t.on_time_pct,1),unit:'%'},{label:'여객',value:number(t.transported_passengers),unit:'명'}]),
      t.unresolved?h('p',{class:'dp-warn',text:`요청 ${number(t.planned)}편 중 미운항 ${number(t.unresolved)}편`}):null,
      ...this.pickedParts(),
      was?this.part('지난 실행과 비교',null,this.row('운항',big(`${number(was.completed)} → ${number(t.completed)}편`)),this.row('정시 도착',big(`${number(was.on_time_pct,1)} → ${number(t.on_time_pct,1)}%`)),
        this.row('출발 지연',big(`${duration(was.departure_delay.mean_s)} → ${duration(t.departure_delay.mean_s)}`))):null,
      this.part('지연과 대기',null,this.row('출발 지연',big(`평균 ${duration(t.departure_delay.mean_s)}`)),
        this.row('공중 대기',big(t.held_flights?`${number(t.held_flights)}편, 평균 ${duration(t.hold.mean_s)}`:'없음')),
        this.row('대기하거나 늦은 편',big(`${number(t.congestion_pct,1)}%`)),this.row('동시 비행 최대',big(`${number(t.peak_airborne)}대`)),this.row('평균 비행 시간',big(duration(t.mean_flight_time_s)))),
      t.unresolved?this.part('미운항 까닭',null,...reasons(t.unresolved_reasons)):null,
      missed?this.fold('missed','못 태운 여객',`${number(t.unmet_passengers)}명`,reasons(missed,'명')):null,
      this.part('시간대별 운항',null,h('div',{class:'vs-legend'},h('span',{class:'vs-legend__item',dataset:{series:'arrival'},text:'착륙'}),h('span',{class:'vs-legend__item',dataset:{series:'departure'},text:'이륙'})),
        hourlyChart(doc,result.hourly.map(row=>({...row,movements:row.arrivals+row.departures})))),
      layers>1?this.part('고도층',null,h('div',{class:'rs-layer-key'},...Array.from({length:layers},(_,i)=>h('span',{dataset:{layer:String(i)},text:`${i+1}층`})))):null,
      this.part('붐비는 항로','점유 시간',busiest.length?usageBars(doc,busiest,{value:occupied,stacked:true,label:row=>`${name(row.from)} – ${name(row.to)}`,note:row=>`${number(row.flights)}편`,onPick:row=>show(row.id)}):h('p',{class:'dp-none',text:'지나간 편 없음'})),
      this.fold('ports','버티포트',`${result.vertiports.length}곳`,[pagedRows(this,'ports-result','버티포트 찾기',[...result.vertiports].sort((a,b)=>b.movements-a.movements),r=>r.name+' '+r.id,
        v=>h('button',{type:'button',class:'dp-item',onclick:()=>show(v.id)},h('span',{text:v.name}),h('small',{text:`${number(v.movements)}회, 출발 지연 ${duration(v.mean_departure_delay_s)}`})))]),
      flights.length?this.fold('flights','비행편',result.replay.truncated?`${number(flights.length)} / ${number(t.completed)}편`:`${number(flights.length)}편`,[pagedRows(this,'flight-log','비행편, 기체, 버티포트 찾기',flights,
        f=>[f.id,f.aircraft_id,f.type_id,name(f.origin),name(f.destination)].join(' '),f=>lines(`${name(f.origin)} → ${name(f.destination)}`,
          `${f.id}, ${f.aircraft_id}, ${number(f.passengers??0)}명${layers>1?`, ${(f.altitude_layer??0)+1}층`:''}`,
          h('div',{class:'dp-times'},jump('지상 이동',f.taxi_out_s),jump('이륙',f.lift_off_s),jump('착륙',f.touchdown_s),jump('주기',f.at_stand_s))))]):null,
      unresolved.length?this.fold('unserved','미운항 요청',`${number(unresolved.length)}편`,[pagedRows(this,'unserved','버티포트, 까닭 찾기',unresolved,
        r=>[r.id,r.origin,r.destination,name(r.origin),name(r.destination),REASON_LABELS[r.reason]].join(' '),r=>lines(`${clockOfDay(r.requested_s)} ${name(r.origin)} → ${name(r.destination)}`,
          `${number(r.passengers)}명, ${REASON_LABELS[r.reason]??r.reason}`))]):null,
      result.fleet?.length?this.fold('fleet','기체',`${number(t.fleet_size)}대`,[pagedRows(this,'fleet-result','기체, 버티포트 찾기',result.fleet,r=>[r.id,r.type_name,name(r.initial_vertiport),name(r.final_vertiport)].join(' '),
        r=>lines(`${r.id}, ${number(r.flights)}편`,`${name(r.initial_vertiport)} → ${name(r.final_vertiport)}, ${r.type_name} ${r.seats}석`))]):null,
      this.fold('pairs','출발지와 도착지',`${result.pairs.length}쌍`,[pagedRows(this,'pairs-result','버티포트 찾기',result.pairs,r=>[r.origin_name,r.destination_name,r.origin,r.destination].join(' '),
        p=>lines(`${p.origin_name} → ${p.destination_name}, ${number(p.flights)}편`,`${number(p.distance_km,1)} km, 비행 ${duration(p.mean_flight_time_s)}, 도착 지연 ${duration(p.mean_arrival_delay_s)}`))]),
      this.fold('delay','도착 지연 분포',null,[usageBars(doc,result.delay_bins,{value:row=>row.count/every,label:row=>row.label,note:row=>`${number(row.count)}편`})]),
      Object.keys(t.delay_reasons??{}).length?this.fold('delays','지연 까닭',null,reasons(t.delay_reasons)):null]);
  }
  // What was pressed on the map or in a list: that vertiport's or that route's own figures, first in the panel.
  pickedParts(){
    this.surfacePreview=null;
    const result=this.result,found=!this.stale&&this.selected?findItem(result.network,this.selected):null;if(!found)return [];
    const big=text=>this.h('b',{text}),open=button(this.document,{label:'설계에서 보기',size:'s',kind:'soft',press:()=>this.showPlace({ids:[this.selected]})});
    if(found.kind==='vertiport'){
      const v=result.vertiports.find(row=>row.id===found.item.id);if(!v)return [];
      this.surfacePreview=footprint(this,found.item,null,result);
      return [this.part(v.name,null,this.surfacePreview,this.row('출발',big(`${number(v.departures)}편, 지연 ${duration(v.mean_departure_delay_s)}`)),
        this.row('도착',big(`${number(v.arrivals)}편${v.held_arrivals?`, 대기 ${number(v.held_arrivals)}편`:''}`)),
        this.row('가장 붐빈 시간',big(`${number(v.peak_hour_movements)}회`)),this.row('FATO 사용률',big(percent(v.fato_utilization))),open)];
    }
    if(found.kind==='link'){
      const l=result.links.find(row=>row.id===found.item.id);if(!l)return [];
      return [this.part(`${this.nameOf(result.network,l.from)} – ${this.nameOf(result.network,l.to)}`,`${number(l.length_m/1000,1)} km`,this.profile(result.network),
        this.row('지나간 편',big(`${number(l.flights)}편 (${number(l.forward)}, ${number(l.backward)})`)),
        this.row('가장 붐빈 시간',big(`${number(l.peak_hour_one_way)}편, 기준 ${number(l.capacity_per_hour)}편`)),l.occupied_fraction==null?null:this.row('점유 시간',big(percent(l.occupied_fraction))),open)];
    }
    return [];
  }

  // ---- the replay ------------------------------------------------------------------------------------------------------------
  span(){return this.replayActive?[this.result.replay.start_s,this.result.replay.end_s]:null;}
  clockText(t){return clockOfDay(t,true);}
  moment(aircraft=this.map.overlay.aircraft){
    const air=aircraft.filter(a=>!a.surface_port);
    return [['비행',String(air.length),'대'],['공중 대기',String(air.filter(a=>a.state==='hold').length),'대'],['지상 이동',String(aircraft.length-air.length),'대']];
  }
  showMoment(){
    if(!this.replayActive)return;
    const aircraft=positionsAt(this.result,this.play.t);
    this.map.setAircraft(aircraft);this.surfacePreview?.updateSurface(this.play.t,aircraft);this.paintMoment(this.moment(aircraft));
  }
  seek(t){const [from,to]=this.span()??[0,0];this.play.t=Math.max(from,Math.min(to,t));this.showMoment();}
  togglePlayback(){
    const was=this.play.playing;
    if(was)this.stopPlayback();else this.startPlayback();this.paintStrip();
    if(this.play.playing!==was)soundCue(was?'ui.off':'ui.on',{},this.document);
  }
  startPlayback(){
    const raf=this.window?.requestAnimationFrame?.bind(this.window);
    if(!this.replayActive||this.play.playing||!raf)return;
    const {start_s,end_s}=this.result.replay;if(this.play.t>=end_s-1)this.play.t=start_s;
    this.play.playing=true;this.play.last=0;
    const tick=now=>{
      if(!this.play.playing||this.disposed)return;
      const elapsed=this.play.last?Math.min(.25,(now-this.play.last)/1000):0;this.play.last=now;this.play.t+=elapsed*this.play.speed;
      if(this.play.t>=end_s){this.play.t=end_s;this.play.playing=false;this.showMoment();this.paintStrip();return;}
      this.showMoment();this.play.frame=raf(tick);
    };
    this.play.frame=raf(tick);
  }
  stopPlayback(){this.play.playing=false;if(this.play.frame!=null)this.window?.cancelAnimationFrame?.(this.play.frame);this.play.frame=null;}

  // ---- opening, saving --------------------------------------------------------------------------------------------------------
  async loadDocuments(){this.studies=(await this.api.studies()).studies;}
  documentGroups(){
    const doc=this.document,h=this.h.bind(this);
    const existing=()=>this.sketch(EXISTING,()=>this.api.existing().then(({network})=>({...network,...partsOf(network)[0]})),'운항 항로망');
    return [{id:'mine',label:'내 설계',none:'내 설계 없음',items:this.studies.map(s=>({id:s.id,name:s.name,note:`버티포트 ${s.vertiports}곳`,current:s.id===this.studyId,
        picture:()=>this.sketch(`${s.id}/${s.updated_at??s.revision??''}`,()=>this.api.study(s.id).then(({study})=>study.network),s.name),open:()=>this.openStudy(s.id)}))},
      {id:'used',label:'운항에 사용',none:'',items:[{id:EXISTING,name:'운항 항로망',note:'보기 전용',current:this.locked,picture:existing,open:()=>this.openStudy(EXISTING)}],
        more:button(doc,{label:'다중 운용에서 편집',icon:'forward',kind:'soft',press:()=>void this.leaveFor('#/uam/design_analysis/operations/multi')})}];
  }
  async leaveFor(route){closeMenu();if(await this.leave())go(route);}
  sketch(key,read,label){
    if(!this.sketches.has(key))this.sketches.set(key,read());
    return this.sketches.get(key).then(network=>networkSketch(this.document,network,label));
  }
  async openStudy(id){
    const session=this.session,current=()=>!this.disposed&&session===this.session;
    try{
      if(id===EXISTING){
        const drawn=await this.api.existing();
        if(current())this.load({...drawn.network,name:'운항 항로망'},drawn.checks,{locked:true,traffic:clone(this.options.traffic)});
        return;
      }
      const {study}=await this.api.study(id);
      if(current())this.load(study.network,study.checks,{studyId:study.id,traffic:study.traffic});
    }catch(error){if(current())this.fail('열기 실패',error);}
  }
  exportRows(){return [...super.exportRows(),{icon:'map',label:'지도용으로 내보내기',press:()=>void this.exportForMap()}];}
  fileBody(){return {network:this.network,traffic:this.traffic};}
  async readFile(body){
    const network=body?.network??body;
    if(!Array.isArray(network?.vertiports)||!Array.isArray(network?.links)||!Array.isArray(network?.nodes))throw Object.assign(new Error('항로망 파일 아님'),{status:0});
    const {checks}=await this.api.check(network);
    this.load(network,checks,{traffic:body.traffic??clone(this.options.traffic)});
  }
  async exportForMap(){try{this.saveFile(this.documentName,await this.api.exported(this.network));}catch(error){this.fail('내보내기 실패',error);}}
  async store(body){return (this.studyId?await this.api.update(this.studyId,body):await this.api.create(body)).study.id;}
  rename(name){if(this.locked)void this.duplicate(name);else this.keepResult(()=>this.edit(n=>({...n,name})));}
  async duplicate(name=`${this.documentName} 복사`){
    if(!await this.leave())return;
    this.session=Symbol();this.studyId=null;this.locked=false;this.map.setReadOnly(this.step!=='layout');
    this.edit(n=>({...n,name}));this.say('복제됨','ok');
  }
  async removeDocument(){
    const gone=this.studyId;await this.api.remove(gone);
    this.studies=this.studies.filter(s=>s.id!==gone);this.load(starterNetwork(),null,{traffic:clone(this.options.traffic)});
  }
  // 새로 만들기: an area of the installed vertiports with its routes, a small example, an empty map, or picked facilities.
  async createNew(){
    if(!await this.leave())return;
    const h=this.h.bind(this),d=this.document,grid=h('div',{class:'adt-tiles dp-new'}),traffic=()=>clone(this.options.traffic);
    const win=dialogWindow(d,{title:'새 항로망',width:'640px',onClose:()=>win.root.remove()});
    const tile=(name,note,picture,press)=>h('button',{type:'button',class:'adt-tile dp-doc',onclick:press},h('span',{class:'dp-doc__picture'},picture),h('span',{text:name}),note?h('small',{text:note}):null);
    const start=async area=>{
      win.close();
      try{
        const drawn=await this.api.importFacilities({source:'active',ids:area.ids,network:null});if(this.disposed)return;
        this.load({...drawn.network,name:`${area.name} 항로망`},drawn.checks,{traffic:traffic()});
      }catch(error){this.fail('열기 실패',error);}
    };
    const paint=()=>grid.replaceChildren(...(this.areas??[]).map(area=>tile(area.name,`버티포트 ${area.ids.length}곳`,area.picture(),()=>void start(area))),
      tile('수도권 예시','버티포트 3곳',networkSketch(d,starterNetwork(),'수도권 예시'),()=>{win.close();this.load(starterNetwork(),null,{traffic:traffic()});}),
      tile('빈 지도',null,this.icon('plus',28),()=>{win.close();this.load(emptyNetwork(),null,{traffic:traffic()});this.map.setTool('vertiport');}));
    paint();win.body.append(grid);
    win.foot.append(button(d,{label:'시설에서 고르기',icon:'search',press:()=>{win.close();void openFacilities(this,{fresh:true});}}));
    win.open();
    if(!this.areas)try{this.areas=areasOf(d,(await this.api.catalog('active')).facilities);paint();}catch(error){this.fail('시설 읽기 실패',error);}
  }

  activate(){this.active=true;this.credit();this.next(()=>{this.map.render(true);this.settle();});}
  deactivate(){this.active=false;this.credit();this.stopPlayback();this.paintStrip();void this.save();}
  destroy(){
    if(this.dirty)void this.save();
    this.disposed=true;this.stopPlayback();this.active=false;this.credit();
    for(const timer of [this.checkTimer,this.noticeTimer,this.saveTimer])if(timer!=null)this.clearTimer(timer);
    this.map.destroy();this.unlay();
  }
}
