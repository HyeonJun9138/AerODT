// The bar over the test section: which body stands in the tunnel, the three kinds of test, the viewpoint, what is drawn
// and the page's one panel. Every press goes through the page's own act(), so a test changes in one place.
import {openMenu,closeMenu} from '../../../../platform/web/design_system/parts.js';
import {stageTools,moreRows} from '../../../../platform/web/shell/stage_tools.js';
import {endpoint,escapeText as esc,choices,icon,btn,layoutNames} from './instruments.js';
import {articleName,specimenKinds} from './test_article.js';
import {pressureKinds,flowRegions} from './pressure_display.js';

export const viewNames=t=>({orbit:t('전체 보기','Show all'),section:t('단면','Slice'),top:t('위','Top'),
  front:t('정면','Front'),side:t('측면','Side'),inlet:t('송풍구','Inlet'),walk:t('실내 이동','Walk around'),free:t('자유 시점','Free view')});
const viewIcons={orbit:'focus',section:'layers',top:'top_view',front:'plane',side:'eye',inlet:'forecast',walk:'people'};

function viewRows(v){
  const {t}=v,names=viewNames(t),now=v.stage?.navigation.view;
  return ['orbit','top','front','side','inlet',...(v.wakeEnabled?['section']:[]),'walk'].map(id=>({
    icon:viewIcons[id],label:names[id],checked:id===now,press:()=>v.act('view:'+id)}));
}

function displayRows(v){
  const {t,document}=v,thrust=v.tab==='thrust',flight=v.tab==='flight';
  const row=(label,checked,action)=>({label,checked,keep:true,press:()=>v.act(action)});
  const rows=[{title:t('흐름','Airflow')},
    ...[['line',t('유선','Lines')],['smoke',t('연무','Smoke')],['off',t('없음','None')]].map(([id,label])=>
      row(label,(v.flow?v.flowStyle:'off')===id,'tracer:'+id))];
  if(thrust)rows.push('rule',row(t('추력 벡터','Thrust vectors'),v.stand.arrows,'load:arrows'),
    row(t('회전면 압력차','Disk pressure jump'),v.stand.diskPressure,'load:diskPressure'));
  else{
    const {list,value}=pressureKinds(v);
    rows.push({title:t('표면 압력','Surface pressure')},...list.map(([id,label])=>row(label,id===value,'colour:'+id)));
    if(flight||v.spin)rows.push('rule',row(t('추력 벡터','Thrust vectors'),flight?v.flightArrows:v.drive.arrows,flight?'flight:arrows':'wake:arrows'));
  }
  if(!v.piece)rows.push(...(thrust||!flight&&!v.spin?['rule']:[]),row(t('무게중심과 회전면','CG and rotor disks'),v.marks,'marks'));
  const regions=flowRegions(v);
  if(regions.length>1){
    const line=document.createElement('label');line.className='adt-line fl-menu-line';
    line.innerHTML=`<span>${t('흐름 영역','Flow region')}</span><select class="adt-select adt-select--s">${regions.map(([id,label])=>
      `<option value="${id}" ${id===v.rake?'selected':''}>${label}</option>`).join('')}</select>`;
    line.querySelector('select').onchange=e=>v.act('rake:'+e.target.value);
    rows.push('rule',{node:line});
  }
  return rows;
}

