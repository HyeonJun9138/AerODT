// The vertiport studio: draw a deck, watch it in 3D, set how it is operated, then run it full and read what it
// can carry. Four modes share one drawing: 배치 설계 (edit), 운영 설정 (procedure and rules), 분석 (results and
// replay) and 터미널 (the passenger floor). The server validates, checks, schedules and stores; this module only
// edits the drawing and shows what comes back.
//
// The studio frame (design_system/DESIGN.md "바깥과 안"): the document, the modes, the state and the one action
// stand in the frame's bar; the drawing (or the 3D) fills the page; the tools float at its left and everything else
// is a panel over it, shown when wanted (shell/scene_panels.js). 운영 설정 is a form laid on the page itself.
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {History,emptyDesign,findItem,updateItem,removeItem,countsOf,pointsOf,FATO_ROLES,STYLES} from './design_model.js';
import {PlanView,TOOLS} from './plan_view.js';
import {DeckView3d,DECK_CONTROLS} from './deck_view3d.js';
import {DeckScene3d,VIEWS} from './deck_scene3d.js';
import {replayMoment,clock,STATE_LABELS,VISIBLE_HOLDS} from './playback.js';
import {hourlyChart,usageBars,limitBars,gantt,number,money,duration,percent} from './studio_charts.js';
import {zoomControls,shortcutHelp,versus,dropSheet,sceneInsets,offerPanel,retitlePanel,failure,askInSheet} from '../studio_kit.js';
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

export const MODES=Object.freeze([{id:'layout',label:'배치 설계'},{id:'operate',label:'운영 설정'},{id:'analysis',label:'분석'},
  {id:'terminal',label:'터미널'}]);
const TOOL_ICONS={cursor:'cursor',fato:'pad',stand:'stand',node:'node',link:'taxiway'};
// What a tool does, in its tooltip; the full list is behind "?".
const TOOL_TIPS={select:'끌어서 옮기기, 빈 곳을 끌면 화면 이동',fato:'누른 자리에 놓기',stand:'누른 자리에 놓기',node:'누른 자리에 놓기',
  link:'점을 차례로 눌러 잇기, 빈 곳은 노드, Esc로 끝'};
const SPEEDS=[1,10,30,60,120];
const BEARING_TIP='도면의 화살표 끝을 끌어도 바뀜, 북쪽 0°';

export class VertiportStudio{
  constructor({document=globalThis.document,window:win=globalThis.window,host,api=createStudioApi(),checkDelayMs=350,realScene=true,
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    Object.assign(this,{document,window:win,host,api,checkDelayMs,setTimer,clearTimer,realScene});
    this.stageView='plan';
    this.history=new History(emptyDesign());this.options=null;this.operations=null;this.fees=null;
    this.terminal=null;this.tycoon=null;this.terminalChecks=null;
    this.studyId=null;this.studies=[];this.mode='layout';this.selected=null;this.checks=[];this.result=null;this.stale=false;
    this.dirty=false;this.busy=false;this.checkTimer=null;this.checkSeq=0;this.disposed=false;
    this.play={t:0,playing:false,speed:30,frame:null,last:null};
    this.onVisibility=()=>{this.play.last=null;};
    this.document.addEventListener?.('visibilitychange',this.onVisibility);
    this.build();
  }
  get design(){return this.history.present;}
  h(tag,props={},...children){
    const node=this.document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(value===undefined||value===null||value===false)continue;
      if(name==='class')node.className=value;else if(name==='text')node.textContent=value;
      else if(name.startsWith('on'))node[name]=value;else if(name==='dataset')Object.assign(node.dataset,value);
      else if(name in node&&name!=='list'&&name!=='form')node[name]=value;else node.setAttribute(name,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined&&child!==false));
    return node;
  }
  icon(name,size=18){return iconNode(this.document,name,{size,className:'adt-icon'});}
  button(label,{icon,primary,quiet,onclick,title,small=true}={}){
    const b=this.h('button',{type:'button',class:`adt-btn${primary?' adt-btn--primary':''}${quiet?' adt-btn--quiet':''}${small?' adt-btn--s':''}${label?'':' adt-icon-btn'}`,
      onclick,title:title??label});
    if(icon)b.append(this.icon(icon,16));
    if(label)b.append(this.h('span',{text:label}));else b.setAttribute('aria-label',title);
    return b;
  }
  // What is opening: its mark, its name and a bar (the design system's loader).
  loader(label){
    const mark=this.icon('vertiport',44);mark?.classList?.add('adt-loader__mark');
    return this.h('div',{class:'vs-loading',role:'status'},this.h('div',{class:'adt-loader'},mark,
      this.h('p',{class:'adt-loader__label',text:label}),this.h('div',{class:'adt-loader__bar'})));
  }

  // The page in the studio frame (DESIGN.md "바깥과 안"). In the frame's bar: the document (its name, the saved
  // designs and a new one behind ▾, 저장) and the four modes beside the title; the panels' buttons, the state, the
  // checks, "?" and the one action at the end. Under the bar the drawing (or the 3D) fills the page; the drawing
  // tools float at its left, its own tools (도면 · 3D) at its top left, zoom at its bottom right, and the rest are
  // panels over it. Without the frame (a test's bare host) the same parts stand in a bar of the page's own.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'vs-root vs-vertiport',dataset:{mode:this.mode,stage:this.stageView}});
    // Keys typed in the studio never reach the map shortcuts behind it.
    this.root.addEventListener?.('keydown',event=>{
      event.stopPropagation();
      if(event.key==='Escape'&&!this.helpPanel.hidden)this.helpPanel.close?.();
    });
    this.nameInput=h('input',{class:'vs-name',type:'text',maxLength:80,'aria-label':'버티포트 이름',title:'버티포트 이름',
      onchange:()=>this.editDesign(d=>({...d,name:this.nameInput.value.trim()||'새 버티포트'}))});
    this.studySelect=h('select',{class:'vs-select','aria-label':'저장한 설계 열기',onchange:()=>this.openStudy(this.studySelect.value)});
    this.newButton=this.button('',{icon:'down',quiet:true,title:'열기와 새로 만들기',onclick:()=>this.toggleNew()});
    this.saveButton=this.button('저장',{icon:'save',quiet:true,onclick:()=>void this.save()});
    // Presets: the vertiports installed on the map, each a whole study to start from (its deck, the aircraft already
    // parked on it, the passenger floor under it). A sheet of their own under the button, inside the page.
    this.presetButton=this.button('프리셋',{icon:'vertiport',quiet:true,title:'설치된 버티포트에서 시작'});
    this.presetPanel=h('section',{class:'vs-doc-menu vs-presets',role:'dialog','aria-label':'설치된 버티포트'});
    this.presetSheet=dropSheet({document:this.document,button:this.presetButton,panel:this.presetPanel,host:this.root,onOpen:()=>{this.closeNew();void this.renderPresets();}});
    this.presetButton.onclick=()=>this.presetSheet.toggle();this.presetButton.className+=' vs-doc__preset';
    this.status=h('span',{class:'adt-chip vs-status',role:'status'});
    this.checkChip=h('span',{class:'adt-chip vs-check-chip',hidden:true});
    this.modes=h('div',{class:'adt-seg vs-modes',role:'group','aria-label':'작업 단계'});
    for(const mode of MODES)this.modes.append(h('button',{type:'button',title:mode.label,dataset:{mode:mode.id},onclick:()=>this.setMode(mode.id)},...this.words(mode.label)));
    this.runButton=this.button('분석 실행',{icon:'start',primary:true,onclick:()=>void this.analyze()});
    // Controls for what is on screen, behind "?": the drawing, the 3D or the terminal.
    [this.helpButton,this.helpPanel]=shortcutHelp(this.document,()=>this.helpRows());
    // 열기 and 새로 만들기: a sheet under ▾, inside the page.
    this.newPanel=h('section',{class:'vs-doc-menu',role:'dialog','aria-label':'열기와 새로 만들기'});
    this.docMenu=dropSheet({document:this.document,button:this.newButton,panel:this.newPanel,host:this.root,onOpen:()=>this.renderNew()});

