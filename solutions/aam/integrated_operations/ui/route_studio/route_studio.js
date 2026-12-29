// The route studio: place vertiports, join them into a route network, then run
// a day of simple traffic over it. Three steps share one map: 항로 설계 (edit),
// 교통 설정 (demand and spacing), 분석 (results and replay). The server
// validates, checks, timetables and stores; this module edits and shows.
//
// The studio frame (design_system/DESIGN.md "바깥과 안"): the document, the steps, the state and the one action stand
// in the frame's bar; the map fills the page; the tools float at its left and the rest are panels over it, shown
// when wanted (shell/scene_panels.js). 교통 설정 is a form laid on the page itself. The map's credits are not on the
// map: they go to the frame's 출처 (shell/scene_credits.js).
import {StudioKit,zoomControls,shortcutHelp,versus,dropSheet,sceneInsets,offerPanel,retitlePanel,failure,askInSheet} from '../studio_kit.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {History,emptyNetwork,starterNetwork,projector,SEOUL,findItem,updateItem,removeItem,countsOf,positionOf,distanceM,
  FATO_PRESETS,clone,isCriterion,placesOutside,fitFixes,knowFixes,turnFix,bearingDeg} from './network_model.js';
import {MapView,TOOLS,backdropFrom} from './map_view.js';
import {footprint,openCatalog} from './facility_catalog.js';
import {positionsAt,clockOfDay,waysOf} from './traffic_playback.js';
import {renderTrafficEditor,disclosure,pagedRows} from './traffic_editor.js';
import {hourlyChart,usageBars,number,duration,percent} from '../vertiport_studio/studio_charts.js';

const BASE='/api/v1/route-studio';
const EXISTING_PRESET='existing';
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
    create:body=>send('POST','/studies',body),update:(id,body)=>send('PUT',`/studies/${encodeURIComponent(id)}`,body)};
}

export const MODES=Object.freeze([{id:'layout',label:'항로 설계'},{id:'operate',label:'교통 설정'},{id:'analysis',label:'분석'}]);
// What a tool does, in its tooltip; the full list is behind "?".
const TOOL_TIPS={select:'끌어서 옮기기, 빈 곳을 끌면 지도 이동',vertiport:'누른 자리에 놓기, 출항점과 입항점이 함께 생김',
  waypoint:'누른 자리에 지점 놓기',connect:'버티포트나 지점을 차례로 눌러 잇기, 빈 곳은 경유 지점, Esc로 끝'};
const FIT_TIP='출항점과 입항점을 이어진 항로 쪽으로 돌리고, 선회 곡선이 들어가는 거리에 배치';
const SEGMENT_NAMES={C:'출항',F:'순항',G:'입항'};
const SPEEDS=[1,10,60,300,900];
const BOUNDARIES='/solutions/aam/integrated_operations/ui/planning/geography/korea_cities_20260701.json';
const REASON_LABELS={no_aircraft:'출발지 기체 부족',destination_full:'도착 주기장 부족',no_route:'연결 항로 없음',
  operating_window:'운영 시간 초과',hold_limit:'공중 대기 한도',aircraft_turnaround:'기체 턴어라운드',
  departure_fato:'출발 FATO',corridor:'회랑 분리',arrival_fato:'도착 FATO',stand:'주기장 대기',
  ground_taxi:'유도로 점유',no_taxi_path:'주기장과 FATO 사이 유도로 단절',seat_capacity:'운항편의 좌석 부족'};
const SURFACE_NAME={saved:'저장된 데크',generated:'패턴으로 생성한 데크',representative:'대표 지상이동 차로'};
const BEARING_TIP='지도의 손잡이를 끌어도 바뀜, 북쪽 0°';
const DRAFT_TIP='이전 초안은 새로 만들기에서 다시 열기';

