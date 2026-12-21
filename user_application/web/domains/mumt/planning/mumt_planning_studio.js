// MUMT · 임무 계획: the 0203 reference, the 0201 missions and the enemy drawn on the ground of
// the mission area, saved as the 0201, 0203 and TargetInfo documents DSS_KU reads.
// The rules of the drawing are mission_flow.js (ported from DSS_KU's mission creation screen);
// this page shows them on the MUMT map (/visualization/mumt_scene.js) and talks to the server
// (communication/web/domains/mumt/mission_routes.py) to save, open and read the ground height.
import {MissionFlow,STAGE_LABELS,centerCoord,lineBufferRing,lineCenterCoord,pointCoord} from './mission_flow.js';
import {COVER_WORDS,MapCover} from './map_cover.js';
import {iconNode} from '../../../shell/icons.js';

const STYLE=new URL('./mumt_planning.css',import.meta.url).href;
const REGION_SHORT={0:['지정','없음'],1:['전술','집결'],2:['통제권','변경'],3:['ACP'],4:['공격','대기'],5:['전투','진지'],6:['목표','지역'],
  7:['경계','지역'],8:['탑재','지대'],9:['착륙','지대'],10:['중요','시설'],11:['도서','지역']};
const TYPE_SHORT={1:['기동'],2:['수색','공격'],3:['경계'],4:['공중','엄호'],5:['지상','엄호'],6:['도심','수색'],7:['편대'],0:['미사용']};
const TYPE_ORDER=[1,2,3,4,5,6,7,0];
const UAV_LABELS=['UAV4','UAV5','UAV6'];

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-mumt-planning-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-mumt-planning-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