// What can stand in the tunnel, by picture: the own designs, the ready aircraft, and the bare bodies.
export function openPicker(v,anchor){
  const {t,document}=v,box=document.createElement('div');box.className='fl-pick';
  const names=layoutNames(t);
  const paint=()=>{
    const {book,d,saved,preset,piece,scope}=v;
    const card=(key,item,picture,name,on)=>`<button type="button" class="fl-pick__card" data-pick="${key}:${item}" aria-pressed="${on}" title="${esc(name)}">
      <img src="${picture}" alt="" decoding="async" loading="lazy"><span>${esc(name)}</span></button>`;
    const stock=book.presets.filter(p=>scope==='all'||(scope==='people')===!!p.design.seats)
      .sort((a,b)=>Number(!!b.design.shell)-Number(!!a.design.shell)||Number(b.id.startsWith('kp2'))-Number(a.id.startsWith('kp2')));
    const own=book.designs;
    box.innerHTML=`<header><b>${t('시험 대상','Test object')}</b>${choices('scope',[['all',t('전체','All')],['people',t('유인기','Passenger')],['uncrewed',t('무인기','Drone')]],scope)}</header>`+
      (own.length?`<h3>${t('내 설계','My designs')}</h3><div class="fl-pick__grid">${own.map(m=>card('load',m.id,m.preview_url,m.design.name,!piece&&m.id===saved?.id)).join('')}</div>`:'')+
      `<h3>${t('기체','Aircraft')}</h3><div class="fl-pick__grid">${stock.map(p=>card('preset',p.id,endpoint+'presets/'+p.id+'.png',p.design.name,!piece&&p.id===preset)).join('')}</div>`+
      (v.stage?`<h3>${t('기본 도형','Plain shapes')}</h3><div class="fl-pick__shapes">${specimenKinds(t).map(([id,label])=>
        btn('article:'+id,label,'','adt-btn adt-btn--s',`aria-pressed="${piece?.kind===id}"`)).join('')}</div>`:'')+
      `<footer>${btn('designer',`${esc(d.name)} ${t('형상 설계','shape design')}`,'external','adt-btn adt-btn--s adt-btn--quiet',`title="${names[d.airframe]}"`)}</footer>`;
  };
  paint();
  box.onclick=event=>{
    const node=event.target.closest('button');if(!node)return;
    const action=node.dataset.pick??node.dataset.do;
    if(action.startsWith('scope:')){v.scope=action.slice(6);paint();return;}
    closeMenu();void v.act(action,anchor);
  };
  openMenu(anchor,[{node:box}],{label:t('시험 대상','Test object'),className:'fl-pick-menu'});
}

export function paintBar(v){
  const {bar,t,d}=v;
  if(!bar||!d||!v.stats)return;
  const names=viewNames(t),view=v.stage?.navigation.view??'orbit';
  const kinds=[{id:'tunnel',label:t('공력','Aerodynamics')},{id:'thrust',label:t('추력','Thrust')}];
  if(v.book.directional_wind)kinds.push({id:'airborne',label:t('비행','Flight')});
  bar.set({
    doc:v.docShown===docName(v)?bar.parts.doc:{label:docName(v),title:t('시험 대상','Test object'),open:node=>openPicker(v,node)},
    views:{kind:'tabs',label:t('시험 종류','Kind of test'),items:kinds,value:v.tab==='flight'?'airborne':v.tab,
      onChange:id=>{if(v.busy)return false;void v.act('tab:'+(id==='tunnel'&&v.motorsOn?'powered':id));}},
    tools:v.stage?stageTools({say:t,view:{value:names[view],menu:()=>viewRows(v)},display:{menu:()=>displayRows(v)},
      panel:{label:({tunnel:t('공력 시험','Aerodynamic test'),thrust:t('추력 시험','Thrust test'),flight:t('비행 시험','Flight test')})[v.tab]??t('조건','Settings'),pressed:v.sheet.isOpen,press:()=>v.sheet.toggle()}}):
      stageTools({say:t,panel:{label:({tunnel:t('공력 시험','Aerodynamic test'),thrust:t('추력 시험','Thrust test'),flight:t('비행 시험','Flight test')})[v.tab]??t('조건','Settings'),pressed:v.sheet.isOpen,press:()=>v.sheet.toggle()}}),
    menu:()=>moreRows({say:t,document:v.document}),
  });
  v.docShown=docName(v);
}
const docName=v=>v.piece?articleName(v):v.d.name;