export class RouteStudio extends StudioKit{
  constructor({document=globalThis.document,window:win=globalThis.window,host,api=createRouteApi(),fetch=globalThis.fetch?.bind(globalThis),
    checkDelayMs=350,setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    super();
    Object.assign(this,{document,window:win,host,api,fetch,checkDelayMs,setTimer,clearTimer});
    this.proj=projector(SEOUL);this.history=new History(emptyNetwork());this.options=null;this.traffic=null;
    this.studyId=null;this.presetId=null;this.studyLoadSeq=0;this.studies=[];this.mode='layout';this.selected=null;this.checks=[];this.result=null;this.stale=false;
    this.dirty=false;this.busy=false;this.checkTimer=null;this.checkSeq=0;this.disposed=false;
    this.active=false;this.backdropReady=false;
    this.play={t:0,playing:false,speed:300,frame:null,last:0};
    this.build();
  }
  get network(){return this.history.present;}
  get studyChoice(){return this.studyId??this.presetId??'';}
  // The page in the studio frame (DESIGN.md "바깥과 안"). In the frame's bar: the document (its name, the saved
  // networks and a new one behind ▾, 저장 시설, 저장) and the three steps beside the title; the panels' buttons, the
  // state, the checks, "?" and 교통 분석 at the end. Under the bar the map fills the page; the drawing tools float at its
  // left, zoom at its bottom right, and the rest are panels over it. Without the frame (a test's bare host) the same
  // parts stand in a bar of the page's own.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'vs-root rs-root',dataset:{mode:this.mode}});
    this.root.addEventListener?.('keydown',event=>{if(event.key==='Escape'&&!this.helpPanel.hidden)this.helpPanel.close?.();});
    this.nameInput=h('input',{class:'vs-name',type:'text',maxLength:80,'aria-label':'항로망 이름',title:'항로망 이름',
      onchange:()=>this.edit(n=>({...n,name:this.nameInput.value.trim()||'새 항로망'}))});
    this.studySelect=h('select',{class:'vs-select','aria-label':'항로 환경 불러오기',onchange:()=>void this.openStudy(this.studySelect.value)});
    this.newButton=this.button('',{icon:'down',quiet:true,title:'열기와 새로 만들기',onclick:()=>this.toggleNew()});
    // 프리셋: an area of the installed vertiports (서울권, 울산권) with their departure and arrival paths and routes, in one
    // press; or vertiports picked one by one from a stored source (facility_catalog.js).
    this.catalogButton=this.button('프리셋',{icon:'map',quiet:true,onclick:()=>void openCatalog(this),title:'권역 프리셋, 저장 시설과 항로 가져오기'});
    this.catalogButton.className+=' vs-doc__preset';
    this.catalogPanel=h('section',{class:'rs-catalog',hidden:true,'aria-label':'프리셋'});
    this.catalogPanel.onkeydown=e=>{if(e.key==='Escape'){this.catalogPanel.hidden=true;this.catalogButton.focus?.();}};
    this.saveButton=this.button('저장',{icon:'save',quiet:true,onclick:()=>void this.save()});
    this.status=h('span',{class:'adt-chip vs-status',role:'status'});
    this.checkChip=h('span',{class:'adt-chip vs-check-chip',hidden:true});
    this.modes=h('div',{class:'adt-seg vs-modes',role:'group','aria-label':'작업 단계'});
    for(const mode of MODES)this.modes.append(h('button',{type:'button',title:mode.label,dataset:{mode:mode.id},onclick:()=>this.setMode(mode.id)},...this.words(mode.label)));
    this.runButton=this.button('교통 분석',{icon:'start',primary:true,onclick:()=>void this.analyze()});
    [this.helpButton,this.helpPanel]=shortcutHelp(this.document,()=>this.helpRows());
    // 열기 and 새로 만들기: a sheet under ▾, inside the page.
    this.newPanel=h('section',{class:'vs-doc-menu',role:'dialog','aria-label':'열기와 새로 만들기'});
    this.docMenu=dropSheet({document:this.document,button:this.newButton,panel:this.newPanel,host:this.root,onOpen:()=>this.renderNew()});

    // The scene: the map, its own tools (the replay's altitude layers) at its top left, the drawing tools at its left.
    this.body=h('div',{class:'vs-body'});
    this.tools=h('div',{class:'vs-tools',role:'toolbar','aria-label':'그리기 도구','aria-orientation':'vertical'});
    this.board=h('div',{class:'vs-board'});
    this.coords=h('span',{class:'vs-coords','aria-hidden':'true'});
    this.layerKey=h('div',{class:'rs-layer-key',hidden:true,role:'group','aria-label':'재생 기체의 순항 고도층'});
    this.sceneTools=h('div',{class:'vs-scene-tools'},this.layerKey);
    this.playbar=h('div',{class:'vs-transport'});
    this.inspector=h('div',{class:'vs-inspector'});this.checkList=h('div',{class:'vs-checks'});this.steps=h('ol',{class:'rs-steps','aria-label':'설계 순서'});
    this.operatePane=h('section',{class:'vs-form rs-form vs-form--traffic',dataset:{pane:'operate'},'aria-label':'교통 설정'});
    this.analysisPane=h('section',{class:'vs-results',dataset:{pane:'analysis'}});
    // 교통 설정 has no picture: its form stands on the page itself, no box round it.
    this.page=h('div',{class:'vs-page'},this.operatePane);
    this.map=new MapView({document:this.document,host:this.board,history:this.history,proj:this.proj,insets:()=>this.insets(),
      onChange:(network,final)=>this.changed(final),onSelect:id=>{this.selected=id;this.renderInspector();this.renderTools();this.renderPicked(true);this.reveal(id);},
      onTool:tool=>this.renderTools(tool),
      onCursor:point=>{this.coords.textContent=point?`${point.latitude.toFixed(4)}°, ${point.longitude.toFixed(4)}°`:'';}});
    this.zoom=zoomControls(this.document,this.map);
    this.body.append(this.board,this.sceneTools,this.tools,h('div',{class:'vs-corner'},this.coords,this.zoom),this.catalogPanel);

    // The panels: each step has its own set, and only the step in sight shows them and their buttons.
    this.togglesBox=h('div',{class:'vs-panel-sets'});
    this.layoutPanels=this.panelSet('routes_layout');
    this.inspectorPanel=this.layoutPanels.add({id:'inspector',title:'항로망',icon:'network',dock:'right',open:true,
      body:h('div',{class:'vs-inspect'},this.inspector,this.checkList)});
    this.analysisPanels=this.panelSet('routes_analysis');
    this.analysisPanels.add({id:'results',title:'분석 결과',icon:'chart',dock:'right',open:true,body:this.analysisPane});
    this.analysisPanels.add({id:'transport',title:'재생',icon:'play',dock:'bottom',open:true,body:this.playbar,width:'760px'});

    this.divider=h('span',{class:'adt-bar-divider vs-frame__divider','aria-hidden':'true'});
    this.frameViews=h('div',{class:'vs-frame vs-frame__views'},
      h('div',{class:'vs-doc'},this.nameInput,this.newButton,this.saveButton,this.catalogButton),this.modes);
    this.frameTools=h('div',{class:'vs-frame vs-frame__tools'},this.togglesBox,this.divider,h('span',{class:'vs-status-room'},this.status),this.checkChip,this.helpButton,
      h('div',{class:'vs-frame__primary'},this.runButton));
    if(frame){frame.scene();frame.views.append(this.frameViews);frame.tools.append(this.frameTools);}
    else this.root.append(h('header',{class:'vs-bar'},this.frameViews,h('span',{class:'vs-bar__spacer'}),this.frameTools));
    this.frameNodes=frame?[this.frameViews,this.frameTools]:[];
    this.root.append(this.body,this.page,this.newPanel,this.helpPanel);
    this.host.append(this.root);
    // The city outlines are open data: their credit goes to the frame's 출처 while the map shows them, never onto the map.
    const link=(href,text)=>h('a',{href,target:'_blank',rel:'noopener',text});
    this.sources=h('p',{class:'rs-sources'},'시군 경계: ',link('https://sgis.kostat.go.kr','통계청 SGIS'),' (공공누리 제1유형), ',
      link('https://github.com/vuski/admdongkor','vuski/admdongkor'),' (',link('https://creativecommons.org/licenses/by/4.0/','CC BY 4.0'),
      '), 2026-07-01, AeroDT 통합 및 단순화');
    this.renderTools('select');this.renderAll();
    this.resize=()=>{this.place();if(this.map.view.fitted)this.map.fit();else this.map.render(true);};
    this.window?.addEventListener?.('resize',this.resize);
    this.watchDocks();
  }
  // One step's panels: their docks over the map, their buttons in the bar.
  panelSet(page){
    const set=new ScenePanels({document:this.document,host:this.body,toggles:this.togglesBox,page,sceneTools:true});
    set.group.className+=' vs-panel-toggles';
    return set;
  }
  get panels(){return this.mode==='layout'?this.layoutPanels:this.mode==='analysis'?this.analysisPanels:null;}
  // What of the map the floating parts cover; the network is fitted into the rest.
  insets(){return sceneInsets(this.body,{tools:this.mode==='layout'?this.tools:null,panels:this.panels,topRow:this.layerKey.hidden?null:this.sceneTools});}
  // A panel opened or closed: a map that the operator has not moved since it was fitted is fitted again.
  watchDocks(){
    const Observer=this.window?.MutationObserver;if(!Observer)return;
    const settle=()=>{
      if(this.refitFrame!=null)return;
      this.refitFrame=(this.window.requestAnimationFrame??(fn=>fn()))(()=>{this.refitFrame=null;if(!this.disposed){this.place();this.map.refit();}});
    };
    this.dockWatch=new Observer(settle);
    for(const set of [this.layoutPanels,this.analysisPanels])
      this.dockWatch.observe(set.root,{attributes:true,attributeFilter:['data-left','data-right','data-bottom']});
    // On a phone the map takes its size after the page opens, and in its sheet what the panels cover changes with what
    // they hold (a chosen vertiport's fields, the results).
    const Sizes=this.window?.ResizeObserver;if(!Sizes)return;
    this.dockSize=new Sizes(()=>{if(this.panels?.phone?.())settle();});
    for(const node of [this.body,this.layoutPanels.root,this.analysisPanels.root])this.dockSize.observe(node);
  }
  // A phone held upright keeps every panel in one sheet along the map's foot (shell/scene_panels.js sheet()), and a
  // phone's sidebar keeps a credit line at the bottom left (--app-credit-room). The map's own parts stay clear of them:
  // the zoom rides on the sheet's top edge (--vs-sheet), the tool column reaches down to it, a column too short for its
  // tools stands them in two, and the scale bar stands above the sheet and the credit line, beside the column.
  place(){
    const set=this.panels,phone=Boolean(set?.phone?.()),sheet=set?.sheet?.()?sceneInsets(this.body,{panels:set}).bottom:0;
    const credit=Number.parseFloat(this.window?.getComputedStyle?.(this.body)?.getPropertyValue?.('--app-credit-room'))||0;
    this.body.style?.setProperty?.('--vs-sheet',`${Math.round(sheet)}px`);
    const tools=this.tools;
    if(tools&&!tools.hidden&&tools.dataset){tools.dataset.columns='1';if(tools.scrollHeight>tools.clientHeight+1)tools.dataset.columns='2';}
    const column=phone&&tools&&!tools.hidden?tools.getBoundingClientRect?.():null,body=this.body.getBoundingClientRect?.();
    const foot=Math.round(Math.max(sheet,credit)),left=column?.width&&body?Math.round(column.right-body.left):0;
    if(this.map&&(this.map.foot!==foot||this.map.footLeft!==left)){this.map.foot=foot;this.map.footLeft=left;this.map.render();}
  }
  // On a phone one panel holds the sheet: what is chosen on the map brings up its inspector there, as a phone's map
  // brings up the card of what was tapped (the room's choice, not remembered).
  reveal(id){
    const set=this.layoutPanels;
    if(id&&this.mode==='layout'&&set?.phone?.()&&!set.isOpen('inspector'))set.set('inspector',true,{save:false});
  }
  // A place picked from a list stands in the middle of what the panels leave in sight; on a phone the sheet covers the
  // map's middle.
  centre(id){this.map.centreOn(id,this.panels?.phone?.()?this.insets():null);}
  // A two-word name whose second word gives way on a narrow bar; the whole name stays in the tooltip.
  words(label){
    const [first,...rest]=String(label).split(' ');
    return rest.length?[this.h('span',{text:first}),this.h('span',{class:'vs-more',text:` ${rest.join(' ')}`})]:[label];
  }
  // The map's outlines and their credit: in the frame's 출처 while the map is in sight with its outlines drawn
  // (not on the 교통 설정 form, which shows no map).
  credit(){
    if(this.active&&this.backdropReady&&this.mode!=='operate')showCredits(this.document,'routes',{nodes:[this.sources]});
    else hideCredits(this.document,'routes');
    // On a phone the credit line comes and goes with them, and the scale bar keeps above it.
    if(!this.disposed)this.place();
  }
  helpRows(){
    const view=[['휠, +, −','확대, 축소'],['0','전체 보기'],['빈 곳 끌기','지도 이동']];
    if(this.mode!=='layout')return [['지도',null],...view];
    return [['지도',null],['V, P, N, L','선택, 버티포트, 지점, 항로 연결'],['누르기','고른 것 놓기'],['차례로 누르기','항로 잇기, 빈 곳은 경유 지점'],
      ['끌기','버티포트나 지점 옮기기'],['손잡이 끌기','출항과 입항 방위, Shift는 5° 맞춤 없이'],['Delete','지우기, 버티포트 사이 항로는 양방향 함께'],
      ['Ctrl + Z, Ctrl + Y','되돌리기, 다시 하기'],...view,['Esc','도구 끝내기']];
  }
  async start(){
    this.activate();
    try{
      this.options=await this.api.options();this.traffic=clone(this.options.traffic);
      await this.refreshStudies();
      this.load(starterNetwork(),[]);this.scheduleCheck();
      void this.loadBackdrop();
    }catch(error){this.fail('열기 실패',error);}
    return this;
  }
  fail(word,error){const {text,detail}=failure(word,error);this.say(text,'danger',detail||text);}
  async loadBackdrop(){
    try{
      const response=await this.fetch(BOUNDARIES);if(!response.ok)return;
      const features=backdropFrom(await response.json(),this.proj);
      if(!this.disposed){this.map.setBackdrop(features);this.backdropReady=true;this.credit();}
    }catch{/* the map works without outlines */}
  }
  // The status chip in the tool bar: a short word, the whole message in its tooltip. Empty hides it.
  say(text,level='',tip=text){this.status.textContent=text;this.status.dataset.level=level;this.status.title=tip;}
  load(network,checks=[],{studyId=null,presetId=null,traffic}={}){
    this.studySession=Symbol();
    if(this.checkTimer!==null){this.clearTimer(this.checkTimer);this.checkTimer=null;}this.checkSeq++;
    this.history.reset(knowFixes(network));this.studyId=studyId;this.checks=checks;this.result=null;this.stale=false;this.dirty=false;this.selected=null;
    this.presetId=presetId;this.studySelect.value=this.studyChoice;
    this.customFleet=null;this.trafficPages?.clear();this.trafficSections?.clear();
    if(traffic)this.traffic=traffic;
    this.stopPlayback();this.map.selected=null;this.map.setOverlay({checks});
    this.nameInput.value=network.name;this.renderAll();
    (this.window?.requestAnimationFrame??(fn=>fn()))(()=>this.map.fit());
  }
  renderAll(){this.renderModes();this.renderSteps();this.renderInspector();this.renderChecks();this.renderOperate();this.renderAnalysis();}

