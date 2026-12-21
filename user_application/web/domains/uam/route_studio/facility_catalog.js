import {AIR_TAXI_PLAN,PLAN_FRAME} from '../vertiport_studio/airtaxi_plan.js';
import {failure} from '../studio_kit.js';
import {regionOf} from './region.js';
export {regionOf};
const NS='http://www.w3.org/2000/svg';
const deckNames={saved:'보존 도면',generated:'시설 정의로 생성'};
const NS_SVG='http://www.w3.org/2000/svg';

// An area's vertiports as dots in their places, north up: enough to tell 서울권 from 울산권 at a glance.
function regionSketch(doc,ports,label){
  const el=(tag,attrs)=>{const node=doc.createElementNS(NS_SVG,tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));return node;};
  const lat=ports.map(p=>p.latitude),lon=ports.map(p=>p.longitude),mid=(Math.min(...lat)+Math.max(...lat))/2;
  const k=Math.cos(mid*Math.PI/180),xs=lon.map(v=>v*k),ys=lat.map(v=>-v);
  const x0=Math.min(...xs),y0=Math.min(...ys),w=Math.max(Math.max(...xs)-x0,.01),h=Math.max(Math.max(...ys)-y0,.01),pad=Math.max(w,h)*.12;
  const svg=el('svg',{class:'rs-region__map',viewBox:[x0-pad,y0-pad,w+2*pad,h+2*pad].join(' '),role:'img','aria-label':label,preserveAspectRatio:'xMidYMid meet'});
  const r=Math.max(w,h)*.035;
  for(let i=0;i<ports.length;i++)svg.append(el('circle',{cx:xs[i],cy:ys[i],r,class:'rs-region__port'}));
  return svg;
}

// All points are in the facility's east/north frame, with its heading already applied.
export function deckDrawing(doc,deck,name){
  const el=(tag,attrs,text)=>{
    const node=doc.createElementNS(NS,tag);
    for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));
    if(text!==undefined)node.textContent=text;
    return node;
  };
  const path=points=>points.map(([x,y],i)=>(i?'L':'M')+x+' '+(-y)).join(' ');
  const outline=deck.platform.corners_m,xs=outline.map(p=>p[0]),ys=outline.map(p=>-p[1]);
  const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y,m=Math.max(w,h)*.05;
  const svg=el('svg',{class:'rs-deck-drawing',viewBox:[x-m,y-m,w+2*m,h+2*m].join(' '),role:'img','aria-label':name+' 시설 평면도'});
  svg.append(el('path',{d:path(outline)+' Z',class:'rs-deck-apron'}));
  for(const edge of deck.edges)svg.append(el('path',{d:path(edge.points_m),class:'rs-deck-taxi','stroke-width':edge.width_m}),
    el('path',{d:path(edge.points_m),class:'rs-deck-taxi-axis'}));
  for(const [pads,kind] of [[deck.fatos,'fato'],[deck.gates,'gate']])for(const pad of pads){
    const [cx,cy]=pad.center_m;
    svg.append(el('circle',{cx,cy:-cy,r:pad.radius_m,class:'rs-deck-'+kind}),
      el('text',{x:cx,y:-cy,'font-size':pad.radius_m*.72},pad.id));
  }
  return svg;
}

// Replay events for a single deck. A departure frees its stand at pushback,
// and an arrival occupies the next stand when its inbound taxi finishes.
export function surfaceHistory(result,port){
  const stands=new Map(),add=(id,time,aircraft)=>{
    if(!id)return;
    if(!stands.has(id))stands.set(id,[]);
    stands.get(id).push({time,aircraft});
  };
  if(!result.replay.truncated){
    for(const tail of result.fleet??[])if(tail.initial_vertiport===port)add(tail.initial_stand,-Infinity,tail.id);
    for(const f of result.replay.flights){
      if(f.origin===port)add(f.origin_stand,f.taxi_out_s??f.lift_off_s,null);
      if(f.destination===port)add(f.destination_stand,f.at_stand_s??f.touchdown_s,f.aircraft_id);
    }
    for(const events of stands.values())events.sort((a,b)=>a.time-b.time);
  }
  return (stand,time)=>{
    const events=stands.get(port+':'+stand)??[];
    let low=0,high=events.length;
    while(low<high){const mid=(low+high)>>>1;if(events[mid].time<=time)low=mid+1;else high=mid;}
    return low?events[low-1].aircraft:null;
  };
}

