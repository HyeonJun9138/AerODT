// A chosen vertiport, as every panel 운항 shows it (실시간 모니터링, 다중 운용): its deck as a small plan with what stands
// where, how many places are taken, and the next arrivals and departures. Plain values go in.
import {buildElement,buildSvg,updateReadout} from '../../../../../platform/web/dom_builder.js';
import {busy,button,empty,enable,segmented} from '../../../../../platform/web/design_system/parts.js';
import {uprightLayout} from '../../../../../platform/web/vertiport_layout_view.js';
import {resourcesOf} from '../../../../../platform/web/vertiport_operations.js';
import {useSheet} from './watch_sheet.js';

const NAMES={fato:['FATO','FATO'],gate:['주기장','Stand']};
const STATES={free:['비어 있음','Free'],occupied:['사용 중','In use'],reserved:['예정','Expected'],closed:['폐쇄','Closed'],conflict:['겹침','Conflict']};

// A deck longer than wide lies on its side: the panel is wide, not high.
function lying(plan){
  const [x0,y0]=plan.min,[x1,y1]=plan.max,turn=([x,y])=>[y,-x];
  if(y1-y0<=(x1-x0)*1.15)return plan;
  return {corners:plan.corners.map(turn),min:[y0,-x1],max:[y1,-x0],
    resources:plan.resources.map(r=>({...r,...(r.center_m?{center_m:turn(r.center_m)}:{}),...(r.points_m?{points_m:r.points_m.map(turn)}:{})}))};
}

// The deck seen from above, drawn from its stored layout. `states`: Map of 'fato:F1', 'gate:G3' to {state, occupants}.
export function deckPlan(document,record,states,say=ko=>ko){
  const s=(tag,props,...children)=>buildSvg(document,tag,props,...children);
  const plan=lying(uprightLayout(record.layout??{},resourcesOf(record).filter(item=>item.kind!=='charger'))),[x0,y0]=plan.min,[x1,y1]=plan.max;
  const width=Math.max(1,x1-x0),height=Math.max(1,y1-y0),edge=Math.max(width,height)*.025;
  // Drawn for a panel about 308 px wide: letters of 12 px whatever the size of the deck.
  const letter=(width+2*edge)/308*12,points=list=>list.map(([x,y])=>x+','+-y).join(' ');
  const word=(pair)=>say(pair[0],pair[1]);
  const svg=s('svg',{class:'ops-apron',viewBox:`${x0-edge} ${-y1-edge} ${width+2*edge} ${height+2*edge}`,role:'img',
    'aria-label':say('버티포트 평면','Vertiport plan')},s('polygon',{class:'ops-apron__edge',points:points(plan.corners)}));
  for(const lane of plan.resources)if(lane.kind==='taxiway'&&lane.points_m?.length)svg.append(s('polyline',{class:'ops-apron__lane',
    'data-state':states?.get(lane.key)?.state==='occupied'?'occupied':null,points:points(lane.points_m)}));
  for(const place of plan.resources){
    if(!NAMES[place.kind]||!place.center_m)continue;
    const [x,y]=place.center_m,radius=place.radius_m??3,{state='free',occupants=[]}=states?.get(place.key)??{};
    const text=`${word(NAMES[place.kind])} ${place.id}, ${word(STATES[state]??STATES.free)}${occupants.length?', '+occupants.join(', '):''}`;
    svg.append(s('g',{class:'ops-apron__place','data-kind':place.kind,'data-state':state},s('title',{text}),s('circle',{cx:x,cy:-y,r:radius}),
      s('text',{x,y:-y,'text-anchor':'middle','dominant-baseline':'central','font-size':Math.min(letter,radius*.95),text:place.id})));
  }
  return svg;
}