// What the plan looks like on the map, in the same marks DSS_KU drew. Names say what a mark is in
// plain words; DSS_KU's working labels (type=3, w=800m, every corner numbered) are left out.
export function planFeatures(flow,missionTypes={},targetTypes={}){
  const s=flow.state,features=[];
  const point=(p,kind,label)=>features.push({kind,type:'point',points:[pointCoord(p)],label});
  const text=(coord,label,kind='label')=>{if(coord&&label)features.push({kind,type:'point',points:[coord],label,hidden:true});};
  const polygon=(points,kind,extra={})=>{if(points.length>=3)features.push({kind,type:'polygon',points:points.map(pointCoord),...extra});
    else if(points.length>=2)features.push({kind:'active',type:'line',points:points.map(pointCoord)});};
  s.takeOver.forEach((p,i)=>point(p,'takeover',`${UAV_LABELS[i]??`UAV${i+4}`} 인수`));
  s.handOver.forEach((p,i)=>point(p,'handover',`${UAV_LABELS[i]??`UAV${i+4}`} 인계`));
  s.rtb.forEach((p,i)=>point(p,'rtb',s.rtb.length>1?`복귀 ${i+1}`:'복귀'));
  s.flightAreas.forEach((area,i)=>{polygon(area,'flight');area.forEach(p=>point(p,'flight'));text(centerCoord(area),`비행 구역 ${i+1}`);});
  s.prohibitedAreas.forEach((area,i)=>{polygon(area,'prohibited');area.forEach(p=>point(p,'prohibited'));text(centerCoord(area),`비행 금지 ${i+1}`);});
  s.missions.forEach((mission,index)=>{
    const no=index+1,name=missionTypes[mission.inputMissionType]??`유형 ${mission.inputMissionType}`;
    (mission.lineList??[]).forEach(line=>{
      const points=line.points??[],ring=lineBufferRing(points.map(pointCoord),Number(line.width||0));
      if(ring)features.push({kind:'mission_line_area',type:'polygon',points:ring.slice(0,-1),color:'#f2d55c',fill:.14,width:1});
      if(points.length>=2)features.push({kind:'mission_line',type:'line',points:points.map(pointCoord)});
      points.forEach(p=>point(p,'mission_vertex'));
      text(lineCenterCoord(points),`M${no} ${name}`,'mission_line');
    });
    (mission.areaList??[]).forEach(area=>{
      const points=area.points??[];
      polygon(points,'mission_area',area.isHole?{dashed:true,fill:.08}:{});
      points.forEach(p=>point(p,'mission_vertex'));
      text(centerCoord(points),area.isHole?`M${no} 제외 구역`:`M${no} ${name}`,'mission_area');
    });
  });
  s.targets.forEach((target,i)=>point(target.location??target,'target',`T${target.targetID||i+1} ${targetTypes[target.targetType||1]??''}`.trim()));
  if(flow.activePoints.length){
    flow.activePoints.forEach(p=>point(p,'active'));
    if(['flight_area','prohibited_area','mission_area','hole_pick'].includes(flow.stage))polygon(flow.activePoints,'active');
    else if(flow.activePoints.length>=2)features.push({kind:'active',type:'line',points:flow.activePoints.map(pointCoord)});
  }
  return features;
}
export function regionFeatures(regions=[]){
  return regions.flatMap(region=>{
    const [west,south,east,north]=region.bounds;
    return [{kind:'region',type:'polygon',points:[[west,south],[east,south],[east,north],[west,north]],dashed:true,fill:.04},
      {kind:'region',type:'point',points:[[(west+east)/2,north]],label:region.label,hidden:true}];
  });
}
// The corridor being dragged out: its ring (without the closing point) and the centre line.
export function widthPreview(flow){
  if(flow.stage!=='width'||flow.widthLine.length<2)return {ring:null,line:null};
  const ring=lineBufferRing(flow.widthLine,flow.widthValue);
  return {ring:ring?ring.slice(0,-1):null,line:flow.widthLine};
}
// The plan's missions and enemy, one line each, for the side panel.
export function missionRows(flow,missionTypes={},targetTypes={}){
  const s=flow.state;
  return {missions:s.missions.map((m,i)=>({no:i+1,name:missionTypes[m.inputMissionType]??`유형 ${m.inputMissionType}`,
      shape:(m.lineList??[]).length?`선 ${(m.lineList??[]).length}`:`구역 ${(m.areaList??[]).filter(area=>!area.isHole).length}`})),
    targets:s.targets.map((t,i)=>({no:t.targetID||i+1,name:targetTypes[t.targetType||1]??'적',mission:t.inputMissionID||1}))};
}
// Which of the 0201, 0203 and TargetInfo documents a file holds, by its content.
export function documentKind(document){
  if(!document||typeof document!=='object')return null;
  if('inputMissionList' in document||'InputMissionList' in document)return '0201';
  if('takeOverInfoList' in document||'TakeOverInfoList' in document||'flightAreaList' in document||'FlightAreaList' in document)return '0203';
  if('targetList' in document||'TargetList' in document)return 'TargetInfo';
  return null;
}

