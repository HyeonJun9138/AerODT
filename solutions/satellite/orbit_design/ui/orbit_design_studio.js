// OrbitSim's orbit design (궤도 설계): lay out a constellation and see what it gives before
// anything is simulated.
//
// The design starts as the run's own (GET /api/sdc/configuration). Each change of it is
// analysed by the server (POST /api/sdc/orbit-design, stateless) and shown as figures, a
// timeline and the constellation at its start time in the 3D scene. The page keeps no
// state of the run. Its one write is "이 설계로 실행 구성": the run configuration with this
// constellation in it (PUT /api/sdc/configuration), which makes a new run, so a run that
// has already stepped is replaced only after the page has asked.
import {DESIGN_FIELDS,LAYOUTS,LINK_COLUMNS,ORBIT_FIELDS,STATION_COLUMNS,TARGET_COLUMNS,accessRows,analysisRequest,applyRequest,errorText,figure,
  formValues,layoutOf,linkRows,networkFigures,orbitFigure,orbitFigures,orbitValues,placeRows,placesFrame,readDesign,replacedRun,restView,runState,
  satelliteCount,sceneFrame,STATION_FIELDS,stationValues,timeline} from './orbit_design_model.js';
import {recenterButton,spaceSceneTools} from '../../operations/ui/space_view.js';
import {ScenePanels} from '../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../platform/web/shell/scene_credits.js';
import {OrbitGuide} from './orbit_guide.js';
import {withOpportunity} from './mission_design.js';
import {interiorText} from '../../../../platform/web/shell/interior_language.js';

const STYLE=new URL('./orbit_design.css',import.meta.url).href;
const NS='http://www.w3.org/2000/svg';
const DEBOUNCE_MS=600;
const READ_TIMEOUT_MS=8000;
// A hundred and twenty satellites over three days is far more geometry than the usual second or two.
const ANALYSIS_TIMEOUT_MS=120000;
const ROW_UNITS=10,BAR_UNITS=6;
const NO_ENGINE='지도 엔진 미준비';
const HOME_LABELS={earth:'지구 전체가 보이는 처음 시점으로',cluster:'군집이 보이는 처음 시점으로'};
const SCENE_STATUS={loading:'지도 불러오는 중',ready:'',error:'지도 표시 실패',imagery_error:'지도 영상 수신 오류'};
// Where the analysis stands as the chip's tone: the word says it, the dot repeats it.
const RUN_TONES={loading:'info',running:'info',done:'ok',failed:'danger',invalid:'caution'};

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-orbit-design-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-orbit-design-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

