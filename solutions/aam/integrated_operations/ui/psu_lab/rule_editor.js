import {element} from './elements.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {button,enable,number as numberField,segmented} from '../../../../../platform/web/design_system/parts.js';
import {ACTION_TONES,entryOf,nextRuleId,addRule,removeRule,moveRule,setCondition,addCondition,removeCondition,setThen,setOtherwise,setOrder,
  conditionText,actionText,ruleUsage,skippedByRule,evaluate,SAMPLES,sampleContext} from './rule_model.js';
import {ExamplePlay} from './example_play.js';

// 규칙 (tab of 규칙 실험): the situations one under the other; the open one has its rules, asked from the top, and a small
// picture of what they do. `lab` hands the book, the vocabulary, the last result and edit(change).
const UNSET={slow_down:'20',air_hold:'한도',wait_on_fato:'30'};
export class RuleEditor{
  constructor({lab,host}){
    Object.assign(this,{lab,host,document:lab.document});
    this.open='crossing';this.rule=null;this.sample=1;
    this.stage=this.h('div',{class:'pl-example__stage'});
    this.example=new ExamplePlay({document:lab.document,window:lab.window,host:this.stage});
  }
  h(tag,props={},...children){return element(this.document,tag,props,...children);}
  icon(name,size=16){return iconNode(this.document,name,{size,className:'adt-icon'});}
  select(label,options,value,change){
    const node=this.h('select',{class:'adt-select adt-select--s','aria-label':label},...options.map(item=>this.h('option',{value:item.id,text:item.label})));
    node.value=value;node.onchange=()=>change(node.value);return node;
  }
  tool(label,icon,press,on=true,reason=null){
    const node=button(this.document,{label,icon,kind:'bare',size:'s',iconOnly:true,press});if(!on)enable(node,false,reason);return node;
  }
  render(){
    const {vocabulary:V,book}=this.lab;if(!V||!book)return;
    const h=this.h.bind(this),kept=this.host.scrollTop;
    const row=(id,label,note)=>h('button',{type:'button',class:'pl-row','aria-expanded':String(this.open===id),dataset:{situation:id},onclick:()=>{
      this.open=this.open===id?null:id;this.rule=null;this.render();this.host.querySelector?.(`[data-situation="${id}"]`)?.focus?.({preventScroll:true});}},
      h('span',{text:label}),h('small',{text:note}),this.icon('down'));
    this.example.pause();
    this.host.replaceChildren(h('div',{class:'pl-groups'},...V.situations.map(spec=>{
      const entry=entryOf(book,spec.id),count=entry.rules.length;
      return h('section',{class:'pl-group'},row(spec.id,spec.label,count?`규칙 ${count}개`:actionText({action:entry.otherwise.action},V)),this.open===spec.id?this.situation(spec,entry):null);
    }),h('section',{class:'pl-group'},row('order','처리 순서',V.order_keys.find(item=>item.id===book.order.key)?.label??''),this.open==='order'?this.order():null)));
    this.host.scrollTop=kept;this.play();this.usage();
  }
  order(){
    const {vocabulary:V,book}=this.lab,h=this.h.bind(this),edit=changes=>this.lab.edit(next=>setOrder(next,changes));
    const span=numberField(this.document,{label:'함께 비교할 시간',value:book.order.window_s,min:0,max:1800,step:30,unit:'초',onChange:v=>edit({window_s:Math.min(1800,Math.max(0,v))})});
    if(book.order.key==='request'){span.input.disabled=true;span.root.toggleAttribute?.('data-off',true);span.root.title='요청 순에서는 사용 안 함';}
    return h('div',{class:'pl-group__body'},h('div',{class:'adt-line'},h('span',{text:'먼저 처리할 편'}),
      this.select('먼저 처리할 편',V.order_keys,book.order.key,key=>edit({key}))),span.root);
  }
  // An action and its limit.
  action(then,spec,label,change){
    const V=this.lab.vocabulary,h=this.h.bind(this),action=V.actions.find(item=>item.id===then.action);
    const box=h('div',{class:'pl-then',dataset:{tone:ACTION_TONES[then.action]??'plain'}},
      this.select(label,spec.actions.map(id=>V.actions.find(item=>item.id===id)??{id,label:id}),then.action,id=>change(id,undefined)));
    if(action?.limit){
      const {min,max,step,unit}=action.limit,input=h('input',{type:'number',min,max,step,placeholder:UNSET[then.action]??'없음','aria-label':action.limit.label,inputmode:'decimal'});
      input.value=then.limit??'';
      input.onchange=()=>change(then.action,input.value===''?undefined:Math.min(max,Math.max(min,Number(input.value))));
      box.append(h('label',{class:'pl-limit'},h('span',{text:'최대'}),h('span',{class:'adt-number'},input,h('em',{text:unit}))));
    }
    return box;
  }
  condition(rule,index,condition){
    const V=this.lab.vocabulary,h=this.h.bind(this),S=this.open,meta=V.conditions.find(item=>item.id===condition.field);
    const change=changes=>this.lab.edit(book=>setCondition(book,S,rule.id,index,changes));
    const field=this.select('조건',V.conditions,condition.field,id=>{const next=V.conditions.find(item=>item.id===id);
      change(next.kind==='flag'?{field:id,op:'>=',value:1}:{field:id,value:Math.min(next.max,Math.max(next.min,condition.value))});});
    const value=()=>{
      const input=h('input',{type:'number',min:meta.min,max:meta.max,step:meta.step,'aria-label':`${meta.label} 기준값`,inputmode:'decimal'});input.value=condition.value;
      input.onchange=()=>{if(input.value!=='')change({value:Math.min(meta.max,Math.max(meta.min,Number(input.value)))});};
      return h('span',{class:'adt-number'},input,h('em',{text:meta.unit}));
    };
    return h('div',{class:'pl-if'},field,h('div',{class:'pl-if__value'},...(meta.kind==='flag'
      ?[this.select(`${meta.label} 여부`,[{id:'>=',label:'예'},{id:'<',label:'아니요'}],condition.op,op=>change({op}))]
      :[value(),this.select('비교',V.operators,condition.op,op=>change({op}))]),
      rule.when.length>1?this.tool('조건 빼기','minus',()=>this.lab.edit(book=>removeCondition(book,S,rule.id,index))):null));
  }
  situation(spec,entry){
    const V=this.lab.vocabulary,h=this.h.bind(this),d=this.document,S=spec.id,samples=SAMPLES[S]??SAMPLES.other;
    const rules=entry.rules.map((rule,index)=>{
      const open=rule.id===this.rule,edit=change=>this.lab.edit(change);
      const head=h('button',{type:'button',class:'pl-rule__head','aria-expanded':String(open),onclick:()=>{this.rule=open?null:rule.id;this.render();}},
        h('i',{text:String(index+1)}),h('span',{},h('span',{text:rule.when.map(c=>conditionText(c,V)).join(', ')}),h('b',{dataset:{tone:ACTION_TONES[rule.then.action]??'plain'},text:actionText(rule.then,V)})));
      const node=h('article',{class:'pl-rule',dataset:{rule:rule.id}},head);
      if(open)node.append(h('div',{class:'pl-rule__body'},...rule.when.map((condition,at)=>this.condition(rule,at,condition)),
        rule.when.length<V.limits.conditions?button(d,{label:'조건 추가',icon:'plus',kind:'bare',size:'s',press:()=>edit(book=>addCondition(book,S,rule.id,V))}):null,
        this.action(rule.then,spec,`${index+1}번 규칙의 행동`,(action,limit)=>edit(book=>setThen(book,S,rule.id,action,limit))),
        h('div',{class:'pl-rule__tools'},h('small',{dataset:{usage:rule.id}}),
          this.tool('위로','up',()=>edit(book=>moveRule(book,S,rule.id,-1)),index>0,'첫 규칙'),
          this.tool('아래로','down',()=>edit(book=>moveRule(book,S,rule.id,1)),index<entry.rules.length-1,'마지막 규칙'),
          this.tool('규칙 삭제','trash',()=>{this.rule=null;edit(book=>removeRule(book,S,rule.id));}))));
      else node.append(h('small',{class:'pl-rule__use',dataset:{usage:rule.id}}));
      return node;
    });
    const full=entry.rules.length>=V.limits.rules;
    const add=button(d,{label:'규칙 추가',icon:'plus',kind:'soft',size:'s',press:()=>{this.rule=nextRuleId(entry);this.lab.edit(book=>addRule(book,S,V));}});
    if(full)enable(add,false,`규칙 최대 ${V.limits.rules}개`);
    return h('div',{class:'pl-group__body'},h('div',{class:'pl-example'},this.stage,
      segmented(d,{label:'예시',size:'s',full:true,value:this.sample,items:samples.map((item,index)=>({id:index,label:item.label})),onChange:index=>{this.sample=index;this.play();}}).root),
      ...rules,h('article',{class:'pl-rule pl-rule--last',dataset:{rule:'otherwise'}},h('div',{class:'adt-line'},h('span',{text:rules.length?'그 외':'행동'}),
        this.action(entry.otherwise,spec,'그 외 행동',(action,limit)=>this.lab.edit(book=>setOtherwise(book,S,action,limit)))),h('small',{class:'pl-rule__use',dataset:{usage:'otherwise'}})),add);
  }
  // The picture plays the opened rule's action, else the rule that answers in the chosen example; that rule is marked.
  play(){
    const {vocabulary:V,book}=this.lab;
    if(!this.active||!this.open||this.open==='order'||!V){this.example.pause();return;}
    const entry=entryOf(book,this.open),edited=entry.rules.find(rule=>rule.id===this.rule);
    const answer=edited?{rule:edited.id,then:edited.then}:evaluate(entry,sampleContext(this.open,this.sample));
    this.example.set(this.open,answer.then.action,actionText(answer.then,V));
    for(const node of this.host.querySelectorAll?.('.pl-rule')??[])node.dataset.answers=String(node.dataset.rule===answer.rule);
  }
  // How often each rule answered in the last run.
  usage(){
    const stats=this.lab.result?.situations.find(item=>item.id===this.open);if(!this.open||this.open==='order')return;
    const skipped=skippedByRule(this.lab.result?.events??[],this.open),texts=new Map(ruleUsage(entryOf(this.lab.book,this.open),stats).map(item=>[item.id,
      stats?[`적용 ${item.count.toLocaleString('ko-KR')}건`,skipped.get(item.id)?`실행 불가 ${skipped.get(item.id).toLocaleString('ko-KR')}건`:null].filter(Boolean).join(', '):'']));
    for(const node of this.host.querySelectorAll?.('[data-usage]')??[])node.textContent=texts.get(node.dataset.usage)??'';
  }
  destroy(){this.example.destroy();}
}