export class MumtPlanningStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    loadScene=()=>import('/visualization/mumt_scene.js'),Cesium=()=>globalThis.Cesium}={}){
    Object.assign(this,{document,window,host,fetch,style,loadScene,Cesium});
    this.catalog=null;this.scene=null;this.active=false;this.saving=false;this.cursor=null;this.elevationTimer=null;this.elevationRequest=0;
    this.flow=new MissionFlow({onChange:(_flow,kind)=>kind==='width'?this.paintOverlay():this.paint()});
    this.el={};this.status='';this.notes=[];
  }
  async start(){
    await this.style(this.document);
    this.build();
    await this.loadCatalog();
    this.activate();
    return this;
  }
  async request(path,options={}){
    const response=await this.fetch(path,{cache:'no-store',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(body.error||`HTTP ${response.status}`);
    return body;
  }
  async loadCatalog(){
    try{this.catalog=await this.request('/api/mumt/catalog');}
    catch{this.catalog=null;this.status='서버에서 임무 종류를 받지 못했습니다';}
    this.flow.missionTypes=this.catalog?.missionTypes??{};
    this.fillSelects();
  }
  // ---- the page
  h(tag,attributes={},...children){
    const node=this.document.createElement(tag);
    for(const [key,value] of Object.entries(attributes)){
      if(value===undefined||value===null||value===false)continue;
      if(key==='text')node.textContent=value;
      else if(key==='class')node.className=value;
      else if(key.startsWith('on'))node[key]=value;
      else if(key==='dataset')Object.assign(node.dataset,value);
      else node.setAttribute(key,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined));
    return node;
  }
  button(text,onclick,extra={}){return this.h('button',{type:'button',class:`adt-btn adt-btn--s${extra.primary?' adt-btn--primary':''}${extra.warn?' mp-warn':''}`,text,onclick,title:extra.title});}
  number(id,label,value,onchange,unit){
    const input=this.h('input',{type:'number',class:'vs-input mp-number',min:0,max:50000,value,'aria-label':label,onchange});
    this.el[id]=input;
    return this.h('label',{class:'mp-field'},this.h('span',{text:label}),input,unit?this.h('span',{class:'mp-unit',text:unit}):null);
  }
  toggleHeights(open=this.el.heights.hidden){
    this.el.heights.hidden=!open;this.el.heightsButton.setAttribute('aria-expanded',String(open));
  }
  build(){
    const h=this.h.bind(this),el=this.el;
    el.map=h('div',{class:'mp-map'});el.credit=h('div',{class:'mp-credit'});
    el.undo=h('button',{type:'button',class:'adt-btn adt-btn--s adt-icon-btn mp-icon','aria-label':'되돌리기',title:'되돌리기 (Ctrl+Z)',
      onclick:()=>this.flow.undo()},iconNode(this.document,'undo',{size:16}));
    el.packageType=h('select',{class:'vs-input mp-select','aria-label':'작전 유형',onchange:()=>this.flow.setPackageType(el.packageType.value)});
    el.targetType=h('select',{class:'vs-input mp-select','aria-label':'적 종류',onchange:()=>{this.flow.targetType=Number(el.targetType.value);}});
    el.targetMission=h('select',{class:'vs-input mp-select','aria-label':'관련 임무',onchange:()=>{this.flow.targetMission=Number(el.targetMission.value);}});
    el.dem=h('input',{type:'checkbox',checked:true,'aria-label':'지형 고도 반영',onchange:()=>{this.flow.state.demEnabled=el.dem.checked;}});
    el.file=h('input',{type:'file',accept:'.json,application/json',multiple:true,hidden:true,onchange:()=>void this.openFiles(el.file.files)});
    const set=key=>event=>{this.flow.state[key]=Number(event.target.value)||0;};
    // Heights are set once per plan, so they sit behind one button instead of filling the bar.
    el.heights=h('div',{class:'mp-heights mp-panel',hidden:true,role:'group','aria-label':'고도 설정'},
      this.number('refAgl','기준점 높이 (지면 위)',1000,set('refAgl'),'m'),
      h('label',{class:'mp-field mp-check'},el.dem,h('span',{text:'지형 고도 반영'})),
      this.number('missionAlt','임무 고도',0,set('missionAlt'),'m'),
      h('label',{class:'mp-field'},h('span',{text:'비행 구역 고도'}),
        this.el.areaLower=h('input',{type:'number',class:'vs-input mp-number',min:0,max:50000,value:0,'aria-label':'비행 구역 고도 하한',onchange:set('areaLower')}),
        h('span',{text:'~'}),
        this.el.areaUpper=h('input',{type:'number',class:'vs-input mp-number',min:0,max:50000,value:5000,'aria-label':'비행 구역 고도 상한',onchange:set('areaUpper')}),
        h('span',{class:'mp-unit',text:'m'})));
    el.heightsButton=h('button',{type:'button',class:'adt-btn adt-btn--s','aria-expanded':'false',
      onclick:()=>this.toggleHeights()},'고도');
    el.toolbar=h('div',{class:'mp-toolbar mp-panel',role:'toolbar','aria-label':'임무 계획 도구'},
      el.undo,this.button('임무 추가',()=>this.flow.addMission()),this.button('적 배치',()=>this.flow.startTargets()),
      h('label',{class:'mp-field'},h('span',{text:'적 종류'}),el.targetType),
      h('label',{class:'mp-field'},h('span',{text:'관련 임무'}),el.targetMission),
      h('span',{class:'mp-gap'}),
      h('label',{class:'mp-field'},h('span',{text:'작전 유형'}),el.packageType),el.heightsButton);
    el.instruction=h('div',{class:'mp-instruction mp-panel',role:'status','aria-live':'polite'});
    el.cursor=h('div',{class:'mp-cursor mp-panel','aria-hidden':'true',hidden:true});
    el.widthTip=h('div',{class:'mp-width mp-panel',hidden:true});
    el.picker=h('div',{class:'mp-picker',hidden:true});
    el.mode=h('section',{class:'mp-card','aria-live':'polite'},h('div',{class:'mp-eyebrow',text:'지금 할 일'}),
      el.modeTitle=h('div',{class:'mp-mode-title'}),el.modeProgress=h('div',{class:'mp-mode-progress'}));
    const row=(name)=>{const status=h('strong',{class:'mp-flow-status'}),detail=h('div',{class:'mp-flow-detail'});
      return {node:h('div',{class:'mp-flow-row'},h('div',{class:'mp-flow-top'},h('span',{class:'mp-flow-name',text:name}),status),detail),status,detail};};
    el.flow0203=row('기준 정보');el.flow0201=row('임무 목록');
    el.choice=h('section',{class:'mp-card mp-choice',hidden:true});
    el.saveName=h('input',{type:'text',class:'vs-input',placeholder:'예: 표적공격_초안','aria-label':'저장 이름',
      onkeydown:event=>{if(event.key==='Enter')void this.save();if(event.key==='Escape')this.hidePanels();}});
    el.save=h('section',{class:'mp-card mp-save',hidden:true},h('div',{class:'mp-card-title',text:'임무 계획 저장'}),
      h('div',{class:'mp-card-detail',text:'비워 두면 날짜와 시각으로 이름을 붙입니다.'}),el.saveName,
      h('div',{class:'mp-actions'},this.button('저장',()=>void this.save(),{primary:true}),this.button('취소',()=>this.hidePanels())));
    el.loadSelect=h('select',{class:'vs-input','aria-label':'불러올 임무 계획',onchange:()=>this.paintLoadMeta()});
    el.loadMeta=h('div',{class:'mp-card-detail'});
    el.load=h('section',{class:'mp-card mp-load',hidden:true},h('div',{class:'mp-card-title',text:'임무 계획 불러오기'}),el.loadSelect,el.loadMeta,
      h('div',{class:'mp-actions'},el.loadConfirm=this.button('불러오기',()=>void this.load(),{primary:true}),this.button('새로고침',()=>void this.refreshPlans()),
        this.button('취소',()=>this.hidePanels())));
    el.notes=h('ul',{class:'mp-notes',hidden:true});
    el.missionList=h('div',{class:'mp-list'});
    el.statusLine=h('div',{class:'mp-status',role:'status',hidden:true});
    el.side=h('aside',{class:'mp-side','aria-label':'임무 계획 현황'},
      h('div',{class:'mp-side-head'},h('div',{class:'mp-side-title',text:'임무 계획'}),el.statusLine,
        h('div',{class:'mp-actions'},this.button('저장',()=>this.showSave(),{primary:true}),this.button('불러오기',()=>this.showLoad()),
          this.button('파일 열기',()=>el.file.click(),{title:'DSS_KU에서 만든 임무 파일(JSON)을 엽니다'}),
          this.button('초기화',()=>this.flow.reset(),{warn:true}))),
      el.mode,h('section',{class:'mp-workflow'},el.flow0203.node,el.flow0201.node),el.choice,el.save,el.load,el.notes,el.missionList,el.file);
    this.root=h('div',{class:'mp-root',role:'region','aria-label':'MUMT 임무 계획'},
      el.main=h('main',{class:'mp-main'},el.map,el.toolbar,el.heights,el.instruction,el.picker,el.widthTip,el.cursor,el.credit),el.side);
    // Over the map while it has nothing worth showing yet (opening, a mission plan read in).
    this.cover=new MapCover({document:this.document,host:el.main,reduced:()=>this.reducedMotion()});
    this.keydown=event=>this.key(event);
    this.host.append(this.root);
  }
  fillSelects(){
    const c=this.catalog??{},el=this.el,option=(value,text)=>this.h('option',{value,text});
    el.packageType.replaceChildren(...Object.entries(c.packageTypes??{1:'1'}).map(([code,label])=>option(code,`${code} · ${label}`)));
    el.packageType.value=String(this.flow.state.packageType);
    el.targetType.replaceChildren(...Object.entries(c.targetTypes??{1:'1'}).map(([code,label])=>option(code,label)));
  }
  activate(){
    if(this.active||!this.root)return;
    this.active=true;
    this.document.addEventListener('keydown',this.keydown,true);
    void this.openScene();
    this.paint();
  }
  deactivate(){
    if(!this.active)return;
    this.active=false;
    this.document.removeEventListener('keydown',this.keydown,true);
    clearTimeout(this.elevationTimer);
    this.scene?.close();this.scene=null;
  }
  destroy(){this.deactivate();this.root?.remove();this.root=null;}
  reducedMotion(){try{return Boolean(this.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);}catch{return false;}}
  async openScene(){
    const C=this.Cesium();
    if(!C||this.scene){if(!C)this.say('지도 엔진이 준비되지 않았습니다');return;}
    this.cover.show(COVER_WORDS.map);
    const {MumtScene}=await this.loadScene();
    if(!this.active||this.scene)return;
    const scene=this.scene=new MumtScene(C,this.el.map,{creditContainer:this.el.credit,onStatus:status=>{if(status==='error')this.say('지도 표시 실패');}});
    await scene.open(this.catalog?.defaultView??{latitude:38.057393,longitude:127.41063});
    if(this.scene!==scene)return;
    scene.on('click',point=>{if(point)this.flow.click(point);})
      .on('rightclick',()=>this.flow.finish())
      .on('down',point=>{if(point&&this.flow.widthDown(point))this.paintOverlay();})
      .on('up',point=>{if(point&&this.flow.stage==='width')this.flow.widthUp(point);})
      .on('move',(point,screen)=>this.pointer(point,screen))
      .on('leave',()=>{this.cursor=null;this.el.cursor.hidden=true;});
    this.drawn=null;
    if(!this.flow.referenceStarted()&&!this.flow.state.missions.length&&this.flow.stage==='idle')this.flow.begin0203();
    else this.paint();
    if(this.flow.points().length)scene.fit(this.flow.points(),{duration:0});
    await this.cover.lift(scene.whenDrawn());
  }
  pointer(point,screen){
    if(!point){this.el.cursor.hidden=true;return;}
    if(this.flow.stage==='width'){this.flow.widthAt(point);}
    this.cursor={point,screen,ground:this.cursor?.ground??null};
    clearTimeout(this.elevationTimer);
    const request=++this.elevationRequest;
    this.elevationTimer=setTimeout(async()=>{
      try{
        const answer=await this.request(`/api/mumt/elevation?lat=${point.latitude.toFixed(8)}&lon=${point.longitude.toFixed(8)}`);
        if(request===this.elevationRequest&&this.cursor){this.cursor.ground=answer.ground;this.paintCursor();}
      }catch{if(request===this.elevationRequest&&this.cursor){this.cursor.ground=null;this.paintCursor();}}
    },120);
    this.paintCursor();
  }
  paintCursor(){
    const c=this.cursor,box=this.el.cursor;
    if(!c){box.hidden=true;return;}
    box.hidden=false;
    box.replaceChildren(this.h('div',{text:`${c.point.latitude.toFixed(5)}, ${c.point.longitude.toFixed(5)}`}),
      this.h('div',{class:'mp-cursor-ground',text:Number.isFinite(c.ground)?`지면 ${Math.round(c.ground).toLocaleString('ko-KR')} m`:'지면 —'}));
    const width=this.el.map.clientWidth||0,height=this.el.map.clientHeight||0;
    box.style.left=`${Math.max(8,Math.min(c.screen.x+14,width-170))}px`;box.style.top=`${Math.max(8,Math.min(c.screen.y+16,height-60))}px`;
  }
  key(event){
    if(!this.active)return;
    const tag=(this.document.activeElement?.tagName||'').toUpperCase(),typing=['INPUT','TEXTAREA','SELECT'].includes(tag);
    if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&String(event.key).toLowerCase()==='z'&&!typing){event.preventDefault();this.flow.undo();return;}
    if(event.key==='Escape'&&!typing){
      if(!this.el.heights.hidden){event.preventDefault();event.stopPropagation();this.toggleHeights(false);return;}
      if(!this.el.save.hidden||!this.el.load.hidden){event.preventDefault();event.stopPropagation();this.hidePanels();return;}
      if(this.flow.picker){event.preventDefault();event.stopPropagation();this.flow.cancel();}
    }
  }
  say(text){this.flow.instruction=text;this.paint();}
  // ---- painting
  paint(){
    if(!this.root)return;
    const flow=this.flow,el=this.el,workflow=flow.workflow(),c=this.catalog??{};
    el.instruction.textContent=flow.instruction||'지도를 여는 중';
    el.modeTitle.textContent=STAGE_LABELS[flow.stage]??flow.stage;el.modeProgress.textContent=flow.progress();
    for(const [row,data] of [[el.flow0203,workflow.reference],[el.flow0201,workflow.missions]]){
      row.node.dataset.state=data.state;row.status.textContent=data.status;row.detail.textContent=data.detail;
    }
    el.undo.disabled=!flow.undoStack.length;el.undo.title=flow.undoLabel?`되돌리기: ${flow.undoLabel} (Ctrl+Z)`:'되돌릴 입력이 없습니다';
    if(el.packageType.value!==String(flow.state.packageType))el.packageType.value=String(flow.state.packageType);
    for(const [key,id] of [['refAgl','refAgl'],['missionAlt','missionAlt'],['areaLower','areaLower'],['areaUpper','areaUpper']])
      if(this.document.activeElement!==el[id]&&Number(el[id].value)!==Number(flow.state[key]))el[id].value=String(flow.state[key]);
    el.dem.checked=flow.state.demEnabled!==false;
    const missions=flow.state.missions,previous=el.targetMission.value||'0';
    el.targetMission.replaceChildren(this.h('option',{value:'0',text:'자동'}),...missions.map((m,i)=>this.h('option',{value:String(i+1),
      text:`M${i+1} ${c.missionTypes?.[m.inputMissionType]??''}`.trim()})));
    el.targetMission.value=[...el.targetMission.options].some(o=>o.value===previous)?previous:'0';
    el.statusLine.textContent=this.status;el.statusLine.hidden=!this.status;
    el.notes.hidden=!this.notes.length;el.notes.replaceChildren(...this.notes.map(note=>this.h('li',{text:note})));
    this.paintList();
    this.paintChoice();this.paintPicker();this.paintOverlay();this.paintPlan();
  }
  paintPlan(){
    if(!this.scene?.viewer)return;
    const key=`${this.flow.revision??0}`;
    if(key===this.drawn)return;
    this.drawn=key;
    this.scene.draw([...regionFeatures(this.catalog?.missionRegions),...planFeatures(this.flow,this.catalog?.missionTypes,this.catalog?.targetTypes)],'plan');
  }
  // The missions and the enemy entered so far: a short list, only once there is something in it.
  paintList(){
    const {missions,targets}=missionRows(this.flow,this.catalog?.missionTypes,this.catalog?.targetTypes),h=this.h.bind(this);
    const key=JSON.stringify([missions,targets]);
    if(key===this.listed)return;
    this.listed=key;
    const group=(title,rows)=>rows.length?h('section',{class:'mp-list-group'},h('div',{class:'mp-eyebrow',text:title}),
      ...rows.map(row=>h('div',{class:'mp-list-row'},h('span',{class:'mp-list-no',text:row.no}),h('span',{class:'mp-list-name',text:row.name}),
        h('span',{class:'mp-list-meta',text:row.meta}))))
      :null;
    this.el.missionList.replaceChildren(...[
      group('임무',missions.map(m=>({no:`M${m.no}`,name:m.name,meta:m.shape}))),
      group('적',targets.map(t=>({no:`T${t.no}`,name:t.name,meta:`M${t.mission}`})))].filter(Boolean));
    this.el.missionList.hidden=!missions.length&&!targets.length;
  }
  paintOverlay(){
    const flow=this.flow,width=flow.stage==='width';
    this.scene?.setNavigation(!width);
    this.el.widthTip.hidden=!width;
    if(width){
      this.el.widthTip.textContent=`폭 ${flow.widthValue} m · 좌우 ${Math.round(flow.widthValue/2)} m`;
      this.el.modeProgress.textContent=flow.progress();
    }
    if(this.scene?.viewer){const {ring,line}=widthPreview(flow);this.scene.setPreview(ring,line);}
  }
  paintChoice(){
    const choice=this.flow.choice,box=this.el.choice;
    box.hidden=!choice;
    if(!choice)return;
    box.replaceChildren(this.h('div',{class:'mp-card-title',text:choice.title}),this.h('div',{class:'mp-card-detail',text:choice.detail}),
      this.h('div',{class:'mp-choice-grid'},...choice.choices.map((item,index)=>this.h('button',{type:'button',
        class:`adt-btn adt-btn--s${item.secondary?'':' adt-btn--primary'}`,text:item.label,onclick:()=>this.flow.choose(index)}))));
  }
  paintPicker(){
    const picker=this.flow.picker,box=this.el.picker;
    if(!picker||!this.scene){box.hidden=true;box.replaceChildren();return;}
    const at=picker.at?this.scene.toScreen(picker.at):null,size=picker.kind==='region'?384:picker.kind==='type'?296:184;
    const width=this.el.map.clientWidth||size,height=this.el.map.clientHeight||size;
    const x=at?.x??width/2,y=at?.y??height/2;
    box.hidden=false;box.dataset.kind=picker.kind;
    box.style.left=`${x}px`;box.style.top=`${y}px`;
    const radial=(items,radius,half,make)=>items.map((item,index)=>{
      const angle=(-90+index*(360/items.length))*Math.PI/180,button=make(item);
      button.style.left=`${size/2+Math.cos(angle)*radius-half}px`;button.style.top=`${size/2+Math.sin(angle)*radius-half}px`;
      return button;
    });
    const labelled=(no,lines,title,onclick)=>{
      const button=this.h('button',{type:'button',class:'mp-picker-button',title,onclick});
      button.append(this.h('span',{class:'mp-picker-no',text:no}),this.h('span',{class:'mp-picker-name'},...lines.flatMap((line,i)=>i?[this.h('br'),line]:[line])));
      return button;
    };
    const center=text=>this.h('div',{class:'mp-picker-center',text});
    const c=this.catalog??{};
    if(picker.kind==='type')box.replaceChildren(center(''),...radial(TYPE_ORDER,108,34,type=>
      labelled(String(type),TYPE_SHORT[type],c.missionTypes?.[type]??String(type),()=>this.flow.pickType(type))));
    else if(picker.kind==='region')box.replaceChildren(center('지역'),...radial(Object.keys(c.regionTypes??REGION_SHORT).map(Number),150,36,region=>
      labelled(String(region),REGION_SHORT[region]??[String(region)],`${region}: ${c.regionTypes?.[region]??''}`,()=>this.flow.pickRegion(region))));
    else box.replaceChildren(
      Object.assign(labelled('',['일반','구역'],'일반 구역',()=>this.flow.pickHole(false)),{style:'left:0;top:7px'}),
      Object.assign(labelled('',['제외','구역'],'제외 구역 (안쪽을 비움)',()=>this.flow.pickHole(true)),{style:'right:0;top:7px'}));
  }
  // ---- saving and opening
  hidePanels(){this.el.save.hidden=true;this.el.load.hidden=true;}
  showSave(){this.hidePanels();this.el.save.hidden=false;this.el.saveName.value='';this.status='';this.paint();setTimeout(()=>this.el.saveName.focus?.(),0);}
  async save(){
    if(this.saving)return;
    this.saving=true;this.hidePanels();this.status='저장 중';this.paint();
    try{
      const answer=await this.request('/api/mumt/plans',{method:'POST',body:JSON.stringify({name:this.el.saveName.value.trim(),state:this.flow.state})});
      this.flow.state.packageID=answer.state?.packageID??answer.row?.packageID??this.flow.state.packageID;
      this.notes=answer.notes??[];this.status=`저장했습니다: ${answer.row?.name??''}`;
      this.flow.say(`저장했습니다 · 임무 ${this.flow.state.missions.length}개 · 적 ${answer.row?.targetCount??0}개`);
    }catch(error){this.status='저장하지 못했습니다';this.flow.notify(error.message);}
    finally{this.saving=false;this.paint();}
  }
  async showLoad(){this.hidePanels();this.el.load.hidden=false;this.status='';this.paint();await this.refreshPlans();}
  async refreshPlans(){
    const el=this.el;
    el.loadMeta.textContent='목록을 불러오는 중';el.loadConfirm.disabled=true;
    try{
      const {plans=[]}=await this.request('/api/mumt/plans');
      this.plans=plans;
      el.loadSelect.replaceChildren(...(plans.length?plans.map(row=>this.h('option',{value:row.key,text:`${row.name} (${row.storeLabel})`}))
        :[this.h('option',{value:'',text:'저장된 임무 계획 없음'})]));
      this.paintLoadMeta();
    }catch(error){el.loadMeta.textContent=error.message||'목록을 불러오지 못했습니다';}
  }
  paintLoadMeta(){
    const row=(this.plans??[]).find(item=>item.key===this.el.loadSelect.value);
    this.el.loadConfirm.disabled=!row;
    this.el.loadMeta.textContent=row?[this.catalog?.packageTypes?.[row.packageType],`임무 ${row.missionCount}개`,`적 ${row.targetCount}개`,row.modified]
      .filter(Boolean).join(' · '):'불러올 계획이 없습니다.';
  }
  async load(){
    const key=this.el.loadSelect.value;
    if(!key)return;
    this.el.loadMeta.textContent='불러오는 중';
    this.cover.show(COVER_WORDS.mission);
    try{
      const answer=await this.request(`/api/mumt/plans/${encodeURIComponent(key)}`);
      this.opened(answer,`불러왔습니다: ${answer.name}`);
    }catch(error){this.el.loadMeta.textContent=error.message;this.status='불러오지 못했습니다';this.paint();}
    finally{void this.cover.lift(this.scene?.whenDrawn()??true);}
  }
  async openFiles(files){
    const documents={};
    for(const file of [...files??[]]){
      try{const value=JSON.parse(await file.text()),kind=documentKind(value);if(kind)documents[kind]=value;}catch{}
    }
    this.el.file.value='';
    if(!documents['0201']||!documents['0203'])return this.flow.notify('임무(0201)와 기준 정보(0203) 파일을 함께 고르세요. 적 배치 파일은 있으면 같이 고릅니다.');
    this.cover.show(COVER_WORDS.mission);
    try{
      const answer=await this.request('/api/mumt/plans/documents',{method:'POST',body:JSON.stringify({documents})});
      this.opened(answer,'파일을 열었습니다. 저장하면 목록에 남습니다');
    }catch(error){this.flow.notify(error.message);}
    finally{void this.cover.lift(this.scene?.whenDrawn()??true);}
  }
  // A plan read in is set in view at once, under the cover, which fades once its ground is drawn.
  opened(answer,text){
    this.hidePanels();this.notes=answer.notes??[];this.status=text;
    this.flow.load(answer.state,`${text} · 임무 ${answer.state?.missions?.length??0}개 · 적 ${answer.state?.targets?.length??0}개`);
    this.scene?.fit(this.flow.points(),{duration:0});
  }
}
