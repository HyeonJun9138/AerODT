import {AIR_TAXI_PLAN,PLAN_FRAME} from '../vertiport_studio/airtaxi_plan.js';
import {failure} from '../studio_kit.js';
import {regionOf} from './region.js';
import {placesSketch} from './route_pictures.js';
import {button,dialogWindow,searchField} from '../../../../../platform/web/design_system/parts.js';
export {regionOf};
const NS='http://www.w3.org/2000/svg';

// All points are in the facility's east/north frame, with its heading already applied.
function deckDrawing(doc,deck,name){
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
  const show=({deck})=>{
    const overview=deckDrawing(studio.document,deck,port.name),summary=h('span',{class:'rs-deck-status'});
    if(liveResult){traffic=deckTraffic(studio,deck,port,liveResult,summary);traffic.attach(overview);}
    const enlarge=button(studio.document,{label:'도면 확대',icon:'expand',size:'s',kind:'bare',iconOnly:true,press:()=>{
      const enlarged=deckDrawing(studio.document,deck,port.name);traffic?.attach(enlarged);traffic?.update(time,poses);
      const win=dialogWindow(studio.document,{title:port.name,width:'760px',className:'rs-deck-dialog',onClose:()=>{traffic?.detach(enlarged);win.root.remove();}});
      win.body.append(enlarged);win.open();
    }});
    box.replaceChildren(overview,enlarge,...(liveResult?[summary]:[]));traffic?.update(time,poses);
  };
  if(port.deck)show({deck:port.deck});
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

// The areas of the installed vertiports (서울권, 울산권): each a whole network to start from. An area made of several groups
// (울산 and 울산 실증) also offers each group on its own, and more than one area all of them together.
export function areasOf(doc,facilities){
  const byRegion=new Map(),area=(name,ports)=>({name,ids:ports.map(p=>p.id),picture:()=>placesSketch(doc,ports,name)});
  for(const port of facilities){const region=regionOf(port.group);if(region)byRegion.set(region,[...(byRegion.get(region)??[]),port]);}
  const areas=[...byRegion].flatMap(([region,ports])=>{
    const groups=[...new Set(ports.map(p=>p.group))];
    return [area(region,ports),...(groups.length>1?groups.map(group=>area(group,ports.filter(p=>p.group===group))):[])];
  });
  return byRegion.size>1?[...areas,area('전체',[...byRegion.values()].flat())]:areas;
}

// Vertiports picked one by one from a stored source: into this network, or as a new one (`fresh`).
export async function openFacilities(studio,{fresh=false}={}){
  const h=studio.h.bind(studio),d=studio.document;
  const source=h('select',{class:'adt-select','aria-label':'자료'}),groups=h('select',{class:'adt-select','aria-label':'지역'});
  const search=searchField(d,{label:'이름 찾기',onInput:()=>refresh()});
  const rows=h('div',{class:'rs-pick__rows'}),preview=h('div',{class:'rs-pick__preview'}),status=h('span',{class:'rs-pick__count',role:'status'});
  const chosen=new Set();let facilities=[],version=0,active=null,loading=false,open=true;
  const win=dialogWindow(d,{title:fresh?'시설로 새 항로망':'시설에서 추가',width:'760px',onClose:()=>{open=false;win.root.remove();}});
  const query=()=>facilities.filter(p=>(!groups.value||groups.value===p.group||groups.value==='region:'+regionOf(p.group))&&(p.name+' '+p.id).toLowerCase().includes(search.value.trim().toLowerCase()));
  const pick=port=>{active=port.id;preview.replaceChildren(footprint(studio,port,source.value),h('p',{text:`FATO ${port.fatos}, 주기장 ${port.stands}`}));};
  const go=button(d,{label:'추가',kind:'main',press:()=>void apply()});
  const every=button(d,{label:'모두 선택',press:()=>{const shown=query(),all=shown.every(p=>chosen.has(p.id));for(const port of shown)if(all)chosen.delete(port.id);else chosen.add(port.id);refresh();}});
  const fail=(word,error)=>{const {text,detail}=failure(word,error);status.textContent=text;status.title=detail||text;};
  async function apply(){
    if(loading||!chosen.size)return;
    const current=studio.network,ids=[...chosen];
    loading=true;refresh();
    try{
      const drawn=await studio.api.importFacilities({source:source.value,ids,network:fresh?null:current});
      if(studio.disposed||!open)return;
      if(!fresh&&studio.network!==current){status.textContent='설계 변경됨, 다시 추가';return;}
      win.close();
      if(fresh)studio.load(drawn.network,drawn.checks,{traffic:structuredClone(studio.options.traffic)});
      else{studio.selected=null;studio.map.selected=null;studio.edit(()=>drawn.network);studio.map.fit();}
      studio.say(`버티포트 ${ids.length}곳 추가`,'ok');
    }catch(error){fail('추가 실패',error);}
    finally{loading=false;if(open)refresh(false);}
  }
  function refresh(words=true){
    const shown=query();
    if(words){status.textContent=`${shown.length}곳 중 ${chosen.size}곳 선택`;status.title='';}
    go.disabled=loading||!chosen.size;every.disabled=loading;
    rows.replaceChildren(...shown.map(port=>{
      const box=h('input',{type:'checkbox','aria-label':port.name+' 선택',disabled:loading,onchange:()=>{if(box.checked)chosen.add(port.id);else chosen.delete(port.id);pick(port);refresh();}});box.checked=chosen.has(port.id);
      return h('div',{class:'rs-pick__row'},box,h('button',{type:'button','aria-pressed':String(port.id===active),onclick:()=>{pick(port);refresh();}},h('span',{text:port.name}),h('small',{text:port.group})));
    }));
    if(!shown.length)rows.append(h('p',{class:'dp-none',text:'맞는 시설 없음'}));
  }
  async function read(id){
    const sequence=++version;loading=true;chosen.clear();facilities=[];active=null;preview.replaceChildren();refresh();status.textContent='읽는 중';
    try{
      const data=await studio.api.catalog(id);if(sequence!==version||studio.disposed||!open)return;
      source.replaceChildren(...data.sources.map(s=>h('option',{value:s.id,text:s.name})));source.value=data.source??id;
      facilities=data.facilities;
      const names=[...new Set(facilities.map(p=>p.group))].sort(),regions=[...new Set(names.map(regionOf).filter(Boolean))];
      groups.replaceChildren(h('option',{value:'',text:'모든 지역'}),...regions.map(r=>h('option',{value:'region:'+r,text:r})),...names.map(g=>h('option',{value:g,text:g})));
      groups.value='';search.set('');if(facilities.length)pick(facilities[0]);loading=false;refresh();
    }catch(error){if(sequence===version)fail('읽기 실패',error);}
    finally{if(sequence===version)loading=false;}
  }
  source.onchange=()=>void read(source.value);
  groups.onchange=()=>{const ports=query();if(ports.length)pick(ports[0]);else preview.replaceChildren();refresh();};
  win.body.append(h('div',{class:'rs-pick__filters'},source,groups,search.root),h('div',{class:'rs-pick'},rows,preview));
  win.foot.append(status,every,go);win.open();await read('active');
}
