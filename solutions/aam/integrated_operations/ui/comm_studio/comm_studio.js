import {PageBar} from '../../../../../platform/web/shell/page_bar.js';
import {stageTools,moreRows} from '../../../../../platform/web/shell/stage_tools.js';
import {edgeRight} from '../../../../../platform/web/design_system/screen_edges.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {readHomeLanguage} from '../../../../../platform/web/shell/home_language.js';
import {showCredits,hideCredits} from '../../../../../platform/web/shell/scene_credits.js';
import {ask,openMenu,bottomStrip,button,dialogWindow,empty,enable,line,number as numberField,picker,reading,segmented,sidePanel,
  slider} from '../../../../../platform/web/design_system/parts.js';
import {CLASS_PAINT} from './class_paint.js';
import {History} from '../vertiport_studio/design_model.js';
import {CommMap,LAYERS,schemeFor,categoryFor,isYeouido} from './comm_map.js';
import {START,boxAround,boxAt,clipPath,covers,inside,linkMargin,onRoof,roofAt,routeBook,spanMetres} from './comm_design.js';
import {profileGraph} from './link_profile.js';
import {nationalShapes} from './national_context.js';
import {replayPaths,startReplay} from './link_replay.js';

const BASE = '/api/v1/comm-studio';
// The page's key in the studio frame: its credits are kept under it.
const PAGE = 'infrastructure';
const MOST_SITES = 16, MOST_POINTS = 128;
// A failure is one short Korean line. The server's own Korean words are kept; anything else (a script's or the
// network's words) goes to the tooltip only.
export function failure(prefix, error) {
  const detail = String(error?.message ?? error ?? '').trim();
  // The bar holds one short line; a longer answer of the server stands whole in the tooltip.
  const short = /자료를 준비하지 못/.test(detail) ? '지형과 건물 자료 없음' : detail.split(/\.\s/)[0];
  return {text:detail && /[가-힣]/.test(detail) ? prefix+': '+short : prefix, title:detail ? prefix+': '+detail : prefix};
}
const methods = {nr:'5G',lte:'LTE',vhf:'항공 VHF',adsb:'ADS-B'};
const reasons = {covered:'수신 가능',weak_signal:'신호 약함',interference:'다른 기지국 간섭',low_snr:'잡음에 묻힘',
  no_site:'기지국 없음',unknown_terrain:'지형 자료 없음',unknown_building:'건물 높이 자료 없음',indoor:'건물 안',near_field:'안테나와 너무 가까움'};
const siteFields = ['height_m','frequency_mhz','bandwidth_mhz','eirp_dbm','azimuth_deg','tilt_deg','h_beam_deg','v_beam_deg'];
const siteDetails = [['eirp_dbm','송신 출력','dBm',-100,100,.1],['frequency_mhz','주파수','MHz',30,100000,.001],['bandwidth_mhz','채널 폭','MHz',.001,1000,.001],
  ['tilt_deg','하향 기울기','°',-90,90,.1],['h_beam_deg','수평 빔폭','°',1,360,.1],['v_beam_deg','수직 빔폭','°',1,180,.1]];
const receiverDetails = [['sensitivity_dbm','수신 감도','dBm',-200,0,.1],['min_sinr_db','최소 SINR','dB',-50,100,.1],
  ['noise_figure_db','잡음 지수','dB',0,50,.1],['reflection_loss_db','외벽 반사 손실','dB',0,60,.1]];
const clone = value => JSON.parse(JSON.stringify(value));
const number = (value,digits=1) => Number.isFinite(value) ? Number(value).toLocaleString('ko-KR',{maximumFractionDigits:digits}) : '–';
const measure = (value,unit,digits=1) => Number.isFinite(value) ? number(value,digits)+' '+unit : '–';
const length = m => m>=1000 ? number(m/1000,2)+' km' : number(m,0)+' m';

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
    const response=await fetch(path.startsWith('/api/')?path:BASE+path,{method,signal,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    const data=await response.json();
    if(!response.ok) throw Error(data.message || data.error || 'HTTP '+response.status);
    return data;
  }
  return {options:signal=>call('/options',signal),area:(id,signal)=>call('/area/'+encodeURIComponent(id),signal),
    geography:signal=>call('/geography',signal),prepareView:(bounds,signal)=>call('/view/prepare',signal,'POST',{bounds}),
    areaJob:(id,signal)=>call('/areas/jobs/'+encodeURIComponent(id),signal),
    studies:signal=>call('/studies',signal),study:(id,signal)=>call('/studies/'+encodeURIComponent(id),signal),
    save:(id,body,signal)=>call('/studies'+(id?'/'+encodeURIComponent(id):''),signal,id?'PUT':'POST',body),
    analyze:(body,signal)=>call('/analyze',signal,'POST',body),
    // The network the simulation flies, so that a designed route can be chosen by its two vertiports.
    network:async signal=>(await call('/api/v1/psu-lab/networks/active',signal)).network};
}