// Update only the aircraft layer when the shared replay clock moves. The
// overview and the enlarged drawing use the same poses and stand history.
function deckTraffic(studio, deck, port, result, summary){
  const layers=new Map(),occupant=surfaceHistory(result,port.id);
  function attach(svg){
    const overlay=studio.document.createElementNS(NS,'g');
    svg.append(overlay);layers.set(svg,{overlay,marks:new Map()});
  }
  function update(time,poses){
    const marks=[];
    for(const gate of deck.gates){
      const id=occupant(gate.id,time);
      if(id)marks.push({id,x:gate.center_m[0],y:gate.center_m[1],heading:0,state:'parked',label:gate.id+' '+id+' 주기'});
    }
    const parked=marks.length,ground=poses.filter(a=>a.surface_port===port.id);
    for(const a of ground)if(Number.isFinite(a.local_x_m)&&Number.isFinite(a.local_y_m)){
      const phase=a.state==='taxi_in'?'도착 지상 이동':a.state==='taxi_out'?'출발 지상 이동':'FATO 점유';
      marks.push({id:a.aircraft_id,x:a.local_x_m,y:a.local_y_m,heading:a.heading,state:a.state,label:a.aircraft_id+', '+phase});
    }
    for(const layer of layers.values())paintDeckAircraft(studio.document,layer,marks);
    const taxis=ground.filter(a=>a.state==='taxi_in'||a.state==='taxi_out').length;
    const status=(result.replay.truncated?'':`주기 ${parked}대, `)+`지상 이동 ${taxis}대`;
    if(status!==summary.textContent)summary.textContent=status;
  }
  return {attach,detach:svg=>layers.delete(svg),update};
}

function paintDeckAircraft(doc,layer,marks){
  const ids=new Set(marks.map(mark=>mark.id));
  for(const [id,node] of layer.marks)if(!ids.has(id)){node.remove();layer.marks.delete(id);}
  for(const mark of marks){
    let group=layer.marks.get(mark.id);
    if(!group){
      group=doc.createElementNS(NS,'g');
      const title=doc.createElementNS(NS,'title'),picture=doc.createElementNS(NS,'image');
      const frame={href:AIR_TAXI_PLAN,x:PLAN_FRAME.left,y:PLAN_FRAME.top,width:PLAN_FRAME.width,height:PLAN_FRAME.height};
      for(const [key,value] of Object.entries(frame))picture.setAttribute(key,value);
      group.append(title,picture);layer.overlay.append(group);layer.marks.set(mark.id,group);
    }
    const pose=`translate(${mark.x} ${-mark.y}) rotate(${mark.heading??0})`;
    if(group.getAttribute('transform')!==pose)group.setAttribute('transform',pose);
    if(group.getAttribute('data-surface-state')!==mark.state)group.setAttribute('data-surface-state',mark.state);
    if(group.firstElementChild.textContent!==mark.label)group.firstElementChild.textContent=mark.label;
  }
}

export function footprint(studio,port,source,liveResult){
  const h=studio.h.bind(studio),box=h('figure',{class:'rs-deck-preview'});
  let traffic,time=studio.play?.t??0,poses=studio.map?.overlay?.aircraft??[];
  if(liveResult)box.updateSurface=(at,moving)=>{time=at;poses=moving;traffic?.update(time,poses);};
  const show=({deck,kind})=>{
    const caption=`${port.name}, ${deckNames[kind]??deckNames.generated}, 북쪽 ↑`;
    const overview=deckDrawing(studio.document,deck,port.name),summary=h('span',{class:'rs-deck-status'});
    if(liveResult){traffic=deckTraffic(studio,deck,port,liveResult,summary);traffic.attach(overview);}
    const enlarge=studio.button('도면 확대',{quiet:true,onclick:()=>{
      const dialog=h('dialog',{class:'rs-deck-dialog','aria-label':port.name+' 시설 평면도'});
      const close=studio.button('',{icon:'close',quiet:true,title:'닫기',onclick:()=>dialog.close()});
      const enlarged=deckDrawing(studio.document,deck,port.name);traffic?.attach(enlarged);traffic?.update(time,poses);
      dialog.append(h('div',{class:'rs-catalog-head'},h('strong',{text:caption}),close),enlarged);
      dialog.onclose=()=>{traffic?.detach(enlarged);dialog.remove();};studio.root.append(dialog);dialog.showModal();
    }});
    box.replaceChildren(overview,h('figcaption',{},h('span',{text:caption}),enlarge),...(liveResult?[summary]:[]));traffic?.update(time,poses);
  };
  if(port.deck)show({deck:port.deck,kind:port.deck_kind});
  else{
    box.append(h('figcaption',{text:'읽는 중'}));
    const request=source?{source,id:port.id}:{facility:port};
    const cache=studio.footprintCache??=new Map(),key=JSON.stringify(request);
    if(!cache.has(key)){
      if(cache.size>=60)cache.delete(cache.keys().next().value);
      cache.set(key,studio.api.footprint(request).catch(error=>{cache.delete(key);throw error;}));
    }
    cache.get(key).then(show).catch(error=>{const {text,detail}=failure('도면 읽기 실패',error);box.replaceChildren(h('figcaption',{text,title:detail||text}));});
  }
  return box;
}

