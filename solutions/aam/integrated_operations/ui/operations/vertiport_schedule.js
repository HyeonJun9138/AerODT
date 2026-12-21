import {buildElement,updateReadout} from '../../../../../platform/web/dom_builder.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {clockSeconds} from '../../../../../platform/web/vertiport_occupancy.js';

const pad=value=>String(value).padStart(2,'0');
export function scheduleClock(seconds){
  if(!Number.isFinite(seconds))return '—';
  const s=Math.round(seconds);
  return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(pad).join(':');
}

// One ordered operating day. The marker is a position, never a time filter.
// Use the day's clock even for a paused replay or a flight past 24:00.
export function scheduleDay(data,live,direction='all'){
  if(!Array.isArray(data?.movements))return null;
  const seconds=state=>Number.isFinite(state?.time_s)?state.time_s:clockSeconds(state?.clock);
  const now=seconds(live)??seconds(data);
  const rows=data.movements.filter(row=>Number.isFinite(row.time_s)&&
    (direction==='all'||row.direction===direction)).sort((a,b)=>a.time_s-b.time_s);
  const next=now===null?0:rows.findIndex(row=>row.time_s>=now);
  return {now,rows,next:next<0?rows.length:next};
}

export class VertiportSchedule{
  constructor(panel){
    this.panel=panel;
    this.el=(tag,props,...children)=>buildElement(panel.document,tag,props,...children);
    const e=this.el;
    this.follow=true;this.expectedTop=0;
    this.direction='all';
    this.filters=['all','departure','arrival'].map((direction,i)=>
      panel.button(['전체','출발','도착'][i],()=>{
        if(this.direction===direction)return;
        this.direction=direction;
        this.filters.forEach((button,j)=>button.setAttribute('aria-pressed',String(j===i)));
        this.follow=true;this.savedTop=null;this.paint();
      },{class:'vp-filter','aria-pressed':String(i===0)}));
    this.count=e('span');
    this.date=e('span');
    this.first=panel.button('',()=>{
      const id=panel.selectedId;
      panel.closeInfo();
      panel.api.showSchedule(id);
    },
      {class:'adt-btn adt-btn--s',hidden:''});
    this.first.append(e('span',{text:'다음 운항일 첫 출발'}),this.firstTime=e('time'));
    this.jump=panel.button('실시간 보기',()=>{this.follow=true;this.align();},
      {class:'vp-jump adt-btn adt-btn--s',title:'현재 시각으로 이동하고 자동으로 따라가기'});
    this.scroll=e('div',{class:'vp-schedule-scroll',tabindex:'0','aria-label':'운항 일정',
      onscroll:()=>{
        // A queued scroll from align() must not cancel tracking. A wheel,
        // touch, scrollbar drag or keyboard scroll changes the actual offset.
        // Reparenting a newly opened panel resets scrollTop before the first resize.
        if(this.follow&&this.frame!==this.node.closest?.('.ww-shell')){this.align();return;}
        if(Math.abs(this.scroll.scrollTop-this.expectedTop)>1){
          this.follow=false;this.jump.setAttribute('data-follow','false');
        }
      }});
    this.node=e('section',{class:'vp-schedule','aria-label':'도착과 출발'},
      e('div',{class:'vp-board-band'},iconNode(panel.document,'plane',{size:22}),
        e('strong',{text:'출도착 안내'}),e('span',{class:'vp-period'},this.date,this.count)),
      e('div',{class:'vp-schedule-head'},
        e('div',{class:'vp-filters',role:'group','aria-label':'운항 구분'},...this.filters),this.jump),
      this.scroll,this.first);
    const Observer=panel.document.defaultView?.ResizeObserver;
    if(Observer){
      this.observer=new Observer(()=>{if(this.follow)this.align();});
      this.observer.observe(this.scroll);
    }
  }
  dispose(){this.observer?.disconnect();}
  align(){
    if(!this.marker||this.marker.hidden)return;
    this.frame=this.node.closest?.('.ww-shell');
    const top=this.marker.offsetTop-this.head.offsetHeight;
    if(Number.isFinite(top))this.scroll.scrollTop=Math.max(0,top);
    this.expectedTop=this.scroll.scrollTop;
    this.jump.setAttribute('data-follow','true');
  }
  movement(row,other){
    const {el:e,panel}=this;
    const departing=row.direction==='departure',aircraft=row.aircraft_id;
    const actual=departing?row.atd_s:row.ata_s,label=departing?'ATD':'ATA';
    const follow=()=>panel.onFocusAircraft(aircraft);
    const title=['ATD '+scheduleClock(row.atd_s),'ATA '+scheduleClock(row.ata_s),
      'ATOT '+scheduleClock(row.actual_takeoff_s),'ALDT '+scheduleClock(row.actual_touchdown_s)].join(' / ');
    return e('tr',{'data-movement':row.flight_id+'/'+row.direction,'data-direction':row.direction,
      ...(aircraft?{tabindex:'0',onclick:follow,onkeydown:event=>{
        if(event.key==='Enter'||event.key===' '){event.preventDefault();follow();}
      },title:aircraft+' 기체로 이동'}:{})},
      e('td',{class:'vp-times',title},e('time',{text:scheduleClock(row.time_s)}),
        e('small',{'data-known':String(Number.isFinite(actual)),text:label+' '+scheduleClock(actual)})),
      e('td',{class:'vp-route',title:other},e('strong',{text:other}),
        e('span',{class:'vp-direction'},iconNode(panel.document,'plane',{size:13}),
          e('span',{text:departing?'출발':'도착'}))),
      e('td',{class:'vp-flight'},e('strong',{text:row.flight_id}),e('small',{text:aircraft??'—'})),
      e('td',{class:'vp-stand'},e('strong',{text:row.gate??'—'}),e('small',{text:row.fato??'—'})),
      e('td',{'data-status':row.status??'scheduled'},e('span',{text:row.status_text??'—'})));
  }
  build(){
    const e=this.el;
    this.head=e('thead',{},e('tr',{},
      ...['계획 / 실제','도착지 / 출발지','운항편','탑승구','상태'].map(text=>e('th',{scope:'col',text}))));
    this.body=e('tbody');
    this.nowLabel=e('time');
    this.marker=e('tr',{class:'vp-now'},e('td',{colspan:'5'},e('span',{text:'현재'}),this.nowLabel));
    this.scroll.replaceChildren(e('table',{class:'vp-plan-table'},this.head,this.body));
    this.items=[];this.next=-1;
  }
  paint(){
    const {panel,scroll}=this;
    const {live,schedule:data}=panel;
    if(live?.source==='physical'||data?.available===false)return this.empty(data?.reason||'운항 계획 미제공');
    const day=scheduleDay(data,live,this.direction);
    if(!day)return this.empty(panel.scheduleError?'운항 일정 수신 실패':panel.reading?'일정 불러오는 중':'운항 계획 없음');
    if(!day.rows.length)return this.empty(data.movements.length&&this.direction!=='all'?'해당 운항편 없음':'운항 계획 없음');
    const key=panel.selectedId+'/'+(data.date??'');
    if(this.dayKey!==key){this.follow=true;this.dayKey=key;}
    if(!this.body)this.build();
    const {rows,now,next}=day;
    this.marker.hidden=this.jump.hidden=now===null;
    this.first.hidden=!panel.api?.showSchedule||!Number.isFinite(data.next_first_s);
    if(!this.first.hidden)updateReadout(this.firstTime,scheduleClock(data.next_first_s%86400).slice(0,5));
    updateReadout(this.nowLabel,scheduleClock(data.repeated_day&&now!==null?now%86400:now));
    updateReadout(this.date,data.date??'');
    updateReadout(this.count,rows.length+'편');
    const names=new Map(panel.records.map(p=>[p.id,p.name]));
    const top=this.savedTop??scroll.scrollTop;
    this.savedTop=null;
    const active=panel.document.activeElement?.closest?.('[data-movement]');
    const focused=active&&scroll.contains?.(active)?active.getAttribute('data-movement'):null;
    let restore=null;
    // Keep unchanged rows mounted during the 3-second polls. Even a large
    // daily plan normally changes only a handful of statuses at a time.
    const reorder=this.direction!==this.drawnDirection||this.items.length!==rows.length||this.next!==next;
    this.drawnDirection=this.direction;
    const items=rows.map((row,i)=>{
      const other=names.get(row.counterpart)??row.counterpart_name??row.counterpart??'—';
      const stamp=[row.flight_id,row.direction,row.time_s,row.aircraft_id,other,row.gate,row.fato,
        row.status,row.status_text,row.atd_s,row.ata_s,row.actual_takeoff_s,row.actual_touchdown_s].join('|');
      const old=this.items[i];
      let item=old;
      if(old?.stamp!==stamp){
        item={stamp,node:this.movement(row,other)};
        if(!reorder)old.node.replaceWith(item.node);
      }
      if(!old||old!==item||(i<this.next)!==(i<next))item.node.setAttribute('data-past',String(i<next));
      if(focused&&item.node.getAttribute('data-movement')===focused)restore=item.node;
      return item;
    });
    if(reorder){
      const nodes=items.map(item=>item.node);
      nodes.splice(next,0,this.marker);
      this.body.replaceChildren(...nodes);
    }
    this.items=items;this.next=next;
    if(this.follow)this.align();
    else if(scroll.scrollTop!==top)scroll.scrollTop=top;
    if(restore&&restore!==panel.document.activeElement)restore.focus?.({preventScroll:true});
  }
  empty(text){
    this.first.hidden=this.jump.hidden=true;this.date.textContent='';this.count.textContent='';
    if(this.body&&!this.follow)this.savedTop=this.scroll.scrollTop;
    this.body=null;this.marker=null;this.items=[];
    this.scroll.replaceChildren(this.el('p',{class:'vp-empty',text}));
  }
}