function radioSettings(preset,probe=null,altitude=START.altitude_m) {
  return {service:preset.service,altitude_m:altitude,sensitivity_dbm:preset.sensitivity_dbm,
    min_sinr_db:preset.min_sinr_db,noise_figure_db:preset.noise_figure_db,reflection_loss_db:10,
    ...(preset.service==='adsb'?{aircraft_eirp_dbm:51}:{}),probe,route:[]};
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

// How long the cover of the page waits for the first result at most.
const FIRST_WAIT_MS=2000;

// 통신 범위: stations on a map and what an aircraft at the chosen height receives from them. Every change is worked out
// at once (150 ms on the server); there is no button to calculate.
export class CommStudio {
  // loadGlobe: how the 3D's code is fetched the first time it is chosen (a test hands its own).
  constructor({document=globalThis.document,window=globalThis.window,host,api,loadGlobe=()=>import('./comm_globe.js')}) {
    Object.assign(this,{document,window,host,loadGlobe});
    this.api=api || createCommApi(window.fetch.bind(window));
    this.history=new History({sites:[],settings:{route:[]}});this.origin=null;
    this.options=null;this.area=null;this.wanted=null;this.focusPoint=null;
    this.selected=null;this.tool='select';this.tab='sites';this.view='map';this.folds=new Set();
    this.result=null;this.fine=null;this.previous=null;this.comparison=null;this.replay=null;
    this.studyId=null;this.studyName='새 배치';this.studies=[];this.revision=0;this.runId=0;this.loadId=0;
    this.stale=false;this.active=false;this.busy=false;this.dirty=false;
    this.english=readHomeLanguage(window?.localStorage)==='en';
    this.build();
  }
  h(tag,props={},...children) {return buildElement(this.document,tag,props,...children);}
  icon(name,size=18) {return iconNode(this.document,name,{size,className:'adt-icon'});}
  get design() {return this.history.present;}
  get sites() {return this.design.sites;}
  get settings() {return this.design.settings;}
  // The stations of the chosen method: the others wait, faint, and take no part.
  get working() {return this.sites.filter(site=>site.service===this.settings.service);}
  siteName(site) {
    const n=/(\d+)$/.exec(site?.id??'')?.[1];
    return site?.name||(this.english?'Station ':'기지국 ')+(n?Number(n):site?.id??'');
  }

  // ---- the page ----------------------------------------------------------------------------------------------------
  build() {
    const d=this.document,h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'cs-root',role:'region','aria-label':'통신 범위'});
    this.host.append(this.root);frame?.scene?.();
    frame?.guard?.(()=>this.dirty&&this.active?{title:'저장하지 않은 변경',detail:this.studyName,action:'버리고 나가기'}:null);
    // Without the frame (a test's bare host) the same bar stands in the page.
    if(frame?.bar)this.bar=frame.bar;
    else {const views=h('div',{}),tools=h('div',{});this.root.append(h('header',{class:'cs-bar'},views,tools));this.bar=new PageBar({document:d,views,tools});}
    this.stage=h('div',{class:'cs-stage'});this.root.append(this.stage);
    this.canvas=h('canvas',{class:'cs-map',tabindex:'0','aria-label':'기지국 배치 지도'});
    this.globeHost=h('div',{class:'cs-globe-host'});
    this.choice=segmented(d,{label:'화면',value:'map',onChange:id=>{this.showView(id);},
      items:[{id:'map',label:'지도'},{id:'globe',label:'3D',disabled:true,reason:'지형 자료 준비 중'}]});
    this.choice.root.className+=' adt-seg--float';
    // What the hand does on the map, and one step back or forward.
    const tool=(id,label,icon,press)=>{const node=button(d,{label,icon,kind:'bare',iconOnly:true,press});node.setAttribute('data-id',id);return node;};
    this.rail={add:tool('add','기지국 추가','antenna',()=>this.setTool(this.tool==='add'?'select':'add')),
      route:tool('route','항로 그리기','route',()=>this.setTool(this.tool==='route'?'select':'route')),
      undo:tool('undo','되돌리기','undo',()=>this.undo()),redo:tool('redo','다시 하기','redo',()=>this.redo())};
    this.railBox=h('div',{class:'cs-rail',role:'toolbar','aria-label':'배치 도구'},this.rail.add,this.rail.route,h('hr',{}),this.rail.undo,this.rail.redo);
    // What is painted, and what its colours say.
    this.layerChoice=segmented(d,{label:'전파 지도',value:'margin',full:true,items:LAYERS.map(({id,label})=>({id,label})),
      onChange:id=>{this.map.layer=id;this.map.rf=null;this.paintLegend();this.map.draw();this.updateGlobe();}});
    this.legend=h('div',{class:'cs-legend',role:'list','aria-label':'범례'});
    this.scaleLine=h('i',{});this.scaleValue=h('span',{});
    this.legendCard=h('section',{class:'cs-card','aria-label':'전파 지도'},this.layerChoice.root,h('div',{class:'cs-card__foot'},this.legend,
      this.scale=h('div',{class:'cs-scale',role:'img','aria-label':'축척'},this.scaleLine,this.scaleValue)));
    const nav=(label,icon,press)=>button(d,{label,icon,kind:'bare',iconOnly:true,press});
    this.nav=h('div',{class:'cs-nav',role:'toolbar','aria-label':'지도 도구'},nav('확대','plus',()=>this.zoom(1.4)),nav('축소','minus',()=>this.zoom(1/1.4)),
      nav('전체 보기','fit',()=>this.fit()));
    this.hereButton=button(d,{label:'이 지역 계산',icon:'focus',press:()=>this.pressHere()});this.hereButton.className+=' cs-here';this.hereButton.hidden=true;
    this.stage.append(this.canvas,this.globeHost,this.choice.root,this.railBox,this.legendCard,this.nav,this.hereButton);
    this.map=new CommMap(this,this.canvas);
    // The chosen link: its values and its cut through ground and roofs.
    this.strip=bottomStrip(d,this.stage,{label:'링크'});this.strip.root.hidden=true;
    this.playButton=button(d,{label:'전파 재생',icon:'play',kind:'soft',iconOnly:true,press:()=>this.playLink()});
    this.linkReads={rx:reading(d,'수신 세기','dBm'),margin:reading(d,'링크 여유','dB'),los:reading(d,'가시선')};
    this.linkProfile=h('div',{class:'cs-link-profile'});
    const close=button(d,{label:'링크 닫기',icon:'close',kind:'bare',size:'s',iconOnly:true,press:()=>this.clearProbe()});close.classList.add('cs-link-close');
    this.strip.add(this.playButton,this.linkReads.rx.root,this.linkReads.margin.root,this.linkReads.los.root,this.linkProfile,
      close);
    this.panel=sidePanel(d,this.stage,{title:'배치',tabs:[{id:'sites',label:'기지국'},{id:'route',label:'항로'},{id:'link',label:'링크'}],value:'sites',
      open:!this.window?.matchMedia?.('(max-width: 640px), (max-height: 500px)')?.matches,
      onTab:id=>{this.tab=id;this.renderPanel();},onToggle:()=>{this.paintBar();this.map?.draw();}});
    this.credit=h('div',{class:'cs-credit'});
    this.onResize=()=>{this.map.draw();};
    this.onVisibility=()=>{if(this.document.hidden)this.stopReplay();else this.map.draw();};
    this.onKey=e=>this.key(e);
    this.paintBar();this.paintRail();this.paintLegend();this.renderPanel();
  }
  paintBar() {
    const say=ko=>ko;
    this.bar.set({
      doc:{label:this.studyName||'새 배치',open:node=>this.openDocument(node)},
      tools:stageTools({say,display:{menu:()=>this.displayRows()},
        panel:{label:'배치',pressed:this.panel?.isOpen??false,press:()=>this.panel.toggle()}}),
      menu:()=>moreRows({say,document:this.document,help:()=>this.showHelp(),rows:[
        {icon:'map',label:'전국 보기',disabled:this.view==='globe',reason:'지도에서 사용',press:()=>this.map.fitCountry()}]}),
    });
  }
  displayRows() {
    const flip=key=>()=>{this.map[key]=!this.map[key];this.map.invalidate();this.map.draw();};
    if(this.view==='globe'){
      const native=this.globe?.native;
      return [{icon:'antenna',label:'전파 지도',checked:this.map.painted,keep:true,press:()=>{this.map.painted=!this.map.painted;this.updateGlobe();}},
        {icon:'building',label:'VWorld 원본 건물',checked:Boolean(native?.on),disabled:!native?.ready,reason:native?.ready?null:'VWorld 3D 연결 없음',keep:true,
        press:()=>void this.globe?.showNative(!native.on)}];
    }
    return [{icon:'antenna',label:'전파 지도',checked:this.map.painted,keep:true,press:()=>{this.map.painted=!this.map.painted;this.map.draw();}},
      {icon:'layers',label:'지형',checked:this.map.terrain,keep:true,press:flip('terrain')},
      {icon:'building',label:'건물',checked:this.map.buildings,keep:true,press:flip('buildings')}];
  }
  showHelp() {
    const window=dialogWindow(this.document,{title:'도움말',width:'420px',onClose:()=>window.root.remove?.()});
    const rows=this.view==='globe'?[['회전','끌기'],['확대, 축소','휠'],['기울이기','Ctrl + 끌기']]:
      [['수신 지점 선택','지도 누르기'],['기지국 이동','끌기'],['지도 이동','끌기, 방향키'],['확대, 축소','휠, + −'],['전체 보기','0'],
        ['되돌리기, 다시 하기','Ctrl + Z, Ctrl + Y'],['기지국 삭제','Delete'],['도구 끝내기','Esc']];
    window.body.append(this.h('dl',{class:'adt-kv cs-help'},...rows.flatMap(([what,how])=>[this.h('dt',{text:what}),this.h('dd',{text:how})])));
    window.open();
  }
  key(e) {
    if(!this.active||e.defaultPrevented||e.target?.closest?.('dialog'))return;
    const typing=/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName??'');
    if(e.key==='Escape') {
      if(this.tool!=='select'){e.preventDefault?.();e.stopPropagation?.();this.setTool('select');}
      return;
    }
    if(typing)return;
    if((e.ctrlKey||e.metaKey)&&/^[zy]$/i.test(e.key)){e.preventDefault?.();if(e.key.toLowerCase()==='y'||e.shiftKey)this.redo();else this.undo();}
    else if(e.key==='Delete'&&this.selected){e.preventDefault?.();this.removeSite(this.selected);}
  }
  // tone: danger, info (at work), ok, caution, idle. title holds the longer story.
  say(text,tone='idle',title=text) {
    this.stateText=text;
    this.bar.set({state:text?{text,tone}:null});
    if(this.bar.chip)this.bar.chip.title=title;
  }
  fail(prefix,error) {const {text,title}=failure(prefix,error);this.failed=true;this.say(text,'danger',title);this.paintHere();}
  paintRail() {
    for(const id of ['add','route'])this.rail[id].setAttribute('aria-pressed',String(this.tool===id));
    enable(this.rail.add,this.sites.length<MOST_SITES,'기지국은 '+MOST_SITES+'개까지');
    enable(this.rail.undo,this.history.canUndo,'되돌릴 변경 없음');enable(this.rail.redo,this.history.canRedo,'다시 할 변경 없음');
    this.canvas.setAttribute('data-tool',this.tool);
  }
  setTool(tool) {
    if(tool!=='select'&&this.view==='globe'){this.choice.set('map');this.showView('map');}
    this.tool=tool;
    if(tool==='route')this.drawing=[];
    if(tool==='add')this.openTab('sites');else if(tool==='route')this.openTab('route');
    this.paintRail();this.map.draw();
  }
  openTab(id) {
    if(this.tab===id)return;
    this.tab=id;this.panel.tabs.set(id);this.renderPanel();
  }

  // ---- opening and leaving -----------------------------------------------------------------------------------------
  activate() {
    if(this.host.hidden || this.destroyed) return;
    if(!this.active) {
      this.active=true;this.controller=new AbortController();
      this.window?.addEventListener?.('resize',this.onResize);
      this.document.addEventListener?.('visibilitychange',this.onVisibility);
      // On the document: a pressed button that is gone after its change must not take the keys with it.
      this.document.addEventListener?.('keydown',this.onKey);
      if(this.window?.ResizeObserver) {this.observer=new this.window.ResizeObserver(this.onResize);this.observer.observe(this.canvas);}
    }
    this.map.invalidate();this.map.draw();this.paintCredits();
    // Back on a page left in its 3D: the 3D is made again (it was let go on leaving).
    if(this.view==='globe')void this.openGlobe();
    if(this.options&&this.stale)this.follow(0);
    if(this.api.geography)void this.readGeography().catch(()=>{});
  }
  deactivate() {
    this.closeGlobe();
    this.active=false;this.controller?.abort();this.runAbort?.abort();this.loadId++;this.runId++;this.busy=false;
    clearTimeout(this.timer);clearTimeout(this.viewTimer);
    this.stopReplay();this.map.tiles.cancel();this.map.touches.clear();this.map.pinching=false;this.map.drag=null;
    this.observer?.disconnect();this.window?.removeEventListener?.('resize',this.onResize);
    this.document.removeEventListener?.('visibilitychange',this.onVisibility);this.document.removeEventListener?.('keydown',this.onKey);
    hideCredits(this.document,PAGE);
  }
  destroy() {
    this.deactivate();this.destroyed=true;this.panel.destroy();this.strip.destroy();
    this.bar.set({doc:null,views:null,state:null,tools:[],menu:null,primary:null});this.root.remove();
  }
  async start() {
    this.activate();if(!this.active || this.loading || this.options) return this;
    this.loading=true;this.failed=false;this.say('준비 중','info');
    const signal=this.controller.signal;
    try {
      this.options=await this.api.options(signal);
      if(signal.aborted) {this.options=null;return this;}
      this.host.studioFrame?.loadProgress?.(.25);
      const ready=(this.options.areas??[]).filter(a=>a.available!==false);
      const first=ready.find(a=>a.bounds&&covers(a.bounds,START.bounds))??ready.find(a=>isYeouido(a.id))??(this.api.prepareView?null:ready[0]);
      const area=first?await this.api.area(first.id,signal):null;
      if(signal.aborted){this.options=null;return this;}
      this.takeArea(area);
      this.host.studioFrame?.loadProgress?.(.6);
      this.newStudy();
      void this.refreshStudies();
    } catch(error) {
      if(!signal.aborted) {this.options=null;this.fail('연결 실패',error);}
      return this;
    } finally {this.loading=false;}
    // The page stands with its map and stations; the first box may take half a minute to fetch. Most often it is there
    // at once: the cover waits that long, so that the map comes up with its colours.
    this.first=this.run();
    let timer=null;
    await Promise.race([this.first,new Promise(done=>{timer=setTimeout(done,FIRST_WAIT_MS);})]);clearTimeout(timer);
    return this;
  }
  // A new arrangement: the example, two stations and a receiving point.
  newStudy() {
    const preset=this.options.presets.find(p=>p.service==='nr')||this.options.presets[0],area=this.area;
    const fits=!area||(START.sites.every(({at})=>inside(at,area.bounds))&&inside(START.probe,area.bounds));
    const places=fits?START.sites:[[.25,.66,65],[.74,.34,255]].map(([x,y,az])=>({at:examplePoint(area,x,y,preset.height_m),height_m:preset.height_m,azimuth_deg:az}));
    const sites=[];
    for(const {at,...rest} of places)sites.push({...this.makeSite(preset,at,sites),...rest});
    this.adopt({sites,settings:radioSettings(preset,fits?[...START.probe]:examplePoint(area,.53,.48,120))},{name:'새 배치'});
  }
  adopt(design,{id=null,name}) {
    this.stopReplay();this.history.reset(design);this.origin=null;this.revision++;
    this.selected=null;this.studyId=id;this.studyName=name;this.dirty=false;
    this.result=this.fine=this.previous=this.comparison=this.gridKey=this.replay=null;this.stale=true;this.wanted=null;this.focusPoint=null;this.pair=null;
    const points=this.points();
    this.map.homeBounds=boxAround(points)??boxAround(points.slice(0,1));
    this.map.fitOpeningView();this.setTool('select');this.render();
  }

  // ---- changes of the design ---------------------------------------------------------------------------------------
  // `live` while a hand still moves (a slider, a station on the map): drawn and worked out, kept as one step at the end.
  change(next,{live=false,at=null,panel=true}={}) {
    if(live){this.origin??=this.history.present;this.history.preview(next);}
    else {if(this.origin){this.history.preview(this.origin);this.origin=null;}this.history.commit(next);}
    if(at)this.focusPoint=at;
    this.changed({panel:panel&&!live});
  }
  changed({panel=true}={}) {
    this.stopReplay();this.revision++;this.dirty=true;this.stale=true;this.replay=null;
    if(!this.sites.some(site=>site.id===this.selected))this.selected=null;
    if(this.focusPoint&&this.wanted&&!inside(this.focusPoint,this.wanted))this.wanted=null;
    this.paintRail();if(panel)this.renderPanel();
    this.map.draw();this.updateGlobe();this.follow();
  }
  undo() {if(!this.history.canUndo)return;this.history.undo();this.pair=null;this.changed();}
  redo() {if(!this.history.canRedo)return;this.history.redo();this.pair=null;this.changed();}
  set(patch,options) {this.change({...this.design,settings:{...this.settings,...patch}},options);}
  editSite(id,patch,options={}) {
    const at=patch.lon!==undefined||patch.lat!==undefined;
    const sites=this.sites.map(site=>site.id!==id?site:at&&!options.live?onRoof(this.area,{...site,...patch}):{...site,...patch}),site=sites.find(item=>item.id===id);
    if(site&&at&&!options.live&&site.height_m!==this.sites.find(item=>item.id===id).height_m)options={...options,panel:true};
    this.change({...this.design,sites},{...options,at:at&&site?[site.lon,site.lat]:null});
  }
  makeSite(preset,point,sites=this.sites) {
    let i=1;while(sites.some(s=>s.id==='GS-'+String(i).padStart(2,'0'))) i++;
    const site={id:'GS-'+String(i).padStart(2,'0'),preset:preset.id,service:preset.service,lon:point[0],lat:point[1]};
    for(const key of siteFields) if(preset[key]!=null) site[key]=preset[key];
    return site;
  }
  preset(service=this.settings.service) {return this.options?.presets.find(p=>p.service===service)??this.options?.presets[0];}
  addSite(point) {
    if(!this.options||!inside(point,this.map.country())||this.sites.length>=MOST_SITES) return;
    const site=onRoof(this.area,this.makeSite(this.preset(),point));
    this.selected=site.id;this.tool='select';this.tab='sites';this.panel.tabs.set('sites');
    this.change({...this.design,sites:[...this.sites,site]},{at:point});
  }
  pickSite(id) {this.selected=id;this.tab='sites';this.panel.tabs.set('sites');this.renderPanel();this.map.draw();}
  removeSite(id) {this.change({...this.design,sites:this.sites.filter(site=>site.id!==id)});}
  // Another method: its receiver, and the stations of that method. With none of them the present ones become it.
  setMethod(service) {
    const preset=this.preset(service),settings={...this.settings,...radioSettings(preset,this.settings.probe,this.settings.altitude_m),route:this.settings.route};
    const sites=this.sites.some(site=>site.service===service)?this.sites:
      this.sites.map(site=>({...this.makeSite(preset,[site.lon,site.lat],[]),id:site.id,...(site.name?{name:site.name}:{}),height_m:site.height_m}));
    this.change({sites,settings});
  }
  pickProbe(point) {
    if(!inside(point,this.map.country())) return;
    this.set({probe:point},{at:point,panel:false});
    if(this.tab==='link')this.renderPanel();else this.openTab('link');
  }
  clearProbe() {this.set({probe:null});}
  // Drawing a route: the first press begins a new one, each press adds a point, Enter, Escape or the tool again ends it.
  appendRoute(point) {
    const route=this.drawing?.length?this.settings.route:[];
    if(route.length>=MOST_POINTS)return;
    this.drawing=[...(this.drawing??[]),point];this.pair=null;
    this.set({route:[...route,point]},{at:point});
  }
  async chooseRoute(from,to) {
    if(!this.routes)return;
    if(from&&to&&!this.routes.reaches(from,to))to='';
    this.pair={from,to};
    if(!from||!to){this.renderPanel();return;}
    const path=this.routes.path(from,to);
    // The whole way when it fits a work area, else the part in the present one, else the part round its beginning.
    const whole=boxAround(path);
    let route=path;
    if(!whole){
      route=this.area?clipPath(path,this.area.bounds):[];
      if(route.length<2)route=clipPath(path,boxAt(path[0],MAX_ROUTE_BOX));
    }
    this.set({route:route.slice(0,MOST_POINTS)},{at:route[0]});
    if(this.area&&!route.every(p=>inside(p,this.area.bounds)))this.map.fit(boxAround(route)??undefined);
  }

  // ---- working it out ----------------------------------------------------------------------------------------------
  points() {
    const {probe,route}=this.settings;
    return [...this.working.map(site=>[site.lon,site.lat]),...(probe?[probe]:[]),...(route??[])];
  }
  // The box the design is worked out in: the present one while everything lies in it, else one round everything, else
  // (too far apart) one round what was touched last.
  target() {
    if(this.wanted)return this.wanted;
    const points=this.points();
    if(!points.length)return null;
    if(this.area&&points.every(point=>inside(point,this.area.bounds)))return this.area.bounds;
    if(points.every(point=>inside(point,START.bounds)))return START.bounds;
    return boxAround(points)??boxAround([this.focusPoint??points[0]]);
  }
  async areaFor(bounds,signal) {
    if(this.area&&covers(this.area.bounds,bounds))return this.area;
    const ready=this.options.areas?.find(area=>area.available!==false&&area.bounds&&covers(area.bounds,bounds));
    if(ready)return this.api.area(ready.id,signal);
    if(!this.api.prepareView)return this.area;
    this.say('지형, 건물 자료 준비 중','info');
    let {job}=await this.api.prepareView(bounds,signal);
    for(let i=0;job.state==='running'&&i<450;i++) {
      await new Promise(resolve=>setTimeout(resolve,400));
      if(signal.aborted)return null;
      ({job}=await this.api.areaJob(job.id,signal));
    }
    if(job.state!=='ready')throw Error(job.message||'지형 자료 준비 지연');
    return job.area_id===this.area?.id?this.area:this.api.area(job.area_id,signal);
  }
  payload(area=this.area) {
    const here=point=>inside(point,area.bounds),settings=clone(this.settings);
    if(settings.probe&&!here(settings.probe))settings.probe=null;
    settings.route??=[];
    if(settings.route.length<2||!settings.route.every(here))settings.route=[];
    return {area_id:area.id,sites:clone(this.working.filter(site=>here([site.lon,site.lat]))),settings};
  }
  follow(delay=200) {
    clearTimeout(this.timer);
    if(!this.options||!this.active)return;
    if(!this.busy)this.say('계산 중','info');
    this.timer=setTimeout(()=>void this.run(),delay);
  }
  async run() {
    if(!this.active||!this.options)return;
    clearTimeout(this.timer);
    const run=++this.runId,revision=this.revision;
    this.runAbort?.abort();this.runAbort=new AbortController();const signal=this.runAbort.signal;
    const current=()=>!signal.aborted&&run===this.runId&&this.active&&revision===this.revision;
    this.failed=false;
    if(!this.working.length){
      this.busy=false;this.result=this.fine=this.replay=null;this.stale=false;this.map.rf=null;this.say('기지국 없음','idle');this.paintResults();return;
    }
    this.busy=true;this.say('계산 중','info');this.paintHere();
    try {
      const area=await this.areaFor(this.target(),signal);
      if(!current())return;
      if(!area)throw Error('지형 자료 없음');
      this.host.studioFrame?.loadProgress?.(.8);
      if(this.area!==area) {
        this.takeArea(area);this.previous=this.comparison=this.gridKey=null;this.fine=null;
      }
      const payload=this.payload(area);
      if(!payload.sites.length){
        this.result=this.fine=this.replay=null;this.stale=false;this.map.rf=null;this.say('이 지역에 기지국 없음','caution');this.paintResults();return;
      }
      this.say('계산 중','info');
      const result=await this.api.analyze(payload,signal);
      if(!current())return;
      // Moving only the receiving point or the route leaves the last arrangement for the comparison.
      const {probe,route,reflection_loss_db,...radio}=payload.settings,key=JSON.stringify([payload.area_id,payload.sites,radio]);
      if(this.origin)this.comparison=compareCoverage(this.previous,result);
      else if(key!==this.gridKey) {this.comparison=compareCoverage(this.previous,result);this.previous=result;this.gridKey=key;}
      this.result=result;this.stale=false;this.fine=null;this.map.rf=null;
      this.replay=replayPaths(area,payload.sites,payload.settings,result.probe);
      // Nothing could be judged: the roofs around the stations have no known height, or a station stands inside one.
      const blind=result.summary?.total>0&&!result.summary.known;
      this.say(blind?result.summary.reasons?.indoor?'기지국이 건물 안':'건물 높이 자료 없음':'계산됨',blind?'caution':'ok');this.paintResults();
      if(this.view==='globe')void this.openGlobe();
      this.viewMoved(120);
    } catch(error) {
      if(run===this.runId && this.active && !signal.aborted) this.fail('계산 실패',error);
    } finally {if(run===this.runId) {this.busy=false;this.paintHere();}}
  }
  // The map moved: closer in, the part in sight is worked out again with a finer grid.
  viewMoved(delay=320) {
    this.paintHere();
    clearTimeout(this.viewTimer);
    if(!this.result||this.stale||this.view!=='map'||!this.active)return;
    this.viewTimer=setTimeout(()=>void this.refine(),delay);
  }
  async refine() {
    const area=this.area,seen=this.map.visibleBounds();
    if(!area||!seen||this.stale||!this.result||this.busy)return;
    const [w,s,e,n]=area.bounds,view=[Math.max(w,seen[0]),Math.max(s,seen[1]),Math.min(e,seen[2]),Math.min(n,seen[3])];
    if(view[0]>=view[2]||view[1]>=view[3])return;
    const share=Math.max((view[2]-view[0])/(e-w),(view[3]-view[1])/(n-s));
    if(share>.6){if(this.fine){this.fine=null;this.map.rf=null;this.map.draw();}return;}
    if(this.fine&&covers(this.fine.bounds,view)&&share>(this.fine.bounds[2]-this.fine.bounds[0])/(e-w)*.5)return;
    const dx=(view[2]-view[0])*.15,dy=(view[3]-view[1])*.15,revision=this.revision;
    const bounds=[Math.max(w,view[0]-dx),Math.max(s,view[1]-dy),Math.min(e,view[2]+dx),Math.min(n,view[3]+dy)];
    try {
      const payload=this.payload(area);payload.settings.probe=null;payload.settings.route=[];
      const fine=await this.api.analyze({...payload,view_bounds:bounds},this.controller.signal);
      if(revision!==this.revision||this.stale||area!==this.area)return;
      this.fine={...fine,bounds:fine.bounds??bounds};this.map.rf=null;this.map.draw();
    } catch {/* the whole area's grid stays */}
  }
  // The ground and the buildings the design stands on; with them the 3D can be shown.
  takeArea(area) {
    if(!area||area===this.area)return;
    this.area=area;this.map.invalidate();this.choice.enable('globe',true);
  }
  // The one button that appears over the map: work here (the view left the box), or again (it failed).
  paintHere() {
    const seen=this.view==='map'&&this.options?this.map.visibleBounds():null;
    const away=Boolean(seen&&this.area&&!this.busy&&!inside(this.map.centerPoint(),this.area.bounds));
    const again=Boolean(this.failed&&!this.busy);
    this.hereButton.hidden=!(away||again);
    const label=again?'다시 시도':'이 지역 계산',text=this.hereButton.querySelector('.adt-btn__label');
    if(text&&text.textContent!==label)text.textContent=label;
  }
  pressHere() {
    if(this.failed){if(!this.options)void this.start();else void this.run();return;}
    const seen=this.map.visibleBounds();if(!seen)return;
    const [wide,high]=spanMetres(seen);
    this.wanted=boxAt(this.map.centerPoint(),wide,high);this.stale=true;this.revision++;
    void this.run();
  }

  // How much of the stage's edges the parts over it take.
  insets() {
    const {clientWidth:w=0}=this.stage,phone=w<=640,open=this.panel.isOpen;
    return {left:phone?8:64,top:12,right:(open&&!phone?368:phone?8:64)+edgeRight(this.window),bottom:open&&phone?(this.stage.clientHeight??0)*.62:this.settings.probe?116:12};
  }

  // ---- the views ---------------------------------------------------------------------------------------------------
  zoom(factor) {if(this.view==='globe')this.globe?.zoom(factor);else this.map.zoomBy(factor);}
  fit() {
    if(this.view==='globe'){this.globe?.home();return;}
    const points=this.points();
    this.map.fit(boxAround(points)??this.area?.bounds);
  }
  showView(view) {
    if(view==='globe'&&!this.area)return false;
    if(this.view===view)return true;
    this.stopReplay();this.view=view;this.root.setAttribute('data-view',view);
    if(view==='globe'){this.tool='select';void this.openGlobe();}else{this.closeGlobe();this.map.draw();}
    this.paintRail();this.paintHere();this.paintLegend();this.paintBar();this.paintCredits();
    return true;
  }
  // The 3D (comm_globe.js) while it is chosen: made when chosen, made again for another area, told of every change of the
  // design, and let go (its WebGL context with it) when the map is chosen or the page is left.
  async openGlobe() {
    if(!this.active || this.view!=='globe' || !this.area)return;
    if(this.globeFor===this.area){this.updateGlobe();return;}
    this.closeGlobe();
    const sequence=this.globeSeq,area=this.globeFor=this.area;
    try {
      const {openCommGlobe}=await this.loadGlobe();
      if(sequence!==this.globeSeq||!this.active)return;
      this.globe=openCommGlobe({document:this.document,window:this.window,host:this.globeHost,area,...this.globeInput(area),
        onStatus:(text,tone,title)=>this.say(text,tone,title),onReplay:on=>this.paintPlay(on)});
      this.paintLegend();this.paintCredits();
    } catch(error) {if(sequence===this.globeSeq && this.active){this.globeFor=null;this.fail('3D 열기 실패',error);}}
  }
  globeInput(area) {
    const {sites,settings}=this.payload(area);
    // The classes on the ground are made once for a result and a layer, so that the 3D paints only what changed.
    const result=this.result,layer=this.map.layer,painted=this.map.painted&&result?.cells?.length;
    if(!painted)this.ground=null;
    else if(this.ground?.result!==result||this.ground.layer!==layer)this.ground={result,layer,rows:result.rows,cols:result.cols,bounds:result.bounds??area.bounds,
      classes:result.cells.map(cell=>categoryFor(cell,layer,this.settings))};
    return {sites,settings,probe:this.stale?null:result?.probe??null,paint:this.ground};
  }
  updateGlobe() {if(this.globe&&this.view==='globe')this.globe.update(this.globeInput(this.globe.area));}
  closeGlobe() {
    this.globeSeq=(this.globeSeq||0)+1;this.globeFor=null;
    if(this.globe){this.globe.close();this.globe=null;}
  }
  stopReplay() {
    this.cancelReplay?.();this.cancelReplay=null;this.replayTravel=null;
    if(this.view==='globe')this.globe?.stop?.();
    this.paintPlay(false);
  }
  paintPlay(on) {this.playButton?.setAttribute('aria-pressed',String(Boolean(on)));}
  playLink() {
    if(!this.active||this.stale||!this.replay)return;
    if(this.view==='globe'){this.globe?.play();return;}
    this.stopReplay();this.map.focusLink(this.replay);this.paintPlay(true);
    this.cancelReplay=startReplay(this.window,this.document,this.replay,travel=>{
      this.replayTravel=travel;this.map.draw();
    },()=>{this.stopReplay();this.map.draw();});
  }

  // ---- what the page says ------------------------------------------------------------------------------------------
  render() {this.paintBar();this.paintRail();this.renderPanel();this.paintResults();}
  // Which station spoils the picture: one inside a building, or where the roofs are not known.
  markSites() {
    for(const node of this.panel.body.querySelectorAll('.cs-item')) {
      const site=this.sites.find(item=>item.id===node.getAttribute('data-site')),roof=site&&roofAt(this.area,[site.lon,site.lat]);
      const wrong=!site||site.service!==this.settings.service?'':roof===null?'자료 없음':roof>site.height_m?'건물 안':'';
      const small=node.querySelector('small');
      if(wrong){small.textContent=wrong;node.setAttribute('data-wrong','');}
      else if(node.getAttribute('data-wrong')!==null){small.textContent=number(site.height_m)+' m';node.removeAttribute('data-wrong');}
    }
  }
  paintResults() {this.paintLegend();this.markSites();this.paintLink();this.fillResults();this.updateGlobe();this.paintHere();this.map.draw();}
  // The colours of the painted layer, each with its share of what could be judged.
  paintLegend() {
    const h=this.h.bind(this),globe=this.view==='globe';
    this.scale.hidden=globe;
    const row=(mark,label,value)=>h('span',{role:'listitem'},mark,h('span',{text:label}),value?h('b',{text:value}):null);
    const swatch=id=>{const node=h('i',{'data-class':id});if(id!=='unknown')node.style.setProperty('--swatch',CLASS_PAINT[id]);return node;};
    const cells=this.result?.cells??[],layer=this.map.layer,counts={};let known=0;
    for(const cell of cells){const id=categoryFor(cell,layer,this.settings);counts[id]=(counts[id]??0)+1;if(id!=='unknown')known++;}
    this.legend.replaceChildren(...schemeFor(layer,this.settings).map(({id,label})=>row(swatch(id),label,
      id==='unknown'||!known?'':number(100*(counts[id]??0)/known,0)+'%')));
  }
  paintLink() {
    const probe=this.result?.probe,shown=Boolean(this.settings.probe&&probe);
    this.strip.root.hidden=!shown;
    if(shown)this.stage.setAttribute('data-link','');else this.stage.removeAttribute('data-link');
    if(!shown)return;
    this.linkReads.rx.set(number(probe.rx_dbm));this.linkReads.margin.set(number(linkMargin(probe,this.settings)));
    this.linkReads.los.set(probe.los===true?'있음':probe.los===false?'막힘':'–');
    enable(this.playButton,Boolean(this.replay),reasons[probe.reason]??'연결 없음');
    this.linkProfile.replaceChildren(...[profileGraph(this.document,probe.profile)??this.h('p',{class:'cs-link-none',text:reasons[probe.reason]??'연결 없음'})]);
  }
  fold(label,...nodes) {
    const root=this.h('details',{class:'cs-fold'},this.h('summary',{},this.h('span',{text:label}),this.icon('down',16)),this.h('div',{class:'cs-fold__body'},...nodes));
    root.open=this.folds.has(label);
    root.ontoggle=()=>{if(root.open)this.folds.add(label);else this.folds.delete(label);};
    return root;
  }
  section(title,extra,...nodes) {
    return this.h('section',{},title?this.h('h3',{},this.h('b',{text:title}),extra):null,...nodes);
  }
  field(label,value,unit,min,max,step,change,off=null) {
    const row=numberField(this.document,{label,value:value??'',unit,min,max,step,onChange:next=>{
      const kept=Math.min(max,Math.max(min,next));row.input.value=String(kept);change(kept);
    }});
    if(off){row.input.disabled=true;row.root.title=off;}
    return row.root;
  }
  coordinates(point,change) {
    const [w,s,e,n]=this.map.country(),now=[...point];
    return [this.field('위도',+point[1].toFixed(6),'°',s,n,.000001,v=>{now[1]=v;change([...now]);}),
      this.field('경도',+point[0].toFixed(6),'°',w,e,.000001,v=>{now[0]=v;change([...now]);})];
  }
  renderPanel() {
    this.results=this.h('section',{class:'cs-results'});
    const body=this.panel.body,top=body.scrollTop;
    if(!this.options){body.replaceChildren();return;}
    body.replaceChildren(...({sites:()=>this.sitePanel(),route:()=>this.routePanel(),link:()=>this.linkPanel()})[this.tab]().filter(Boolean));
    this.fillResults();body.scrollTop=top;
  }
  sitePanel() {
    const d=this.document,h=this.h.bind(this),{settings}=this,adsb=settings.service==='adsb';
    const method=picker(d,{label:'무선 방식',value:settings.service,options:this.options.presets.map(p=>({value:p.service,label:methods[p.service]??p.label})),
      onChange:service=>this.setMethod(service)});
    const tall=Math.max(['nr','lte'].includes(settings.service)?1000:6000,settings.altitude_m??0);
    const height=slider(d,{label:'비행 고도',unit:'m',min:0,max:tall,step:10,value:settings.altitude_m,edit:true,
      onInput:v=>this.set({altitude_m:v},{live:true}),onChange:v=>this.set({altitude_m:v},{panel:false})});
    const list=h('div',{class:'cs-list',role:'group','aria-label':'기지국'},...this.sites.map(site=>{
      const node=h('button',{type:'button',class:'cs-item','data-site':site.id,'aria-pressed':String(site.id===this.selected),onclick:()=>this.pickSite(site.id===this.selected?null:site.id)},
        this.icon('antenna'),h('span',{text:this.siteName(site)}),h('small',{text:site.service===settings.service?number(site.height_m)+' m':methods[site.service]??site.service}));
      if(site.service!==settings.service)node.setAttribute('data-off','');
      return node;
    }));
    const site=this.sites.find(item=>item.id===this.selected);
    const nodes=[this.section(null,null,method.root,height.root),this.results,
      this.section('기지국',h('span',{text:this.sites.length+'개'}),this.sites.length?list:empty(d,'기지국 없음',{label:'기지국 추가',icon:'antenna',press:()=>this.setTool('add')}))];
    if(site) {
      const live=(key,part)=>({...part,onInput:v=>this.editSite(site.id,{[key]:v},{live:true}),onChange:v=>this.editSite(site.id,{[key]:v},{panel:false})});
      const remove=button(d,{label:'기지국 삭제',icon:'trash',kind:'bare',size:'s',iconOnly:true,press:()=>this.removeSite(site.id)});
      nodes.push(this.section(this.siteName(site),remove,
        slider(d,live('height_m',{label:'높이',unit:'m',min:1,max:Math.max(200,site.height_m),step:1,value:site.height_m,edit:true})).root,
        site.h_beam_deg<360?slider(d,live('azimuth_deg',{label:'안테나 방위',unit:'°',min:0,max:360,step:1,value:site.azimuth_deg,edit:true})).root:null,
        this.fold('안테나와 위치',...siteDetails.filter(([key])=>site.service!=='adsb'||key!=='eirp_dbm').map(([key,label,unit,min,max,step])=>
          this.field(label,site[key],unit,min,max,step,v=>this.editSite(site.id,{[key]:v},{panel:key==='h_beam_deg'}),site.service==='adsb'&&key==='frequency_mhz'?'ADS-B 고정 주파수':null)),
          ...this.coordinates([site.lon,site.lat],([lon,lat])=>this.editSite(site.id,{lon,lat},{panel:false})))));
    }
    nodes.push(this.section(null,null,this.fold('수신 기준',...[...receiverDetails,...(adsb?[['aircraft_eirp_dbm','기체 송신 출력','dBm',-100,100,.1]]:[])].map(([key,label,unit,min,max,step])=>
      this.field(adsb&&key==='min_sinr_db'?'최소 SNR':label,settings[key]??(key==='reflection_loss_db'?10:51),unit,min,max,step,v=>this.set({[key]:v},{panel:false}))))));
    return nodes;
  }
  routePanel() {
    const d=this.document,points=this.settings.route??[];
    if(!this.routes&&this.api.network&&!this.routesAsked) {
      this.routesAsked=true;
      this.api.network(this.controller?.signal).then(network=>{this.routes=routeBook(network);if(this.tab==='route')this.renderPanel();}).catch(()=>{this.routesAsked=false;});
    }
    const ports=this.routes?.ports??[],pair=this.pair??{};
    const options=list=>[{value:'',label:'선택'},...list.map(port=>({value:port.id,label:port.name}))];
    const from=picker(d,{label:'출발',value:pair.from??'',options:options(ports),onChange:id=>void this.chooseRoute(id,this.pair?.to??'')});
    const to=picker(d,{label:'도착',value:pair.to??'',options:options(pair.from?ports.filter(port=>port.id!==pair.from&&this.routes.reaches(pair.from,port.id)):ports),onChange:id=>void this.chooseRoute(this.pair?.from??'',id)});
    const clear=points.length?button(d,{label:'항로 지우기',icon:'trash',kind:'bare',size:'s',iconOnly:true,press:()=>{this.pair=null;this.drawing=[];this.set({route:[]});}}):null;
    return [this.section(null,null,from.root,to.root),
      this.section('항로 수신',clear,points.length?null:empty(d,'항로 없음',{label:'항로 그리기',icon:'route',press:()=>this.setTool('route')})),this.results];
  }
  linkPanel() {
    const d=this.document,point=this.settings.probe;
    if(!point)return [empty(d,'수신 지점 없음',{label:'지도 가운데 선택',icon:'focus',press:()=>this.pickProbe(this.map.centerPoint())})];
    return [this.results,this.section(null,null,this.fold('수신 지점 위치',...this.coordinates(point,p=>this.set({probe:p},{at:p,panel:false}))))];
  }
  // The part of the open tab that follows the calculation.
  fillResults() {
    const box=this.results;if(!box)return;
    box.replaceChildren(...({sites:()=>this.areaResult(),route:()=>this.routeResult(),link:()=>this.linkResult()})[this.tab]().filter(Boolean));
    box.hidden=!box.children.length;
    if(this.stale)box.setAttribute('data-stale','');else box.removeAttribute('data-stale');
  }
  areaResult() {
    const h=this.h.bind(this),d=this.document,summary=this.result?.summary;
    if(!summary)return [];
    const share=reading(d,'수신 가능','%'),change=this.comparison;share.set(number(summary.coverage_pct,1));
    const delta=change&&change.both?100*(change.gained-change.lost)/change.both:null;
    const moved=reading(d,'이전 배치 대비','%p');
    if(delta!==null){moved.set((delta>0?'+':delta<0?'−':'')+number(Math.abs(delta),1));moved.root.setAttribute('data-tone',delta>0?'ok':delta<0?'danger':'idle');}
    const why=Object.entries(summary.reasons??{}).sort((a,b)=>b[1]-a[1]);
    return [h('div',{class:'cs-numbers'},share.root,delta===null?null:moved.root),
      why.length?this.fold('지점별 판정',...why.map(([id,n])=>line(d,reasons[id]??id,h('b',{text:number(100*n/summary.total,1)+'%'})))):null];
  }
  routeResult() {
    const h=this.h.bind(this),d=this.document,samples=this.result?.route??[],summary=this.result?.route_summary;
    if(!samples.length||!summary)return [];
    const share=reading(d,'수신 가능','%'),far=reading(d,'길이','km'),end=samples.at(-1).distance_m;
    share.set(number(summary.coverage_pct,1));far.set(number(end/1000,2));
    const bar=h('div',{class:'cs-route-bar',role:'img','aria-label':'항로를 따라 본 수신'},...samples.map(p=>
      h('i',{'data-tone':p.covered===true?'ok':p.covered===false?'danger':'idle',title:length(p.distance_m)+', '+(reasons[p.reason]??'자료 없음')})));
    const cut=samples.find(p=>p.covered===false);
    return [h('div',{class:'cs-numbers'},share.root,far.root),bar,h('div',{class:'cs-route-ends'},h('span',{text:'출발'}),h('span',{text:'도착'})),
      cut?line(d,'첫 끊김',h('b',{text:length(cut.distance_m)+', '+(reasons[cut.reason]??'')})):null,
      summary.unknown?line(d,'자료 없는 구간',h('b',{text:number(100*summary.unknown/summary.total,0)+'%'})):null];
  }
  linkResult() {
    const h=this.h.bind(this),d=this.document,probe=this.result?.probe;
    if(!probe)return [];
    const adsb=this.settings.service==='adsb',site=this.sites.find(s=>s.id===probe.site_id),value=(label,text)=>line(d,label,h('b',{text}));
    const head=h('p',{class:'adt-chip','data-tone':probe.covered===true?'ok':probe.covered===false?'danger':'idle',text:reasons[probe.reason]??'자료 없음'});
    if(!site)return [head];
    const reflection=probe.reflection,strongest=reflection?.paths?.[0],obstacle=probe.obstacle;
    return [head,value('연결 기지국',this.siteName(site)),value('거리',length(probe.distance_m)),value(adsb?'SNR':'SINR',measure(probe.sinr_db,'dB')),
      obstacle?value(obstacle.kind==='building'?'가로막는 건물':'가로막는 지형',length(obstacle.distance_m)):null,
      // A phone's strip has no room for the picture: it stands here instead (comm_studio.css shows one of the two).
      h('div',{class:'cs-link-profile cs-link-profile--side'},profileGraph(this.document,probe.profile)),
      this.fold('손실과 잡음',...[['자유 공간 손실',probe.fspl_db,'dB'],['회절 손실',probe.diffraction_db,'dB'],['안테나 감쇠',probe.antenna_loss_db,'dB'],['열잡음',probe.noise_dbm,'dBm'],
        ...(adsb?[]:[['간섭',probe.interference_dbm,'dBm']])].map(([label,v,unit])=>value(label,measure(v,unit)))),
      reflection?this.fold('외벽 반사',...(strongest?reflection.paths.map((path,i)=>value('반사 '+(i+1),number(path.relative_db)+' dB, '+number(path.excess_delay_ns)+' ns')):[value('반사 경로','없음')])):null];
  }

  // ---- documents ---------------------------------------------------------------------------------------------------
  openDocument(anchor) {
    const name=this.h('input',{type:'text',class:'adt-input cs-name',maxlength:'80','aria-label':'배치 이름'});
    name.value=this.studyName??'';
    name.onchange=()=>{const next=name.value.trim();if(!next||next===this.studyName)return;this.studyName=next;this.dirty=true;this.paintBar();};
    name.onkeydown=e=>{if(e.key==='Enter'){name.onchange();e.preventDefault();this.menu?.close();}};
    this.menu=openMenu(anchor,[{node:name},'rule',{icon:'save',label:'저장',press:()=>void this.save(false)},
        this.studyId?{icon:'save',label:'사본 저장',press:()=>void this.save(true)}:null,{icon:'plus',label:'새 배치',press:()=>void this.fresh()},
        ...(this.studies.length?['rule',{title:'저장한 배치'},...this.studies.map(s=>({label:s.name,checked:s.id===this.studyId,press:()=>void this.openStudy(s.id)}))]:[])],{label:'배치'});
  }
  leave(action) {
    return this.dirty?ask(this.document,{title:'저장하지 않은 변경',detail:this.studyName,action,danger:true}):Promise.resolve(true);
  }
  async fresh() {if(!this.options||!await this.leave('버리고 새로 만들기'))return;this.newStudy();await this.run();}
  async refreshStudies() {
    const signal=this.controller.signal;
    try {const data=await this.api.studies(signal);if(!signal.aborted)this.studies=data.studies;}
    catch(error) {if(!signal.aborted)this.studies=[];}
  }
  async save(copy) {
    if(!this.active||this.saving||!this.options)return;
    if(this.stale)await this.run();
    if(!this.area||this.stale){this.say('저장 실패: 계산 끝나지 않음','danger');return;}
    if(this.points().some(point=>!inside(point,this.area.bounds))){this.say('저장 실패: 지역 밖 기지국이나 항로','danger');return;}
    const signal=this.controller.signal,revision=this.revision,name=this.studyName?.trim()||'새 배치';
    this.saving=true;
    try {
      const {settings}=this.payload(),data=await this.api.save(copy?null:this.studyId,{name:copy?name+' 사본':name,area_id:this.area.id,sites:clone(this.sites),settings},signal);
      if(signal.aborted) return;
      this.studyId=data.study.id;this.studyName=data.study.name??name;this.dirty=revision!==this.revision;this.say('저장됨','ok');
      this.paintBar();await this.refreshStudies();
    } catch(error) {if(!signal.aborted) {const {text,title}=failure('저장 실패',error);this.say(text,'danger',title);}}
    finally {this.saving=false;}
  }
  async openStudy(id) {
    if(!this.active||!await this.leave('버리고 열기'))return;
    const load=++this.loadId,signal=this.controller.signal;
    try {
      const {study}=await this.api.study(id,signal);
      if(signal.aborted || load!==this.loadId) return;
      // The box it was saved with, when it is still there; it is made again from the places of the design otherwise.
      const area=study.area_id===this.area?.id?this.area:await this.api.area(study.area_id,signal).catch(()=>null);
      if(signal.aborted || load!==this.loadId) return;
      this.takeArea(area);
      this.adopt({sites:clone(study.sites),settings:{route:[],...clone(study.settings)}},{id:study.id,name:study.name});
      await this.run();
    } catch(error) {if(!signal.aborted) this.fail('열기 실패',error);}
  }

  // ---- what the map is drawn from ----------------------------------------------------------------------------------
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
  // The lines are kept in one element that the frame's 출처 shows (shell/scene_credits.js): nothing of them is on the map.
  updateMapCredit(context,imagery) {
    const h=this.h.bind(this),link=(url,label)=>/^https?:\/\//i.test(url??'')?h('a',{href:url,target:'_blank',rel:'noreferrer',text:label}):null;
    const sources=this.area?.sources??{},preset=this.options?this.preset():null;
    const lines=[sources.terrain?.attribution,sources.buildings?.attribution,context?this.geography?.credit:null,imagery?'국토교통부 브이월드':null]
      .filter(Boolean).flatMap(text=>text.split(' / '));
    const key=[...lines,preset?.id].join('\n');
    if(this.creditKey===key)return;
    this.creditKey=key;
    const links=[preset?link(preset.source_url,preset.source):null,...(this.options?.sources??[]).map(s=>link(s.url,s.title))].filter(Boolean);
    this.credit.replaceChildren(...lines.map(text=>h('p',{text})),...links.map(node=>h('p',{},node)));
    this.paintCredits();
  }
  paintCredits() {
    if(!this.active)return;
    if(this.view==='globe'&&this.globe){showCredits(this.document,PAGE,{nodes:[this.credit,...this.globe.credits]});return;}
    if(this.creditKey)showCredits(this.document,PAGE,{nodes:[this.credit]});else hideCredits(this.document,PAGE);
  }
}
const MAX_ROUTE_BOX=11000;