  setMode(mode){
    if(this.mode===mode)return;
    this.mode=mode;this.root.dataset.mode=mode;this.map.setReadOnly(mode!=='layout');
    this.catalogPanel.hidden=true;this.catalogButton.hidden=mode!=='layout';this.helpPanel.close?.();this.closeNew();
    if(mode==='operate')this.renderOperate();
    if(mode!=='analysis')this.stopPlayback();
    if(mode!=='layout'){this.selected=null;this.map.selected=null;}
    this.renderModes();this.renderInspector();this.applyOverlay();this.renderPlaybar();this.credit();
    (this.window?.requestAnimationFrame??(fn=>fn()))(()=>{this.place();this.map.fit();});
  }
  renderModes(){
    const mode=this.mode;
    for(const button of this.modes.children)button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
    for(const [set,owner] of [[this.layoutPanels,'layout'],[this.analysisPanels,'analysis']])if(set)set.root.hidden=set.group.hidden=mode!==owner;
    if(this.divider)this.divider.hidden=mode==='operate';
    this.tools.hidden=mode!=='layout';
  }
  renderTools(active=this.map?.tool??'select'){
    const act=(icon,label,run,disabled)=>this.h('button',{type:'button',class:'vs-tool vs-tool--action',title:label,'aria-label':label,disabled,onclick:run},this.icon(icon,20));
    this.tools.replaceChildren(...TOOLS.map(tool=>this.h('button',{type:'button',class:'vs-tool',title:`${tool.label} (${tool.key.toUpperCase()}): ${TOOL_TIPS[tool.id]??''}`,
      'aria-label':tool.label,'aria-pressed':String(tool.id===active),onclick:()=>this.map.setTool(tool.id)},this.icon(tool.icon,20),this.h('span',{text:tool.label}))),
      this.h('span',{class:'vs-tools__rule'}),
      act('undo','되돌리기 (Ctrl+Z)',()=>{this.history.undo();this.changed(true);this.map.render();},!this.history.canUndo),
      act('redo','다시 하기 (Ctrl+Y)',()=>{this.history.redo();this.changed(true);this.map.render();},!this.history.canRedo),
      act('fit','항로망 전체 보기 (0)',()=>this.map.fit()),act('trash','선택한 것 지우기 (Delete)',()=>this.removeSelected(),!this.selected));
  }
  // The four things to do, in order, each ticked when the drawing has it. They head the network overview,
  // and carry its counts.
  renderSteps(){
    const c=countsOf(this.network),network=this.network;
    const open=network.vertiports.filter(v=>!(network.links.some(l=>l.from.startsWith(`fato:${v.id}:`))&&
      network.links.some(l=>l.to.startsWith(`fato:${v.id}:`)))).length;
    const fixed=network.vertiports.length>0&&!open,outside=placesOutside(this.checks);
    const rows=[['버티포트',c.vertiports>=2,`${c.vertiports}곳`+(c.waypoints?`, 지점 ${c.waypoints}`:''),'vertiport'],
      ['입출항 경로',fixed,network.vertiports.length?(fixed?'모두 있음':`${open}곳 없음`):'—','select'],
      ['항로 연결',c.cruise>0&&!this.checks.some(item=>item.code.startsWith('no_route')||item.code==='nothing_connected'),
        c.cruise?`${c.cruise}구간, ${c.km} km`:'없음','connect'],
      ['항로 기준',c.cruise>0&&!outside,c.cruise?(outside?`${outside}곳 기준 밖`:'충족'):'—','select']];
    this.steps.replaceChildren(...rows.map(([label,done,note,tool],index)=>this.h('li',{class:'rs-step',dataset:{done:String(done)}},
      this.h('button',{type:'button',class:'rs-step__button',title:done?label:`${label}, ${TOOLS.find(t=>t.id===tool)?.label??''} 도구`,
        onclick:()=>{if(this.mode==='layout')this.map.setTool(tool);}},
        this.h('span',{class:'rs-step__index',text:done?'✓':String(index+1)}),this.h('span',{class:'rs-step__label',text:label}),
        this.h('span',{class:'rs-step__note',text:note})))));
  }

