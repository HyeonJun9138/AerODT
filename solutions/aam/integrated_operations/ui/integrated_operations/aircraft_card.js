// The chosen aircraft, as every panel 운항 shows it (실시간 모니터링, 다중 운용): its picture, the flight with how far it has
// come, its readings, the two ways to go along with it, and what is folded away under them. Plain values go in; the card
// holds no clock and asks nobody. What a value has no data for is not shown.
import {buildElement,updateReadout,updateAttribute} from '../../../../../platform/web/dom_builder.js';
import {button,enable} from '../../../../../platform/web/design_system/parts.js';
import {CONCEPT_AIRCRAFT} from '../../../../../platform/web/domains/concept_aircraft.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {useSheet} from './watch_sheet.js';

const TYPES={kp2a:['KP-2A','KP-2A'],kp2a_skid:['KP-2A 스키드','KP-2A skid'],joby_s4:['Joby S4','Joby S4'],amvlab_evtol:['AMVLab','AMVLab'],
  volocity:['VoloCity','VoloCity'],projectairsim_airtaxi:['에어택시','Air taxi'],x_57:['전기 틸트로터','Electric tiltrotor'],
  ...CONCEPT_AIRCRAFT};
// The name of a type of aircraft by the id of its model; empty for one without a name.
export const aircraftType=(id,english=false)=>TYPES[id]?.[english?1:0]??'';

