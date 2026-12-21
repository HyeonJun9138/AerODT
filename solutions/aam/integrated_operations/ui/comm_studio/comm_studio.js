import {StudioKit,shortcutHelp,askInSheet,sceneInsets} from '../studio_kit.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {showCredits,hideCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {CommMap,isYeouido,schemeFor} from './comm_map.js';
import {profileGraph} from './link_profile.js';
import {nationalShapes} from './national_context.js';
import {replayPaths,startReplay} from './link_replay.js';

const BASE = '/api/v1/comm-studio';
// The page's key in the studio frame: its panels' open state and its credits are kept under it.
const PAGE = 'infrastructure';
// A failure is one short Korean line. The server's own Korean words are kept; anything else (a script's or the
// network's words) goes to the tooltip only.
export function failure(prefix, error) {
  const detail = String(error?.message ?? error ?? '').trim();
  return {text:detail && /[가-힣]/.test(detail) ? prefix+': '+detail : prefix, title:detail ? prefix+': '+detail : prefix};
}
const serviceNames = {nr:'5G NR',lte:'LTE',vhf:'항공 VHF',adsb:'ADS-B'};
const reasons = {covered:'수신 가능',weak_signal:'수신 감도 미달',interference:'동일 대역 간섭',low_snr:'신호 대 잡음비 부족',
  no_site:'해당 지상국 없음',unknown_terrain:'지형 자료 없음',unknown_building:'건물 높이 미상',indoor:'안테나가 건물 내부',near_field:'근거리 모델 범위 밖'};
const siteFields = ['height_m','frequency_mhz','bandwidth_mhz','eirp_dbm','azimuth_deg','tilt_deg','h_beam_deg','v_beam_deg'];
const siteControls = [
  ['height_m','안테나 높이','m AGL',.1,1000,.1],['frequency_mhz','중심 주파수','MHz',30,100000,.001],
  ['eirp_dbm','송신 EIRP','dBm',-100,100,.1],['bandwidth_mhz','채널 대역폭','MHz',.001,1000,.001],
  ['azimuth_deg','안테나 방위','°',0,360,.1],['tilt_deg','하향 기울기','°',-90,90,.1],
  ['h_beam_deg','수평 빔폭','°',1,360,.1],['v_beam_deg','수직 빔폭','°',1,180,.1],
];
const radioControls = [['altitude_m','항공기 안테나 높이','m AGL',0,10000,1],['sensitivity_dbm','수신 감도','dBm',-200,0,.1],
  ['min_sinr_db','최소 SINR','dB',-40,100,.1],['noise_figure_db','수신기 잡음 지수','dB',0,40,.1]];
const number = (v,digits=1) => Number.isFinite(v) ? v.toLocaleString('ko-KR',{maximumFractionDigits:digits}) : '—';
// A value with its unit, or a dash alone when it could not be worked out (never a dash with a unit).
const measure = (v,unit) => Number.isFinite(v) ? number(v)+' '+unit : '—';
const inside =([lon,lat],[w,s,e,n]) => lon>=w && lon<=e && lat>=s && lat<=n;
const clone = obj => JSON.parse(JSON.stringify(obj));
// Probe locations for the two editable demonstration layouts, inside the surveyed area.
const yeouidoDemoProbe = [126.9269711,37.5259946];

export function compareCoverage(before,after) {
  if(!before?.cells?.length || !after?.cells?.length || before.service!==after.service ||
     before.rows!==after.rows || before.cols!==after.cols || before.cells.length!==after.cells.length ||
     JSON.stringify(before.bounds)!==JSON.stringify(after.bounds)) return null;
  const changes={both:0,gained:0,lost:0,newUnknown:0,newKnown:0};
  before.cells.forEach((previous,i)=>{
    const a=previous.covered,b=after.cells[i].covered;
    if(typeof a==='boolean' && typeof b==='boolean') {
      changes.both++;
      if(!a && b) changes.gained++;
      if(a && !b) changes.lost++;
    } else if(typeof a==='boolean') changes.newUnknown++;
    else if(typeof b==='boolean') changes.newKnown++;
  });
  return changes;
}