export class PortBoard{
  // say(ko, en). onAircraft(id): a flight of the board was pressed, where its aircraft can be shown.
  constructor(document,{say=ko=>ko,onAircraft=()=>{}}={}){
    useSheet(document);
    Object.assign(this,{document,say,onAircraft,side:'arrivals',value:{}});
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.plan=el('div',{class:'ops-board__plan'});
    const count=label=>{const value=el('span');return {root:el('div',{class:'adt-num'},el('span',{class:'adt-num__label',text:label}),el('b',{},value)),value};};
    this.fato=count(say('사용 중 FATO','FATOs in use'));this.gate=count(say('사용 중 주기장','Stands in use'));
    this.choice=segmented(document,{items:[{id:'arrivals',label:say('도착','Arrivals')},{id:'departures',label:say('출발','Departures')}],value:'arrivals',
      full:true,label:say('도착과 출발','Arrivals and departures'),onChange:id=>{this.side=id;this.paintRows();}});
    this.rows=el('div',{class:'ops-list'});
    this.readings=el('div',{class:'ops-readings'},this.gate.root,this.fato.root);
    // Into the terminal building, where the page gives a way in.
    this.visit=button(document,{label:say('실내 보기','Walk inside'),icon:'building',kind:'soft',press:()=>this.enter()});this.visit.hidden=true;
    this.root=el('div',{class:'ops-board'},el('div',{class:'ops-board__name'},this.title=el('strong'),this.visit),this.plan,this.readings,this.choice.root,this.rows);
  }
  // The building takes a moment to open: until then the button says so.
  async enter(){busy(this.visit,true);try{await this.value.visit?.();}finally{busy(this.visit,false);}}
  // {id, name, record (the stored vertiport with its layout, or null), states (Map), arrivals, departures, visit (opens the terminal; no button without it),
  // visitHeld (why it cannot be opened just now, or '')}. A row of either:
  // {id, time ('12:41'), place ('마곡'), flight, status, tone, aircraft (its id where it can be shown now)}.
  set(next){
    const {record,states}=next,other=next.id!==this.value.id;
    this.value=next;this.visit.hidden=!next.visit;enable(this.visit,!next.visitHeld,next.visitHeld);updateReadout(this.title,next.name??'');this.title.parentElement.hidden=!next.name&&!next.visit;
    if(other){this.side='arrivals';this.choice.set('arrivals');}
    const places=record?resourcesOf(record).filter(item=>NAMES[item.kind]):[];
    const stamp=next.id+places.map(item=>(states?.get(item.key)?.state??'')+(states?.get(item.key)?.occupants??[]).join()).join('|');
    if(this.stamp!==stamp){
      this.stamp=stamp;this.plan.hidden=this.readings.hidden=!places.length;
      if(places.length)this.plan.replaceChildren(deckPlan(this.document,record,states,this.say));
      for(const kind of ['fato','gate']){
        const all=places.filter(item=>item.kind===kind),taken=all.filter(item=>['occupied','conflict'].includes(states?.get(item.key)?.state));
        this[kind].root.hidden=!all.length;updateReadout(this[kind].value,taken.length+' / '+all.length);
      }
    }
    this.paintRows();
  }
  paintRows(){
    const list=this.value[this.side]??[],stamp=this.value.id+this.side+list.map(row=>[row.id,row.time,row.status,row.tone,row.aircraft].join()).join('|');
    if(this.listed===stamp)return;
    this.listed=stamp;
    const held=this.document.activeElement?.closest?.('.ops-row')?.dataset.id;
    this.rows.replaceChildren(...(list.length?list.map(row=>flightRow(this.document,{...row,title:row.place,meta:row.flight},id=>this.onAircraft(id))):
      [empty(this.document,this.side==='arrivals'?this.say('남은 도착 없음','No more arrivals'):this.say('남은 출발 없음','No more departures'))]));
    if(held)[...this.rows.children].find(node=>node.dataset?.id===held)?.focus({preventScroll:true});
  }
}

// One line of a list of flights: the time, where, the flight, how it stands. Pressed, it shows the aircraft.
export function flightRow(document,{id,time='',title='',meta='',status='',tone='',aircraft=null,note='',why=''},press=()=>{}){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  return el(aircraft?'button':'div',{class:'ops-row','data-id':id,...(aircraft?{type:'button',onclick:()=>press(aircraft)}:{})},
    time?el('b',{class:'ops-row__time',text:time}):null,el('span',{class:'ops-row__main'},el('strong',{text:title}),el('small',{text:meta}),why?el('small',{class:'ops-row__why',text:why}):null),
    el('span',{class:'ops-row__end'},el('span',{class:'ops-row__status','data-tone':tone||null,text:status}),note?el('b',{text:note}):null));
}
