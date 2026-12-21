// The rulebook the PSU lab edits: for each situation an ordered list of rules
// (conditions -> action) and what to do otherwise. Every edit returns a new
// rulebook. The server validates the same shape (solutions/aam/integrated_operations/stakeholders/psu_rulebook.py);
// `vocabulary` is what its describe() sent (situations, actions, conditions).
export const clone=value=>JSON.parse(JSON.stringify(value));
// One colour a kind of action, the same wherever an action is shown.
export const ACTION_TONES=Object.freeze({ground_wait:'ground',air_hold:'hold',wait_on_fato:'ground',slow_down:'slow',reroute:'route',other_fato:'route',
  change_level:'level',divert:'divert',cancel:'cancel',carry_on:'plain',unresolved:'cancel'});

export function entryOf(book,situation){return book.situations[situation]??{rules:[],otherwise:{action:'ground_wait'}};}
export function nextRuleId(entry){
  const used=new Set(entry.rules.map(rule=>rule.id));
  for(let n=1;n<100;n++)if(!used.has(`r${n}`))return `r${n}`;
  return `r${Date.now()}`;
}
// A new rule that says something sensible for the situation: the first allowed
// action that the fallback is not already doing.
export function addRule(book,situation,vocabulary){
  const next=clone(book),entry=next.situations[situation],spec=vocabulary.situations.find(item=>item.id===situation);
  if(entry.rules.length>=vocabulary.limits.rules)return book;
  const action=spec.actions.find(id=>id!==entry.otherwise.action)??spec.actions[0];
  entry.rules.push({id:nextRuleId(entry),when:[{field:situation==='late'?'delay_s':'needed_s',op:'>=',value:situation==='late'?1800:60}],then:{action}});
  return next;
}
export function removeRule(book,situation,id){
  const next=clone(book);next.situations[situation].rules=next.situations[situation].rules.filter(rule=>rule.id!==id);return next;
}
export function moveRule(book,situation,id,step){
  const next=clone(book),rules=next.situations[situation].rules,from=rules.findIndex(rule=>rule.id===id),to=from+step;
  if(from<0||to<0||to>=rules.length)return book;
  [rules[from],rules[to]]=[rules[to],rules[from]];return next;
}
function withRule(book,situation,id,change){
  const next=clone(book),rule=next.situations[situation].rules.find(item=>item.id===id);
  if(!rule)return book;
  change(rule);return next;
}
export const setCondition=(book,situation,id,index,changes)=>withRule(book,situation,id,rule=>{Object.assign(rule.when[index],changes);});
export function addCondition(book,situation,id,vocabulary){
  return withRule(book,situation,id,rule=>{
    if(rule.when.length>=vocabulary.limits.conditions)return;
    const free=vocabulary.conditions.find(item=>!rule.when.some(condition=>condition.field===item.id))??vocabulary.conditions[0];
    rule.when.push({field:free.id,op:'>=',value:free.kind==='flag'?1:free.min});
  });
}
export const removeCondition=(book,situation,id,index)=>withRule(book,situation,id,rule=>{if(rule.when.length>1)rule.when.splice(index,1);});
// Changing the action drops a limit that meant something else.
const thenOf=(action,limit)=>limit===null||limit===undefined||Number.isNaN(limit)?{action}:{action,limit};
export const setThen=(book,situation,id,action,limit)=>withRule(book,situation,id,rule=>{rule.then=thenOf(action,limit);});
export function setOtherwise(book,situation,action,limit){
  const next=clone(book);next.situations[situation].otherwise=thenOf(action,limit);return next;
}
export function setOrder(book,changes){const next=clone(book);next.order={...next.order,...changes};return next;}

// How a condition and an action read in a sentence.
export function conditionText(condition,vocabulary){
  const field=vocabulary.conditions.find(item=>item.id===condition.field),op=vocabulary.operators.find(item=>item.id===condition.op);
  if(field?.kind==='flag')return `${field.label} ${condition.op==='>='?'사용':'미사용'}`;
  return `${field?.label??condition.field} ${condition.value}${field?.unit??''} ${op?.label??condition.op}`;
}
export function actionText(then,vocabulary){
  const action=vocabulary.actions.find(item=>item.id===then.action);
  if(!action)return then.action==='unresolved'?'풀지 못함':then.action;
  return then.limit!==undefined&&action.limit?`${action.label} (${then.limit}${action.limit.unit}까지)`:action.label;
}
// The share each rule answered, in rule order with the fallback last: [{id, count, share}].
export function ruleUsage(entry,stats){
  const counts=stats?.rules??{},total=Object.values(counts).reduce((sum,n)=>sum+n,0);
  return [...entry.rules.map(rule=>rule.id),'otherwise'].map(id=>({id,count:counts[id]??0,share:total?(counts[id]??0)/total:0}));
}
// What changed between two runs, a situation: {id, count, before, cost_min, cost_before}.
export function compareSituations(now,before){
  const cost=row=>(row?.ground_min??0)+(row?.hold_min??0)+(row?.slow_min??0)+(row?.fato_wait_min??0);
  return (now?.situations??[]).map(row=>{
    const old=before?.situations?.find(item=>item.id===row.id);
    return {id:row.id,count:row.count,before:old?.count??null,cost_min:Math.round(cost(row)*10)/10,cost_before:old?Math.round(cost(old)*10)/10:null};
  });
}
// How often each rule matched but could not be carried out, in one situation: Map(rule id -> count).
export function skippedByRule(events,situation){
  const counts=new Map();
  for(const event of events)if(event.situation===situation)for(const id of event.refused??[])counts.set(id,(counts.get(id)??0)+1);
  return counts;
}
// Which rule answers for one set of figures, the way the server's seat walks them: {rule, then}.
const comparisons={'>=':(a,b)=>a>=b,'>':(a,b)=>a>b,'<':(a,b)=>a<b,'<=':(a,b)=>a<=b};
export function evaluate(entry,context){
  const holds=c=>context[c.field]!==undefined&&comparisons[c.op]?.(context[c.field],c.value);
  const rule=entry.rules.find(item=>item.when.every(holds));
  return rule?{rule:rule.id,then:rule.then}:{rule:'otherwise',then:entry.otherwise};
}
// The cases the example can be played for: how much time is short (or, for a late flight, how late).
export const SAMPLES=Object.freeze({
  late:[{label:'10분 지연',context:{delay_s:600}},{label:'30분 지연',context:{delay_s:1800}},{label:'1시간 지연',context:{delay_s:3600}}],
  no_stand:[{label:'20초 뒤 해제',context:{needed_s:20,landing_only_fato:1}},
    {label:'1분 뒤 해제',context:{needed_s:60,landing_only_fato:1}},
    {label:'겸용 FATO, 20초',context:{needed_s:20,landing_only_fato:0}}],
  other:[{label:'20초 모자람',context:{needed_s:20}},{label:'1분 모자람',context:{needed_s:60}},{label:'3분 모자람',context:{needed_s:180}}]});
export const sampleContext=(situation,index)=>({needed_s:60,delay_s:0,held_s:0,ground_wait_s:0,reserve_s:2000,passengers:3,distance_km:20,
  alternatives:1,hour:8,landing_only_fato:1,...(SAMPLES[situation]??SAMPLES.other)[index].context});