export function createCommApi(fetch) {
  async function call(path,signal,method='GET',body) {
    const response=await fetch(BASE+path,{method,signal,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    const data=await response.json();
    if(!response.ok) throw Error(data.message || data.error || 'HTTP '+response.status);
    return data;
  }
  return {options:signal=>call('/options',signal),area:(id,signal)=>call('/area/'+encodeURIComponent(id),signal),
    geography:signal=>call('/geography',signal),prepareView:(bounds,signal)=>call('/view/prepare',signal,'POST',{bounds}),
    areaJob:(id,signal)=>call('/areas/jobs/'+encodeURIComponent(id),signal),
    studies:signal=>call('/studies',signal),study:(id,signal)=>call('/studies/'+encodeURIComponent(id),signal),
    save:(id,body,signal)=>call('/studies'+(id?'/'+encodeURIComponent(id):''),signal,id?'PUT':'POST',body),
    analyze:(body,signal)=>call('/analyze',signal,'POST',body)};
}

function radioSettings(preset,probe=null,altitude=120) {
  return {service:preset.service,altitude_m:altitude,sensitivity_dbm:preset.sensitivity_dbm,
    min_sinr_db:preset.min_sinr_db,noise_figure_db:preset.noise_figure_db,reflection_loss_db:10,probe,route:[]};
}

function examplePoint(area, fx, fy, antennaHeight) {
  const [w,s,e,n]=area.bounds;
  let best=null, score=Infinity;
  for(let r=0;r<area.rows;r++) for(let c=0;c<area.cols;c++) {
    const i=r*area.cols+c, roof=area.building_m[i];
    if(!Number.isFinite(area.terrain_m[i]) || !Number.isFinite(roof) || roof>=antennaHeight) continue;
    const x=c/(area.cols-1), y=r/(area.rows-1), d=Math.hypot(x-fx,y-fy);
    if(d<score) {score=d;best=[w+(e-w)*x,n-(n-s)*y];}
  }
  return best || [w+(e-w)*fx,n-(n-s)*fy];
}

export class CommStudio extends StudioKit {
  // loadGlobe: how the 3D's code is fetched the first time its view is chosen (a test hands its own).
  constructor({document=globalThis.document,window=globalThis.window,host,api,loadGlobe=()=>import('./comm_globe.js')}) {
    super();Object.assign(this,{document,window,host,loadGlobe});
    this.api=api || createCommApi(window.fetch.bind(window));
    this.sites=[];this.settings={};this.options=null;this.area=null;
    this.selected=null;this.tool='select';this.panel='sites';this.result=null;this.previous=null;
    this.studyId=null;this.studies=[];this.revision=0;this.runId=0;this.loadId=0;this.stale=false;
    this.active=false;this.loading=false;this.busy=false;this.dirty=false;
    this.build();
  }
  iconButton(icon,title,onclick,quiet=false) {
    const button=this.button('',{icon,title,quiet,onclick});button.className+=' adt-icon-btn';return button;
  }
  // The map fills the page (DESIGN.md "바깥과 안"). The design, the view and the receiver stand in the frame's one bar
  // beside the title; the panels' buttons, the state, help and the one main action at its end. 분석 결과 and 분석 설정
  // float over the map's right edge and are shown when wanted (shell/scene_panels.js). The map keeps its own tools at its
  // top left, what it shows and its scale at its bottom left, north and zoom at its bottom right; the 3D, a third view,
  // takes the map's place with its own tools and key in the same corners. Without the frame (a test's bare host) the same
  // parts stand in a bar inside the page.
  build() {
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'cs-root',role:'region','aria-label':'CommSim'});
    // The design: its name opens its file menu (name, save, open).
    this.docName=h('span',{class:'cs-doc-name'});
    this.studyContent=h('div',{class:'cs-study-form'});
    this.studyBox=h('details',{class:'cs-study'},h('summary',{class:'adt-btn adt-btn--quiet adt-btn--s cs-study__summary',title:'설계안 이름, 저장, 열기'},
      this.docName,this.icon('down',14)),this.studyContent);
    // A question left in the menu goes with it, and so does the choice it was about: shut and opened again, the menu
    // is as it was.
    this.studyBox.addEventListener?.('toggle',()=>{
      if(this.studyBox.open)return;
      for(const row of this.studyContent.querySelectorAll?.('.vs-ask')??[])row.remove?.();
      if(this.studySelect)this.studySelect.value='';
    });
    // The views of the same place: the map, the analysis over it, and the 3D of the analysed area (there once an area is).
    this.viewButtons={
      map:h('button',{type:'button',text:'일반 지도',dataset:{view:'map'},onclick:()=>this.showView('map')}),
      analysis:h('button',{type:'button',text:'분석 화면',dataset:{view:'analysis'},onclick:()=>this.showView('analysis')}),
      globe:h('button',{type:'button',text:'3D',title:'3D 지형과 건물',dataset:{view:'globe'},disabled:true,onclick:()=>this.showView('globe')})
    };
    this.rxContext=this.button('수신 조건',{quiet:true,onclick:()=>this.openSettings('radio')});
    this.rxContext.className+=' cs-rx';
    const views=h('div',{class:'cs-frame cs-frame--views'},this.studyBox,
      h('div',{class:'adt-seg cs-views',role:'group','aria-label':'보기 방식'},...Object.values(this.viewButtons)),this.rxContext);
    this.status=h('span',{class:'adt-chip adt-chip--fit cs-status',role:'status','aria-live':'polite'},this.statusText=h('span'));
    this.retryButton=this.button('다시 연결',{onclick:()=>void this.start()});this.retryButton.hidden=true;
    // The controls of the view in sight: the map's, or the 3D's (the camera turns round the analysed area).
    [this.helpButton,this.helpPanel]=shortcutHelp(this.document,()=>this.view==='globe'
      ?[['끌기','돌려 보기'],['휠, 오른쪽 끌기','확대, 축소'],['가운데 끌기, Ctrl + 끌기','기울이기'],['Esc','패널 닫기']]
      :[['휠, +, −','확대, 축소'],['끌기, 방향키','지도 이동'],['0','중심 복원'],['Esc','도구 취소, 패널 닫기']]);
    this.helpButton.className='adt-btn adt-btn--quiet adt-btn--s adt-icon-btn cs-help';
    this.helpPanel.className+=' cs-help-panel';
    this.runButton=this.button('전파 분석',{icon:'start',primary:true,onclick:()=>void this.analyze(true,{overview:true})});
    this.runButton.className+=' cs-run';this.runButton.setAttribute('aria-label','전파 분석');this.runButton.disabled=true;
    const end=h('div',{class:'cs-frame cs-frame--end'},this.status,this.retryButton,this.helpButton,this.runButton,this.helpPanel);
    // A menu in the bar closes with Escape where it is; nothing behind it hears the key.
    for(const part of [views,end])part.onkeydown=e=>{if(e.key==='Escape'&&this.closeMenus()){e.preventDefault?.();e.stopPropagation?.();}};
    const bar=frame?null:h('header',{class:'cs-bar','data-toolbar':''},views,h('span',{class:'cs-spacer'}));
    // The map takes the page.
    this.canvas=h('canvas',{class:'cs-map',tabIndex:0,'aria-label':'지상국 배치 지도. 방향키로 이동, 더하기와 빼기로 확대와 축소, 0으로 분석 구역 맞춤.'});
    this.map=new CommMap(this,this.canvas);
    this.layerSelect=h('select',{class:'adt-select adt-select--s','aria-label':'전파 지도 표시',onchange:()=>{this.map.layer=this.layerSelect.value;this.map.rf=null;this.paintMap();}});
    this.legend=h('div',{class:'cs-legend','aria-label':'지도 범례'});
    this.layerSwitches=h('div',{class:'cs-layers'});
    for(const [key,label] of [['terrain','지형'],['buildings','건물']]) {
      const input=h('input',{type:'checkbox',checked:true});
      input.onchange=()=>{this.map[key]=input.checked;this.map.invalidate();this.map.draw();};
      this.layerSwitches.append(h('label',{class:'adt-check'},input,label));
    }
    this.layerCard=h('div',{class:'cs-layer-card',role:'group','aria-label':'전파 지도 표시'},this.layerSelect,this.legend,this.layerSwitches);
    this.mapTools=h('div',{class:'adt-seg cs-tool-seg',role:'group','aria-label':'지도 도구'});
    this.replayButton=this.button('전파 경로 재생',{icon:'start',onclick:()=>this.playLink(true)});this.replayButton.disabled=true;
    this.analysisTools=h('div',{class:'cs-map-top','data-float':'tools'},this.mapTools,this.replayButton);
    // The 3D (comm_globe.js) stands here, in the map's place, while its view is chosen.
    this.globeHost=h('div',{class:'cs-globe-host'});
    this.scaleValue=h('span',{});this.scaleLine=h('i',{});this.coords=h('span',{class:'cs-coords'});
    // What the visible map is drawn from. It is shown in the frame's 출처 (shell/scene_credits.js), not on the map.
    this.credit=h('div',{class:'cs-credit'});
    this.resetView=this.iconButton('fit','지도 중심 복원 (0)',()=>this.map.fitOpeningView(),true);
    this.countryView=this.button('전국',{quiet:true,title:'대한민국 전체 보기',onclick:()=>this.map.fitCountry()});
    const zoom=h('div',{class:'cs-zoom',role:'group','aria-label':'지도 배율'},
      this.iconButton('plus','확대 (+)',()=>this.map.zoomBy(1.25),true),this.iconButton('minus','축소 (-)',()=>this.map.zoomBy(.8),true),
      this.resetView,this.countryView);
    this.body=this.mapPanel=h('section',{class:'cs-body','aria-label':'일반 지도'},this.canvas,this.globeHost,this.analysisTools,
      h('div',{class:'cs-map-corner','data-float':'corner'},this.layerCard,
        h('div',{class:'cs-map-info'},h('div',{class:'cs-scale','aria-label':'축척'},this.scaleLine,this.scaleValue),this.coords)),
      h('div',{class:'cs-map-nav','data-float':'nav'},
        h('span',{class:'cs-north',role:'img','aria-label':'지도 위쪽은 북쪽',title:'지도 위쪽은 북쪽',text:'N'}),zoom));
    this.metrics=h('div',{class:'cs-metrics','aria-label':'분석 요약'});
    this.detail=h('section',{class:'cs-link','aria-label':'선택 지점 링크 단면'});
    this.tabs=h('div',{class:'adt-seg cs-tabs',role:'group','aria-label':'작업 설정'});
    this.inspector=h('div',{class:'cs-inspector'});
    this.root.append(...(bar?[bar]:[]),this.body);
    this.host.append(this.root);
    if(frame){frame.scene();frame.views.append(views);}
    // The panels float at the map's right edge; their buttons stand in the bar, before the state and the main action.
    // Both start shut: 분석 결과 opens with the first result (showResults), 분석 설정 a button away.
    const tools=frame?frame.tools:bar;
    const P=this.panels=new ScenePanels({document:this.document,host:this.body,toggles:tools,page:frame?.key??PAGE,label:'CommSim 패널',
      onChange:()=>this.placeSheet()});
    this.resultsDrawer=P.add({id:'results',title:'분석 결과',icon:'chart',dock:'right',open:false,
      body:h('div',{class:'cs-results'},this.metrics,this.detail)}).panel;
    const settings=P.add({id:'settings',title:'분석 설정',icon:'sliders',dock:'right',open:false,
      body:h('div',{class:'cs-side'},this.tabs,this.inspector)});
    this.settingsDrawer=settings.panel;
    const divider=h('span',{class:'adt-bar-divider','aria-hidden':'true'});
    tools.append(divider,end);
    this.frameNodes=frame?[views,divider,end]:[];
    // Escape on the map: a menu first, then the map tool. (Inside a panel, Escape closes that panel.)
    this.root.onkeydown=e=>{
      if(e.key!=='Escape')return;
      if(!this.closeMenus())this.setTool('select');
    };
    this.onResize=()=>{this.placeSheet();this.map.draw();};this.onHide=()=>this.deactivate();
    this.onVisibility=()=>{if(this.document.hidden)this.stopReplay();else this.map.draw();};
    // A menu closes when the pointer goes down anywhere outside it.
    this.onOutside=e=>this.closeMenus(e.target);
    this.renderTabs();this.renderMapTools();this.renderStudy();this.renderResults();this.showView('map');
  }
  // A phone held upright keeps every panel in one sheet along the map's foot (shell/scene_panels.js sheet()): the map's
  // own corners (what it shows and its scale, north and zoom) and the 3D's key ride on the sheet's top edge (--cs-sheet).
  placeSheet() {
    const panels=this.panels,cover=panels?.sheet?.()?sceneInsets(this.body,{panels}).bottom:0;
    this.body?.style?.setProperty?.('--cs-sheet',Math.round(cover)+'px');
  }
  // Opens 분석 설정 at one of its tabs (지상국, 수신 조건, 회랑·자료).
  openSettings(tab) {
    if(tab&&tab!==this.panel){this.panel=tab;this.renderTabs();this.renderInspector();}
    this.panels.set('settings',true);
  }
  // 분석 결과 has nothing to show before the first analysis, so it waits shut and the first result opens it. Once the
  // operator has opened or shut it themselves, their choice stands (it is not written over here).
  showResults() {
    if(typeof this.panels?.saved?.results!=='boolean'&&!this.panels.isOpen('results'))this.panels.set('results',true,{save:false});
  }
  // Closes the open menus that do not hold `target` (all when there is none). True when one was open.
  closeMenus(target=null) {
    let closed=false;
    for(const menu of [this.studyBox])if(menu.open&&!(target&&menu.contains?.(target))){menu.open=false;closed=true;}
    if(!this.helpPanel.hidden&&!(target&&(this.helpPanel.contains?.(target)||this.helpButton.contains?.(target)))){
      this.helpPanel.hidden=true;this.helpButton.setAttribute('aria-expanded','false');closed=true;
    }
    return closed;
  }
  activate() {
    if(this.host.hidden || this.destroyed) return;
    if(!this.active) {
      this.active=true;this.controller=new AbortController();
      this.window?.addEventListener?.('resize',this.onResize);
      this.window?.addEventListener?.('pagehide',this.onHide);
      this.document.addEventListener?.('visibilitychange',this.onVisibility);
      this.document.addEventListener?.('pointerdown',this.onOutside,true);
      // The panels' sheet on a phone grows and shrinks with what it holds (a tab of 분석 설정, the results).
      if(this.window?.ResizeObserver) {this.observer=new this.window.ResizeObserver(this.onResize);this.observer.observe(this.canvas);this.observer.observe(this.panels.root);}
    }
    this.map.invalidate();this.map.draw();this.paintCredits();
    // Back on a page left in its 3D: the 3D is made again (it was let go on leaving).
    if(this.view==='globe')void this.openGlobe();
    if(this.api.geography)void this.readGeography().catch(()=>{});
  }
  deactivate() {
    this.closeGlobe();
    this.active=false;this.controller?.abort();this.runAbort?.abort();this.loadId++;this.runId++;
    this.stopReplay();this.map.tiles.cancel();this.map.touches.clear();this.map.pinching=false;
    this.loading=false;this.busy=false;this.runButton.disabled=!this.presetId;this.map.drag=null;
    this.observer?.disconnect();this.window?.removeEventListener?.('resize',this.onResize);
    this.document.removeEventListener?.('visibilitychange',this.onVisibility);
    this.document.removeEventListener?.('pointerdown',this.onOutside,true);
    this.window?.removeEventListener?.('pagehide',this.onHide);
    this.closeMenus();hideCredits(this.document,PAGE);
    if(this.area) this.sayState();
  }
  destroy() {
    this.deactivate();this.destroyed=true;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];this.root.remove();
  }
  // The status chip: `tone` is error, busy, ok, caution or idle; the words say it as well. `title` holds the
  // longer story the chip is too short for.
  say(message,tone='',title=message) {
    const tones={error:'danger',busy:'info'};
    this.statusText.textContent=message;this.status.title=title;this.status.hidden=!message;
    this.status.dataset.level=tone;this.status.dataset.tone=tones[tone]??tone;
  }
  // A failure as one short line, its full story in the tooltip.
  fail(prefix,error) {const {text,title}=failure(prefix,error);this.say(text,'error',title);}
  sayState() {
    if(this.stale)this.say('입력 변경, 재분석 필요','caution');
    else this.say(this.result?'분석 완료':'분석 대기',this.result?'ok':'idle');
  }
  async start() {
    this.activate();if(!this.active || this.loading) return this;
    this.loading=true;this.runButton.disabled=true;this.retryButton.hidden=true;this.say('지역 자료 불러오는 중','busy');
    const signal=this.controller.signal;
    try {
      this.options=await this.api.options(signal);
      if(signal.aborted) return this;
      const initial=this.options.areas.find(a=>a.available!==false&&isYeouido(a.id))||
        this.options.areas.find(a=>a.available!==false);
      if(initial) await this.switchArea(initial.id);
      else {
        const preset=this.options.presets[0];
        this.presetId=preset.id;this.settings=radioSettings(preset);this.studyName='새 설계';
        this.map.fitOpeningView();this.render();this.runButton.disabled=false;this.say('분석 대기','idle');
      }
      if(!signal.aborted) await this.refreshStudies();
    } catch(error) {
      if(!signal.aborted) {this.fail('통신 분석 연결 실패',error);this.retryButton.hidden=false;}
    } finally {if(!signal.aborted) this.loading=false;}
    return this;
  }
  async switchArea(id,study=null) {
    const load=++this.loadId;
    this.stopReplay();
    this.closeGlobe();
    this.runId++;this.runAbort?.abort();this.busy=false;
    this.loading=true;this.runButton.disabled=true;this.say('지역 자료 불러오는 중','busy');
    try {
      const area=await this.api.area(id,this.controller.signal);
      if(!this.active || load!==this.loadId) return;
      const preset=this.options.presets.find(p=>p.service==='nr')||this.options.presets[0];
      this.area=area;this.presetId=preset.id;this.viewButtons.globe.disabled=false;
      const reflectionExample=!study&&isYeouido(id)&&preset.service==='nr';
      const probe=reflectionExample?[...yeouidoDemoProbe]:examplePoint(area,.53,.48,120);
      this.settings=study?clone(study.settings):radioSettings(preset,probe,reflectionExample?100:120);
      this.settings.route??=[];this.sites=study?clone(study.sites):[];
      if(reflectionExample) {
        this.sites.push({...this.makeSite(preset,[126.9262672,37.5266997]),height_m:70,azimuth_deg:142});
      } else if(!study) for(const [fx,fy,az] of [[.25,.66,65],[.74,.34,255]]) {
        const point=examplePoint(area,fx,fy,preset.height_m);
        this.sites.push({...this.makeSite(preset,point),azimuth_deg:az});
      }
      this.selected=this.sites[0]?.id??null;this.studyId=study?.id??null;
      this.studyName=study?.name||area.name+' 가상 배치';
      this.isExample=!study;this.result=null;this.previous=null;this.comparison=null;this.gridKey=null;this.replay=null;this.stale=false;this.dirty=false;this.revision++;
      this.loading=false;this.retryButton.hidden=true;
      this.map.referenceBounds=area.bounds;this.map.homeBounds=study?area.bounds:null;
      this.map.invalidate();this.map.fitOpeningView();this.setTool('select');
      this.render();this.say('분석 대기','idle');if(study)await this.analyze();
    } catch(error) {
      if(load===this.loadId && this.active) {
        this.fail('지형 자료 연결 실패',error);
        if(!this.area) this.retryButton.hidden=false;
        const missing=this.options?.areas.find(a=>a.id===id && a.available===false);
        if(missing?.import_command) this.inspector.replaceChildren(this.section('분석 지역 자료 미설치',
          this.note(missing.name+' 자료 가져오기'),this.h('code',{text:missing.import_command})));
      }
    } finally {
      if(load===this.loadId && this.active) {
        this.loading=false;this.runButton.disabled=!this.presetId||this.busy;
        // Left in its 3D, the page shows the 3D of the area it has now.
        if(this.view==='globe')void this.openGlobe();
      }
    }
  }
  fillSelect(select,rows,value) {
    select.replaceChildren(...rows.map(([id,label])=>this.h('option',{value:id,text:label})));
    select.value=value??'';
  }
  async readGeography() {
    if(this.geography?.shapes)return this.geography;
    const signal=this.controller.signal;
    if(this.geographyLoad?.signal!==signal) {
      const promise=(async()=>{
        const data=await this.api.geography(signal);
        if(signal.aborted)throw new Error('지역 표시 취소');
        this.geography=data;
        if(data.boundaries_url) {
          const response=await this.window.fetch(data.boundaries_url,{signal});
          if(!response.ok)throw new Error('행정 경계 HTTP '+response.status);
          const geo=await response.json();
          if(signal.aborted)throw new Error('지역 표시 취소');
          Object.assign(data,{shapes:nationalShapes(geo),credit:geo.source?.attribution||''});
        }
        return data;
      })();
      this.geographyLoad={signal,promise};
      try{return await promise;}
      catch(error){if(this.geographyLoad?.promise===promise)this.geographyLoad=null;throw error;}
      finally{if(!signal.aborted)this.map.draw();}
    }
    return this.geographyLoad.promise;
  }
  // The three views of the same place, chosen in the bar: the map, the analysis over it, and the 3D of the analysed area
  // (DESIGN.md "바깥과 안": the 3D is a view of the scene, not a window over it). The map keeps its own mode under the 3D,
  // and the panels stay as the operator left them.
  showView(mode) {
    if(mode==='globe'&&!this.area)return;
    if(this.view!==mode)this.stopReplay();
    const globe=mode==='globe',analysis=mode==='analysis';
    if(!globe){this.map.setMode(mode);this.closeGlobe();}
    // The 3D said something to the state chip (the original buildings failed): leaving it, the chip says the page's state.
    if(!globe&&this.globeSaid){this.globeSaid=false;if(this.area&&!this.busy&&!this.loading)this.sayState();}
    this.view=mode;
    for(const [name,button] of Object.entries(this.viewButtons))button.setAttribute('aria-pressed',String(name===mode));
    this.canvas.dataset.view=this.map.mode;
    this.root.dataset.view=mode;
    this.mapPanel.setAttribute('aria-label',globe?'3D 지형과 건물':analysis?'전파 분석 화면':'일반 지도');
    this.canvas.setAttribute('aria-label',(analysis?'전파 분석 지도':'일반 지도')+'. 방향키로 이동, 더하기와 빼기로 확대와 축소, 0으로 중심 복원.');
    this.analysisTools.hidden=this.mapTools.hidden=this.layerCard.hidden=!analysis;
    if(globe)void this.openGlobe();else this.map.draw();
    this.paintCredits();
  }
  // The 3D (comm_globe.js) while its view is chosen: made when chosen, made again for another area, told of every change
  // of the design, and let go (its WebGL context with it) when another view is chosen or the page is left.
  async openGlobe() {
    if(!this.active || this.view!=='globe' || !this.area)return;
    if(this.globeFor===this.area){this.updateGlobe();return;}
    this.closeGlobe();
    const sequence=this.globeSeq,area=this.globeFor=this.area;
    try {
      const {openCommGlobe}=await this.loadGlobe();
      if(sequence!==this.globeSeq||!this.active)return;
      this.globe=openCommGlobe({document:this.document,window:this.window,host:this.globeHost,area,...this.globeInput(area),
        onStatus:(text,tone,title)=>{this.globeSaid=true;this.say(text,tone,title);}});
      this.paintCredits();
    } catch(error) {if(sequence===this.globeSeq && this.active){this.globeFor=null;this.fail('3D 지도 열기 실패',error);}}
  }
  // What the 3D draws of the design: the stations, the corridor and the point inside its area, and the link while the
  // result still matches the layout.
  globeInput(area) {
    const {sites,settings}=this.payload(area,{visible:true});
    return {sites,settings,probe:this.stale?null:this.result?.probe??null};
  }
  updateGlobe() {if(this.globe&&this.view==='globe')this.globe.update(this.globeInput(this.globe.area));}
  closeGlobe() {
    this.globeSeq=(this.globeSeq||0)+1;this.globeFor=null;
    if(this.globe){this.globe.close();this.globe=null;}
  }
  makeSite(preset,point) {
    let i=1;while(this.sites.some(s=>s.id==='GS-'+String(i).padStart(2,'0'))) i++;
    const site={id:'GS-'+String(i).padStart(2,'0'),preset:preset.id,service:preset.service,lon:point[0],lat:point[1]};
    for(const key of siteFields) if(preset[key]!=null) site[key]=preset[key];
    return site;
  }
  addSite(point) {
    if(!this.presetId || !inside(point,this.map.country()) || this.loading) return;
    if(this.sites.length>=16) {this.say('지상국 최대 16개','error');return;}
    const p=this.options.presets.find(p=>p.id===this.presetId);
    const site=this.makeSite(p,point);this.sites=[...this.sites,site];this.selected=site.id;
    this.panel='sites';this.tool='select';this.changed();this.renderInspector();this.renderMapTools();this.renderTabs();
  }
  pickSite(id) {this.selected=id;this.panel='sites';this.renderTabs();this.renderInspector();this.map.draw();}
  editSite(id,patch,refreshFields=true) {
    this.sites=this.sites.map(site=>site.id===id?{...site,...patch}:site);
    this.changed();if(refreshFields) this.renderInspector();
  }
  // Taking a station out of the design is asked about under its 삭제 button (`sheet`, the station's part of 분석 설정),
  // never in a browser dialog: 삭제 takes that station out, 취소 leaves it and gives the keyboard back to the button.
  removeSite(sheet=this.inspector,button=null) {
    const id=this.selected;
    if(!id) return;
    askInSheet(this,sheet,{text:id+' 지상국 삭제',yes:'삭제',onYes:()=>{
      if(!this.sites.some(s=>s.id===id))return;
      this.sites=this.sites.filter(s=>s.id!==id);if(this.selected===id)this.selected=this.sites[0]?.id??null;
      this.changed();this.renderInspector();
    },onNo:()=>button?.focus?.({preventScroll:true})});
  }
  changed() {
    this.stopReplay();
    this.revision++;this.dirty=true;this.stale=Boolean(this.result);
    this.renderDoc();
    this.say(this.stale?'입력 변경, 재분석 필요':'입력 변경, 분석 대기',this.stale?'caution':'idle');this.paintMap();this.renderResults();
    this.updateGlobe();
  }
  setTool(tool) {
    if(tool!=='select'&&this.view!=='analysis')this.showView('analysis');
    this.tool=tool;this.canvas.dataset.tool=tool;
    if(tool==='add' || tool==='route' || tool==='probe') this.panel=tool==='add'?'sites':tool==='route'?'route':'radio';
    this.renderMapTools();this.renderTabs();this.renderInspector();
  }
  pickProbe(point,refreshFields=true) {
    if(!inside(point,this.map.country())) return;
    this.settings={...this.settings,probe:point};this.changed();if(refreshFields) this.renderInspector();
    void this.analyze(true,{overview:true});
  }
  appendRoute(point) {
    if(this.settings.route.length>=128) {this.say('회랑 경유점 최대 128개','error');return;}
    this.settings={...this.settings,route:[...this.settings.route,point]};this.changed();this.renderInspector();
  }
  payload(area=this.area,{visible=false}={}) {
    const sites=visible?this.sites.filter(site=>inside([site.lon,site.lat],area.bounds)):this.sites;
    const settings=clone(this.settings);
    if(visible) {
      if(settings.probe&&!inside(settings.probe,area.bounds))settings.probe=null;
      if(settings.route.some(point=>!inside(point,area.bounds)))settings.route=[];
    }
    return {area_id:area.id,sites:clone(sites),settings};
  }
  async prepareVisibleMap(bounds,signal) {
    if(!bounds||!this.api.prepareView)return this.area;
    const [w,s,e,n]=bounds;
    const limit=(this.geography?.max_view_metres||12000)/1000;
    if((e-w)*111.32*Math.cos((s+n)*Math.PI/360)>limit||(n-s)*111.32>limit)
      throw Error('지도 확대 필요, 가로와 세로 '+limit+' km 이내');
    this.say('지형과 건물 자료 불러오는 중','busy');
    let {job}=await this.api.prepareView(bounds,signal);
    for(let i=0;job.state==='running'&&i<180;i++) {
      await new Promise(resolve=>setTimeout(resolve,400));
      if(signal.aborted)return null;
      ({job}=await this.api.areaJob(job.id,signal));
    }
    if(job.state!=='ready')throw Error(job.message||'지형 자료 준비 지연');
    return job.area_id===this.area?.id?this.area:await this.api.area(job.area_id,signal);
  }
  async analyze(play=false,{overview=false}={}) {
    if(!this.active||this.loading||!this.presetId)return;
    if(this.settings.route?.length===1) {this.say('회랑 경유점 2개 이상 필요','error');return;}
    if(play)this.showView('analysis');
    const bounds=overview?this.map.visibleBounds():null;
    const run=++this.runId,revision=this.revision,start=Date.now();
    this.stopReplay();
    this.runAbort?.abort();this.runAbort=new AbortController();
    const signal=this.runAbort.signal;
    this.runButton.disabled=true;this.busy=true;
    try {
      const area=bounds?await this.prepareVisibleMap(bounds,signal):this.area;
      if(signal.aborted||run!==this.runId||!this.active||revision!==this.revision)return;
      if(!area)throw Error('분석 위치 없음');
      const payload=this.payload(area,{visible:overview});
      if(bounds) payload.view_bounds=bounds;
      if(overview&&!payload.sites.length)throw Error('화면 안 지상국 없음');
      this.say('전파 분석 중','busy');
      const result=await this.api.analyze(payload,signal);
      if(run!==this.runId || !this.active || revision!==this.revision) return;
      // Moving only the probe or route leaves the reference layout for map comparisons intact.
      const {probe,route,reflection_loss_db,...radio}=payload.settings;
      const key=JSON.stringify([payload.area_id,payload.view_bounds,payload.sites,radio]);
      if(key!==this.gridKey) {
        this.previous=this.result?.service===result.service?this.result:null;
        this.comparison=compareCoverage(this.previous,result);this.gridKey=key;
      }
      if(this.area!==area) {
        this.map.referenceBounds??=this.map.focusBounds();
        this.area=area;this.map.invalidate();this.viewButtons.globe.disabled=false;
      }
      this.result=result;this.stale=false;this.elapsed=(Date.now()-start)/1000;this.map.rf=null;
      this.replay=replayPaths(area,payload.sites,payload.settings,result.probe);
      this.paintMap();this.renderResults();this.renderInspector();this.say('분석 완료, '+this.elapsed.toFixed(1)+'초','ok');
      this.showResults();
      // A page left in its 3D (a design opened there) draws the new link in it, or the 3D of the new area.
      if(this.view==='globe')void this.openGlobe();
      if(play && this.map.analysisVisible())this.playLink();
    } catch(error) {
      if(run===this.runId && this.active) this.fail('분석 실패',error);
    } finally {if(run===this.runId && this.active) {this.busy=false;this.runButton.disabled=false;}}
  }
  stopReplay() {
    this.cancelReplay?.();this.cancelReplay=null;this.replayTravel=null;
    if(this.replayButton)this.replayButton.dataset.playing='false';
  }
  playLink(focus=false) {
    if(!this.active||this.stale||!this.replay)return;
    if(this.view!=='analysis')this.showView('analysis');
    this.stopReplay();
    if(focus)this.map.focusLink(this.replay);
    this.replayButton.dataset.playing='true';
    this.cancelReplay=startReplay(this.window,this.document,this.replay,travel=>{
      this.replayTravel=travel;this.map.draw();
    },()=>{this.stopReplay();this.map.draw();});
  }
  render() {
    this.renderDoc();
    this.renderStudy();this.renderTabs();this.renderInspector();this.renderMapTools();this.paintMap();this.renderResults();
  }
  // The design's name in the bar; how many stations it holds, at the head of 분석 설정.
  renderDoc() {
    const name=this.studyName||'새 설계';
    this.docName.textContent=name;this.docName.title=name;
    this.panels?.setMeta('settings','지상국 '+this.sites.length+'개');
  }
  renderMapTools() {
    // What each tool does is its tooltip; the map itself carries no instructions.
    const tools=[['select','선택','cursor','선택, 끌어서 지도 이동'],['add','지상국 배치','plus','지도에서 지상국 위치 선택'],
      ['probe','수신점','node','지도에서 수신점 선택'],['route','회랑','network','지도에서 경유점 차례로 선택']];
    this.mapTools.replaceChildren(...tools.map(([key,label,icon,hint])=>this.h('button',{type:'button',title:hint,
      'aria-pressed':String(this.tool===key),onclick:()=>this.setTool(key)},this.icon(icon,16),this.h('span',{text:label}))));
  }
  paintMap() {
    const quality=this.settings.service==='adsb'?'SNR':'SINR', layer=this.map.layer;
    this.rxContext.textContent=(serviceNames[this.settings.service]||'')+', '+number(this.settings.altitude_m)+' m AGL';
    this.rxContext.title='수신 조건 변경';
    this.fillSelect(this.layerSelect,[['coverage','수신 가능 영역'],['rx','수신 전력'],['sinr',quality],['los','가시성과 차폐'],['base','지형 기본도']],layer);
    const legend=layer==='base'?[]:schemeFor(layer,this.settings.min_sinr_db,this.settings.sensitivity_dbm);
    this.legend.replaceChildren(...legend.map(s=>this.h('span',{},this.h('i',{dataset:{tone:s.tone}}),s.label)));
    if(layer==='base') this.legend.textContent='지형 고도와 건물 높이';
    else if(this.stale || !this.result) this.legend.textContent=this.stale?'재분석 필요':'분석 전';
    this.map.draw();
  }
  // What the visible map is drawn from, one credit a line. The lines are kept in one element that the frame's 출처
  // shows (shell/scene_credits.js): nothing of them stands on the map.
  updateMapCredit(context,imagery) {
    const sources=this.result?this.area?.sources||{}:{};
    const lines=[this.map.analysisVisible()?sources.terrain?.attribution:null,
      this.map.analysisVisible()?sources.buildings?.attribution:null,
      context?this.geography?.credit:null,imagery?'국토교통부 브이월드':null].filter(Boolean).flatMap(text=>text.split(' / '));
    const key=lines.join('\n');
    if(this.creditKey===key)return;
    this.creditKey=key;
    this.credit.replaceChildren(...lines.map(text=>this.h('p',{text})));
    this.paintCredits();
  }
  // While the page is in sight the frame's 출처 lists what the scene in sight credits: the map's sources, or in the 3D
  // what the 3D is drawn from and Cesium's own block (comm_globe.js).
  paintCredits() {
    if(!this.active)return;
    if(this.view==='globe'){
      if(this.globe)showCredits(this.document,PAGE,{nodes:this.globe.credits});else hideCredits(this.document,PAGE);
      return;
    }
    if(this.creditKey)showCredits(this.document,PAGE,{nodes:[this.credit]});else hideCredits(this.document,PAGE);
  }
  renderTabs() {
    this.tabs.replaceChildren(...[['sites','지상국'],['radio','수신 조건'],['route','회랑과 자료']].map(([id,label])=>
      this.h('button',{type:'button',text:label,'aria-pressed':String(this.panel===id),onclick:()=>{
        this.panel=id;this.renderTabs();this.renderInspector();
      }})));
  }
  section(title,...children) {
    return this.h('section',{class:'cs-section'},this.h('h3',{text:title}),...children);
  }
  note(text) {return this.h('p',{class:'cs-note',text});}
  // A short line of values under a heading; anything longer it stands for goes in its tooltip.
  meta(text,title) {return this.h('p',{class:'cs-meta',text,title});}
  select(label,rows,value,change) {
    const control=this.h('select',{class:'adt-select adt-select--s','aria-label':label});this.fillSelect(control,rows,value);
    control.onchange=()=>change(control.value);return control;
  }
  numeric(label,value,unit,min,max,step,change,disabled=false,hint) {
    const input=this.h('input',{type:'number',class:'adt-input adt-input--s',value:String(value??''),min,max,step,'aria-label':label,disabled});
    input.onchange=()=>{
      const raw=input.value.trim(), n=Number(raw);
      if(!raw || !Number.isFinite(n) || n<min || n>max) {input.value=String(value??'');this.say(label+' 범위 '+min+' ~ '+max+' '+unit,'error');return;}
      value=n;change(n);
    };
    return this.h('label',{class:'cs-field',title:hint?label+': '+hint:undefined},this.h('span',{text:label}),
      this.h('span',{class:'cs-control'},input,this.h('span',{class:'cs-unit',text:unit})));
  }
  coordinates(point,change) {
    const [w,s,e,n]=this.map.country();
    const draft=[...point], update=(axis,v)=>{draft[axis]=v;change([...draft]);};
    return this.h('div',{class:'cs-fields'},this.numeric('경도',+point[0].toFixed(6),'° E',w,e,.000001,v=>update(0,v)),
      this.numeric('위도',+point[1].toFixed(6),'° N',s,n,.000001,v=>update(1,v)));
  }
  renderInspector() {
    if(!this.presetId)return;
    const pane=this.inspector;
    pane.replaceChildren();
    if(this.panel==='sites') this.siteInspector();
    else if(this.panel==='radio') this.radioInspector();
    else this.routeInspector();
  }
  siteInspector() {
    const h=this.h.bind(this), rows=this.options.presets.map(p=>[p.id,p.label]);
    const selected=this.sites.find(s=>s.id===this.selected), preset=this.options.presets.find(p=>p.id===this.presetId);
    const presetSelect=this.select('추가할 지상국 프리셋',rows,this.presetId,id=>{this.presetId=id;this.renderInspector();});
    const menu=h('div',{class:'cs-site-list'},...this.sites.map(s=>{
      const b=h('button',{type:'button','aria-pressed':String(s.id===this.selected),onclick:()=>this.pickSite(s.id)},
        this.icon('radar',16),h('strong',{text:s.id}),h('span',{text:serviceNames[s.service]||s.service}));
      b.title=s.id+' 지상국 선택';return b;
    }));
    this.inspector.append(this.section('지상국 배치',h('label',{class:'cs-wide-field'},h('span',{text:'장비 프리셋'}),presetSelect),
      h('div',{class:'cs-inline'},this.button('지도에 배치',{icon:'plus',onclick:()=>this.setTool('add')}),
        this.button('화면 중앙에 추가',{quiet:true,onclick:()=>{this.showView('analysis');this.addSite(this.map.centerPoint());}})),menu));
    if(!selected) return;
    const adsb=selected.service==='adsb';
    const hints={height_m:'지면 기준',azimuth_deg:'북쪽 0°, 시계 방향',tilt_deg:'아래쪽이 양수'};
    const controls=siteControls.filter(([key])=>!adsb || key!=='eirp_dbm').map(([key,label,unit,min,max,step])=>
      this.numeric(label,selected[key],unit,min,max,step,v=>this.editSite(selected.id,{[key]:v},false),adsb&&key==='frequency_mhz',hints[key]));
    const remove=this.button('이 지상국 삭제',{icon:'trash',quiet:true});
    const section=this.section(selected.id+', '+(serviceNames[selected.service]||selected.service),
      this.coordinates([selected.lon,selected.lat],p=>this.editSite(selected.id,{lon:p[0],lat:p[1]},false)),
      h('div',{class:'cs-fields'},...controls),remove);
    remove.onclick=()=>this.removeSite(section,remove);
    this.inspector.append(section);
  }
  radioInspector() {
    const h=this.h.bind(this), settings=this.settings, adsb=settings.service==='adsb';
    const picker=this.select('분석 무선 방식',this.options.presets.map(p=>[p.service,p.label]),settings.service,value=>{
      const p=this.options.presets.find(p=>p.service===value);
      this.settings={...settings,service:value,sensitivity_dbm:p.sensitivity_dbm,min_sinr_db:p.min_sinr_db,noise_figure_db:p.noise_figure_db};
      if(value==='adsb') this.settings.aircraft_eirp_dbm??=51;
      this.presetId=p.id;this.changed();this.renderInspector();
    });
    const fields=[...radioControls,...(adsb?[['aircraft_eirp_dbm','항공기 송신 EIRP','dBm',-100,100,.1]]:[]),
      ['reflection_loss_db','외벽 반사 손실','dB',0,60,.1]];
    const direction=adsb?this.meta('항공기 송신 → 지상국 수신, 1090ES','열잡음 기반 수신 가능성, 메시지 충돌과 수신 확률은 계산 범위 밖'):
      this.meta('지상국 송신 → 항공기 수신');
    this.inspector.append(this.section('수신 조건',picker,direction,h('div',{class:'cs-fields'},...fields.map(([key,label,unit,min,max,step])=>
      this.numeric(adsb&&key==='min_sinr_db'?'최소 SNR':label,settings[key]??(key==='reflection_loss_db'?10:51),unit,min,max,step,v=>{
        this.settings={...this.settings,[key]:v};this.changed();
      },false,key==='altitude_m'?'해당 위치의 지면 기준':undefined)))));
    const probe=settings.probe||this.map.centerPoint();
    this.inspector.append(this.section('분석 지점',this.coordinates(probe,p=>this.pickProbe(p,false)),
      this.button('지도에서 수신점 선택',{icon:'node',onclick:()=>this.setTool('probe')})));
    const p=this.options.presets.find(p=>p.service===settings.service);
    if(p) this.inspector.append(h('details',{class:'cs-section cs-fold'},h('summary',{text:'프리셋 가정'}),
      this.note([p.assumptions,p.source].filter(Boolean).join(', ')),this.sourceLink(p.source_url,'프리셋 근거 자료')));
  }
  sourceLink(url,label) {
    if(typeof url!=='string' || !/^https?:\/\//i.test(url)) return null;
    return this.h('a',{href:url,target:'_blank',rel:'noreferrer',text:label});
  }
  routeInspector() {
    const h=this.h.bind(this),bounds=this.area?.bounds;
    const routes=(this.options.routes||[]).filter(r=>bounds&&r.points?.length>=2&&r.points.every(p=>inside(p,bounds)));
    const points=this.settings.route||[];
    const routeSelect=this.select('저장 회랑 가져오기',[['','저장 회랑 선택'],...routes.map(r=>[r.id,r.name])],'',id=>{
      const r=routes.find(r=>r.id===id);if(r) {this.settings.route=clone(r.points);this.changed();this.renderInspector();}
    });
    const draw=this.button('지도에 회랑 그리기',{icon:'network',onclick:()=>this.setTool('route')});
    draw.title='지도에서 경유점 차례로 선택';
    const actions=h('div',{class:'cs-inline'},draw,
      this.button('끝점 취소',{quiet:true,onclick:()=>{this.settings.route=points.slice(0,-1);this.changed();this.renderInspector();}}));
    const route=this.section('비행 회랑',routes.length?routeSelect:this.meta('저장 회랑 없음'),actions,this.meta('경유점 '+points.length+'개'));
    const point=this.map.centerPoint();
    route.append(this.coordinates(point,p=>{point.splice(0,2,...p);}),this.button('경유점 추가',{onclick:()=>this.appendRoute(point)}));
    if(points.length) route.append(this.button('회랑 비우기',{quiet:true,onclick:()=>{this.settings.route=[];this.changed();this.renderInspector();}}));
    this.inspector.append(route);
    // Each source: its name and credit, its counts, and how it was made folded under 자료 설명.
    const a=this.area,sources=Object.entries(a?.sources||{}).filter(([,s])=>s?.label);
    const counts=s=>Object.entries({tag:'높이 명시',levels:'층수 추정',source:'공급자 높이',render:'타일 표시 높이 추정',unknown:'높이 미상'})
      .filter(([id])=>Number.isFinite(s.counts[id])).map(([id,label])=>label+' '+number(s.counts[id])+'개').join(', ');
    this.inspector.append(this.section('지형과 건물 자료',this.meta(a?a.cols+' × '+a.rows+' 격자':'분석 전'),
      ...sources.map(([key,s])=>{
        const notes=[s.note?this.note(s.note):null,
          s.local_reference?this.note(s.local_reference.label+', 기존 3D 지면과 비교 '+number(s.local_reference.comparison_samples)+'점, 기존 지면 − 분석 DTM 중앙값 '+number(s.local_reference.median_local_minus_dtm_m)+' m, 최대 절댓값 '+number(s.local_reference.max_absolute_difference_m)+' m'):null,
          s.surface_fallback?this.note('대체 표면고 사용, 지붕 중복을 피하려고 건물 셀의 지면고는 미상 처리'):null].filter(Boolean);
        return h('div',{class:'cs-source'},this.sourceLink(s.url,s.label)||h('strong',{text:s.label}),
          s.attribution?this.meta(s.attribution):null,s.counts?this.meta(counts(s)):null,
          key==='terrain'&&s.vertical_datum?this.meta('수직 기준 '+s.vertical_datum+(Number.isFinite(s.unknown_cells)?', 미상 '+number(s.unknown_cells)+'개':'')):null,
          notes.length?h('details',{class:'cs-fold-note'},h('summary',{text:'자료 설명'}),...notes):null);
      }),
      ...(this.options.sources||[]).map(s=>this.sourceLink(s.url,s.title))));
  }
  metric(label,value,foot) {
    return this.h('div',{class:'cs-metric'},this.h('span',{text:label}),this.h('strong',{text:value}),this.h('small',{text:foot}));
  }
  renderResults() {
    this.replayButton.disabled=!this.replay||this.stale;
    this.replayButton.title=this.replayButton.disabled?'수신점 분석 후 재생 가능':'직접 경로와 외벽 반사 느리게 재생';
    const h=this.h.bind(this), result=this.stale?null:this.result, summary=result?.summary, route=result?.route_summary;
    // Nothing analysed yet, or the layout changed since: the panel is one line, not a column of dashes.
    this.metrics.hidden=!result;
    if(!result) {
      this.metrics.replaceChildren();
      this.detail.replaceChildren(h('p',{class:'adt-empty cs-empty',text:this.stale?'입력 변경, 재분석 필요':'분석 전',
        title:this.stale?'전파 분석으로 다시 계산':'전파 분석 후 표시'}));
      return;
    }
    const percent=Number.isFinite(summary?.coverage_pct)?number(summary.coverage_pct)+'%':'—';
    const compare=result && this.comparison;
    this.metrics.replaceChildren(this.metric('수신 가능률',percent,summary?'수신 가능 '+number(summary.covered)+' / 판정 가능 '+number(summary.known)+'개':'판정 가능 격자 기준'),
      this.metric('판정 가능 격자',summary?number(summary.known)+' / '+number(summary.total):'—',summary?'판정 불가 '+number(summary.unknown)+'개':'분석 대기'),
      this.metric('회랑 수신 가능률',Number.isFinite(route?.coverage_pct)?number(route.coverage_pct)+'%':'—',route?'판정 가능 '+route.known+' / '+route.total+'점':'회랑 없음'));
    if(compare) {
      const change=h('div',{class:'cs-compare'},
        h('strong',{text:'이전 배치와 공통 판정 '+number(compare.both)+'개'}),
        h('span',{text:'수신 개선 '+number(compare.gained)+'개, 악화 '+number(compare.lost)+'개'}),
        h('span',{text:'새로 판정 불가 '+number(compare.newUnknown)+'개, 판정 가능 '+number(compare.newKnown)+'개'}));
      this.metrics.firstElementChild?.append(change);
    }
    if(result?.route?.length) {
      const strip=h('div',{class:'cs-route-strip','aria-hidden':'true'});
      for(const p of result.route) strip.append(h('i',{dataset:{state:p.covered===true?'pass':p.covered===false?'fail':'unknown'}}));
      this.metrics.lastElementChild?.append(strip);
    }
    const probe=result?.probe, adsb=this.settings.service==='adsb';
    const header=h('div',{class:'cs-link-title'},h('h3',{text:'링크 단면'}),
      probe?h('span',{text:(probe.site_id||'연결 지상국 없음')+', '+(reasons[probe.reason]||'판정 불가')+(probe.los===false?', 직선 차폐':'')}):null);
    this.detail.replaceChildren(header);
    if(result?.route?.length) {
      const samples=result.route, failures=samples.filter(p=>p.covered===false);
      this.detail.append(h('details',{class:'cs-budget'},h('summary',{text:'경유 거리별 수신 판정 '+number(samples.at(-1).distance_m)+' m'}),
        this.note('판정 가능 '+number(route?.known)+' / '+samples.length+'점, 기준 미달 '+failures.length+'점, 판정 불가 '+number(route?.unknown)+'점'),
        failures[0]?this.note('첫 기준 미달 지점: 출발 후 '+number(failures[0].distance_m)+' m, '+(reasons[failures[0].reason]||'기준 미달')):null));
    }
    if(!probe) {
      this.detail.append(h('p',{class:'adt-empty cs-empty',text:'수신점 미선택',title:'분석 화면의 수신점 도구로 지도에서 선택'}));return;
    }
    if(this.replay && !this.stale) {
      const direction=adsb?'항공기 → 지상국':'지상국 → 항공기';
      const direct=this.replay.direct;
      this.detail.append(h('p',{class:'cs-path-key'},
        h('span',{class:direct.blocked?'cs-path-blocked':'cs-path-direct',
          text:direct.blocked?'직선 차폐, 거리 기준 '+number(direct.timeNs,0)+' ns':'직접파 '+number(direct.timeNs,0)+' ns'}),
        this.replay.reflections.length?h('span',{class:'cs-path-reflected',text:'외벽 반사 '+this.replay.reflections.length+'개'}):null,
        h('span',{text:direction+', 느린 재생'})));
    }
    const graphic=profileGraph(this.document,probe.profile);
    const graph=h('div',{class:'cs-profile-wrap'});
    if(graphic) graph.append(graphic,h('div',{class:'cs-profile-key'},h('span',{class:'ground',text:'지형'}),h('span',{class:'roof',text:'지붕'}),h('span',{class:'ray',text:'전파 경로'})));
    // Why there is no profile is already said at the head of 링크 단면; it is not said twice.
    else graph.append(this.note('단면 자료 없음'));
    const dl=h('dl',{class:'cs-link-values'});
    for(const [key,label,unit] of [['rx_dbm','수신 전력','dBm'],['sinr_db',adsb?'SNR':'SINR','dB'],['diffraction_db','회절 손실','dB'],['fspl_db','자유 공간 손실','dB']]) {
      dl.append(h('div',{},h('dt',{text:label}),h('dd',{text:measure(probe[key],unit)})));
    }
    const obstacle=probe.obstacle;
    this.detail.append(h('div',{class:'cs-profile-body'},graph,dl));
    const extra=h('details',{class:'cs-budget'},h('summary',{text:'링크 예산 상세'}),this.note(
      '안테나 감쇠 '+measure(probe.antenna_loss_db,'dB')+', 열잡음 '+measure(probe.noise_dbm,'dBm')+
      (adsb?'':', 간섭 '+measure(probe.interference_dbm,'dBm'))+
      (obstacle?', 주요 장애물 '+(obstacle.kind==='building'?'건물':'지형')+' '+number(obstacle.distance_m)+' m, 경로 여유 '+number(obstacle.clearance_m)+' m':'')));
    this.detail.append(extra);
    const reflection=probe.reflection;
    if(reflection) {
      const strongest=reflection.paths?.[0];
      const unavailable={no_outlines:'건물 외벽 자료 없음',direct_unknown:'기준 링크 판정 불가',invalid_or_oversize_geometry:'건물 도형 처리 범위 밖'};
      const label=strongest?'외벽 1회 반사 후보 '+reflection.paths.length+'개, '+number(strongest.relative_db)+' dB, 지연 '+number(strongest.excess_delay_ns)+' ns':
        unavailable[reflection.status]||'가시 반사 경로 후보 없음';
      this.detail.append(h('details',{class:'cs-budget'},h('summary',{text:label}),
        this.note('직접 경로 대비 후보 전력, 외벽 반사 손실 가정 '+number(reflection.loss_db)+' dB, 위상 합산 전 추정값, 격자 수신 전력에 미합산'),
        Number.isFinite(reflection.checked_facades)?this.note('검토 외벽 '+number(reflection.checked_facades)+'면, 가시성 확인 '+number(reflection.visibility_checks)+'개'+(reflection.truncated?', 후보 검사 상한 도달':'')):null,
        ...(reflection.paths||[]).map((path,i)=>this.note((i+1)+'. '+(path.building_id||'외벽')+', 경로 '+number(path.distance_m)+' m, 반사 높이 '+number(path.height_agl_m)+' m AGL, 상대 전력 '+number(path.relative_db)+' dB'))));
    }
    if(summary?.reasons) this.detail.append(h('details',{class:'cs-budget'},h('summary',{text:'격자 판정 사유'}),
      this.note(Object.entries(summary.reasons).map(([why,n])=>(reasons[why]||why)+' '+number(n)+'개').join(', '))));
  }
  renderStudy() {
    const h=this.h.bind(this), box=this.studyContent;
    const name=h('input',{type:'text',class:'adt-input adt-input--s',maxLength:80,value:this.studyName||'','aria-label':'설계안 이름',onchange:()=>{
      this.studyName=name.value.trim();this.dirty=true;this.renderDoc();
    }});
    const saved=this.studySelect=this.select('저장한 설계안',[['','저장한 설계안 열기'],...this.studies.map(s=>[s.id,s.name])],'',id=>{if(id) void this.openStudy(id);});
    box.replaceChildren(h('label',{class:'cs-wide-field'},h('span',{text:'설계안 이름'}),name),
      h('div',{class:'cs-inline'},this.button('저장',{icon:'save',onclick:()=>void this.save(false)}),
        this.studyId?this.button('사본 저장',{onclick:()=>void this.save(true)}):null),saved);
  }
  async refreshStudies() {
    const signal=this.controller.signal;
    try {const data=await this.api.studies(signal);if(!signal.aborted){this.studies=data.studies;this.renderStudy();}}
    catch(error) {if(!signal.aborted) this.fail('설계안 목록 연결 실패',error);}
  }
  async save(copy) {
    if(!this.active||this.saving||this.loading)return;
    if(!this.area){this.say('저장 전 전파 분석 필요','error');return;}
    const {bounds}=this.area,points=[...this.sites.map(site=>[site.lon,site.lat]),...this.settings.route];
    if(this.settings.probe)points.push(this.settings.probe);
    if(points.some(point=>!inside(point,bounds))){
      this.say('지상국과 경유점이 모두 보이는 화면에서 분석 필요','error');return;
    }
    if(!this.studyName?.trim()) {this.say('설계안 이름 없음','error');return;}
    const signal=this.controller.signal, revision=this.revision, area=this.area, name=this.studyName;
    this.saving=true;
    try {
      const data=await this.api.save(copy?null:this.studyId,{name,...this.payload()},signal);
      if(signal.aborted || area!==this.area) return;
      this.studyId=data.study.id;this.dirty=revision!==this.revision || name!==this.studyName;this.say(this.dirty?'설계안 저장, 이후 변경 있음':'설계안 저장 완료',this.dirty?'caution':'ok');
      await this.refreshStudies();
    } catch(error) {if(!signal.aborted) this.fail('설계안 저장 실패',error);}
    finally {this.saving=false;}
  }
  // An unsaved layout is asked about under the list it was opened from, in the design's menu, never in a browser dialog
  // (studio_kit askInSheet): 버리고 열기 opens the design chosen, 취소 keeps the layout and the list as they were.
  async openStudy(id,discard=false) {
    if(this.loading || !this.active) return;
    if(this.dirty && !discard) {
      askInSheet(this,this.studyContent,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',onYes:()=>void this.openStudy(id,true),
        onNo:()=>{if(this.studySelect){this.studySelect.value='';this.studySelect.focus?.({preventScroll:true});}}});
      return;
    }
    const load=++this.loadId, signal=this.controller.signal;
    this.loading=true;
    try {
      const data=await this.api.study(id,signal);
      if(signal.aborted || load!==this.loadId) return;
      this.studyBox.open=false;await this.switchArea(data.study.area_id,data.study);
    } catch(error) {if(!signal.aborted) this.fail('설계안 열기 실패',error);}
    finally {if(load===this.loadId) this.loading=false;}
  }
}