    // The scene: the drawing or, switched over, the 3D at full size.
    this.body=h('div',{class:'vs-body'});
    this.tools=h('div',{class:'vs-tools',role:'toolbar','aria-label':'그리기 도구','aria-orientation':'vertical'});
    this.board=h('div',{class:'vs-board'});
    this.coords=h('span',{class:'vs-coords','aria-hidden':'true'});
    this.stage3d=h('div',{class:'vs-stage3d'});
    this.stageSwitch=h('div',{class:'adt-seg vs-stage-switch',role:'group','aria-label':'장면'});
    for(const [id,text] of [['plan','도면'],['scene','3D']])this.stageSwitch.append(h('button',{type:'button',text,dataset:{stage:id},
      'aria-pressed':String(id===this.stageView),onclick:()=>this.setStage(id)}));
    this.sceneTools=h('div',{class:'vs-scene-tools'},this.stageSwitch);
    this.canvas=h('canvas',{class:'vs-3d','aria-label':`3D 미리보기. ${DECK_CONTROLS}`});
    this.inspector=h('div',{class:'vs-inspector'});this.checkList=h('div',{class:'vs-checks'});
    this.viewButtons=h('div',{class:'adt-seg vs-3d-views',role:'group','aria-label':'3D 보는 방향'},
      ...Object.entries(VIEWS).map(([id,view])=>h('button',{type:'button',text:view.label,title:`${view.label}에서 보기`,
        onclick:()=>this.view3d.setView?.(id)})));
    this.wrap3d=h('div',{class:'vs-3d-wrap',title:DECK_CONTROLS},this.canvas,this.viewButtons);
    // The 3D's places when it is not the scene: the preview while drawing, the replay in the analysis.
    this.previewBox=h('div',{class:'vs-3d-panel'});
    this.replay3d=h('div',{class:'vs-3d-panel vs-replay3d','aria-label':'이착륙 3D 재생'});
    this.operatePane=h('section',{class:'vs-form vs-form--ops',dataset:{pane:'operate'},'aria-label':'운영 설정'});
    this.analysisPane=h('section',{class:'vs-results',dataset:{pane:'analysis'}});
    this.padStatus=h('div',{class:'vs-traffic-summary'});
    this.groundStatus=h('div',{class:'vs-ground-status'});
    this.queueSummary=h('summary');
    this.queueList=h('ol',{class:'vs-queue-list','aria-label':'요청 순서대로 착륙 대기 중인 기체'});
    this.queue=h('details',{class:'vs-arrival-queue',open:true},this.queueSummary,this.queueList);
    this.trafficCard=this.card('현재 점유',this.padStatus,this.groundStatus,this.queue);
    this.playbar=h('div',{class:'vs-transport'});
    // 운영 설정 has no picture: its form stands on the page itself, no box round it.
    this.page=h('div',{class:'vs-page'},this.operatePane);
    // The passenger terminal of this vertiport, built and run as a tycoon game (terminal_tycoon.js), loaded when first opened.
    this.terminalHost=h('div',{class:'vs-terminal'});
    this.plan=new PlanView({document:this.document,host:this.board,history:this.history,insets:()=>this.insets(),
      onChange:(design,final)=>this.designChanged(final),onSelect:id=>{this.selected=id;this.renderInspector();this.renderTools();this.draw3d();this.reveal(id);},
      onTool:tool=>this.renderTools(tool),onCursor:point=>{this.coords.textContent=point?`x ${point[0].toFixed(1)}, y ${point[1].toFixed(1)} m`:'';}});
    this.zoom=zoomControls(this.document,this.plan);
    this.body.append(this.board,this.stage3d,this.sceneTools,this.tools,h('div',{class:'vs-corner'},this.coords,this.zoom));

    // The panels: each mode has its own set, and only the mode in sight shows them and their buttons.
    this.togglesBox=h('div',{class:'vs-panel-sets'});
    const L=this.layoutPanels=this.panelSet('vertiport_layout');
    L.add({id:'preview',title:'3D 미리보기',icon:'cube',dock:'right',open:true,body:this.previewBox,flush:true});
    this.inspectorPanel=L.add({id:'inspector',title:'버티포트',icon:'sliders',dock:'right',open:true,body:h('div',{class:'vs-inspect'},this.inspector,this.checkList)});
    const A=this.analysisPanels=this.panelSet('vertiport_analysis');
    A.add({id:'replay3d',title:'3D 재생',icon:'cube',dock:'left',open:false,body:this.replay3d,flush:true});
    A.add({id:'results',title:'분석 결과',icon:'chart',dock:'right',open:true,body:this.analysisPane});
    A.add({id:'transport',title:'재생',icon:'play',dock:'bottom',open:true,body:this.playbar,width:'760px'});

    this.divider=h('span',{class:'adt-bar-divider vs-frame__divider','aria-hidden':'true'});
    this.primaryBox=h('div',{class:'vs-frame__primary'},this.runButton);
    this.frameViews=h('div',{class:'vs-frame vs-frame__views'},h('div',{class:'vs-doc'},this.nameInput,this.newButton,this.saveButton,this.presetButton),this.modes);
    this.frameTools=h('div',{class:'vs-frame vs-frame__tools'},this.togglesBox,this.divider,h('span',{class:'vs-status-room'},this.status),this.checkChip,this.helpButton,this.primaryBox);
    if(frame){frame.scene();frame.views.append(this.frameViews);frame.tools.append(this.frameTools);}
    else this.root.append(h('header',{class:'vs-bar'},this.frameViews,h('span',{class:'vs-bar__spacer'}),this.frameTools));
    this.frameNodes=frame?[this.frameViews,this.frameTools]:[];
    this.root.append(this.body,this.page,this.terminalHost,this.newPanel,this.presetPanel,this.helpPanel);
    this.host.append(this.root);