export class OrbitDesignStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    loadScene=()=>import('/visualization/orbit_scene.js'),
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    Object.assign(this,{document,window,host,fetch,style,loadScene,setTimer,clearTimer});
    this.active=false;this.generation=0;this.timer=null;this.request=0;
    this.configuration=null;this.loading=false;this.loadError='';
    this.design=null;this.result=null;this.analysed=null;this.running=false;this.error='';this.shown=undefined;
    this.scene=null;this.scenePending=false;this.sceneReady=false;this.sceneState='';this.frame={};this.sizer=null;
    this.applying=false;this.confirming=null;this.notice=null;
    this.inputs={};this.live={};
    // How the satellites are laid out, and the orbit list's rows: {id, name, plane, cells: {key: {shown, exact}}, inputs: {key: input}}.
    this.layout='walker';this.orbitRows=[];this.stationRows=[];
    // Where the scene rests (restView), and which kind of rest it is: the camera is moved only when the kind changes.
    this.rest=null;this.restKind='earth';
  }
  async start(){
    await this.style(this.document);
    this.build();this.activate();
    return this;
  }
  activate(){
    if(this.active||!this.root)return;
    this.active=true;
    if(!this.configuration)void this.load();
    // An analysis that was dropped on leaving, or never answered, is asked again; the form is as it was left.
    else if(this.requestBody()&&this.wanted()!==this.analysed)this.schedule(0);
    // The globe's credits go to the frame's 출처 (shell/scene_credits.js), not onto the scene.
    showCredits(this.document,'orbit_design',{nodes:[this.creditBox],ion:true});
    this.firstView=this.openScene();
    this.paint();
  }
  // Off screen it asks nothing, answers on their way are dropped, and the scene's graphics memory goes back.
  deactivate(){
    this.active=false;this.generation++;this.request++;
    this.guide?.planner.stop();
    this.cancel();
    this.loading=false;this.running=false;this.applying=false;this.confirming=null;
    hideCredits(this.document,'orbit_design');
    this.spaceTools?.detach();this.scene?.close();this.scene=null;this.sceneReady=false;this.sceneState='';
    this.paint();
  }
  destroy(){this.deactivate();this.spaceTools?.destroy();this.spaceTools=null;this.sheetWatch?.disconnect();this.sheetWatch=null;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];this.root?.remove();this.root=null;}

  // ---- requests
  async call(path,{method='GET',body,timeout=READ_TIMEOUT_MS,signal}={}){
    let response;
    try{
      const deadline=globalThis.AbortSignal?.timeout?.(timeout);
      response=await this.fetch(path,{method,cache:'no-store',headers:body?{'Content-Type':'application/json'}:{},
        ...(body?{body:JSON.stringify(body)}:{}),signal:signal&&deadline&&globalThis.AbortSignal?.any?AbortSignal.any([signal,deadline]):signal??deadline});
    }catch{throw new Error('서버 응답 없음');}
    let value=null;
    try{value=await response.json();}catch{/* an answer without a body is still an answer */}
    if(!response.ok){const error=new Error(errorText(value,response.status));error.status=response.status;throw error;}
    return value;
  }
  async load(){
    const generation=this.generation;
    this.loading=true;this.loadError='';this.paint();
    try{
      const configuration=await this.call('/api/sdc/configuration');
      if(generation!==this.generation)return;
      this.configuration=configuration;this.loading=false;
      const values=formValues(configuration);
      for(const field of DESIGN_FIELDS){this.inputs[field.key].value=values[field.key];this.inputs[field.key].disabled=false;}
      this.layout=layoutOf(configuration);this.buildOrbits(orbitValues(configuration));this.buildStations(stationValues(configuration));
      for(const button of this.live.layout.children)button.disabled=false;
      this.paintPlaces();
      this.frame=placesFrame(configuration);this.showFrame();
      this.changed(0);
    }catch(error){
      if(generation!==this.generation)return;
      this.loading=false;this.loadError=error.message;this.paint();
    }
  }
  values(){return Object.fromEntries(DESIGN_FIELDS.map(field=>[field.key,this.inputs[field.key].value]));}
  // The orbit list as typed, each figure the exact one while it still shows what was read.
  orbitList(){return this.orbitRows.map(row=>({id:row.id,name:row.name,plane:row.plane,
    ...Object.fromEntries(ORBIT_FIELDS.map(field=>[field.key,orbitFigure(row.cells[field.key],row.inputs[field.key].value)]))}));}
  // The station list as typed, each station otherwise as the run has it.
  stationList(){return this.stationRows.map(row=>({...row.station,
    ...Object.fromEntries(STATION_FIELDS.map(field=>[field.key,orbitFigure(row.cells[field.key],row.inputs[field.key].value)]))}));}
  // Whether a station figure was typed over here: only then are the stations this page's to write.
  stationsEdited(){return this.stationRows.some(row=>STATION_FIELDS.some(field=>
    orbitFigure(row.cells[field.key],row.inputs[field.key].value)!==String(row.cells[field.key].exact)));}
  read(){return readDesign(this.values(),{layout:this.layout,orbits:this.orbitList(),stations:this.stationList(),base:this.configuration?.constellation});}
  pickLayout(layout){
    if(!this.configuration||layout===this.layout||!LAYOUTS.some(([value])=>value===layout))return;
    // Nothing is being typed: the other layout is looked at at once.
    this.layout=layout;this.changed(0);
  }
  // What the form now asks to be analysed (null while it cannot be), and the same as one comparable text.
  requestBody(){return this.configuration&&this.design?.valid?withOpportunity(analysisRequest(this.configuration,this.design),this.guide?.planner.previewPlan):null;}
  calculate(body,signal){return this.call('/api/sdc/orbit-design',{method:'POST',body,timeout:ANALYSIS_TIMEOUT_MS,signal});}
  wanted(){const body=this.requestBody();return body&&JSON.stringify(body);}
  // A design value was changed. An answer still on its way is for a design no longer on the form.
  changed(delay=DEBOUNCE_MS){
    if(!this.configuration)return;
    this.design=this.read();
    this.guide.planner.syncDesign();
    this.request++;this.running=false;this.confirming=null;this.notice=null;
    if(this.design.valid&&this.active)this.schedule(delay);else this.cancel();
    this.paint();
  }
  cancel(){
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=null;
  }
  schedule(ms){
    this.cancel();
    this.timer=this.setTimer(()=>{this.timer=null;void this.analyse();},ms);
  }
  async analyse(){
    const body=this.active?this.requestBody():null,key=body&&JSON.stringify(body);
    // Nothing to ask, or changed and changed back within the wait: what is shown already answers it.
    if(!body||(key===this.analysed&&this.result&&!this.error)){this.paint();return;}
    const request=++this.request,generation=this.generation;
    this.running=true;this.paint();
    try{
      const result=this.guide.planner.cache.get(key)??await this.calculate(body);
      if(request!==this.request||generation!==this.generation)return;
      // An answer without a body is no analysis: said so in a word, not as a script's error.
      if(!result||typeof result!=='object')throw Object.assign(new Error('분석 결과 없음'),{shown:true});
      const frame=sceneFrame(result);
      this.result=result;this.analysed=key;this.error='';this.errorDetail='';
      this.frame=frame;this.showFrame();
      this.placeRest(restView(this.preview?.result??result));
    }catch(error){
      if(request!==this.request||generation!==this.generation)return;
      // The last good result stays on screen, said to be the earlier one. A server's own words are shown; a script's
      // error is not (its words go to the tooltip).
      const own=error?.shown||Number.isFinite(error?.status)||/[가-힣]/.test(String(error?.message??''));
      this.error=own?error.message:'분석 실패';this.errorDetail=String(error?.message??'');
    }
    this.running=false;this.paint();
  }
  retry(){if(this.active&&this.requestBody()){this.error='';this.schedule(0);this.paint();}}
  // Looking across the table must not overwrite the form or its last valid analysis.
  previewCandidate(row){
    const previous=this.preview;
    this.preview=row?.result?row:null;
    if(previous!==this.preview){
      this.showFrame();this.placeRest(restView(this.preview?.result??this.result));
    }
    this.paint();
  }
  // At globe scale several sites share a few pixels. Keep every point, footprint and
  // link, but label just the site being compared, leaving the analysis frame intact.
  showFrame(){
    const frame=this.preview?sceneFrame(this.preview.result):this.frame;
    if(!this.scene||!frame.stations)return;
    const focus=this.guide.place.hidden?null:this.guide.place.value;
    const names=rows=>rows.map(p=>({...p,name:p.id===focus?interiorText(p.name??p.id):''}));
    this.scene.setFrame({...frame,stations:names(frame.stations),targets:names(frame.targets)});
  }
  // A cluster is looked at from over it, a constellation round the Earth from the whole Earth. The camera is
  // taken there only when that changes: a figure typed over moves the rest, not the view being looked at.
  placeRest(rest){
    const kind=rest?'cluster':'earth',moved=kind!==this.restKind;
    this.rest=rest;this.restKind=kind;this.scene?.setRest(rest);
    if(moved)this.scene?.home();
    this.homeButton.setAttribute('aria-label',HOME_LABELS[kind]);
  }

  // ---- the one write: this design as the run configuration
  async apply(confirmed=false){
    if(this.applying||!this.active||!this.design?.valid||this.guide.planner.comparing)return;
    // The stations are written only when a figure of theirs was typed over here.
    const generation=this.generation,constellation=this.design.constellation,stations=this.stationsEdited()?this.design.stations:undefined;
    this.applying=true;this.notice=null;this.paint();
    try{
      if(!confirmed){
        const replaced=replacedRun(await this.call('/api/sdc'));
        if(generation!==this.generation)return;
        if(replaced){this.confirming=replaced;this.applying=false;this.paint();this.live.confirmButton.focus?.();return;}
      }
      this.confirming=null;
      // Read again just before writing: an execution target bound since this page opened stays bound.
      const current=await this.call('/api/sdc/configuration');
      if(generation!==this.generation)return;
      const sent=applyRequest(current,constellation,stations);
      let status;
      try{status=await this.call('/api/sdc/configuration',{method:'PUT',body:sent});}
      catch(error){
        // What became of a write is said even if the page was left while it was on its way.
        this.notice={level:'danger',text:error.message};
        if(generation===this.generation)this.applying=false;
        this.paint();return;
      }
      const before=this.wanted();
      this.configuration=sent;
      // The list starts again from the run's stations as they now are, those just written or, when none were
      // typed over, the run's as it was just read: what is typed next is told apart from those.
      this.buildStations(stationValues(sent));this.design=this.read();
      this.guide.planner.syncDesign();
      this.notice={level:'ok',text:`적용 완료, 위성 ${figure(status?.satellites?.length??satelliteCount(constellation))}기`};
      if(generation!==this.generation){this.paint();return;}
      // Stations or targets that were changed elsewhere meanwhile are the run's now: look at the design with them.
      if(this.wanted()!==before){this.paintPlaces();if(this.requestBody())this.schedule(0);}
    }catch(error){
      if(generation!==this.generation)return;
      this.notice={level:'danger',text:error.message};
    }
    this.applying=false;this.paint();
  }
  dismiss(){this.confirming=null;this.paint();this.applyButton.focus?.();}

  // ---- the scene
  async openScene(){
    if(this.scene||this.scenePending)return;
    const C=this.window?.Cesium;
    if(!C){this.sceneState=NO_ENGINE;this.paintScene();return false;}
    this.scenePending=true;const generation=this.generation;
    const frame=this.host.studioFrame;
    frame?.loadProgress?.(.28,frame.loadingWords?.engine);
    try{
      const {OrbitScene}=await this.loadScene();
      if(generation!==this.generation||!this.active)return false;
      this.scene=new OrbitScene(C,this.sceneBox,{creditContainer:this.creditBox,covered:frame?.coveredByHome,onPick:id=>{
        if(this.active&&generation===this.generation)this.guide.pickPlace(id);
      },onStatus:status=>{
        if(generation!==this.generation)return;
        // The imagery failing leaves a globe to look at; the scene itself failing does not.
        if(status==='ready')this.sceneReady=true;else if(status==='error')this.sceneReady=false;
        this.sceneState=SCENE_STATUS[status]??status;this.paintScene();
      }});
      // The Earth and the sky as every satellite view draws them (space_view.js).
      this.spaceTools?.attach(this.scene);
      this.showFrame();this.scene.setRest(this.rest);
      const scene=this.scene;
      await scene.show();
      if(this.scene!==scene)return false;
      frame?.loadProgress?.(.74,frame.loadingWords?.space);
      return scene.waitForEarth?.();
    }catch{
      if(generation===this.generation){this.scene?.close();this.scene=null;this.sceneReady=false;this.sceneState='지도 열기 실패';}
      return false;
    }finally{
      this.scenePending=false;
      // Left and come back while the scene's code was still loading: open it for this visit.
      if(this.active&&generation!==this.generation)void this.openScene();
      else this.paintScene();
    }
  }

  // ---- frame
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
  // An SVG element: everything about it is an attribute.
  s(tag,attributes={},...children){
    const node=this.document.createElementNS(NS,tag);
    for(const [name,value] of Object.entries(attributes)){if(name==='text')node.textContent=value;else node.setAttribute(name,String(value));}
    node.append(...children);
    return node;
  }
  // The globe fills the page (DESIGN.md "바깥과 안"). Whose run this design is for stands beside the frame's title; where
  // the analysis stands and the page's one write at the bar's end. 설계, 분석 결과 and the 접속·통과 시간표 float over
  // the globe and are shown when wanted (shell/scene_panels.js). Without the frame (a test's bare host) the bar stays
  // in the page.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'vs-root od-root',role:'region','aria-label':'궤도 설계'});
    this.sceneBox=h('div',{class:'od-scene'});
    // Cesium writes the globe's credits here; the box itself is shown in the frame's 출처 (shell/scene_credits.js).
    this.creditBox=h('div',{class:'od-credit'});
    this.homeButton=recenterButton(this.document,{onclick:()=>this.scene?.home()});
    this.spaceTools=spaceSceneTools({document:this.document,scene:()=>this.scene,clock:'실행 시각'});
    const tools=h('div',{class:'od-tools'},this.spaceTools.anchor,this.homeButton,this.live.scene=h('span',{class:'od-tools__state',role:'status'}));
    const bar=this.buildBar();
    this.body=h('div',{class:'od-body'},this.sceneBox,tools);
    this.root.append(...(frame?[]:[bar.bar]),this.body);
    this.host.append(this.root);
    if(frame){frame.scene();frame.views.append(bar.context);}
    const end=frame?frame.tools:bar.bar;
    const P=this.panels=new ScenePanels({document:this.document,host:this.body,toggles:end,page:'orbit_design',sceneTools:true});
    this.live.total=P.add({id:'design',title:'설계',icon:'sliders',dock:'left',open:true,body:this.buildDesign()}).meta;
    this.body.append(this.guide.glance);
    this.resultsPanel=P.add({id:'results',title:'분석 결과',icon:'chart',dock:'right',open:false,body:this.buildResults()});
    const timeline=P.add({id:'timeline',title:'접속과 통과 시간표',icon:'timeline',dock:'bottom',open:false,body:this.buildTimeline(),width:'760px'});
    this.live.period=timeline.meta;this.timelinePanel=timeline.panel;
    end.append(h('span',{class:'adt-bar-divider','aria-hidden':'true'}),bar.end);
    this.frameNodes=frame?[bar.context,bar.end]:[];
    this.watchSheet();
  }
  // On a phone held upright every panel is one sheet along the foot (shell/scene_panels.js sheet()): the globe is drawn
  // in the room above it, the sheet's height measured as it changes (--od-sheet, orbit_design.css).
  watchSheet(){
    const Observer=this.window?.ResizeObserver,sheet=this.panels?.root;
    if(!Observer||!sheet||!this.body?.style)return;
    this.sheetWatch=new Observer(()=>{
      const compact=this.panels?.sheet?.();
      const height=`${compact?Math.ceil(sheet.offsetHeight||0):0}px`;
      const parent=compact?this.guide.inline:this.body;
      if(parent&&this.guide.glance.parentNode!==parent)parent.append(this.guide.glance);
      if(this.body&&this.body.style.getPropertyValue('--od-sheet')!==height)this.body.style.setProperty('--od-sheet',height);
    });
    this.sheetWatch.observe(sheet);
  }
  buildBar(){
    const h=this.h.bind(this);
    this.applyButton=h('button',{type:'button',class:'adt-btn adt-btn--s adt-btn--primary',text:'이 설계로 실행 구성',onclick:()=>void this.apply()});
    this.live.confirmButton=h('button',{type:'button',class:'adt-btn adt-btn--s',text:'대체하고 적용',onclick:()=>void this.apply(true)});
    // Asked in the page, under the button that asked it, never in a browser dialog.
    this.live.confirm=h('div',{class:'od-confirm',role:'group','aria-label':'실행 대체 확인',hidden:true},
      h('p',{text:'진행된 실행을 새 실행으로 대체'}),this.live.confirmDetail=h('small'),
      h('div',{class:'od-confirm__actions'},this.live.confirmButton,
        h('button',{type:'button',class:'adt-btn adt-btn--s adt-btn--quiet',text:'취소',onclick:()=>this.dismiss()})));
    const context=h('div',{class:'od-bar__context',title:'설계를 적용할 실행 구성의 시나리오'},this.live.scenario=h('strong',{text:'—'}),this.live.scenarioId=h('code'));
    const end=h('div',{class:'od-bar__end'},
      this.live.notice=h('p',{class:'od-notice',role:'status'}),
      this.live.run=h('span',{class:'adt-chip od-run',role:'status',dataset:{tone:'idle'}}),
      h('div',{class:'od-apply'},this.applyButton,this.live.confirm));
    return {context,end,bar:h('header',{class:'od-bar'},context,h('span',{class:'od-bar__spacer'}),end)};
  }
  buildDesign(){
    const h=this.h.bind(this);
    const field=field=>{
      const input=this.inputs[field.key]=h('input',{type:'number',class:'adt-input adt-input--s od-input',min:field.min,max:field.max,step:field.step,disabled:true,
        'aria-label':field.unit?`${field.label} (${field.unit})`:field.label,title:`${field.min}~${field.max}`,oninput:()=>this.changed()});
      return h('label',{class:'od-field'},h('span',{class:'od-field__label',text:field.label}),input,h('span',{class:'od-field__unit',text:field.unit}));
    };
    this.live.reload=h('button',{type:'button',class:'adt-btn adt-btn--s',text:'다시 읽기',hidden:true,onclick:()=>{if(this.active&&!this.loading)void this.load();}});
    // How the satellites are laid out: the Walker figures, or the orbit list (filled once the run's design is read).
    this.live.layout=h('div',{class:'adt-seg od-layout',role:'group','aria-label':'배치 방식'},...LAYOUTS.map(([value,text])=>
      h('button',{type:'button',text,dataset:{value},'aria-pressed':String(value===this.layout),disabled:true,onclick:()=>this.pickLayout(value)})));
    this.live.walker=h('div',{class:'od-form',dataset:{layout:'walker'}},...DESIGN_FIELDS.filter(item=>item.key!=='hours').map(field));
    this.live.orbits=h('div',{class:'od-orbits',dataset:{layout:'orbits'},hidden:true});
    const advanced=h('div',{class:'od-advanced'},
      this.live.layout,this.live.walker,this.live.orbits,
      h('div',{class:'od-form'},field(DESIGN_FIELDS.find(item=>item.key==='hours'))),
      h('div',{class:'od-lists'},
        h('section',{},h('h4',{},'지상국',this.live.stationCount=h('span')),this.live.stations=h('div',{class:'od-stations'})),
        h('section',{},h('h4',{},'관측 대상',this.live.targetCount=h('span')),this.live.targets=h('ul',{class:'od-places'}))));
    this.guide=new OrbitGuide(this,advanced);
    return h('div',{class:'od-design'},this.guide.panel,
      this.live.invalid=h('p',{class:'od-alert',role:'alert'}),this.live.reload);
  }
  // The orbit list: one row a satellite under its plane's name, each figure typed in place.
  buildOrbits(rows){
    const h=this.h.bind(this);
    this.orbitRows=rows.map(row=>({id:row.id,name:row.name,plane:row.plane,
      cells:Object.fromEntries(ORBIT_FIELDS.map(field=>[field.key,row[field.key]])),inputs:{}}));
    const body=h('tbody',{});let plane=null;
    for(const row of this.orbitRows){
      if(row.plane!==plane){plane=row.plane;body.append(h('tr',{class:'od-orbits__plane'},h('th',{scope:'rowgroup',colSpan:ORBIT_FIELDS.length+1,text:`궤도면 ${row.plane}`})));}
      body.append(h('tr',{dataset:{satellite:row.id}},h('th',{scope:'row',text:row.name,title:row.id}),...ORBIT_FIELDS.map(field=>{
        const input=row.inputs[field.key]=h('input',{type:'number',class:'adt-input adt-input--s od-input',min:field.min,max:field.max,step:field.step,
          value:row.cells[field.key].shown,dataset:{field:field.key},'aria-label':`${row.name} ${field.label}${field.unit?` (${field.unit})`:''}`,title:`${field.min}~${field.max}`,oninput:()=>this.changed()});
        input.value=row.cells[field.key].shown;
        return h('td',{},input);
      })));
    }
    this.live.orbits.replaceChildren(h('div',{class:'od-table-wrap'},h('table',{class:'od-table od-orbits__table'},
      h('thead',{},h('tr',{},h('th',{scope:'col',text:'위성'}),...ORBIT_FIELDS.map(field=>h('th',{scope:'col'},h('span',{text:field.label}),h('small',{text:field.unit}))))),body)));
  }
  // The ground stations: one row a station, where it is and its mask typed in place, as the orbits are.
  buildStations(rows){
    const h=this.h.bind(this);
    this.stationRows=rows.map(row=>({id:row.id,name:row.name,station:row.station,
      cells:Object.fromEntries(STATION_FIELDS.map(field=>[field.key,row[field.key]])),inputs:{}}));
    const body=h('tbody',{},...(this.stationRows.length?this.stationRows.map(row=>h('tr',{dataset:{station:row.id}},h('th',{scope:'row',text:row.name,title:row.id}),
      ...STATION_FIELDS.map(field=>{
        const input=row.inputs[field.key]=h('input',{type:'number',class:'adt-input adt-input--s od-input',min:field.min,max:field.max,step:field.step,
          value:row.cells[field.key].shown,dataset:{field:field.key},'aria-label':`${row.name} ${field.label} (${field.unit})`,title:`${field.min}~${field.max}`,
          oninput:()=>this.changed()});
        input.value=row.cells[field.key].shown;
        return h('td',{},input);
      }))):[h('tr',{class:'od-table__empty'},h('td',{colSpan:STATION_FIELDS.length+1,text:'없음'}))]));
    this.live.stations.replaceChildren(h('div',{class:'od-table-wrap'},h('table',{class:'od-table od-orbits__table od-stations__table'},
      h('thead',{},h('tr',{},h('th',{scope:'col',text:'지상국'}),...STATION_FIELDS.map(field=>h('th',{scope:'col'},h('span',{text:field.label}),h('small',{text:field.unit}))))),body)));
    this.text(this.live.stationCount,String(this.stationRows.length));
  }
  buildResults(){
    const h=this.h.bind(this);
    this.live.retry=h('button',{type:'button',class:'adt-btn adt-btn--s',text:'다시 분석',hidden:true,onclick:()=>this.retry()});
    // Which model gave the figures is a tag; what the model leaves out is its tooltip.
    return h('div',{class:'od-results'},
      this.live.model=h('span',{class:'od-tag',hidden:true}),
      this.live.error=h('p',{class:'od-alert',role:'alert'}),this.live.retry,
      this.live.results=h('div',{class:'od-results__body'},
        h('section',{},h('h4',{text:'궤도'}),this.live.orbit=h('div',{class:'od-figures'})),
        h('section',{},h('h4',{text:'통신망'}),this.live.network=h('div',{class:'od-figures od-figures--4'}),
          this.live.linkTable=h('div',{class:'od-table-wrap',hidden:true})),
        h('section',{},h('h4',{text:'지상국 접속'}),this.live.stationTable=h('div',{class:'od-table-wrap'})),
        h('section',{},h('h4',{text:'관측 대상 통과'}),this.live.targetTable=h('div',{class:'od-table-wrap'}))));
  }
  buildTimeline(){
    const h=this.h.bind(this);
    return h('div',{class:'od-timeline'},
      h('div',{class:'od-keys'},h('span',{class:'od-key',dataset:{kind:'station'},text:'지상국 접속'}),h('span',{class:'od-key',dataset:{kind:'target'},text:'관측 대상 통과'})),
      this.live.timeline=h('div',{class:'od-timeline__body'}));
  }

  // ---- what is shown
  text(node,value){if(node&&node.textContent!==value)node.textContent=value;}
  paint(){
    if(!this.root)return;
    this.paintDesign();this.paintRun();this.guide.paint();this.paintResults();this.paintScene();
  }
  paintDesign(){
    const design=this.design,ready=Boolean(this.configuration),scenario=this.configuration?.scenario;
    this.text(this.live.scenario,scenario?.name??scenario?.id??'—');this.text(this.live.scenarioId,scenario?.name&&scenario?.id?scenario.id:'');
    const total=this.preview?.total??design?.total;
    this.text(this.live.total,total!=null?`위성 ${figure(total)}기`:'위성 —');
    const walker=this.layout==='walker';
    for(const field of DESIGN_FIELDS)
      this.inputs[field.key].setAttribute('aria-invalid',String(Boolean(design?.errors[field.key]||(walker&&design?.errors.total&&(field.key==='planes'||field.key==='per_plane')))));
    this.orbitRows.forEach((row,index)=>{for(const field of ORBIT_FIELDS)row.inputs[field.key].setAttribute('aria-invalid',String(Boolean(design?.errors[`orbit:${index}:${field.key}`])));});
    this.stationRows.forEach((row,index)=>{for(const field of STATION_FIELDS)row.inputs[field.key].setAttribute('aria-invalid',String(Boolean(design?.errors[`station:${index}:${field.key}`])));});
    this.live.walker.hidden=!walker;this.live.orbits.hidden=walker;this.root.dataset.layout=this.layout;
    for(const button of this.live.layout.children)button.setAttribute('aria-pressed',String(button.dataset.value===this.layout));
    this.text(this.live.invalid,this.loadError?`실행 구성 수신 실패: ${this.loadError}`:design?.message??'');
    this.live.reload.hidden=!this.loadError;
    const usable=ready&&Boolean(design?.valid);
    const comparing=this.guide.planner.comparing;
    this.applyButton.disabled=!usable||this.applying||comparing;this.applyButton.hidden=Boolean(this.confirming);
    this.applyButton.title=comparing?'배치를 선택해 조정한 뒤 적용하세요.':!ready?'실행 구성 수신 후 적용 가능':!usable?'입력 확인 필요':'통합 운용 시뮬레이션에 이 설계로 새 실행 생성';
    this.live.confirm.hidden=!this.confirming;this.live.confirmButton.disabled=this.applying;
    if(this.confirming)this.text(this.live.confirmDetail,`${this.confirming.state}, ${this.confirming.steps}단계, 모의 경과 ${this.confirming.elapsed}`);
    this.live.notice.dataset.level=this.notice?.level??'';
    this.text(this.live.notice,this.applying?'적용 중':this.notice?.text??'');
  }
  // The observation targets as the run has them (the stations are the list above, edited in place).
  paintPlaces(){
    const rows=placeRows(this.configuration),h=this.h.bind(this);
    const list=items=>items.length?items.map(item=>h('li',{title:item.id},h('span',{class:'od-places__name',text:item.name}),h('span',{text:item.position}),h('span',{text:item.extra})))
      :[h('li',{class:'od-places__empty',text:'없음'})];
    this.live.targets.replaceChildren(...list(rows.targets));
    this.text(this.live.targetCount,String(rows.targets.length));
  }
  paintRun(){
    const pending=this.running||this.timer!==null||!!this.guide.planner.job;
    const run=runState({loading:this.loading,running:pending,invalid:Boolean(this.design&&!this.design.valid),error:this.error,result:this.result});
    this.root.dataset.run=run.state;
    this.live.run.dataset.state=run.state==='done'?'ready':run.state;
    this.live.run.dataset.tone=RUN_TONES[run.state]??'idle';
    this.text(this.live.run,run.label);
    this.live.results.setAttribute('aria-busy',String(run.state==='running'));
    this.text(this.live.error,this.error&&!pending?this.error:'');
    this.live.error.setAttribute('title',this.error&&!pending&&this.errorDetail&&this.errorDetail!==this.error?this.errorDetail:'');
    this.live.retry.hidden=!this.error||pending;
  }
  figures(box,items){
    box.replaceChildren(...items.map(item=>this.h('div',{class:'od-figure',dataset:{figure:item.key}},this.h('span',{class:'od-figure__label',text:item.label}),
      this.h('span',{class:'od-figure__value'},this.h('strong',{text:item.value}),item.unit?this.h('small',{text:item.unit}):null))));
  }
  table(columns,rows,empty){
    const h=this.h.bind(this);
    return h('table',{class:'od-table'},
      h('thead',{},h('tr',{},...columns.map(column=>h('th',{scope:'col'},h('span',{text:column.label}),column.unit?h('small',{text:column.unit}):null)))),
      h('tbody',{},...(rows.length?rows.map(row=>h('tr',{},h('th',{scope:'row',text:row.name,title:row.id}),...row.cells.map(text=>h('td',{text}))))
        :[h('tr',{class:'od-table__empty'},h('td',{colSpan:columns.length,text:empty}))])));
  }
  // The result's figures are rebuilt only when the result itself is another one.
  paintResults(){
    const result=this.preview?.result??this.result;
    if(this.shown===result)return;
    this.shown=result;
    this.figures(this.live.orbit,orbitFigures(result));this.figures(this.live.network,networkFigures(result));
    const links=linkRows(result);this.live.linkTable.hidden=!links;
    this.live.linkTable.replaceChildren(...(links?[this.table(LINK_COLUMNS,links,'')]:[]));
    this.live.stationTable.replaceChildren(this.table(STATION_COLUMNS,accessRows(result?.stations,STATION_COLUMNS),result?'지상국 없음':'—'));
    this.live.targetTable.replaceChildren(this.table(TARGET_COLUMNS,accessRows(result?.targets,TARGET_COLUMNS),result?'관측 대상 없음':'—'));
    this.text(this.live.model,result?'기준 모사':'');this.live.model.hidden=!result;
    this.live.model.setAttribute('title',result?`기준 모사: ${result.model??'—'}`:'');
    this.paintTimeline(timeline(result));
  }
  paintTimeline(chart){
    const h=this.h.bind(this),s=this.s.bind(this);
    // The panel's head keeps the length of the period; when it starts is in the tooltip (the head is short on room).
    const period=chart?.period??'',from=period.indexOf('부터 ');
    this.text(this.live.period,from>=0?period.slice(from+3):period);this.live.period.setAttribute?.('title',period);
    if(!chart||!chart.rows.length){this.live.timeline.replaceChildren(h('p',{class:'od-empty',text:chart?'지상국과 관측 대상 없음':'—'}));return;}
    const height=chart.rows.length*ROW_UNITS,inset=(ROW_UNITS-BAR_UNITS)/2;
    const svg=s('svg',{class:'od-tl__svg',viewBox:`0 0 ${chart.span_s} ${height}`,preserveAspectRatio:'none',role:'img','aria-label':`지상국 접속과 관측 대상 통과, ${chart.period}`});
    chart.rows.forEach((row,index)=>svg.append(s('rect',{class:'od-tl__track',x:0,y:index*ROW_UNITS+inset,width:chart.span_s,height:BAR_UNITS})));
    for(const tick of chart.ticks)svg.append(s('line',{class:'od-tl__grid',x1:tick.at_s,x2:tick.at_s,y1:0,y2:height}));
    chart.rows.forEach((row,index)=>svg.append(s('g',{'data-row':row.id},...row.bars.map(bar=>
      s('rect',{class:bar.brief?'od-tl__bar od-tl__bar--brief':'od-tl__bar','data-kind':row.kind,x:bar.start,y:index*ROW_UNITS+inset,width:bar.end-bar.start,height:BAR_UNITS},
        s('title',{text:bar.title}))))));
    const plot=h('div',{class:'od-tl__plot'},svg);plot.style.setProperty('--od-rows',String(chart.rows.length));
    const axis=h('div',{class:'od-tl__axis','aria-hidden':'true'},...chart.ticks.map((tick,index)=>{
      const label=h('span',{text:tick.label,dataset:tick.share<=0?{edge:'start'}:tick.share>=1?{edge:'end'}:{}});
      label.style.setProperty('left',`${(tick.share*100).toFixed(3)}%`);return label;
    }));
    const drawn=[h('div',{class:'od-tl'},
      h('div',{class:'od-tl__names'},...chart.rows.map(row=>h('span',{class:'od-tl__name',dataset:{kind:row.kind},title:row.title,text:row.name}))),plot,
      h('span',{class:'od-tl__unit',text:'시간'}),axis)];
    if(chart.truncated)drawn.push(h('p',{class:'od-empty',text:'행마다 앞의 200회만 표시',title:'서버 전송 한도: 행마다 접속 200회'}));
    this.live.timeline.replaceChildren(...drawn);
  }
  paintScene(){
    if(!this.root)return;
    this.guide.mapHelp.hidden=!this.sceneReady||!(this.configuration?.stations?.length||this.configuration?.targets?.length);
    this.text(this.live.scene,this.sceneState);
    this.root.dataset.scene=this.sceneReady?'ready':'none';
    this.homeButton.disabled=!this.sceneReady;
    this.homeButton.title=this.sceneReady?HOME_LABELS[this.restKind]:this.sceneState||'지도 여는 중';
  }
}