export async function openCatalog(studio){
  const h=studio.h.bind(studio),box=studio.catalogPanel;
  if(!box.hidden){box.hidden=true;return;}
  const session=Symbol();box.catalogSession=session;
  if(studio.closeNew)studio.closeNew();else studio.newPanel.hidden=true;box.hidden=false;
  const close=()=>{box.hidden=true;studio.catalogButton.focus?.();};
  const dismiss=studio.button('',{icon:'close',quiet:true,title:'닫기',onclick:close});
  const sourcePicker=h('select',{class:'vs-select','aria-label':'시설 자료 출처'});
  const groups=h('select',{class:'vs-select','aria-label':'시설 그룹'});
  const search=h('input',{class:'vs-input',type:'search',placeholder:'이름 또는 ID 검색','aria-label':'시설 검색'});
  const rows=h('div',{class:'rs-catalog-rows'}),preview=h('div',{class:'rs-catalog-preview'}),status=h('span',{role:'status',class:'vs-note'});
  const chosen=new Set();let facilities=[],version=0,active=null,loading=false;
  const query=()=>facilities.filter(p=>(!groups.value||groups.value===p.group||groups.value==='region:'+regionOf(p.group))&&
    (p.name+' '+p.id).toLowerCase().includes(search.value.trim().toLowerCase()));
  function pick(port){
    active=port.id;preview.replaceChildren(footprint(studio,port,sourcePicker.value));
  }
  async function apply(replace){
    if(loading||!chosen.size)return;
    const current=studio.network,ids=[...chosen],source=sourcePicker.value;
    loading=true;lock(true);refresh();
    try{
      const drawn=await studio.api.importFacilities({source,ids,network:replace?null:current});
      if(studio.disposed||box.hidden||box.catalogSession!==session)return;
      if(studio.network!==current){status.textContent='설계 변경됨, 다시 가져오기';return;}
      const notice=`시설 ${ids.length}곳 반영`;let tip=notice;
      if(replace){
        if(studio.dirty)tip+=', 이전 초안은 새로 만들기에서 다시 열기';
        studio.keepCatalogDraft();studio.load(drawn.network,drawn.checks,{traffic:structuredClone(studio.options.traffic)});
        studio.dirty=true;studio.studySelect.value='';
      }else{
        studio.selected=null;studio.map.selected=null;studio.edit(()=>drawn.network);studio.map.fit();
      }
      close();studio.say(notice,'ok',tip);
    }catch(error){const {text,detail}=failure('가져오기 실패',error);status.textContent=text;status.title=detail||text;}
    finally{
      loading=false;lock(false);for(const input of rows.querySelectorAll('input'))input.disabled=false;
      add.disabled=replaceButton.disabled=chosen.size===0;
    }
  }
  const add=studio.button('설계에 추가',{onclick:()=>void apply(false)});
  const replaceButton=studio.button('선택으로 새 항로망',{onclick:()=>void apply(true)});
  function refresh(){
    const filtered=query();
    status.textContent=`${filtered.length}곳 표시, ${chosen.size}곳 선택`;status.title='';
    add.disabled=replaceButton.disabled=loading||!chosen.size;
    rows.replaceChildren(...filtered.map(port=>{
      const cb=h('input',{type:'checkbox','aria-label':port.name+' 선택',onchange:()=>{
        if(cb.checked)chosen.add(port.id);else chosen.delete(port.id);pick(port);refresh();
      }});cb.checked=chosen.has(port.id);cb.disabled=loading;
      return h('div',{class:'rs-catalog-row'},cb,h('button',{type:'button','aria-pressed':String(port.id===active),onclick:()=>{pick(port);refresh();}},
        h('strong',{text:port.name}),h('small',{text:`${port.id}, ${port.group}, FATO ${port.fatos}, 주기장 ${port.stands}`})));
    }));
    if(!filtered.length)rows.append(h('p',{class:'adt-empty',text:'맞는 시설 없음'}));
  }
  const selectAll=studio.button('목록 전체 선택',{onclick:()=>{for(const port of query())chosen.add(port.id);refresh();}});
  const clear=studio.button('선택 해제',{quiet:true,onclick:()=>{chosen.clear();refresh();}});
  function lock(busy){for(const input of [sourcePicker,groups,search,selectAll,clear])input.disabled=busy;}
  async function read(source){
    const sequence=++version;
    lock(true);
    chosen.clear();facilities=[];active=null;rows.replaceChildren();preview.replaceChildren();add.disabled=replaceButton.disabled=true;
    status.textContent='읽는 중';
    try{
      const data=await studio.api.catalog(source);if(sequence!==version||studio.disposed||box.hidden)return;
      sourcePicker.replaceChildren(...data.sources.map(s=>h('option',{value:s.id,text:s.name})));sourcePicker.value=data.source??source;
      facilities=data.facilities;
      if((data.source??source)==='active')paintAreas(facilities);
      const names=[...new Set(facilities.map(p=>p.group))].sort();
      const regions=[...new Set(names.map(regionOf).filter(Boolean))];
      groups.replaceChildren(h('option',{value:'',text:'모든 그룹'}),
        h('optgroup',{label:'지역 전체'},...regions.map(r=>h('option',{value:'region:'+r,text:r+' 전체'}))),
        h('optgroup',{label:'저장 그룹'},...names.map(g=>h('option',{value:g,text:g}))));
      groups.value='';search.value='';
      if(facilities.length)pick(facilities[0]);refresh();
    }catch(error){if(sequence===version){const {text,detail}=failure('읽기 실패',error);status.textContent=text;status.title=detail||text;}}
    finally{if(sequence===version)lock(false);}
  }
  sourcePicker.onchange=()=>void read(sourcePicker.value);
  groups.onchange=()=>{const ports=query();if(ports.length)pick(ports[0]);else preview.replaceChildren();refresh();};
  search.oninput=refresh;
  // The areas: one press starts a network of every vertiport of that area with its departure and arrival paths and the
  // routes between them, as stored on the map (the same copy 선택으로 새 항로망 makes, without picking them one by one).
  const areas=h('div',{class:'rs-regions'});
  async function startArea(area){
    if(loading)return;
    loading=true;lock(true);for(const card of areas.querySelectorAll('button'))card.disabled=true;status.textContent=`${area.name} 읽는 중`;
    try{
      const drawn=await studio.api.importFacilities({source:'active',ids:area.ids,network:null});
      if(studio.disposed||box.hidden||box.catalogSession!==session)return;
      const tip=`${area.name}: 버티포트 ${area.ids.length}곳, 입출항 경로와 항로 ${drawn.network.links.length}구간`+(studio.dirty?', 이전 초안은 새로 만들기에서 다시 열기':'');
      studio.keepCatalogDraft();
      studio.load({...drawn.network,name:`${area.name} 항로망`},drawn.checks,{traffic:structuredClone(studio.options.traffic),presetId:'area:'+area.name});
      studio.studySelect.value='';close();studio.say(`${area.name} 프리셋`,'ok',tip);
    }catch(error){const {text,detail}=failure('가져오기 실패',error);status.textContent=text;status.title=detail||text;}
    finally{loading=false;lock(false);for(const card of areas.querySelectorAll('button'))card.disabled=false;}
  }
  function paintAreas(list){
    const byRegion=new Map();
    for(const port of list){const region=regionOf(port.group);if(!region)continue;if(!byRegion.has(region))byRegion.set(region,[]);byRegion.get(region).push(port);}
    const cards=[];
    const card=(name,ports,note)=>h('button',{type:'button',class:'rs-region',dataset:{area:name},title:`${name} 항로망으로 시작`,onclick:()=>void startArea({name,ids:ports.map(p=>p.id)})},
      regionSketch(studio.document,ports,name+' 버티포트 위치'),h('strong',{text:name}),h('small',{text:`버티포트 ${ports.length}곳`+(note?`, ${note}`:'')}));
    for(const [region,ports] of byRegion){
      const named=[...new Set(ports.map(p=>p.group))];
      cards.push(card(region,ports,named.length>1?named.join(', '):''));
      // An area made of several groups (울산 and 울산 실증) also offers each group on its own.
      if(named.length>1)for(const group of named)cards.push(card(group,ports.filter(p=>p.group===group)));
    }
    if(byRegion.size>1)cards.push(card('전체',list.filter(p=>regionOf(p.group))));
    areas.replaceChildren(...cards);
    areasPart.hidden=!cards.length;
  }
  const areasPart=h('section',{class:'rs-catalog-part'},h('h3',{class:'adt-section-title',text:'권역'}),areas);
  box.replaceChildren(h('div',{class:'rs-catalog-head'},h('strong',{text:'프리셋'}),dismiss),areasPart,
    h('h3',{class:'adt-section-title rs-catalog-subtitle',text:'시설 선택'}),
    h('div',{class:'rs-catalog-filters'},sourcePicker,groups,search),
    h('div',{class:'rs-catalog-actions'},selectAll,clear,status),
    h('div',{class:'rs-catalog-content'},rows,preview),h('div',{class:'rs-catalog-actions'},add,replaceButton));
  dismiss.focus?.({preventScroll:true});await read('active');
}