  edit(change){const next=change(this.network);if(next===this.network)return;this.history.commit(next);this.changed(true);this.map.render();}
  removeSelected(){
    if(!this.selected||this.mode!=='layout')return;
    const id=this.selected;this.selected=null;this.map.selected=null;this.edit(network=>removeItem(network,id));
  }
  changed(final){
    if(this.selected&&!findItem(this.network,this.selected)){this.selected=null;this.map.selected=null;}
    this.renderInspector();
    if(!final)return;
    this.dirty=true;if(this.result)this.stale=true;this.nameInput.value=this.network.name;
    this.renderTools();this.renderModes();this.renderSteps();this.renderAnalysis();this.applyOverlay();this.scheduleCheck();
    this.say(this.studyId?'미저장':'');
  }
  scheduleCheck(){
    if(this.checkTimer!==null)this.clearTimer(this.checkTimer);
    this.checkTimer=this.setTimer(()=>{this.checkTimer=null;void this.runCheck();},this.checkDelayMs);
  }
  async runCheck(){
    const sequence=++this.checkSeq;
    try{const drawn=await this.api.check(this.network);if(sequence!==this.checkSeq||this.disposed)return;this.checks=drawn.checks;}
    catch(error){if(sequence!==this.checkSeq||this.disposed)return;this.checks=[{level:'error',code:'invalid',message:failure('점검 실패',error).text,ids:[]}];}
    this.renderChecks();this.renderSteps();this.applyOverlay();
  }
  applyOverlay(){
    const live=this.mode==='analysis'&&this.result&&!this.stale;
    const load=live?new Map(this.result.links.map(row=>[row.id,row.occupied_fraction??row.peak_utilization])):null;
    this.map.setOverlay({checks:this.mode==='layout'?this.checks:[],load,aircraft:live?positionsAt(this.result,this.play.t):[],ways:live?waysOf(this.result):null});
    const layers=live?this.result.traffic.altitude_layers:0;
    this.layerKey.hidden=!(layers>1);
    if(layers>1)this.layerKey.replaceChildren(...Array.from({length:layers},(_,i)=>
      this.h('span',{dataset:{layer:String(i)},text:`${i+1}층` })));
  }

