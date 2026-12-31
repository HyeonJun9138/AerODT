import {element} from './elements.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {number as numberField,picker,sidePanel,toggle} from '../../../../../platform/web/design_system/parts.js';
import {ExamplePlay} from './example_play.js';

// 적용 규칙: the rules every simulated day flies with. The panel holds the seven groups, each setting once; the stage
// shows the chosen group: a small playing picture of it and the order in which the rules are asked.
// Nothing is written before 저장 (it changes every later day); the page's bar shows what `state()` says.

// Where each setting has its one place. One the server adds later goes to the first group whose rules read it.
export const HOME=Object.freeze({
  departure_fato:['allocate_fatos','protect_departure_capacity','departure_reserve_lookahead_s','departure_fato_reserve_ratio'],
  arrival_entry:['entry_per_fato','entry_spacing_s'],
  arrival_sequence:['arrival_sequence_policy','predictive_arrivals','prediction_buffer_s','approach_headway_s','approach_capacity',
    'fato_landing_separation_s','fato_departure_separation_s','fato_mixed_separation_s'],
  crossing:['terminal_separation','terminal_horizontal_m','terminal_vertical_m','assume_distinct_fatos_separated','assume_mixed_separated','progressive_approach'],
  arrival_fato:['final_guard_s','release_pad_at_touchdown','pad_clear_radius_m'],
  no_stand:['assign_gate_after_touchdown','reassign_stand','predictive_ground','ground_lookahead_s','landing_staging_wait_s','stand_wait_s'],
  holding:['minimum_hold_s','maximum_hold_s','direct_approach','hold_radius_m','hold_min_radius_m','hold_speed_mps','hold_min_station_s'],
});
// The short names of this page, one word for one thing (FATO, 주기장).
const NAMES=Object.freeze({
  allocate_fatos:'FATO 분산 배정',protect_departure_capacity:'이륙 FATO 보호',departure_reserve_lookahead_s:'보호 예고 시간',departure_fato_reserve_ratio:'보호 비율',
  entry_per_fato:'FATO별 도착 대기열',entry_spacing_s:'진입 간격',arrival_sequence_policy:'착륙 순서',predictive_arrivals:'예측 접근 허가',prediction_buffer_s:'도착 예측 여유',
  approach_headway_s:'접근 시작 간격',approach_capacity:'FATO별 동시 접근',fato_landing_separation_s:'착륙 사이 간격',fato_departure_separation_s:'이륙 사이 간격',
  fato_mixed_separation_s:'이륙과 착륙 사이',terminal_separation:'교차 경로 차단',terminal_horizontal_m:'수평 거리',terminal_vertical_m:'수직 거리',
  assume_distinct_fatos_separated:'다른 FATO 경로 제외',assume_mixed_separated:'이착륙 경로 제외',progressive_approach:'초기 접근 먼저 허가',
  final_guard_s:'최종 확인 시점',release_pad_at_touchdown:'FATO 이탈 때 해제',pad_clear_radius_m:'이탈 확인 반경',assign_gate_after_touchdown:'접지 후 주기장 배정',
  reassign_stand:'빈 주기장으로 재배정',predictive_ground:'출발편 자리 선예약',ground_lookahead_s:'이탈 예측 범위',landing_staging_wait_s:'선착륙 대기 한도',
  stand_wait_s:'주기장 재확인 간격',minimum_hold_s:'최소 대기',maximum_hold_s:'최대 대기',direct_approach:'대기 구역에서 바로 접근',hold_radius_m:'대기 구역 바깥 반경',
  hold_min_radius_m:'대기 구역 안쪽 반경',hold_speed_mps:'대기 이동 속도',hold_min_station_s:'최소 정지 시간'});
const CHOICES=Object.freeze({balanced:'대기와 잔량 균형',reserve:'착륙 잔량 우선',eta:'도착 예상 순'});
// A setting that only counts while another is on.
const NEEDS=Object.freeze({departure_reserve_lookahead_s:'protect_departure_capacity',departure_fato_reserve_ratio:'protect_departure_capacity',
  terminal_horizontal_m:'terminal_separation',terminal_vertical_m:'terminal_separation',pad_clear_radius_m:'release_pad_at_touchdown'});