export class AircraftCard{
  // say(ko, en). onFollow(on), onCockpit(). onPort(id): a vertiport of the route was pressed.
  // folds: [{id, label, open(body), close(body)}]: what is asked for only sometimes; its body is filled when it opens.
  constructor(document,{say=ko=>ko,onFollow=()=>{},onCockpit=()=>{},onPort=null,onAircraft=()=>{},folds=[]}={}){
    useSheet(document);
    Object.assign(this,{document,say,value:{}});
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.image=el('img',{alt:'',draggable:'false',decoding:'async'});this.image.onerror=()=>{this.image.parentElement.hidden=this.failed=true;};
    this.name=el('strong');this.type=el('span');this.phase=el('span',{class:'adt-chip'});
    this.because=el('span');this.blocker=el('button',{type:'button',onclick:()=>onAircraft(this.value.reason?.id)});
    this.reason=el('div',{class:'ops-reason',hidden:''},this.because,this.blocker);
    const end=side=>{
      const name=el(onPort?'button':'b',onPort?{type:'button',onclick:()=>onPort(this.value[side]?.id)}:{}),time=el('span');
      return {name,time,root:el('div',{class:'ops-trip__end','data-side':side},name,time)};
    };
    this.from=end('from');this.to=end('to');this.left=el('b',{class:'ops-trip__left'});
    this.bar=el('i');this.way=el('div',{class:'ops-trip__way'},this.left,el('span',{class:'ops-trip__track'},this.bar,iconNode(document,'plane',{size:16,className:'adt-icon'})));
    this.route=el('div',{class:'ops-trip'},this.from.root,this.way,this.to.root);
    this.lateBy=el('b');this.latePlan=el('span');this.lateWhy=el('p');
    this.late=el('div',{class:'ops-delay',hidden:''},this.lateBy,this.latePlan,this.lateWhy);
    this.readings=el('div',{class:'ops-readings'});this.numbers=new Map();
    this.follow=button(document,{label:say('따라가기','Follow'),icon:'focus',kind:'soft',press:()=>onFollow(!this.value.following)});
    this.cockpit=button(document,{label:say('조종석','Cockpit'),icon:'yoke',press:()=>onCockpit()});
    this.actions=el('div',{class:'ops-actions'},this.follow,this.cockpit);
    this.folds=folds.map(fold=>{
      const body=el('div',{class:'ops-fold__body'});
      const root=el('details',{class:'ops-fold','data-fold':fold.id},el('summary',{},el('span',{text:fold.label}),iconNode(document,'down',{size:16,className:'adt-icon'})),body);
      root.addEventListener('toggle',()=>{if(root.open){fold.open?.(body);root.scrollIntoView?.({block:'nearest'});}else fold.close?.(body);});
      return {...fold,root,body};
    });
    this.root=el('div',{class:'ops-aircraft'},el('div',{class:'ops-aircraft__picture'},this.image),
      el('div',{class:'ops-aircraft__name'},el('div',{},this.name,this.type),this.phase),this.reason,
      this.route,this.late,this.readings,this.actions,...this.folds.map(fold=>fold.root));
  }
  // {id, name, type, picture, flight, phase, tone (ok | caution | danger | info | idle), from: {id, name, time}, to: {id, name, time},
  //  progress (0 to 1), left ('7분 남음'), readings: [{id, label, value, unit, level}], reason: {text, label, id} (why it waits, and for which aircraft),
  //  late: {by: '22분 지연', plan: '계획 15:47 도착', why} or null, following, cockpit: true | false | 'why not'}.
  set(next){
    const now=this.value=next,{say}=this;
    if(this.shownId!==next.id){this.shownId=next.id;for(const fold of this.folds)if(fold.root.open)fold.root.open=false;}
    if(this.picture!==now.picture){
      this.picture=now.picture;this.failed=false;
      if(now.picture)this.image.src=now.picture;
    }
    this.image.parentElement.hidden=!now.picture||Boolean(this.failed);
    updateReadout(this.name,now.name??'');updateReadout(this.type,[now.type,now.flight].filter(Boolean).join(', '));
    this.phase.hidden=!now.phase;updateReadout(this.phase,now.phase??'');updateAttribute(this.phase,'data-tone',now.tone??'info');
    this.reason.hidden=!now.reason;updateReadout(this.because,now.reason?.text??'');updateReadout(this.blocker,now.reason?.label??'');
    this.route.hidden=!now.from||!now.to;
    this.late.hidden=!now.late;
    updateReadout(this.lateBy,now.late?.by??'');updateReadout(this.latePlan,now.late?.plan??'');updateReadout(this.lateWhy,now.late?.why??'');
    for(const side of ['from','to']){
      updateReadout(this[side].name,now[side]?.name??'');
      updateReadout(this[side].time,now[side]?.time??'');
    }
    updateReadout(this.left,now.left??'');
    const share=Math.round(1000*Math.max(0,Math.min(1,now.progress??0)))/10+'%';
    if(this.share!==share){this.share=share;this.way.style.setProperty('--share',share);}
    const list=(now.readings??[]).filter(row=>row&&row.value!==null&&row.value!==undefined&&row.value!=='');
    this.readings.hidden=!list.length;
    for(const row of list){
      let held=this.numbers.get(row.id);
      if(!held){
        const el=(tag,props,...children)=>buildElement(this.document,tag,props,...children);
        held={value:el('span'),unit:el('small'),label:el('span',{class:'adt-num__label'})};
        held.root=el('div',{class:'adt-num'},held.label,el('b',{},held.value,held.unit));
        this.numbers.set(row.id,held);
      }
      updateReadout(held.label,row.label);updateReadout(held.value,String(row.value));updateReadout(held.unit,row.unit??'');
      if(held.level!==row.level){held.level=row.level;row.level?held.root.setAttribute('data-level',row.level):held.root.removeAttribute('data-level');}
    }
    const ids=list.map(row=>row.id).join();
    if(this.listed!==ids){this.listed=ids;this.readings.replaceChildren(...list.map(row=>this.numbers.get(row.id).root));}
    updateReadout(this.follow.querySelector('.adt-btn__label'),now.following?say('따라가기 해제','Stop following'):say('따라가기','Follow'));
    this.cockpit.hidden=now.cockpit===undefined||now.cockpit===null;
    enable(this.cockpit,now.cockpit===true,typeof now.cockpit==='string'?now.cockpit:say('조종석 없는 기체','No cockpit on this aircraft'));
  }
  close(){for(const fold of this.folds)if(fold.root.open){fold.root.open=false;fold.close?.(fold.body);}}
}