  // The panel's head names what is chosen (항로망 전체, 김포공항 · 버티포트); the body holds its fields, then 지우기.
  renderInspector(){
    const h=this.h.bind(this),network=this.network,found=this.selected&&findItem(network,this.selected),editable=this.mode==='layout';
    const set=changes=>this.edit(n=>updateItem(n,this.selected,changes));
    let removable=false;
    const head=(title,kind,canRemove=true,tip)=>{
      retitlePanel(this.inspectorPanel,title,kind??'');
      if(this.inspectorPanel?.meta)this.inspectorPanel.meta.title=tip??'';
      removable=Boolean(found&&editable&&canRemove);return null;
    };
    const tip=(node,text)=>{node.title=text;return node;};
    const rows=[];
    if(!found){
      rows.push(head('항로망 전체'),this.steps,
        // Every vertiport, to pick one without hunting for it on the map.
        network.vertiports.length?h('h4',{class:'adt-section-title',text:'버티포트'}):null,
        network.vertiports.length?pagedRows(this,'layout-ports','지도에서 버티포트 찾기',network.vertiports,v=>v.name+' '+v.id,v=>h('button',{type:'button',class:'rs-list__row',
          onclick:()=>{this.selected=v.id;this.map.select(v.id);this.centre(v.id);}},
          h('span',{class:'rs-list__name',text:v.name}),h('span',{class:'rs-list__note',text:`주기장 ${v.stands}, FATO ${v.fatos.length}`}))):null);
    }else if(found.kind==='vertiport'){
      const v=found.item,preset=Object.entries(FATO_PRESETS).find(([,p])=>JSON.stringify(p.fatos)===JSON.stringify(v.fatos))?.[0]??'';
      const patterns=(this.options?.network?.patterns??[]).map(p=>({id:p.id,label:p.label??p.id}));
      rows.push(head(v.name,'버티포트'),footprint(this,v),this.field('이름',this.textInput(v.name,{label:'버티포트 이름',onChange:name=>set({name})})),
        this.field('주기장',this.numberInput(v.stands,{min:1,max:40,label:'주기장 수',onChange:n=>set({stands:Math.round(n)})}),'개'),
        this.field('FATO',this.dropdown([...Object.entries(FATO_PRESETS).map(([id,p])=>({id,label:p.label})),...(preset?[]:[{id:'',label:`직접 구성 ${v.fatos.length}개`}])],
          preset,id=>{if(id)set({fatos:clone(FATO_PRESETS[id].fatos)});},'FATO 구성')),
        patterns.length?this.field('유형',this.dropdown(patterns,v.pattern,pattern=>set({pattern}),'버티포트 유형')):null,
        ...this.bearingFields(v).map(field=>tip(field,BEARING_TIP)));
    }else if(found.kind==='node'||found.kind==='fix'){
      const n=found.item;
      rows.push(head(n.name,found.kind==='fix'?(n.fix.role==='exit'?'출항점':'입항점'):'지점',found.kind==='node',found.kind==='fix'?'버티포트 방위를 따라 움직임':undefined),
        found.kind==='node'?this.field('이름',this.textInput(n.name,{label:'지점 이름',onChange:name=>set({name})})):null,
        this.field('고도',this.numberInput(Math.round(n.altitude_m),{min:0,max:10000,step:10,label:'고도',onChange:a=>set({altitude_m:a})}),'m'));
    }else{
      const l=found.item,a=positionOf(network,l.from),b=positionOf(network,l.to),name=id=>findItem(network,id.startsWith('fato:')?id.split(':')[1]:id)?.item.name??id;
      rows.push(head(`${name(l.from)} – ${name(l.to)}`,SEGMENT_NAMES[l.segment]),
        h('p',{class:'vs-note',text:`길이 ${number(distanceM(a,b)/1000,1)} km, ${l.segment==='F'?'양방향':'한 방향'}`}),
        l.segment==='F'?this.field('회랑 폭',this.numberInput(l.width_m??300,{min:20,max:5000,step:10,label:'회랑 폭',onChange:w=>set({width_m:w})}),'m'):null);
    }
    if(removable)rows.push(h('div',{class:'vs-inspect__actions'},this.button('지우기',{icon:'trash',quiet:true,title:'지우기 (Delete)',onclick:()=>this.removeSelected()})));
    this.inspector.replaceChildren(...rows.filter(Boolean));
    if(!editable)for(const control of this.inspector.querySelectorAll?.('input,select,button')??[])control.disabled=true;
  }
  // The bearing of each departure and arrival point; of a facility without them (a stored one) those of the facility.
  bearingFields(v){
    const points=['exit','entry'].map(role=>this.network.nodes.filter(node=>node.fix?.vertiport===v.id&&node.fix.role===role));
    const input=(name,side,value,change)=>this.field(name,this.numberInput(value,{min:0,max:359,step:5,label:`${side} 쪽 방위`,onChange:d=>this.edit(n=>change(n,d))}),'°');
    return [['출항 방위','나가는','departure_deg'],['입항 방위','들어오는','approach_deg']].flatMap(([name,side,key],i)=>points[i].length?
      points[i].map((node,k)=>input(points[i].length>1?`${name} ${k+1}`:name,side,Math.round(bearingDeg(v,node))%360,(n,d)=>turnFix(n,node.id,d))):
      [input(name,side,Math.round(v[key]),(n,d)=>updateItem(n,v.id,{[key]:d}))]);
  }
  // The checks as one chip in the tool bar; the items themselves, to jump to, in the panel.
  renderCheckChip(){
    const chip=this.checkChip;if(!chip)return;
    const list=this.checks,errors=list.filter(item=>item.level==='error').length;
    // On a narrow bar the chip keeps its count and drops the word 점검 (the whole of it stays in the tooltip).
    chip.hidden=false;chip.replaceChildren(this.h('span',{class:'vs-more',text:'점검 '}),list.length?`${list.length}건`:'통과');
    chip.dataset.tone=errors?'danger':list.length?'caution':'ok';
    chip.title=list.length?list.slice(0,8).map(item=>item.message).join('\n'):'모든 버티포트가 항로로 이어짐';
  }
  renderChecks(){
    const h=this.h.bind(this);
    this.renderCheckChip();
    if(!this.checks.length){this.checkList.replaceChildren();return;}
    const group=(title,items,...more)=>items.length?[h('h3',{class:'adt-section-title vs-checks__title',text:title}),
      ...items.slice(0,30).map(item=>h('button',{type:'button',class:'vs-checks__item',dataset:{level:item.level},text:item.message,
        onclick:()=>{if(item.ids?.[0]){this.selected=item.ids[0];this.map.select(item.ids[0]);}}})),...more]:[];
    const outside=this.checks.filter(isCriterion),fitted=outside.length&&this.mode==='layout'?this.fitted(outside):null;
    this.checkList.replaceChildren(...group('점검 항목',this.checks.filter(item=>!isCriterion(item))),
      ...group('항로 기준',outside,...(fitted?[h('div',{class:'vs-inspect__actions'},this.button('이착륙 방향 맞춤',{icon:'route',title:FIT_TIP,onclick:()=>this.edit(()=>fitted)}))]:[])));
  }
  // The network with the points turned to their traffic at every vertiport that has one outside the criteria; nothing when
  // that changes none.
  fitted(outside){
    const network=this.network,ports=new Set(outside.flatMap(item=>item.ids??[]).map(id=>findItem(network,id)?.item.fix?.vertiport).filter(Boolean));
    const next=ports.size?fitFixes(network,ports):network;return next===network?null:next;
  }