const PICTURES=Object.freeze({
  departure_fato:v=>['departure_fato',v.allocate_fatos?'other_fato':'ground_wait','출발'],
  arrival_entry:()=>['arrival_entry','ground_wait','출발 전 대기'],
  arrival_sequence:()=>['in_trail','slow_down','간격 확보'],
  crossing:v=>['crossing',v.terminal_separation?'air_hold':'carry_on','교차'],
  arrival_fato:()=>['arrival_fato','air_hold','착륙'],
  no_stand:v=>['no_stand',v.assign_gate_after_touchdown?'wait_on_fato':'air_hold','주기장 대기'],
  holding:()=>['arrival_fato','air_hold','공중 대기']});

// Each setting under the group that is its home: Map(group id -> [setting id]).
export function settingsOf(policy){
  const known=new Set(policy.parameters.map(item=>item.id)),taken=new Set(Object.values(HOME).flat());
  return new Map(policy.groups.map(group=>[group.id,[...(HOME[group.id]??[]).filter(id=>known.has(id)),
    ...group.rules.flatMap(rule=>rule.settings).filter(id=>known.has(id)&&!taken.has(id)&&taken.add(id))]]));
}

export class SimulatorRulebook{
  // onState: what the bar shows changed ({changed, differs, pending, error, saved}).
  constructor({document=globalThis.document,window:win=globalThis.window,host,policy,save,open=true,onState=()=>{},onPanel=()=>{}}){
    Object.assign(this,{document,window:win,host,policy,save,onState});
    this.parameters=new Map(policy.parameters.map(item=>[item.id,item]));this.settings=settingsOf(policy);
    this.saved={...policy.values};this.draft={...this.saved};this.group=policy.groups[0].id;this.pending=false;this.error=null;this.justSaved=false;
    const h=this.h.bind(this);
    this.picture=h('div',{class:'pl-example__stage'});this.steps=h('ol',{class:'pl-steps'});this.name=h('h2',{});
    this.pane=h('div',{class:'pl-applied'},h('div',{class:'pl-applied__page'},h('section',{class:'pl-picture'},this.name,this.picture),
      h('section',{class:'pl-order'},h('h3',{text:'판단 순서'}),this.steps)));
    host.append(this.pane);
    this.panel=sidePanel(document,host,{title:'규칙 설정',open,onToggle:onPanel});
    this.example=new ExamplePlay({document,window:win,host:this.picture});
    this.render();
  }
  h(tag,props={},...children){return element(this.document,tag,props,...children);}
  get differs(){return [...this.parameters.values()].filter(item=>this.draft[item.id]!==item.default);}
  changes(){return Object.fromEntries(Object.entries(this.draft).filter(([id,value])=>value!==this.saved[id]));}
  get changed(){return Object.keys(this.changes()).length;}
  tell(){this.onState({changed:this.changed,differs:this.differs.length,pending:this.pending,error:this.error,saved:this.justSaved});}
  change(id,value){this.draft[id]=value;this.error=null;this.justSaved=false;this.paint();}
  reset(values){this.draft={...values};this.error=null;this.justSaved=false;this.render();}
  revert(){this.reset(this.saved);}
  toDefaults(){this.reset(Object.fromEntries([...this.parameters.values()].map(item=>[item.id,item.default])));}
  async commit(){
    const changes=this.changes();
    if(this.pending||!Object.keys(changes).length)return false;
    this.pending=true;this.tell();
    try{
      const answer=await this.save(changes);
      this.saved=Object.fromEntries([...this.parameters.keys()].map(key=>[key,answer.values.psu[key]]));this.draft={...this.saved};this.justSaved=true;this.error=null;
      return true;
    }catch(error){this.error=String(error?.message??'').trim()||'저장 실패';return false;}
    finally{this.pending=false;this.render();}
  }
  field(id){
    const item=this.parameters.get(id),d=this.document,label=NAMES[id]??item.label,value=this.draft[id];
    let part;
    if(item.kind==='toggle')part=toggle(d,{label,value,onChange:on=>this.change(id,on)});
    else if(item.kind==='choice')part=picker(d,{label,value,options:Object.entries(item.choices).map(([key,text])=>({value:key,label:CHOICES[key]??text})),onChange:key=>this.change(id,key)});
    else{
      // A share is shown in percent and kept as the server has it.
      const scale=item.unit==='비율'?100:1;
      part=numberField(d,{label,value:value*scale,min:item.min*scale,max:item.max*scale,step:item.step*scale,unit:scale===100?'%':item.unit??'',onChange:next=>{
        const kept=Math.min(item.max,Math.max(item.min,next/scale));this.change(id,kept);part.input.value=String(kept*scale);}});
    }
    part.root.dataset.setting=id;
    return part;
  }
  // Which group is open, its settings; the rest are rows with the number of values that differ from the default.
  render(){
    const h=this.h.bind(this),differs=new Set(this.differs.map(item=>item.id));
    this.fields=new Map();this.marks=new Map();
    this.panel.body.replaceChildren(h('div',{class:'pl-groups'},...this.policy.groups.map(group=>{
      const open=group.id===this.group,ids=this.settings.get(group.id),mark=h('small',{});this.marks.set(group.id,mark);
      const row=h('button',{type:'button',class:'pl-row','aria-expanded':String(open),dataset:{group:group.id},onclick:()=>this.choose(group.id)},
        h('span',{text:group.label}),mark,iconNode(this.document,'down',{size:16,className:'adt-icon'}));
      return h('section',{class:'pl-group'},row,open?h('div',{class:'pl-group__body'},...ids.map(id=>{const part=this.field(id);this.fields.set(id,part);return part.root;})):null);
    })));
    const group=this.policy.groups.find(item=>item.id===this.group);
    this.name.textContent=group.label;
    this.paint(differs);
  }
  choose(id){
    if(this.group===id)return;
    this.group=id;this.render();this.pane.scrollTop=0;
    this.panel.body.querySelector?.(`[data-group="${id}"]`)?.focus?.({preventScroll:true});
  }
  shown(id){
    const item=this.parameters.get(id),value=this.draft[id];
    if(item.kind==='toggle')return value?'켜짐':'꺼짐';
    if(item.kind==='choice')return CHOICES[value]??item.choices[value];
    return item.unit==='비율'?`${Math.round(value*100)} %`:`${value} ${item.unit??''}`.trim();
  }
  paint(){
    const h=this.h.bind(this),differs=new Set(this.differs.map(item=>item.id));
    for(const [id,mark] of this.marks){const n=this.settings.get(id).filter(key=>differs.has(key)).length;mark.textContent=n?`변경 ${n}`:'';}
    for(const [id,part] of this.fields){
      part.root.toggleAttribute?.('data-differs',differs.has(id));
      const need=NEEDS[id];if(!need)continue;
      const on=this.draft[need]===true;part.input.disabled=!on;part.root.toggleAttribute?.('data-off',!on);part.root.title=on?'':`${NAMES[need]} 꺼짐`;
    }
    const group=this.policy.groups.find(item=>item.id===this.group),open=new Set([...(this.steps.children??[])].filter(node=>node.firstElementChild?.open).map(node=>node.dataset.rule));
    // A rule that belongs to the other way of assigning stands is not asked and not shown.
    const rules=group.rules.filter(rule=>rule.mode===null||rule.mode===undefined||rule.mode===this.draft.assign_gate_after_touchdown);
    this.steps.replaceChildren(...rules.map((rule,index)=>h('li',{class:'pl-step',dataset:{rule:rule.id}},h('details',{open:open.has(rule.id)||undefined},
      h('summary',{},h('i',{text:String(index+1)}),h('span',{},h('b',{text:rule.title}),h('small',{text:rule.action})),iconNode(this.document,'down',{size:16,className:'adt-icon'})),
      h('dl',{class:'pl-step__body'},h('dt',{class:'pl-step__head',text:{all:'조건 모두',any:'조건 하나 이상',cases:'순서별 조건'}[rule.match]}),
        ...rule.conditions.map(item=>h('div',{},h('dt',{text:item.subject}),h('dd',{text:item.parameter?`${/^(켜짐|설정|사용|적용|최소|선택)/.test(item.comparison)?'':item.comparison+' '}${this.shown(item.parameter)}`:item.comparison}))),
        rule.otherwise?h('div',{class:'pl-step__else'},h('dt',{text:'그 외'}),h('dd',{text:rule.otherwise})):null)))));
    const [scene,action,label]=PICTURES[this.group]?.(this.draft)??['crossing','ground_wait',''];
    if(this.active!==false)this.example.set(scene,action,label);
    this.tell();
  }
  activate(){this.active=true;const [scene,action,label]=PICTURES[this.group]?.(this.draft)??[];if(scene)this.example.set(scene,action,label);}
  deactivate(){this.active=false;this.example.pause();}
  destroy(){this.example.destroy();this.panel.destroy();this.pane.remove();}
}