    this.view3d=new DeckView3d({canvas:this.canvas,window:this.window});
    // The real scene takes over once the 3D engine is in; the canvas drawing stays if it cannot.
    if(this.realScene){
      let scene=null;
      try{scene=new DeckScene3d({host:this.wrap3d,document:this.document,window:this.window});}catch{scene=null;}
      scene?.ready.then(()=>{
        if(this.disposed){scene.destroy();return;}
        this.view3d.destroy();this.canvas.remove();this.view3d=scene;this.viewButtons.hidden=false;this.root.dataset.scene='real';
        scene.setCover(this.cover3d());this.draw3d();
      }).catch(()=>scene.destroy());
    }
    this.renderTools('select');this.renderAll();
    this.resize=()=>{this.plan.render();this.view3d.request();this.place();this.refit();};
    this.window?.addEventListener?.('resize',this.resize);
    this.watchDocks();
  }
  // One mode's panels: their docks over the scene, their buttons in the bar.
  panelSet(page){
    const set=new ScenePanels({document:this.document,host:this.body,toggles:this.togglesBox,page,sceneTools:true});
    set.group.className+=' vs-panel-toggles';
    return set;
  }
  get panels(){return this.mode==='layout'?this.layoutPanels:this.mode==='analysis'?this.analysisPanels:null;}
  // What of the scene the floating parts cover; the drawing is fitted into the rest.
  insets(){
    const drawing=this.mode==='layout'&&this.stageView==='plan';
    return sceneInsets(this.body,{tools:drawing?this.tools:null,panels:this.panels,topRow:this.sceneTools});
  }
  fitPlan(){this.plan.fit();}
  // What of the 3D the floating parts cover while it is the scene (the panels and the scene's tools row); the deck is
  // framed into the rest. In a panel of its own nothing covers it.
  cover3d(){
    const scene=this.stageView==='scene'&&(this.mode==='layout'||this.mode==='analysis');
    return scene?sceneInsets(this.body,{panels:this.panels,topRow:this.sceneTools}):null;
  }
  // A panel opened or closed: a drawing that the operator has not moved since it was fitted is fitted again, and the 3D
  // scene is framed into what is left.
  refit(){this.plan?.refit?.();this.view3d?.setCover?.(this.cover3d());}
  // A phone held upright keeps every panel in one sheet along the scene's foot (shell/scene_panels.js sheet()), and a
  // phone's sidebar keeps a credit line at the bottom left (--app-credit-room). The drawing's own parts stay clear of
  // them: the zoom rides on the sheet's top edge (--vs-sheet), the tool column reaches down to it, a column too short for
  // its tools stands them in two, and the scale bar stands above the sheet and the credit line, beside the column.
  place(){
    const set=this.panels,phone=Boolean(set?.phone?.()),sheet=set?.sheet?.()?sceneInsets(this.body,{panels:set}).bottom:0;
    const credit=Number.parseFloat(this.window?.getComputedStyle?.(this.body)?.getPropertyValue?.('--app-credit-room'))||0;
    this.body.style?.setProperty?.('--vs-sheet',`${Math.round(sheet)}px`);
    const tools=this.tools;
    if(tools&&!tools.hidden&&tools.dataset){tools.dataset.columns='1';if(tools.scrollHeight>tools.clientHeight+1)tools.dataset.columns='2';}
    const column=phone&&tools&&!tools.hidden?tools.getBoundingClientRect?.():null,body=this.body.getBoundingClientRect?.();
    const foot=Math.round(Math.max(sheet,credit)),left=column?.width&&body?Math.round(column.right-body.left):0;
    if(this.plan&&(this.plan.foot!==foot||this.plan.footLeft!==left)){this.plan.foot=foot;this.plan.footLeft=left;this.plan.render();}
  }
  // On a phone one panel holds the sheet: what is chosen on the drawing brings up its inspector there, as a phone's map
  // brings up the card of what was tapped (the room's choice, not remembered).
  reveal(id){
    const set=this.layoutPanels;
    if(id&&this.mode==='layout'&&set?.phone?.()&&!set.isOpen('inspector'))set.set('inspector',true,{save:false});
  }
  watchDocks(){
    const Observer=this.window?.MutationObserver;if(!Observer)return;
    const settle=()=>{
      if(this.refitFrame!=null)return;
      this.refitFrame=(this.window.requestAnimationFrame??(fn=>fn()))(()=>{this.refitFrame=null;if(!this.disposed){this.place();this.refit();}});
    };
    this.dockWatch=new Observer(settle);
    for(const set of [this.layoutPanels,this.analysisPanels])
      this.dockWatch.observe(set.root,{attributes:true,attributeFilter:['data-left','data-right','data-bottom']});
    // On a phone the scene takes its size after the page opens, and in its sheet what the panels cover changes with what
    // they hold (a chosen pad's fields, a longer result).
    const Sizes=this.window?.ResizeObserver;if(!Sizes)return;
    this.dockSize=new Sizes(()=>{if(this.panels?.phone?.())settle();});
    for(const node of [this.body,this.layoutPanels.root,this.analysisPanels.root])this.dockSize.observe(node);
  }
  // A two-word name whose second word gives way on a narrow bar; the whole name stays in the tooltip.
  words(label){
    const [first,...rest]=String(label).split(' ');
    return rest.length?[this.h('span',{text:first}),this.h('span',{class:'vs-more',text:` ${rest.join(' ')}`})]:[label];
  }
  helpRows(){
    const view=[['휠, +, −','확대, 축소'],['0','전체 보기'],['빈 곳 끌기','화면 이동']];
    const scene=[['3D',null],['왼쪽 끌기','회전'],['오른쪽 끌기','이동'],['휠','확대, 축소']];
    if(this.mode==='terminal')return [['터미널',null],['시설 놓기 → 바닥 누르기','시설 놓기'],['끌기','옮기기'],['R, Shift + R','회전'],['Delete','지우기'],
      ['Ctrl + Z, Ctrl + Y','되돌리기, 다시 하기'],['Esc','선택 해제'],['Space','재생, 멈춤'],['Q, E','돌려 보기'],['0','전체 보기'],
      ['왼쪽 끌기','화면 이동'],['오른쪽 끌기','회전'],['휠','확대, 축소']];
    if(this.mode!=='layout')return [['도면',null],...view,...scene];
    return [['도면',null],['V, F, G, N, L','선택, FATO, 주기장, 노드, 링크'],['누르기','고른 것 놓기'],['차례로 누르기','링크 잇기, 빈 곳은 노드'],
      ['끌기','옮기기, 줄 맞춤'],['Shift + 끌기','맞춤 없이 옮기기'],['Ctrl + D','복제'],['Delete','지우기'],['방향키','1 m 이동, Shift는 5 m'],
      ['Ctrl + Z, Ctrl + Y','되돌리기, 다시 하기'],...view,['Esc','도구 끝내기'],...scene];
  }

  async start(){
    try{
      this.options=await this.api.options();
      this.operations=structuredClone(this.options.operations);this.fees=structuredClone(this.options.fees);
      await this.refreshStudies();
      const drawn=await this.api.template({pattern:'row',stands:4,fatos:1});
      this.load(drawn.design,drawn.checks);
    }catch(error){this.fail('열기 실패',error);}
    return this;
  }
  // The status chip in the bar: a short word, the whole message in its tooltip. Empty hides it.
  say(text,level='',from='',tip=text){this.status.textContent=text;this.status.dataset.level=level;this.status.title=tip;this.statusFrom=text?from:'';}
  fail(word,error,from=''){const {text,detail}=failure(word,error);this.say(text,'danger',from,detail||text);}
  load(design,checks=[],{studyId=null,operations,fees,terminal=null,source=null}={}){
    this.terminal=terminal;this.source=source;
    if(this.tycoon){if(terminal)this.tycoon.setTerminal(terminal);else{this.tycoon.destroy();this.tycoon=null;this.terminalChecks=null;if(this.mode==='terminal')void this.openTerminal();}}
    this.studySession=Symbol();
    this.history.reset(design);this.studyId=studyId;this.checks=checks;this.result=null;this.stale=false;this.dirty=false;this.selected=null;
    // What a drawing is opened with is where its checks start: only a change from there is heard (runCheck).
    // A blank sheet comes with no answer of its own, and the first one it gets is its start.
    this.checkFailing=design.fatos?.length||design.stands?.length?checks.some(item=>item.level==='error'):null;
    if(operations)this.operations=operations;if(fees)this.fees=fees;
    this.operations=parkedOn(this.operations,design);
    this.stopPlayback();this.plan.selected=null;this.plan.setOverlay({checks});
    this.nameInput.value=design.name;this.layout=null;this.plan.setLayout?.(null);this.renderAll();this.scheduleLayout();
    // The board has no size until it is on screen; fit once it does.
    (this.window?.requestAnimationFrame??(fn=>fn()))(()=>this.fitPlan());
  }
  renderAll(){this.renderModes();this.renderInspector();this.renderChecks();this.renderOperate();this.renderAnalysis();this.draw3d();}

  // ---- modes, tools ---------------------------------------------------------
  setMode(mode){
    if(this.mode===mode)return;
    this.mode=mode;this.root.dataset.mode=mode;this.plan.setReadOnly(mode!=='layout');
    if(mode!=='analysis')this.stopPlayback();
    if(mode!=='layout'){this.selected=null;this.plan.selected=null;}
    this.helpPanel.close?.();this.closeNew();this.presetSheet?.close();
    this.renderModes();this.renderInspector();this.applyOverlay();this.renderPlaybar();
    if(mode==='terminal')void this.openTerminal();
    // What covers the scene changes with the mode: show the whole deck again.
    (this.window?.requestAnimationFrame??(fn=>fn()))(()=>{this.place();this.fitPlan();this.view3d.setCover?.(this.cover3d());this.view3d.request();});
  }
  async openTerminal(){
    if(this.tycoon){this.tycoon.activate();return;}
    // Until the floor is built the terminal shows its loader, never an empty area.
    const loading=this.loader('터미널 준비 중');this.terminalHost.append(loading);
    try{
      const {TerminalTycoon}=await import('./terminal_tycoon.js');
      if(this.disposed||this.tycoon)return;
      const described=this.options?.terminal??{};
      // The terminal's panels' buttons and its one action stand in the same bar; what it says goes to the state chip.
      this.tycoon=new TerminalTycoon({host:this.terminalHost,document:this.document,window:this.window,api:this.api,
        kinds:described.kinds??[],areas:described.areas??[],screening:described.screening??[],terminal:this.terminal,
        studio:{design:()=>this.design,operations:()=>this.operations,fees:()=>this.fees},
        toggles:this.togglesBox,primary:this.primaryBox,onStatus:(text,level,tip)=>{if(this.mode==='terminal')this.say(text,level,'terminal',tip||text);},
        onChecks:checks=>{this.terminalChecks=checks;this.renderCheckChip();},
        onChange:(terminal,edited)=>{this.terminal=terminal;if(edited){this.dirty=true;this.say(this.studyId?'미저장':'');}}});
      this.tycoon.showFrame?.(this.mode==='terminal');
      await this.tycoon.start();
    }finally{loading.remove();}
  }
  setStage(view){
    if(this.stageView===view)return;
    this.stageView=view;this.root.dataset.stage=view;
    this.placeScene();
    (this.window?.requestAnimationFrame??(fn=>fn()))(()=>{this.place();this.fitPlan();this.view3d.setCover?.(this.cover3d());this.view3d.request();});
  }
  get replayActive(){return this.mode==='analysis'&&!!this.result&&!this.stale;}
  // Where the 3D stands: the whole scene when switched over, else the preview panel while drawing or the replay
  // panel in the analysis. On the scene its own directions (사선 · 위 · 옆) join the scene's tools.
  placeScene(){
    const scene=this.stageView==='scene'&&(this.mode==='layout'||this.mode==='analysis');
    const host=scene?this.stage3d:this.mode==='analysis'?this.replay3d:this.previewBox;
    if(this.wrapHost!==host){this.wrapHost=host;host.append(this.wrap3d);}
    const views=scene?this.sceneTools:this.wrap3d;
    if(this.viewsHost!==views){this.viewsHost=views;views.append(this.viewButtons);}
    for(const button of this.stageSwitch.children)button.setAttribute('aria-pressed',String(button.dataset.stage===this.stageView));
    offerPanel(this.layoutPanels,'preview',!scene,true);
    offerPanel(this.analysisPanels,'replay3d',!scene&&this.replayActive,false);
  }
  renderModes(){
    const mode=this.mode;
    this.placeScene();
    for(const button of this.modes.children)button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
    for(const [set,owner] of [[this.layoutPanels,'layout'],[this.analysisPanels,'analysis']])if(set)set.root.hidden=set.group.hidden=mode!==owner;
    this.tycoon?.showFrame?.(mode==='terminal');
    this.runButton.hidden=mode==='terminal';
    if(this.divider)this.divider.hidden=mode==='operate';
    this.tools.hidden=mode!=='layout';
    // A word the terminal said is the terminal's: it goes when the terminal does.
    if(mode!=='terminal'&&this.statusFrom==='terminal')this.say('');
    this.renderCheckChip();
  }
  renderTools(active=this.plan?.tool??'select'){
    const nodes=TOOLS.map(tool=>{
      const b=this.h('button',{type:'button',class:'vs-tool',title:`${tool.label} (${tool.key.toUpperCase()}): ${TOOL_TIPS[tool.id]??''}`,'aria-label':tool.label,
        'aria-pressed':String(tool.id===active),onclick:()=>this.plan.setTool(tool.id)},this.icon(TOOL_ICONS[tool.icon]??tool.icon,20),
        this.h('span',{text:tool.label}));
      return b;
    });
    const act=(icon,label,run,disabled)=>this.h('button',{type:'button',class:'vs-tool vs-tool--action',title:label,'aria-label':label,
      disabled,onclick:run},this.icon(icon,20));
    this.tools.replaceChildren(...nodes,this.h('span',{class:'vs-tools__rule'}),
      act('undo','되돌리기 (Ctrl+Z)',()=>{this.history.undo();this.designChanged(true);this.plan.render();},!this.history.canUndo),
      act('redo','다시 하기 (Ctrl+Y)',()=>{this.history.redo();this.designChanged(true);this.plan.render();},!this.history.canRedo),
      act('fit','도면 전체 보기 (0)',()=>this.plan.fit()),
      act('trash','선택한 것 지우기 (Delete)',()=>this.removeSelected(),!this.selected));
  }
  draw3d(aircraft=this.replayActive?replayMoment(this.result,this.play.t).aircraft:[]){
    this.view3d.set(this.design,{checks:this.checks,selected:this.selected,aircraft,replay:this.replayActive,time:this.play.t,
      layout:this.layout??null});
  }

  // ---- the drawing ----------------------------------------------------------
  editDesign(change){
    const next=change(this.design);
    if(next===this.design)return;
    this.history.commit(next);this.designChanged(true);this.plan.render();
  }
  removeSelected(){
    if(!this.selected||this.mode!=='layout')return;
    const id=this.selected;this.selected=null;this.plan.selected=null;
    // From the tools or the inspector, the same sound as the Delete key on the drawing (plan_view.js).
    if(findItem(this.design,id))soundCue('ui.remove',{},this.document);
    this.editDesign(design=>removeItem(design,id));
  }
  designChanged(final){
    this.draw3d();
    if(this.selected&&!findItem(this.design,this.selected)){this.selected=null;this.plan.selected=null;}
    this.renderInspector();
    if(!final)return;
    this.dirty=true;if(this.result)this.stale=true;
    this.nameInput.value=this.design.name;
    this.renderTools();this.renderModes();this.renderAnalysis();this.applyOverlay();this.scheduleCheck();this.scheduleLayout();
    this.say(this.studyId?'미저장':'');
  }
  scheduleCheck(){
    if(this.checkTimer!==null)this.clearTimer(this.checkTimer);
    this.checkTimer=this.setTimer(()=>{this.checkTimer=null;void this.runCheck();},this.checkDelayMs);
  }
  // The vertiport the map would draw for this design (POST /layout), for the 3D. Display only: until it arrives,
  // or if it cannot be had, the 3D shows the plain deck it always has.
  scheduleLayout(){
    if(!this.realScene||typeof this.api.layout!=='function')return;
    if(this.layoutTimer!=null)this.clearTimer(this.layoutTimer);
    this.layoutTimer=this.setTimer(()=>{this.layoutTimer=null;void this.runLayout();},this.checkDelayMs);
  }
  async runLayout(){
    const sequence=this.layoutSeq=(this.layoutSeq??0)+1,design=this.design;
    let layout=null;
    try{layout=(await this.api.layout(design))?.layout??null;}catch{layout=null;}
    if(sequence!==this.layoutSeq||this.disposed)return;
    this.layout=layout;this.plan.setLayout?.(layout);this.draw3d();
  }
  async runCheck(){
    const sequence=++this.checkSeq,design=this.design;
    try{
      const drawn=await this.api.check(design);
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
    this.renderChecks();this.applyOverlay();this.draw3d();
  }
  applyOverlay(){
    const live=this.mode==='analysis'&&this.result&&!this.stale;
    const usage=live?{links:new Map(this.result.resources.links.map(r=>[r.id,r.utilization])),
      stands:new Map(this.result.resources.stands.map(r=>[r.id,r.utilization])),
      fatos:new Map(this.result.resources.fatos.map(r=>[r.id,r.utilization]))}:null;
    const aircraft=live?replayMoment(this.result,this.play.t).aircraft:[];
    this.plan.setOverlay({checks:this.mode==='layout'?this.checks:[],usage,aircraft,replay:!!live});
    this.draw3d(aircraft);
  }

  // ---- inspector ------------------------------------------------------------
  field(label,control,unit,tip){
    return this.h('label',{class:'vs-field',title:tip},this.h('span',{class:'vs-field__label',text:label}),
      this.h('span',{class:'vs-field__control'},control,unit?this.h('span',{class:'vs-field__unit',text:unit}):null));
  }
  numberInput(value,{min,max,step=1,onChange,label}){
    const input=this.h('input',{type:'number',class:'vs-input',value:String(value),min,max,step,'aria-label':label});
    input.onchange=()=>{
      const raw=Number(input.value);
      if(!Number.isFinite(raw)){input.value=String(value);return;}
      const clamped=Math.min(max??raw,Math.max(min??raw,raw));input.value=String(clamped);onChange(clamped);
    };
    return input;
  }
  seg(options,current,onPick,label){
    const group=this.h('div',{class:'adt-seg vs-seg',role:'group','aria-label':label});
    for(const [id,text] of options)group.append(this.h('button',{type:'button',text,'aria-pressed':String(id===current),onclick:()=>onPick(id)}));
    return group;
  }
  // The panel's head names what is chosen (버티포트 전체, F1 · FATO); the body holds its fields, then 지우기.
  renderInspector(){
    const h=this.h.bind(this),design=this.design,found=this.selected&&findItem(design,this.selected),editable=this.mode==='layout';
    const set=changes=>this.editDesign(d=>updateItem(d,this.selected,changes));
    const head=(title,kind)=>{retitlePanel(this.inspectorPanel,title,kind??'');return null;};
    const xy=item=>[this.field('X',this.numberInput(item.x,{step:1,min:-2000,max:2000,label:'동쪽 위치',onChange:x=>set({x})}),'m','동쪽 위치'),
      this.field('Y',this.numberInput(item.y,{step:1,min:-2000,max:2000,label:'북쪽 위치',onChange:y=>set({y})}),'m','북쪽 위치')];
    const rows=[];
    if(!found){
      const classes=this.options?.design?.vehicle_classes??[];
      const preset=classes.find(c=>c.d_m===design.vehicle_d_m||c.vehicle_d_m===design.vehicle_d_m);
      const c=countsOf(design);
      rows.push(head('버티포트 전체'),
        h('div',{class:'vs-tags','aria-label':'구성'},...[['FATO',c.fatos],['주기장',c.stands],['충전기',c.chargers],['링크',c.links]]
          .map(([name,count])=>h('span',{class:'vs-tag',text:`${name} ${count}`}))),
        this.field('형식',this.seg(Object.entries(STYLES),design.style,style=>this.editDesign(d=>({...d,style,
          deck_height_m:(this.options?.design?.styles??[]).find(s=>s.id===style)?.deck_height_m??d.deck_height_m})),'버티포트 형식')),
        this.field('데크 높이',this.numberInput(design.deck_height_m,{min:0,max:60,step:1,label:'데크 높이',onChange:v=>this.editDesign(d=>({...d,deck_height_m:v}))}),'m'),
        this.field('기준 기체 D',this.numberInput(design.vehicle_d_m,{min:4,max:30,step:.5,label:'기준 기체 D값',onChange:v=>this.editDesign(d=>({...d,vehicle_d_m:v}))}),'m',
          preset?.label?`기준 기체: ${preset.label}`:'기준 기체의 D값'),
        this.field('KADA 지상 이동장비 수',this.select([{id:'',label:'자동 배치 (게이트 수 기준)'},
          ...design.stands.map((_,i)=>({id:String(i+1),label:String(i+1)}))],String(design.carrier_count??''),
          v=>this.editDesign(d=>({...d,carrier_count:v?Number(v):undefined})),'KADA 지상 이동장비 수')),
        h('p',{class:'vs-note',text:`FATO 지름 ${number(design.vehicle_d_m*1.5,1)} m, 주기장 지름 ${number(design.vehicle_d_m*1.2,1)} m`}));
    }else if(found.kind==='fato'){
      const item=found.item;
      rows.push(head(item.id,'FATO'),this.field('용도',this.seg(Object.entries(FATO_ROLES),item.role,role=>set({role}),'FATO 용도')));
      if(item.role!=='takeoff')rows.push(this.field('진입 방위',this.numberInput(item.approach_deg,{min:0,max:359,step:5,label:'비행체가 들어오는 쪽 방위',onChange:v=>set({approach_deg:v})}),'°',BEARING_TIP));
      if(item.role!=='landing')rows.push(this.field('출발 방위',this.numberInput(item.departure_deg,{min:0,max:359,step:5,label:'비행체가 나가는 쪽 방위',onChange:v=>set({departure_deg:v})}),'°',BEARING_TIP));
      rows.push(...xy(item));
    }else if(found.kind==='stand'){
      const item=found.item,box=h('input',{type:'checkbox',checked:item.charger,onchange:()=>set({charger:box.checked})});
      rows.push(head(item.id,'주기장'),h('label',{class:'vs-check'},box,h('span',{text:'충전기 있음'})),...xy(item));
    }else if(found.kind==='node'){
      rows.push(head(found.item.id,'노드'),...xy(found.item));
    }else{
      const item=found.item,points=pointsOf(design),a=points.get(item.from),b=points.get(item.to);
      rows.push(head(`${item.from} – ${item.to}`,'링크'),
        this.field('방향',this.seg([['both','양방향'],['forward',`${item.from} → ${item.to}`]],item.direction,direction=>set({direction}),'링크 방향')),
        item.direction==='forward'?this.button('방향 뒤집기',{onclick:()=>set({from:item.to,to:item.from})}):null,
        h('p',{class:'vs-note',text:`길이 ${number(Math.hypot(b.x-a.x,b.y-a.y),1)} m`}));
    }
    if(found&&editable)rows.push(h('div',{class:'vs-inspect__actions'},this.button('지우기',{icon:'trash',quiet:true,title:'지우기 (Delete)',onclick:()=>this.removeSelected()})));
    this.inspector.replaceChildren(...rows.filter(Boolean));
    this.inspector.dataset.editable=String(editable);
    for(const control of this.inspector.querySelectorAll?.('input,button')??[])if(!editable)control.disabled=true;
  }
  // The checks of what is on screen, as one chip: the drawing's, or in the terminal mode the floor's.
  renderCheckChip(){
    const chip=this.checkChip;if(!chip)return;
    const terminal=this.mode==='terminal',list=terminal?this.terminalChecks:this.checks;
    if(!list){chip.hidden=true;return;}
    const errors=list.filter(item=>item.level==='error').length;
    // On a narrow bar the chip keeps its count and drops the word 점검 (the whole of it stays in the tooltip).
    chip.hidden=false;chip.replaceChildren(this.h('span',{class:'vs-more',text:'점검 '}),list.length?`${list.length}건`:'통과');
    chip.dataset.tone=errors?'danger':list.length?'caution':'ok';
    chip.title=list.length?list.slice(0,8).map(item=>item.message).join('\n'):`${terminal?'터미널':'배치'} 점검 이상 없음`;
  }
  renderChecks(){
    const h=this.h.bind(this);
    this.renderCheckChip();
    if(!this.checks.length){this.checkList.replaceChildren();return;}
    this.checkList.replaceChildren(h('h3',{class:'adt-section-title vs-checks__title',text:'점검 항목'}),
      ...this.checks.slice(0,30).map(item=>h('button',{type:'button',class:'vs-checks__item',dataset:{level:item.level},text:item.message,
        onclick:()=>{if(item.ids?.[0]){this.selected=item.ids[0];this.plan.select(item.ids[0]);}}})));
  }

  // ---- new, open, save ------------------------------------------------------
  // ▾ beside the name: the saved designs to open, and a new one from a pattern or a blank sheet.
  toggleNew(){if(this.docMenu)this.docMenu.toggle();else this.newPanel.hidden=!this.newPanel.hidden;}
  closeNew(){if(this.docMenu)this.docMenu.close();else if(this.newPanel)this.newPanel.hidden=true;}
  renderNew(){
    const h=this.h.bind(this),patterns=this.options?.design?.patterns??[];
    const pattern=h('select',{class:'vs-select','aria-label':'배치 유형'},...patterns.map(p=>h('option',{value:p.id,text:p.label??p.id})));
    const stands=this.numberInput(4,{min:1,max:this.options?.design?.limits?.template_stands??20,label:'주기장 수',onChange:()=>{}});
    const fatos=this.numberInput(1,{min:1,max:this.options?.design?.limits?.fatos??8,label:'FATO 수',onChange:()=>{}});
    // With unsaved changes it is asked in the sheet, under what asked it, never in a browser dialog.
    const confirm=make=>{
      const go=()=>{this.closeNew();void make();};
      if(this.dirty)askInSheet(this,this.newPanel,{text:'저장하지 않은 변경 있음',yes:'버리고 시작',onYes:go});else go();
    };
    // A design not opened (the question left unanswered) is not shown as the one open.
    this.studySelect.value=this.studyId??'';
    this.newPanel.replaceChildren(
      h('section',{class:'vs-doc-menu__part'},h('h3',{class:'adt-section-title',text:'열기'}),this.studySelect),
      h('section',{class:'vs-doc-menu__part'},h('h3',{class:'adt-section-title',text:'새 설계'}),
        this.field('배치 유형',pattern),this.field('주기장',stands,'개'),this.field('FATO',fatos,'개'),
        h('div',{class:'vs-doc-menu__actions'},
          this.button('이 유형으로 시작',{onclick:()=>confirm(async()=>{
            try{const drawn=await this.api.template({pattern:pattern.value,stands:Number(stands.value),fatos:Number(fatos.value),
              vehicle_d_m:this.design.vehicle_d_m});this.load(drawn.design,drawn.checks);this.say('');}
            catch(error){this.fail('새 설계 실패',error);}})}),
          this.button('빈 도면',{quiet:true,onclick:()=>confirm(async()=>{this.load(emptyDesign(),[]);this.scheduleCheck();this.say('');})}))),
      h('section',{class:'vs-doc-menu__part'},h('h3',{class:'adt-section-title',text:'설치된 버티포트'}),
        h('div',{class:'vs-doc-menu__actions'},this.button('프리셋에서 고르기',{icon:'vertiport',onclick:()=>{this.closeNew();this.presetSheet.open();}}))));
  }
  // ---- presets ---------------------------------------------------------------
  // The installed vertiports by area (서울권, 울산권), each a card with its deck drawn small; one press opens it whole:
  // deck, procedure with half its stands holding an aircraft, and the passenger floor fitted under it.
  async renderPresets(){
    const h=this.h.bind(this),panel=this.presetPanel;
    if(!this.presets){
      panel.replaceChildren(h('p',{class:'vs-note',text:'읽는 중'}));
      try{this.presets=(await this.api.presets()).presets;}
      catch(error){const {text,detail}=failure('프리셋 읽기 실패',error);panel.replaceChildren(h('p',{class:'vs-warn',text,title:detail||text}));return;}
      if(this.disposed)return;
    }
    const regions=[...new Set(this.presets.map(p=>p.region))];
    this.presetRegion=regions.includes(this.presetRegion)?this.presetRegion:regions[0];
    const draw=()=>{
      const shown=this.presets.filter(p=>p.region===this.presetRegion);
      const cards=shown.map(p=>h('button',{type:'button',class:'vs-preset',dataset:{preset:p.id},'aria-pressed':String(this.source?.id===p.id),
        title:`${p.name} 열기`,onclick:()=>this.choosePreset(p)},
        deckSketch(this.document,p.sketch,{label:`${p.name} 배치`}),
        h('span',{class:'vs-preset__name',text:p.name}),
        h('span',{class:'vs-preset__line',text:`FATO ${p.fatos}, 주기장 ${p.stands}`}),
        h('span',{class:'vs-preset__line',text:`${STYLES[p.style]??p.style} ${number(p.deck_height_m)} m, ${p.size_m[0]}×${p.size_m[1]} m`})));
      panel.replaceChildren(h('div',{class:'vs-presets__head'},h('h3',{class:'adt-section-title',text:'설치된 버티포트'}),
        this.seg(regions.map(r=>[r,`${r} ${this.presets.filter(p=>p.region===r).length}`]),this.presetRegion,r=>{this.presetRegion=r;draw();},'권역')),
        shown.length?h('div',{class:'vs-presets__grid'},...cards):h('p',{class:'adt-empty',text:'설치된 버티포트 없음'}));
    };
    if(!this.presets.length){panel.replaceChildren(h('p',{class:'adt-empty',text:'설치된 버티포트 없음'}));return;}
    draw();
  }
  choosePreset(item){
    const go=async()=>{
      this.presetSheet.close();this.say('여는 중','info');
      try{
        const preset=await this.api.preset(item.id);
        if(this.disposed)return;
        this.load(preset.design,preset.checks,{operations:preset.operations,fees:preset.fees,terminal:preset.terminal,source:preset.source});
        this.say(`${preset.source.name} 프리셋`,'ok',`${preset.source.region}, ${preset.source.group}의 설치 버티포트 사본: 배치, 초기 주기 ${preset.operations.initial_stands.length}대, 터미널`);
        soundCue('ui.on',{},this.document);
      }catch(error){this.fail('프리셋 열기 실패',error);}
    };
    // With unsaved changes it is asked in the sheet, under the cards, never in a browser dialog.
    if(this.dirty)askInSheet(this,this.presetPanel,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',onYes:()=>void go()});else void go();
  }
  async refreshStudies(){
    this.studies=(await this.api.studies()).studies;
    const h=this.h.bind(this);
    this.studySelect.replaceChildren(h('option',{value:'',text:this.studies.length?'저장한 설계 열기':'저장한 설계 없음'}),
      ...this.studies.map(s=>h('option',{value:s.id,text:`${s.name}, FATO ${s.fatos}, 주기장 ${s.stands}`})));
    this.studySelect.value=this.studyId??'';this.studySelect.disabled=!this.studies.length;
  }
  async openStudy(id,asked=false){
    if(!id)return;
    if(this.dirty&&!asked){
      askInSheet(this,this.newPanel,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',onYes:()=>void this.openStudy(id,true),
        onNo:()=>{this.studySelect.value=this.studyId??'';}});
      return;
    }
    try{
      const {study}=await this.api.study(id);
      this.load(study.design,study.checks,{studyId:study.id,operations:study.operations,fees:study.fees,terminal:study.terminal??null});
      this.studySelect.value=study.id;this.say('');this.closeNew();
    }catch(error){this.fail('열기 실패',error);}
  }
  async save(){
    if(this.busy)return;
    this.busy=true;this.saveButton.disabled=true;
    try{
      const body={design:this.design,operations:this.operations,fees:this.fees,...(this.terminal?{terminal:this.terminal}:{})};
      const session=this.studySession;
      const {study}=this.studyId?await this.api.update(this.studyId,body):await this.api.create(body);
      if(this.disposed||session!==this.studySession)return;
      this.studyId=study.id;this.dirty=body.design!==this.design||body.operations!==this.operations||body.fees!==this.fees;
      await this.refreshStudies();
      if(session===this.studySession){
        this.say(this.dirty?'미저장':'저장됨',this.dirty?'':'ok');
        // Heard with the word that shows it. Edited while it was on its way, the design is not yet saved.
        if(!this.dirty)soundCue('ui.on',{},this.document);
      }
    }catch(error){this.fail('저장 실패',error);soundCue('ntf.error',{},this.document);}
    finally{this.busy=false;this.saveButton.disabled=false;}
  }

  // ---- operation settings ---------------------------------------------------
  setOps(changes){this.operations={...this.operations,...changes};this.dirty=true;if(this.result)this.stale=true;this.renderModes();this.renderAnalysis();this.applyOverlay();}
  setFees(changes){this.fees={...this.fees,...changes};this.dirty=true;if(this.result)this.stale=true;this.renderModes();this.renderAnalysis();this.applyOverlay();}
  // A card's title may carry its explanation as a tooltip: card(['제목','설명'],...).
  card(title,...children){
    const [text,tip]=Array.isArray(title)?title:[title];
    return this.h('section',{class:'vs-card'},this.h('h3',{class:'vs-card__title',text,title:tip}),...children.filter(Boolean));
  }
  select(options,current,onPick,label){
    const select=this.h('select',{class:'vs-select','aria-label':label},...options.map(o=>this.h('option',{value:o.id,text:o.label})));
    select.value=current;select.onchange=()=>onPick(select.value);return select;
  }
  // 운영 설정, in the order an aircraft meets it: the turn itself as one strip (도착, 주기장, 출발; the bar above it shows
  // what takes the time), then the aircraft already on the deck when the day starts, chosen on the deck itself, then
  // the demand, the rules and the money.
  renderOperate(){
    if(!this.operations||!this.options){this.operatePane.replaceChildren();return;}
    const h=this.h.bind(this),ops=this.operations,fees=this.fees,design=this.design;
    const num=(key,label,unit,range)=>this.field(label,this.numberInput(ops[key],{...range,label,onChange:v=>this.setOps({[key]:v})}),unit);
    const fee=(key,label,unit)=>this.field(label,this.numberInput(fees[key],{min:0,max:1e9,step:100,label,onChange:v=>this.setFees({[key]:v})}),unit);
    const redraw=changes=>{this.setOps(changes);this.renderOperate();};
    const steps=ops.turnaround,taxi=taxiLengths(design),speed=ops.taxi_speed_mps;
    const step=(index,changes)=>redraw({turnaround:this.operations.turnaround.map((s,i)=>i===index?{...s,...changes}:s)});
    const ground=(metres,group)=>({key:`taxi_${group}`,group,kind:'ground',label:'지상 이동',seconds:metres!=null?metres/speed:null,
      note:metres!=null?`평균 ${number(metres)} m`:'이어진 길 없음',title:'FATO와 주기장 사이 지상 이동, 도면의 링크를 따라 계산'});
    const flow=turnaroundFlow(this,{items:[
      {key:'hold',group:'도착',kind:'wait',label:'최대 공중 대기',value:ops.max_hold_s==null?null:Math.round(ops.max_hold_s/6)/10,unit:'분',min:0,max:240,step:1,
        blank:'제한 없음',note:ops.demand_per_hour==null?'수요 지정 때 적용':'넘으면 회항',onChange:v=>redraw({max_hold_s:v==null?null:Math.round(v*60)}),
        title:'착륙할 FATO와 주기장을 공중에서 기다릴 수 있는 최대 시간, 비우면 제한 없음'},
      {key:'landing',group:'도착',kind:'landing',label:'착륙',value:ops.landing_s,unit:'초',min:5,max:900,step:5,seconds:ops.landing_s,note:'FATO 점유',
        onChange:v=>redraw({landing_s:v}),title:'진입부터 접지와 FATO 비우기 전까지 FATO를 점유하는 시간'},
      {key:'fato_buffer',group:'도착',kind:'pad',label:'FATO 분리 시간',value:ops.fato_buffer_s,unit:'초',min:0,max:600,step:5,note:'다음 기체까지',title:'착륙이나 이륙 뒤 다음 기체가 FATO를 쓰기까지의 간격',
        onChange:v=>redraw({fato_buffer_s:v})},
      {...ground(taxi.in_m,'도착'),aria:'지상 이동 속도',value:speed,unit:'m/s',min:.2,max:15,step:.1,note:taxi.in_m!=null?`평균 ${number(taxi.in_m)} m, ${spell(taxi.in_m/speed)}`:'이어진 길 없음',
        onChange:v=>redraw({taxi_speed_mps:v})},
      ...steps.map((s,index)=>({key:`step${index}`,group:'주기장',kind:s.charger?'charge':'stand',label:s.label,value:Math.round(s.seconds/6)/10,unit:'분',
        min:0,max:120,step:.5,seconds:s.seconds,rename:text=>step(index,{label:text}),onChange:v=>step(index,{seconds:Math.round(v*60)}),
        remove:steps.length>1?()=>redraw({turnaround:this.operations.turnaround.filter((_,i)=>i!==index)}):null,
        toggle:{label:'충전기',on:s.charger,title:'충전기가 있는 주기장에서만 하는 단계',onChange:on=>step(index,{charger:on})}})),
      {key:'departure_hold',group:'주기장',kind:'wait',label:'이륙 허가 대기',value:ops.departure_hold_s,unit:'초',min:0,max:3600,step:10,
        seconds:ops.departure_hold_s,note:'준비 끝난 뒤 출발 전',onChange:v=>redraw({departure_hold_s:v}),title:'턴어라운드가 끝난 뒤 주기장에서 이륙 허가를 기다리는 시간'},
      {...ground(taxi.out_m,'출발'),fixed:taxi.out_m!=null?spell(taxi.out_m/speed):'—',note:taxi.out_m!=null?`평균 ${number(taxi.out_m)} m, 같은 속도`:'이어진 길 없음'},
      {key:'takeoff',group:'출발',kind:'takeoff',label:'이륙',value:ops.takeoff_s,unit:'초',min:5,max:900,step:5,seconds:ops.takeoff_s,note:'FATO 점유',
        onChange:v=>redraw({takeoff_s:v}),title:'FATO에 올라 이륙해 FATO를 벗어날 때까지 점유하는 시간'},
      {key:'stand_buffer',group:'출발',kind:'stand',label:'주기장 교대 여유',value:ops.stand_buffer_s,unit:'초',min:0,max:600,step:5,note:'다음 기체 진입까지',
        onChange:v=>redraw({stand_buffer_s:v})},
    ],onAdd:()=>redraw({turnaround:[...this.operations.turnaround,{id:`step${Date.now()}`,label:'새 단계',seconds:60,charger:false}]}),
    addDisabled:steps.length>=(this.options.limits?.turnaround_steps??12)});
    const saturated=ops.demand_per_hour==null;
    const demandInput=this.numberInput(ops.demand_per_hour??12,{min:.1,max:600,step:1,label:'시간당 도착 수',onChange:v=>this.setOps({demand_per_hour:v})});
    // One rectangle (user, 2026-12-16): the turn across the top, and under it three columns whose cards end on one line
    // whatever each holds (vertiport_studio.css .vs-form--ops).
    const place=(node,slot)=>{node.dataset.slot=slot;return node;};
    this.operatePane.replaceChildren(place(flow,'flow'),place(this.parkedCard(),'parked'),
      place(this.card('수요와 운영 시간',num('hours','운영 시간','시간',{min:1,max:24,step:1}),
        this.field('도착 수요',this.seg([['full','최대로 채우기'],['set','시간당 지정']],saturated?'full':'set',
          pick=>redraw({demand_per_hour:pick==='full'?null:12}),'도착 수요')),
        saturated?null:this.field('시간당 도착',demandInput,'대')),'demand'),
      place(this.card('규칙',this.field('FATO 동시 사용',this.select(this.options.fato_rules,ops.fato_rule,v=>this.setOps({fato_rule:v}),'FATO 동시 사용 규칙')),
        this.field('지상 규칙',this.select(this.options.ground_rules,ops.ground_rule,v=>this.setOps({ground_rule:v}),'지상 이동 규칙')),
        this.field('우선권',this.select(this.options.priorities,ops.priority,v=>this.setOps({priority:v}),'FATO 우선권'))),'rules'),
      place(this.card(['탑승과 요금','요금은 가정값, 실제 값으로 바꿔 쓰기'],this.field('좌석',this.numberInput(ops.seats,{min:1,max:30,step:1,label:'좌석 수',onChange:v=>this.setOps({seats:Math.round(v)})}),'석'),
        num('load_factor','탑승률','0–1',{min:0,max:1,step:.05}),fee('landing_fee','착륙료','원/회'),fee('parking_fee_per_min','주기료','원/분'),
        this.field('무료 주기',this.numberInput(fees.parking_free_min,{min:0,max:600,step:1,label:'무료 주기 시간',onChange:v=>this.setFees({parking_free_min:v})}),'분'),
        fee('charging_price_per_kwh','충전 단가','원/kWh'),
        this.field('1회 충전량',this.numberInput(fees.energy_per_turn_kwh,{min:0,max:2000,step:5,label:'1회 충전량',onChange:v=>this.setFees({energy_per_turn_kwh:v})}),'kWh'),
        fee('passenger_fee','여객 이용료','원/인')),'fees'));
  }
  // The aircraft on the deck when the day starts: a press on a stand puts one there or takes it away, and each one
  // says how long until its turnaround is done (0: ready to go).
  parkedCard(){
    const h=this.h.bind(this),design=this.design,ids=design.stands.map(s=>s.id);
    const parked=new Map((this.operations.initial_stands??[]).filter(p=>ids.includes(p.stand)).map(p=>[p.stand,p.ready_s]));
    const write=map=>{this.setOps({initial_stands:[...map].map(([stand,ready_s])=>({stand,ready_s})),initial_aircraft:map.size});this.renderOperate();};
    const toggle=id=>{const next=new Map(parked);if(next.has(id))next.delete(id);else next.set(id,0);write(next);};
    const fill=count=>write(new Map(ids.slice(0,count).map(id=>[id,parked.get(id)??0])));
    const rows=ids.filter(id=>parked.has(id)).map(id=>this.field(id,this.numberInput(Math.round(parked.get(id)/6)/10,{min:0,max:120,step:1,
      label:`${id} 남은 턴어라운드`,onChange:v=>{const next=new Map(parked);next.set(id,Math.round(v*60));this.setOps({initial_stands:[...next].map(([stand,ready_s])=>({stand,ready_s}))});}}),'분'));
    const sketch=sketchOf(design);
    return this.card(['초기 조건: 주기된 기체','주기장을 눌러 기체를 두거나 빼기, 남은 턴어라운드는 그 기체가 출발 준비를 마칠 때까지'],
      ids.length?h('div',{class:'vs-parked'},deckSketch(this.document,sketch,{label:'처음 주기할 주기장 고르기',parked:new Set(parked.keys()),onStand:toggle}),
        h('div',{class:'vs-parked__side'},h('strong',{class:'vs-parked__count',text:`주기 ${parked.size} / ${ids.length}대`}),
          h('div',{class:'vs-parked__quick'},this.button('비우기',{quiet:true,onclick:()=>fill(0)}),
            this.button('절반',{quiet:true,onclick:()=>fill(Math.max(1,Math.ceil(ids.length/2)))}),this.button('모두',{quiet:true,onclick:()=>fill(ids.length)})))):
        h('p',{class:'adt-empty',text:'주기장 없음'}),
      rows.length?h('h4',{class:'vs-subtitle',text:'남은 턴어라운드'}):null,rows.length?h('div',{class:'vs-parked__rows'},...rows):null);
  }

  // ---- analysis -------------------------------------------------------------
  async analyze(){
    if(this.busy)return;
    this.busy=true;this.runButton.disabled=true;this.say('분석 중','info');this.stopPlayback();
    const started=Date.now();
    try{
      const before=this.result?.summary??null;
      const design=this.design,operations=this.operations,fees=this.fees;
      const result=await this.api.analyze({design,operations,fees});
      if(this.disposed)return;
      if(design!==this.design||operations!==this.operations||fees!==this.fees){this.say('입력 변경, 다시 분석','caution');return;}
      this.result=result;this.previous=before;
      this.stale=false;this.play.t=0;this.checks=this.result.checks;
      this.say('');this.stageView='plan';this.root.dataset.stage='plan';
      this.mode='';this.setMode('analysis');this.renderAnalysis();this.renderChecks();
      // The results are heard arriving: the chime after a long run, a short acknowledgement after one over at
      // once (shell/sound decides by the time taken). Asked before their panel is opened, so that the panel
      // opening is not a second sound for the same news.
      soundCue('ntf.done',{elapsedMs:Date.now()-started},this.document);
      // Asked for, the results are shown: their panel opens even if it was closed.
      if(!this.analysisPanels?.isOpen('results'))this.analysisPanels?.set('results',true);
    }catch(error){
      this.fail('분석 실패',error);
    }finally{this.busy=false;this.runButton.disabled=false;}
  }
  tile(label,value,note,state,tip){return this.h('div',{class:'vs-tile',dataset:state?{state}:{},title:tip},this.h('span',{class:'vs-tile__label',text:label}),
    this.h('strong',{class:'vs-tile__value',text:value}),note?this.h('span',{class:'vs-tile__note',text:note}):null);}
  renderAnalysis(){
    const h=this.h.bind(this),result=this.result;
    this.renderPlaybar();
    if(!result){
      this.analysisPane.replaceChildren(h('p',{class:'adt-empty vs-pane__empty',text:'분석 결과 없음'}));
      return;
    }
    const s=result.summary,limits=result.limits,charges=result.charges,doc=this.document;
    const nodes=this.stale?[]:[this.trafficCard];
    if(this.stale)nodes.push(h('p',{class:'vs-stale',title:'설계나 설정이 바뀌기 전의 결과, 분석 실행으로 갱신',text:'입력 변경 전 결과'}));
    nodes.push(h('div',{class:'vs-tiles'},
      this.tile(s.saturated?'시간당 최대 처리량':'시간당 처리량',`${number(s.movements_per_hour,1)}회`,versus(s.movements_per_hour,this.previous?.movements_per_hour,'이착륙 합계')),
      this.tile('시간당 회전',`${number(s.turnarounds_per_hour,1)}대`,versus(s.turnarounds_per_hour,this.previous?.turnarounds_per_hour,`턴어라운드 ${duration(s.turnaround_s)}`)),
      this.tile(`${number(s.hours)}시간 처리량`,`${number(s.movements)}회`,`여객 ${number(s.passengers)}명`),
      this.tile('병목',limits.limiting_label,limits.limiting==='ground'?'지상 규칙':null,'limiting',
        limits.limiting==='ground'?'지상 이동 규칙이 처리량을 낮춤':'가장 먼저 한계에 닿는 자원'),
      this.tile('출발 대기',duration(s.mean_departure_wait_s),`최대 ${duration(s.max_departure_wait_s)}`),
      s.mean_arrival_hold_s!=null?this.tile('도착 대기',duration(s.mean_arrival_hold_s),`최대 ${duration(s.max_arrival_hold_s)}`):
        this.tile('주기장 체류',duration(s.mean_stand_time_s),`사용 ${s.stands_in_use}곳`)));
    if(s.stands_without_charger.length)nodes.push(h('p',{class:'vs-warn',text:`충전기 없어 미사용: ${s.stands_without_charger.join(', ')}`}));
    if(s.initial_unplaced?.length)nodes.push(h('p',{class:'vs-warn',text:`쓸 수 없는 주기장이라 처음 주기에서 뺌: ${s.initial_unplaced.join(', ')}`}));
    if(s.diverted)nodes.push(h('p',{class:'vs-warn',text:`최대 공중 대기 ${duration(result.operations.max_hold_s)}를 넘어 회항 ${number(s.diverted)}대`}));
    nodes.push(this.card(['한계 자원','시간당 회전으로 본 자원별 한계와 실제 회전'],limitBars(doc,limits,s.turnarounds_per_hour)),
      this.card('시간대별 처리량',h('div',{class:'vs-legend'},h('span',{class:'vs-legend__item',dataset:{series:'arrival'},text:'도착'}),
        h('span',{class:'vs-legend__item',dataset:{series:'departure'},text:'출발'})),hourlyChart(doc,result.hourly)),
      this.card('자원 사용률',h('h4',{class:'vs-subtitle',text:'FATO'}),usageBars(doc,result.resources.fatos,{note:r=>`착륙 ${r.landings}, 이륙 ${r.takeoffs}`}),
        h('h4',{class:'vs-subtitle',text:'주기장'}),usageBars(doc,result.resources.stands,{note:r=>r.used?`${r.turns}회전`:'사용 안 함'}),
        h('h4',{class:'vs-subtitle',text:'많이 쓰인 링크'}),usageBars(doc,[...result.resources.links].sort((a,b)=>b.runs-a.runs).slice(0,6),
          {label:r=>`${r.from}–${r.to}`,note:r=>`${r.runs}회 통과`})));
    this.ganttChart=gantt(doc,result);this.ganttChart.setTime(this.play.t);
    nodes.push(this.card(`자원 점유 ${number(result.timeline.window_s/3600,2)}시간`,h('div',{class:'vs-legend'},
      h('span',{class:'vs-legend__item',dataset:{series:'landing'},text:'착륙'}),h('span',{class:'vs-legend__item',dataset:{series:'takeoff'},text:'이륙'}),
      h('span',{class:'vs-legend__item',dataset:{series:'turn'},text:'턴어라운드'}),h('span',{class:'vs-legend__item',dataset:{series:'wait'},text:'출발 대기'}),
      h('span',{class:'vs-legend__item',dataset:{series:'reserved'},text:'예약과 분리'})),
      h('div',{class:'vs-gantt-wrap'},this.ganttChart)));
    const table=h('table',{class:'vs-table'},h('thead',{},h('tr',{},h('th',{text:'항목'}),h('th',{text:'수량'}),h('th',{text:'금액'}))),
      h('tbody',{},...charges.items.map(item=>h('tr',{},h('td',{text:item.label}),h('td',{text:`${number(item.quantity,1)} ${item.unit}`}),
        h('td',{text:money(item.amount,charges.currency)})))),
      h('tfoot',{},h('tr',{},h('th',{text:`${number(s.hours)}시간 합계`}),h('td',{}),h('th',{text:money(charges.total,charges.currency)}))));
    nodes.push(this.card(['시설 사용료','입력한 가정 요금으로 계산'],table,h('div',{class:'vs-tiles vs-tiles--small'},
      this.tile('시간당 수입',money(charges.per_hour,charges.currency)),this.tile('회전당 부담',money(charges.per_turnaround,charges.currency),null,null,'운항사가 내는 금액'),
      this.tile('여객 1인당',money(charges.per_passenger,charges.currency),`탑승률 ${percent(result.operations.load_factor)}`))));
    this.analysisPane.replaceChildren(...nodes);
  }

  // ---- replay ---------------------------------------------------------------
  // The replay's controls float under the drawing (DESIGN.md: what handles the scene itself stands in a panel at its
  // foot); who is where stands in the panel's head. Only a live result has a replay.
  renderPlaybar(){
    const h=this.h.bind(this),live=Boolean(this.result&&!this.stale);
    offerPanel(this.analysisPanels,'transport',live,true);
    offerPanel(this.analysisPanels,'replay3d',live&&this.stageView==='plan',false);
    if(!live){this.playbar.replaceChildren();this.analysisPanels?.setMeta('transport','');return;}
    const windowS=this.result.timeline.window_s;
    this.playButton=this.button('',{icon:this.play.playing?'pause':'start',title:this.play.playing?'멈춤':'재생',onclick:()=>this.togglePlayback()});
    this.slider=h('input',{type:'range',class:'vs-slider',min:0,max:windowS,step:'any',value:String(this.play.t),'aria-label':'재생 시각'});
    this.slider.oninput=()=>this.seek(Number(this.slider.value));
    this.clockLabel=h('span',{class:'vs-clock',text:clock(this.play.t)});
    const speed=this.seg(SPEEDS.map(v=>[v,`${v}×`]),this.play.speed,v=>{this.play.speed=v;this.renderPlaybar();},'재생 속도');
    // A ladder of speeds: each step has its own note, higher as it is faster (shell/sound/press_cues.js).
    for(const step of speed.children)step.setAttribute('data-sound','ui.step');
    this.playbar.replaceChildren(this.playButton,this.clockLabel,this.slider,speed);
    this.showMoment();
  }
  showMoment(){
    if(!this.replayActive)return;
    const {aircraft,waiting,pads}=replayMoment(this.result,this.play.t);
    this.plan.setAircraft(aircraft);this.draw3d(aircraft);this.ganttChart?.setTime?.(this.play.t);
    const time=clock(this.play.t);
    if(this.clockLabel)this.clockLabel.textContent=`${time} / ${clock(this.result.timeline.window_s)}`;
    if(this.slider){this.slider.value=String(this.play.t);this.slider.setAttribute('aria-valuetext',time);}
    const taxi=aircraft.filter(a=>a.state==='taxi_in'||a.state==='taxi_out');
    const parked=aircraft.filter(a=>a.state==='stand').length;
    this.analysisPanels?.setMeta('transport',`주기 ${parked}, 지상 이동 ${taxi.length}, 착륙 대기 ${waiting.length}`);
    const padLabels=this.design.fatos.map(f=>{
      const use=pads.get(f.id);
      return use?`${f.id}: ${use.id} ${STATE_LABELS[use.state]}`:`${f.id}: 미점유`;
    });
    this.padStatus.textContent=padLabels.join('  /  ');
    this.groundStatus.textContent=taxi.length?'지상 이동  '+taxi.map(a=>`${a.id} (${a.linkFrom} → ${a.linkTo})`).join('  /  '):'지상 이동 없음';
    this.queueSummary.textContent=`착륙 대기 ${waiting.length}대`+(waiting.length>VISIBLE_HOLDS?`, 선두 ${VISIBLE_HOLDS}대 표시`:'');
    if(this.queueFlights!==waiting){
      // Forward play only adds at the tail. Keep existing rows and their scroll
      // position as the day's queue grows or individual landings are cleared.
      if(!this.queueRows||this.play.t<this.queueTime){
        this.queueRows=new Map();this.queueList.replaceChildren();
      }else{
        const remaining=new Set(waiting);
        for(const [flight,row] of this.queueRows)if(!remaining.has(flight)){row.remove();this.queueRows.delete(flight);}
      }
      const added=[];
      for(const flight of waiting)if(!this.queueRows.has(flight)){
        const row=this.h('li',{text:flight.aircraft,title:`도착 요청 ${clock(flight.requested_s)}`});
        this.queueRows.set(flight,row);added.push(row);
      }
      this.queueList.append(...added);this.queueFlights=waiting;this.queueTime=this.play.t;
    }
    this.queueList.hidden=!waiting.length;
  }
  seek(t){this.play.t=Math.max(0,Math.min(this.result?.timeline.window_s??0,t));this.showMoment();}
  // Play and pause are one switch: heard as what it became, and not at all if the replay could not start.
  // A replay that runs out stops unheard.
  togglePlayback(){
    const was=this.play.playing;
    if(was)this.stopPlayback();else this.startPlayback();this.renderPlaybar();
    if(this.play.playing!==was)soundCue(was?'ui.off':'ui.on',{},this.document);
  }
  startPlayback(){
    if(!this.result||this.stale||this.play.playing)return;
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
        this.play.t=this.result.timeline.window_s;this.play.playing=false;this.play.frame=null;this.renderPlaybar();return;
      }
      this.showMoment();this.play.frame=raf(tick);
    };
    this.play.frame=raf(tick);
  }
  stopPlayback(){
    this.play.playing=false;
    if(this.play.frame!=null)this.window?.cancelAnimationFrame?.(this.play.frame);
    this.play.frame=null;
  }

  activate(){
    this.view3d.theme?.();
    if(this.mode==='terminal')this.tycoon?.activate();
    (this.window?.requestAnimationFrame??(fn=>fn()))(()=>{this.plan.render();this.view3d.request();this.place();this.refit();});
  }
  deactivate(){this.stopPlayback();this.helpPanel?.close?.();this.closeNew();}
  destroy(){
    this.disposed=true;this.stopPlayback();if(this.checkTimer!==null)this.clearTimer(this.checkTimer);
    if(this.layoutTimer!=null)this.clearTimer(this.layoutTimer);
    this.helpPanel?.close?.();this.closeNew();this.dockWatch?.disconnect();this.dockSize?.disconnect();
    this.tycoon?.destroy();this.tycoon=null;
    this.document.removeEventListener?.('visibilitychange',this.onVisibility);
    this.window?.removeEventListener?.('resize',this.resize);this.plan.destroy();this.view3d.destroy();
    this.layoutPanels?.destroy();this.analysisPanels?.destroy();
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];
    this.root.remove();
  }
}