  // ▾ beside the name: the saved networks and the existing environment to open, and a new one or a kept draft.
  toggleNew(){
    this.catalogPanel.hidden=true;
    if(this.docMenu)this.docMenu.toggle();else this.newPanel.hidden=!this.newPanel.hidden;
  }
  closeNew(){if(this.docMenu)this.docMenu.close();else if(this.newPanel)this.newPanel.hidden=true;}
  renderNew(){
    const h=this.h.bind(this);
    const ask=make=>{this.closeNew();void make();};
    const startNew=(network,checks)=>{
      const hadDraft=this.dirty;this.keepCatalogDraft();
      this.load(network,checks,{traffic:clone(this.options.traffic)});
      return hadDraft;
    };
    const opened=hadDraft=>this.say(hadDraft?'초안 보관':'',hadDraft?'info':'',DRAFT_TIP);
    // The existing environment is one of the choices to open; it is not offered twice.
    const fresh=[
      this.button('수도권 예시',{onclick:()=>ask(()=>{const hadDraft=startNew(starterNetwork(),[]);this.scheduleCheck();opened(hadDraft);})}),
      this.button('빈 지도',{quiet:true,onclick:()=>ask(()=>{const hadDraft=startNew(emptyNetwork(),[]);this.scheduleCheck();opened(hadDraft);})}),
      ...(this.catalogDrafts??[]).map(draft=>this.button(`초안 열기: ${draft.network.name}`,{quiet:true,onclick:()=>{
        this.catalogDrafts=this.catalogDrafts.filter(d=>d!==draft);
        this.keepCatalogDraft();this.load(draft.network,[],draft);this.dirty=true;this.scheduleCheck();
        this.closeNew();this.say('초안 열림','info');
      }}))];
    // A network not opened (the question left unanswered) is not shown as the one open.
    this.studySelect.value=this.studyChoice;
    this.newPanel.replaceChildren(
      h('section',{class:'vs-doc-menu__part'},h('h3',{class:'adt-section-title',text:'열기'}),this.studySelect),
      h('section',{class:'vs-doc-menu__part'},h('h3',{class:'adt-section-title',text:'새 항로망'}),h('div',{class:'vs-doc-menu__actions'},...fresh)));
  }
  keepCatalogDraft(){
    if(this.dirty)(this.catalogDrafts??=[]).push({network:clone(this.network),traffic:clone(this.traffic),
      studyId:this.studyId,presetId:this.presetId});
  }
  async refreshStudies(){
    this.studies=(await this.api.studies()).studies;
    this.studySelect.replaceChildren(this.h('option',{value:'',text:'항로 환경 불러오기'}),
      this.h('option',{value:EXISTING_PRESET,text:'기존 시뮬레이션 환경'}),
      ...this.studies.map(s=>this.h('option',{value:s.id,text:`${s.name}, 버티포트 ${s.vertiports}`})));
    this.studySelect.value=this.studyChoice;
  }
  async openStudy(id,asked=false){
    const preset=id===EXISTING_PRESET;
    // With unsaved changes a saved network is asked for in the sheet, under the list, never in a browser dialog.
    if(id&&!preset&&this.dirty&&!asked){
      askInSheet(this,this.newPanel,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',onYes:()=>void this.openStudy(id,true),
        onNo:()=>{this.studySelect.value=this.studyChoice;}});
      return;
    }
    const sequence=++this.studyLoadSeq,session=this.studySession;
    const current=()=>!this.disposed&&sequence===this.studyLoadSeq&&session===this.studySession;
    if(!id){this.studySelect.value=this.studyChoice;return;}
    try{
      if(preset){
        this.say('읽는 중','info');
        const drawn=await this.api.existing();
        if(!current())return;
        const hadDraft=this.dirty;
        this.keepCatalogDraft();
        this.load(drawn.network,drawn.checks,{presetId:EXISTING_PRESET,traffic:clone(this.options.traffic)});
        this.catalogPanel.hidden=true;this.closeNew();
        this.say('기존 시뮬레이션 환경 사본','info',hadDraft?`기존 시뮬레이션 환경 사본, ${DRAFT_TIP}`:'기존 시뮬레이션 환경 사본');
        return;
      }
      const {study}=await this.api.study(id);
      if(!current())return;
      this.load(study.network,study.checks,{studyId:study.id,traffic:study.traffic});
      this.say('');this.closeNew();
    }catch(error){
      if(!current())return;
      this.studySelect.value=this.studyChoice;this.fail('열기 실패',error);
    }
  }
  async save(){
    if(this.busy)return;this.busy=true;this.saveButton.disabled=true;
    try{
      const body={network:this.network,traffic:this.traffic};
      const session=this.studySession;
      const {study}=this.studyId?await this.api.update(this.studyId,body):await this.api.create(body);
      if(this.disposed||session!==this.studySession)return;
      this.studyId=study.id;this.dirty=body.network!==this.network||body.traffic!==this.traffic;
      await this.refreshStudies();
      if(session===this.studySession)this.say(this.dirty?'미저장':'저장됨',this.dirty?'':'ok');
    }catch(error){this.fail('저장 실패',error);}
    finally{this.busy=false;this.saveButton.disabled=false;}
  }
  async exportExisting(){
    try{
      const body=await this.api.exported(this.network),blob=new Blob([JSON.stringify(body,null,2)],{type:'application/json'});
      const link=this.h('a',{href:URL.createObjectURL(blob),download:`${this.network.name}.json`});
      this.root.append(link);link.click();link.remove();this.say('내려받음','ok','기존 형식 파일로 내려받음');
    }catch(error){this.fail('내려받기 실패',error);}
  }

  setTraffic(changes){
    this.traffic={...this.traffic,...changes};this.dirty=true;
    if(this.result&&!this.stale){
      this.stale=true;this.stopPlayback();this.renderModes();this.renderAnalysis();this.applyOverlay();
    }
  }
  renderOperate(){renderTrafficEditor(this);}

  async analyze(){
    if(this.busy)return;this.busy=true;this.runButton.disabled=true;this.say('분석 중','info');this.stopPlayback();
    try{
      const started=Date.now();
      const before=this.result?.totals??null,network=this.network,traffic=this.traffic;
      const result=await this.api.analyze({network,traffic});
      if(this.disposed)return;
      if(network!==this.network||traffic!==this.traffic){this.say('입력 변경, 다시 분석','caution','분석 중 입력이 바뀜, 현재 계획으로 다시 분석');return;}
      this.result=result;this.previous=before;
      this.stale=false;this.play.t=this.result.replay.start_s;this.checks=this.result.checks;this.elapsedMs=Date.now()-started;
      this.say('');this.mode='';this.setMode('analysis');this.renderAnalysis();this.renderChecks();
      // Asked for, the results are shown: their panel opens even if it was closed.
      if(!this.analysisPanels?.isOpen('results'))this.analysisPanels?.set('results',true);
    }catch(error){this.fail('분석 실패',error);}
    finally{this.busy=false;this.runButton.disabled=false;}
  }
  renderAnalysis(){
    const h=this.h.bind(this),result=this.result;this.renderPlaybar();
    if(!result){
      this.analysisPane.replaceChildren(h('p',{class:'adt-empty vs-pane__empty',text:'분석 결과 없음'}));
      return;
    }
    const t=result.totals,doc=this.document,nodes=[];
    // A FATO end is named by its vertiport.
    const portNames=new Map(result.network.vertiports.map(p=>[p.id,p.name]));
    const name=id=>portNames.get(id)??findItem(result.network,String(id).startsWith('fato:')?id.split(':')[1]:id)?.item.name??id;
    if(this.stale)nodes.push(h('p',{class:'vs-stale',title:'항로나 설정이 바뀌기 전의 결과, 교통 분석으로 갱신',text:'입력 변경 전 결과'}));
    nodes.push(h('div',{class:'vs-tiles'},
      this.tile('완료 운항',`${number(t.completed)}편`,`요청 ${number(t.planned)}편, 미운항 ${number(t.unresolved)}편`,t.unresolved?'limiting':''),
      this.tile('운송 여객',`${number(t.transported_passengers)}명`,`요청 ${number(t.planned_passengers??t.transported_passengers)}명, 미수송 ${number(t.unmet_passengers??0)}명`,t.unmet_passengers?'limiting':''),
      this.tile('정시 도착',`${number(t.on_time_pct,1)}%`,versus(t.on_time_pct,this.previous?.on_time_pct,`${number(t.on_time_count)}편`)),
      this.tile('혼잡 영향',`${number(t.congestion_pct,1)}%`,null,'','대기했거나 늦은 편의 비율'),
      this.tile('출발 지연',duration(t.departure_delay.mean_s),`95% ${duration(t.departure_delay.p95_s)}`),
      this.tile('공중 대기',`${number(t.held_flights)}편`,t.held_flights?`평균 ${duration(t.hold.mean_s)}, 최대 ${duration(t.hold.max_s)}`:'없음'),
      this.tile('동시 비행 최대',`${number(t.peak_airborne)}대`,`평균 비행 ${duration(t.mean_flight_time_s)}`)));
    this.pickedBox=h('div',{class:'rs-picked'});nodes.push(this.pickedBox);
    const reasonRows=(map,unit='편')=>Object.entries(map??{}).filter(([,count])=>count>0).sort((a,b)=>b[1]-a[1])
      .map(([key,count])=>h('div',{class:'rs-result-line'},h('span',{text:REASON_LABELS[key]??key}),h('strong',{text:`${number(count)}${unit}`})));
    const unresolved=result.unresolved_requests??[];
    if(t.unmet_passengers){
      const canceled=unresolved.reduce((sum,r)=>sum+r.passengers,0);
      const causes=t.unmet_passenger_reasons??{'미운항편의 예약 여객':canceled,seat_capacity:t.unmet_passengers-canceled};
      nodes.push(this.card('미수송 여객',...reasonRows(causes,'명')));
    }
    if(t.unresolved)nodes.push(this.card('미운항 원인',...reasonRows(t.unresolved_reasons),
      unresolved.length?disclosure(this,'unserved','미운항 요청',`${number(unresolved.length)}편`,pagedRows(this,'unserved','출발지, 도착지 또는 원인 검색',unresolved,
        r=>[r.id,r.origin,r.destination,name(r.origin),name(r.destination),REASON_LABELS[r.reason]].join(' '),r=>h('div',{class:'rs-result-entry'},
          h('strong',{text:`${clockOfDay(r.requested_s)} ${name(r.origin)} → ${name(r.destination)}`}),
          h('small',{text:`${r.id}, ${number(r.passengers)}명, ${REASON_LABELS[r.reason]??r.reason}` })))):null));
    const delayed=reasonRows(t.delay_reasons);
    if(delayed.length)nodes.push(disclosure(this,'delays','자원별 지연',null,...delayed));
    if(result.fleet?.length)nodes.push(disclosure(this,'fleet-result','기체별 운항',`${number(t.fleet_size)}대`,
      pagedRows(this,'fleet-result','기체 ID, 기종, 버티포트 검색',result.fleet,r=>[r.id,r.type_name,r.type_id,name(r.initial_vertiport),name(r.final_vertiport)].join(' '),
        r=>h('div',{class:'rs-result-entry'},h('strong',{text:`${r.id}, ${r.type_name}, ${number(r.flights)}편`}),
          h('small',{text:`${name(r.initial_vertiport)} ${r.initial_stand} → ${name(r.final_vertiport)} ${r.final_stand}, ${r.seats}석` })))));
    const flights=result.replay.flights;
    if(flights?.length){
      const go=(label,time)=>time!=null&&!this.stale?this.button(label,{quiet:true,onclick:()=>{
        this.stopPlayback();this.seek(time);this.renderPlaybar();
      }}):null;
      const log=pagedRows(this,'flight-log','운항편, 기체 ID, 출도착지 검색',flights,
        f=>[f.id,f.aircraft_id,f.type_id,name(f.origin),name(f.destination)].join(' '),f=>h('div',{class:'rs-result-entry'},
          h('strong',{text:`${f.id} ${name(f.origin)} → ${name(f.destination)}`}),
          h('span',{text:`요청 ${clockOfDay(f.requested_s??f.lift_off_s,true)}, 이륙 ${clockOfDay(f.lift_off_s,true)}, 착륙 ${clockOfDay(f.touchdown_s,true)}`}),
          f.taxi_out_s!=null&&f.at_stand_s!=null?h('span',{text:`주기장 출발 ${clockOfDay(f.taxi_out_s,true)}, 도착 지상이동 ${clockOfDay(f.taxi_in_s??f.touchdown_s,true)}, 주기장 도착 ${clockOfDay(f.at_stand_s,true)}`}):null,
          h('small',{text:[f.aircraft_id,f.type_id,`탑승 ${number(f.passengers??0)} / ${number(f.requested_passengers??f.passengers??0)}명`,
            `고도층 ${(f.altitude_layer??0)+1}`,f.origin_stand&&f.destination_stand?`${f.origin_stand} → ${f.destination_stand}`:null].filter(Boolean).join(', ')}),
          !this.stale?h('div',{class:'rs-flight-actions'},go('출발 지상이동 보기',f.taxi_out_s),go('이륙 시각 보기',f.lift_off_s),go('도착 지상이동 보기',f.taxi_in_s)):null));
      nodes.push(disclosure(this,'flight-log','운항 기록',result.replay.truncated?`${number(flights.length)} / ${number(t.completed)}편`:`${number(flights.length)}편`,log));
    }
    nodes.push(this.card('시간대별 운항',h('div',{class:'vs-legend'},h('span',{class:'vs-legend__item',dataset:{series:'arrival'},text:'도착'}),
      h('span',{class:'vs-legend__item',dataset:{series:'departure'},text:'출발'})),
      hourlyChart(doc,result.hourly.map(row=>({...row,movements:row.arrivals+row.departures})))));
    const occupied=row=>row.occupied_fraction??row.peak_utilization;
    const busiest=[...result.links].filter(row=>row.flights>0).sort((a,b)=>occupied(b)-occupied(a)||b.flights-a.flights).slice(0,8);
    nodes.push(this.card(['회랑 점유율',result.links.some(l=>l.occupied_fraction!=null)?
        '운영 시간 중 기체가 구간을 점유한 시간의 비율, 순항 구간은 개방한 고도층별 점유 시간의 평균':
        '최다 운항 한 시간의 한 방향 편수 대비 기준 속도의 시간당 편수'],
      busiest.length?usageBars(doc,busiest,{value:occupied,stacked:true,
        label:row=>`${name(row.from)}–${name(row.to)}`,note:row=>`${number(row.flights)}편, 최대 ${row.peak_hour_one_way}편/시`}):h('p',{class:'adt-empty',text:'통과 편 없음'})));
    nodes.push(disclosure(this,'ports-result','버티포트별 실적',`${result.vertiports.length}곳`,
      pagedRows(this,'ports-result','실적 버티포트 검색',[...result.vertiports].sort((a,b)=>b.movements-a.movements),r=>r.name+' '+r.id,
        v=>h('div',{class:'rs-result-entry'},h('strong',{text:`${v.name}, 이착륙 ${number(v.movements)}회`}),
          v.surface_model?h('span',{text:`지상 시설: ${SURFACE_NAME[v.surface_model]??v.surface_model}`}):null,
          h('small',{text:`최대 ${number(v.peak_hour_movements)}회/시, 출발 지연 ${duration(v.mean_departure_delay_s)}, 도착 대기 ${number(v.held_arrivals)}편` }),
          !this.stale?this.button('시설 도면 보기',{quiet:true,title:v.name+' 시설 도면 보기',onclick:()=>{
            this.map.select(v.id);this.centre(v.id);this.pickedBox?.scrollIntoView?.({block:'nearest'});
          }}):null))));
    const every=Math.max(1,result.delay_bins.reduce((sum,row)=>sum+row.count,0));
    nodes.push(this.card('도착 지연 분포',usageBars(doc,result.delay_bins,{value:row=>row.count/every,label:row=>row.label,note:row=>`${number(row.count)}편`})));
    nodes.push(disclosure(this,'pairs-result','출도착지별 실적',`${result.pairs.length}쌍`,
      pagedRows(this,'pairs-result','실적 출발지와 도착지 검색',result.pairs,r=>[r.origin_name,r.destination_name,r.origin,r.destination].join(' '),
        p=>h('div',{class:'rs-result-entry'},h('strong',{text:`${p.origin_name} → ${p.destination_name}, ${number(p.flights)}편`}),
          h('small',{text:`${number(p.distance_km,1)} km, 비행 ${duration(p.mean_flight_time_s)}, 도착 지연 ${duration(p.mean_arrival_delay_s)}` })))));
    this.analysisPane.replaceChildren(...nodes);this.renderPicked();
  }
  // In the analysis, what was clicked on the map: that vertiport's or that link's own figures. Picked just now (`show`),
  // they are brought into sight: the results open if they were shut (the operator's kept choice is not written over) and
  // scroll to the figures.
  showPicked(){
    const entry=this.analysisPanels?.panels?.get('results'),box=this.pickedBox;
    if(!entry||!box?.childNodes?.length)return;
    if(!entry.open)this.analysisPanels.set('results',true,{save:false});
    const top=box.getBoundingClientRect?.().top,from=entry.body.getBoundingClientRect?.().top;
    if(Number.isFinite(top)&&Number.isFinite(from))entry.body.scrollTop+=top-from-12;
  }
  renderPicked(show=false){
    this.surfacePreview=null;
    const box=this.pickedBox;if(!box)return;
    const result=this.result,found=this.mode==='analysis'&&result&&!this.stale&&this.selected?findItem(result.network,this.selected):null;
    if(!found){box.replaceChildren();return;}
    const h=this.h.bind(this),name=id=>findItem(result.network,id.startsWith('fato:')?id.split(':')[1]:id)?.item.name??id;
    if(found.kind==='vertiport'){
      const v=result.vertiports.find(row=>row.id===found.item.id);if(!v){box.replaceChildren();return;}
      this.surfacePreview=footprint(this,found.item,null,result);
      const representative=v.surface_model==='representative';
      box.replaceChildren(this.card(representative?[v.name,'저장된 지상 경로가 없어 지상 이동은 30 m 공용 단일 차로 기준']:v.name,this.surfacePreview,
        representative?h('p',{class:'vs-note',text:'지상 이동: 대표 단일 차로 기준'}):null,h('div',{class:'vs-tiles vs-tiles--small'},
        this.tile('출발',`${number(v.departures)}편`,`지연 ${duration(v.mean_departure_delay_s)}`),
        this.tile('도착',`${number(v.arrivals)}편`,v.held_arrivals?`대기 ${number(v.held_arrivals)}편`:'대기 없음'),
        this.tile('가장 붐빈 시간',`${number(v.peak_hour_movements)}회`,`FATO 사용 ${percent(v.fato_utilization)}`))));
    }else if(found.kind==='link'){
      const l=result.links.find(row=>row.id===found.item.id);if(!l){box.replaceChildren();return;}
      box.replaceChildren(this.card(`${name(l.from)} – ${name(l.to)}`,h('div',{class:'vs-tiles vs-tiles--small'},
        this.tile('지나간 편',`${number(l.flights)}편`,`${number(l.forward)}, ${number(l.backward)}`),
        this.tile('가장 붐빈 시간',`${number(l.peak_hour_one_way)}편`,`한 방향, 층당 기준 ${number(l.capacity_per_hour)}편/시`),
        this.tile('길이',`${number(l.length_m/1000,1)} km`,l.occupied_fraction==null?'':percent(l.occupied_fraction)+' 점유'))));
    }else box.replaceChildren();
    if(show)this.showPicked();
  }

  // The replay's controls float under the map (DESIGN.md: what handles the scene itself stands in a panel at its foot);
  // how many are flying stands in the panel's head. Only a live result has a replay.
  renderPlaybar(){
    const h=this.h.bind(this),live=Boolean(this.result&&!this.stale);
    offerPanel(this.analysisPanels,'transport',live,true);
    if(!live){this.playbar.replaceChildren();this.analysisPanels?.setMeta('transport','');return;}
    const {start_s,end_s}=this.result.replay;
    this.playButton=this.button('',{icon:this.play.playing?'pause':'start',title:this.play.playing?'멈춤':'재생',onclick:()=>this.togglePlayback()});
    this.slider=h('input',{type:'range',class:'vs-slider',min:start_s,max:end_s,step:1,value:String(this.play.t),'aria-label':'재생 시각'});
    this.slider.oninput=()=>this.seek(Number(this.slider.value));
    this.clockLabel=h('span',{class:'vs-clock'});
    this.playbar.replaceChildren(this.playButton,this.clockLabel,this.slider,
      this.seg(SPEEDS.map(v=>[v,`${v}×`]),this.play.speed,v=>{this.play.speed=v;this.renderPlaybar();},'재생 속도'));
    this.showMoment();
  }
  showMoment(){
    if(!this.result||this.stale)return;
    const aircraft=positionsAt(this.result,this.play.t);this.map.setAircraft(aircraft);
    this.surfacePreview?.updateSurface(this.play.t,aircraft);
    if(this.clockLabel)this.clockLabel.textContent=clockOfDay(this.play.t,true);
    if(this.slider)this.slider.value=String(Math.round(this.play.t));
    const replay=this.result.replay;
    const limit=replay.truncated?`, 재생 ${number(replay.flights.length)}/${number(this.result.totals.completed)}편`:'';
    const air=aircraft.filter(a=>!a.surface_port),holding=air.filter(a=>a.state==='hold').length;
    this.analysisPanels?.setMeta('transport',`비행 중 ${air.length}대, 공중 대기 ${holding}대, 지상 ${aircraft.length-air.length}대`+limit);
  }
  seek(t){const {start_s,end_s}=this.result.replay;this.play.t=Math.max(start_s,Math.min(end_s,t));this.showMoment();}
  togglePlayback(){if(this.play.playing)this.stopPlayback();else this.startPlayback();this.renderPlaybar();}
  startPlayback(){
    if(!this.result||this.stale)return;
    const {start_s,end_s}=this.result.replay;if(this.play.t>=end_s-1)this.play.t=start_s;
    this.play.playing=true;this.play.last=0;
    const raf=this.window?.requestAnimationFrame?.bind(this.window);if(!raf)return;
    const tick=now=>{
      if(!this.play.playing||this.disposed)return;
      const elapsed=this.play.last?Math.min(.25,(now-this.play.last)/1000):0;this.play.last=now;this.play.t+=elapsed*this.play.speed;
      if(this.play.t>=end_s){this.play.t=end_s;this.play.playing=false;this.showMoment();this.renderPlaybar();return;}
      this.showMoment();this.play.frame=raf(tick);
    };
    this.play.frame=raf(tick);
  }
  stopPlayback(){this.play.playing=false;if(this.play.frame!=null)this.window?.cancelAnimationFrame?.(this.play.frame);this.play.frame=null;}

  activate(){this.active=true;this.credit();(this.window?.requestAnimationFrame??(fn=>fn()))(this.resize);}
  deactivate(){this.active=false;this.credit();this.stopPlayback();this.helpPanel?.close?.();this.closeNew();}
  destroy(){
    this.disposed=true;this.stopPlayback();if(this.checkTimer!==null)this.clearTimer(this.checkTimer);
    this.active=false;this.credit();
    this.helpPanel?.close?.();this.closeNew();this.dockWatch?.disconnect();this.dockSize?.disconnect();
    this.window?.removeEventListener?.('resize',this.resize);this.map.destroy();
    this.layoutPanels?.destroy();this.analysisPanels?.destroy();
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];
    this.root.remove();
  }
}
