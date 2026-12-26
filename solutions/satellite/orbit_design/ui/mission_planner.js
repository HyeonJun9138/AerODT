// Editors and comparison live only for this visit. Saved missions hold requirements,
// not server results, operations state or copies of the scenario.
import {figure} from './orbit_design_model.js';
import {drawing} from './orbit_drawings.js';
import {MISSIONS,METRICS,missionPlan,needs,planError,savedPlans,storePlans,candidates,compare,evaluate} from './mission_design.js';

const number=input=>input.value.trim()===''?NaN:Number(input.value);
const display=n=>figure(n,Number.isInteger(n)?0:1);
const unitTitle=m=>m.minimise?'작을수록 좋음':'클수록 좋음';
const dailyNote='하루 통과 시간과 접속 시간은 24시간 환산값이며 횟수와 공백은 분석 기간 기준입니다.';
const storageOf=st=>{try{return st.window?.localStorage;}catch{return null;}};
const option=(h,value,text)=>h('option',{value,text});
const own=(obj,key)=>Object.hasOwn(obj,key);

export class MissionPlanner{
  constructor(guide){
    this.guide=guide;this.studio=guide.studio;this.h=guide.h;
    this.storage=storageOf(this.studio);this.book=savedPlans(this.storage);
    this.plan=null;this.active=null;this.job=null;this.batch=null;this.cache=new Map();
    this.library=this.buildLibrary();
    this.editor=this.buildEditor();
    this.board=this.h('section',{class:'od-step od-board',hidden:true});
  }
  button(text,onclick,primary=false){
    return this.h('button',{type:'button',class:`adt-btn adt-btn--s${primary?' adt-btn--primary':''}`,text,onclick});
  }
  select(label,options,change){
    const input=this.h('select',{class:'adt-input adt-input--s','aria-label':label,onchange:()=>change(input.value)},
      ...options.map(([key,text])=>option(this.h,key,text)));
    return input;
  }
  buildLibrary(){
    const h=this.h;
    this.list=this.select('저장한 임무',[],()=>{this.remove.textContent='삭제';this.deleting=false;});
    this.load=this.button('불러오기',()=>{
      const saved=this.book[Number(this.list.value)];
      if(saved)this.guide.chooseMission(MISSIONS.find(m=>m.id===saved.source),saved);
    });
    this.remove=this.button('삭제',()=>{
      if(!this.deleting){this.deleting=true;this.remove.textContent='삭제 확인';return;}
      const next=this.book.filter((p,i)=>String(i)!==this.list.value);
      if(storePlans(this.storage,next)){this.book=next;this.drawBook();}
      else this.libraryError.textContent='이 브라우저에서 저장할 수 없습니다.';
    });
    const box=h('div',{class:'od-library'},h('div',{class:'od-line'},this.list,this.load,this.remove),
      this.libraryError=h('p',{class:'od-alert',role:'alert'}));
    this.drawBook(box);
    return box;
  }
  drawBook(box=this.library){
    this.list.replaceChildren(...this.book.map((p,i)=>option(this.h,String(i),p.name)));
    this.list.value='0';box.hidden=!this.book.length;
    this.deleting=false;this.remove.textContent='삭제';
  }
  save(){
    const p=this.plan,name=p.name.trim(),error=planError(p,this.studio.configuration);
    if(error||!name){this.message.textContent=error||'저장할 임무 이름을 입력하세요.';return;}
    const existing=this.book.some(item=>item.name===name);
    if(existing&&this.confirmName!==name){
      this.confirmName=name;this.message.textContent='같은 이름이 있습니다. 다시 저장하면 덮어씁니다.';return;
    }
    const next=[{...p,name,criteria:{...p.criteria}},...this.book.filter(item=>item.name!==name)];
    if(!storePlans(this.storage,next)){this.message.textContent='이 브라우저에서 저장할 수 없습니다.';return;}
    this.book=next;this.confirmName='';this.drawBook();
    this.message.textContent='이 브라우저에 저장했습니다. 임무에서 다시 불러올 수 있습니다.';
  }
  buildEditor(){
    const h=this.h;
    const field=(label,input)=>h('label',{class:'od-plan-field'},h('span',{text:label}),input);
    const num=(key,label,min,max,step)=>h('input',{type:'number',min,max,step,class:'adt-input adt-input--s',
      'aria-label':label,dataset:{plan:key},oninput:e=>this.update(key,number(e.target))});
    this.sites={};
    for(const [key,label] of [['target','관측 대상'],['station','지상국']]){
      const input=this.select(label,[],v=>this.setSite(key,v));
      input.dataset.plan=key;
      this.sites[key]={input,field:field(label,input)};
    }
    this.name=h('input',{class:'adt-input adt-input--s',type:'text',maxLength:50,placeholder:'임무 이름','aria-label':'임무 이름',
      oninput:()=>{this.plan.name=this.name.value;this.message.textContent='';this.confirmName='';}});
    this.saveButton=this.button('저장',()=>this.save());
    this.light=this.select('통과 시간대',[['all','주야간'],['day','주간'],['night','야간']],v=>this.update('light',v));
    this.route=this.select('지상 연결 방식',[['direct','직접 연결'],['relay','위성 중계 허용']],v=>this.update('relay',v==='relay'));
    this.add=this.select('요구사항 추가',[],key=>{
      if(!own(METRICS,key))return;
      this.plan.criteria[key]=METRICS[key].initial;this.invalidate();this.drawCriteria();
      this.inputs[key].focus?.();
    });
    this.priority=this.select('우선순위',[],v=>this.update('priority',v));
    this.start=this.button('배치 계산과 비교',()=>this.run(),true);
    return h('section',{class:'od-step od-requirements'},
      h('div',{class:'od-heading'},h('h3',{text:'임무 요구사항'}),this.title=h('strong')),
      h('div',{class:'od-line'},this.name,this.saveButton),
      this.message=h('p',{class:'od-note',role:'status'}),
      h('div',{class:'od-plan-grid'},
        this.sites.target.field,this.sites.station.field,
        this.lightField=field('통과 시간대',this.light),this.routeField=field('지상 연결 방식',this.route),
        field('위성 수 상한',this.limit=num('limit','위성 수 상한',1,120,1)),
        field('분석 기간 (시간)',this.hours=num('hours','분석 기간 (시간)',1,72,'any'))),
      h('div',{class:'od-line od-condition-head'},h('h4',{text:'충족할 조건'}),this.add),
      this.rows=h('div',{class:'od-condition-list'}),
      this.info=h('p',{class:'od-note'}),
      h('div',{class:'od-line od-priority'},h('span',{text:'충족 시 우선순위'}),this.priority),
      this.warning=h('p',{class:'od-alert',role:'alert'}),
      this.start);
  }
  setMission(source,saved){
    this.invalidate();this.confirmName='';
    const st=this.studio;
    this.plan=saved?{...saved,criteria:{...saved.criteria}}:missionPlan(source,st.configuration,st.design?.hours??24);
    const p=this.plan;
    this.name.value=p.name;this.message.textContent='';this.title.textContent=source.title;
    this.light.value=p.light;this.route.value=p.relay?'relay':'direct';
    this.limit.value=String(p.limit);this.hours.value=String(p.hours);
    for(const [key,{input}] of Object.entries(this.sites)){
      const list=st.configuration?.[key+'s']??[];
      input.replaceChildren(...list.map(t=>option(this.h,t.id,t.name??t.id)));
      if(!list.some(item=>item.id===p[key])){
        input.append(option(this.h,'','다시 선택'));p[key]='';
      }
      input.value=p[key];
    }
    this.drawCriteria();
  }
  drawCriteria(){
    const h=this.h,p=this.plan,keys=Object.keys(p.criteria);
    this.inputs={};
    this.rows.replaceChildren(...keys.map(key=>{
      const m=METRICS[key];
      const input=this.inputs[key]=h('input',{class:'adt-input adt-input--s',type:'number',min:0,max:m.max,step:m.integer?1:'any',
        title:`0 ~ ${m.max}`,'aria-label':m.label,dataset:{criterion:key},oninput:()=>{
          p.criteria[key]=number(input);this.invalidate();
          input.setAttribute('aria-invalid',String(!input.value||input.validity?.valid===false));
        }});
      input.value=String(p.criteria[key]);
      const remove=this.button('×',()=>{delete p.criteria[key];this.invalidate();this.drawCriteria();this.add.focus?.();});
      remove.title='조건 삭제';remove.setAttribute('aria-label',m.label+' 삭제');
      return h('div',{class:'od-condition'},h('span',{text:m.label}),h('strong',{text:m.minimise?'≤':'≥'}),
        input,h('small',{text:m.unit}),remove);
    }));
    const available=Object.keys(METRICS).filter(key=>!keys.includes(key));
    this.add.replaceChildren(option(h,'','＋ 조건 추가'),...available.map(key=>option(h,key,METRICS[key].label)));
    this.add.hidden=!available.length;this.add.value='';
    if(!keys.includes(p.priority))p.priority='fleet';
    this.priority.replaceChildren(option(h,'fleet','최소 위성 수'),...keys.map(key=>option(h,key,METRICS[key].short+(METRICS[key].minimise?' 최소화':' 최대화'))));
    this.priority.value=p.priority;
    for(const key of ['target','station'])this.sites[key].field.hidden=!needs(p,key);
    this.lightField.hidden=!needs(p,'target');this.routeField.hidden=!keys.includes('wait');
    this.info.textContent=keys.includes('wait')?'관측 시작부터 선택한 지상국으로 경로가 처음 열릴 때까지 계산합니다. 파일 전송 시간은 제외합니다.':
      '상한 안에서 기본 배치의 위성 수를 줄입니다. 근접 편대는 4기로 고정됩니다.';
    const key=needs(p,'target')?'target':needs(p,'station')?'station':null;
    if(!this.guide.siteKey||!needs(p,this.guide.siteKey))this.guide.siteKey=key;
    this.validate();
    if(this.guide.mission){this.guide.paintSummary();this.studio.showFrame();}
  }
  validate(){
    if(!this.plan)return false;
    const reason=planError(this.plan,this.studio.configuration);
    this.warning.textContent=reason;
    this.start.disabled=!!reason||!this.studio.design?.valid;
    this.start.title=reason||(!this.studio.design?.valid?'입력 확인 필요':'');
    return !this.start.disabled;
  }
  update(key,value){
    this.plan[key]=value;this.invalidate();
  }
  setSite(key,id){
    if(!this.plan||!own(this.sites,key)||this.plan[key]===id)return;
    this.sites[key].input.value=id;this.update(key,id);
    this.guide.focusSite(key,id);
  }
  invalidate(){
    this.clearComparison();this.active=null;this.confirmName='';
    this.message.textContent='';this.validate();
  }
  clearComparison(){
    this.stop();this.batch=null;this.selected=null;this.board.hidden=true;this.board.replaceChildren();
    if(this.studio.preview)this.studio.previewCandidate(null);
  }
  context(){
    const {configuration,design}=this.studio;
    return JSON.stringify([design.stations,configuration.targets,configuration.scenario,configuration.parameters]);
  }
  syncDesign(){
    // A tuned shell can be compared with the original shortlist. Station edits
    // and a different scenario make every result in the shortlist out of date.
    if((this.batch||this.job)&&this.comparedContext!==this.context())this.clearComparison();
    const {configuration}=this.studio;
    if(this.previewPlan&&planError(this.previewPlan,configuration))this.active=this.previewPlan=null;
  }
  stop(){
    if(this.job){this.job.abort();this.job=null;this.board.hidden=true;}
  }
  get comparing(){return this.guide.step===2&&!this.board.hidden;}
  remember(key,result){
    this.cache.set(key,result);
    while(this.cache.size>8)this.cache.delete(this.cache.keys().next().value);
  }
  async run(){
    const st=this.studio;
    if(!st.active||!this.plan||!this.validate())return;
    this.clearComparison();this.comparedContext=this.context();
    const job=this.job=new AbortController(),p=this.plan;
    const entries=candidates(st.configuration,st.design,p);
    this.board.hidden=false;st.confirming=null;this.guide.go(2);
    const h=this.h,bar=h('progress',{max:entries.length,value:0}),label=h('strong',{role:'status'});
    this.board.replaceChildren(h('h3',{text:'배치별 궤도 계산'}),label,bar,
      h('p',{class:'od-note',text:'같은 시각과 기간, 지상국 조건으로 각 후보를 분석합니다.'}),
      this.button('계산 중지',()=>this.guide.go(1)));
    // Bound the server load. A failed candidate need not invalidate the other measurements.
    for(const [i,entry] of entries.entries()){
      if(this.job!==job||!st.active)return;
      label.replaceChildren(h('span',{text:entry.title}),h('span',{text:`  ${i+1} / ${entries.length}`}));
      const key=JSON.stringify(entry.body);
      try{
        const result=key===st.analysed&&st.result?st.result:this.cache.get(key)??await st.calculate(entry.body,job.signal);
        if(this.job!==job||!st.active)return;
        if(!result?.constellation||result.constellation.satellites!==entry.total)throw new Error('배치 계산 결과를 확인할 수 없습니다.');
        if(entry.body.opportunity&&!result.opportunity)throw new Error('시간대와 연결 대기 계산에는 최신 서버가 필요합니다.');
        entry.result=result;this.remember(key,result);
      }catch(error){entry.error=error.message||'분석 실패';}
      if(this.job!==job||!st.active)return;
      bar.value=i+1;
    }
    this.job=null;this.batch=compare(p,entries);
    this.inspect(this.batch.best??this.batch.rows.find(r=>r.score)??this.batch.rows[0]);
  }
  inspect(row){
    const h=this.h,p=this.plan,{rows,recommended,best}=this.batch;
    this.selected=row;
    const badge=recommended?'추천 배치':best?'가장 근접한 배치':'충족 배치 없음';
    const lead=h('div',{class:'od-lead',dataset:{met:String(!!recommended)}},
      h('strong',{text:badge}),best?h('b',{text:best.title}):null,
      best?h('span',{text:`${best.score.passed} / ${best.score.checks.length} 충족`}):null);
    const priority=p.priority==='fleet'?'최소 위성 수':METRICS[p.priority].short;
    const reason=recommended?h('p',{class:'od-note'},h('span',{text:'조건을 모두 충족한 후보 중 우선순위로 선택했습니다.'}),
      ' ',h('strong',{text:priority}),p.priority==='fleet'?'':METRICS[p.priority].minimise?' ↓':' ↑'):
      h('p',{class:'od-note',text:best?'모든 조건을 충족한 배치가 없습니다. 충족 개수와 부족한 정도를 비교했습니다.':'위성 수 상한과 계산 상태를 확인하세요.'});
    const table=h('table',{class:'od-matrix','aria-label':'배치별 요구사항 비교'},
      h('thead',{},h('tr',{},h('th',{scope:'col',text:'배치'}),...rows.map(r=>{
        const button=h('button',{type:'button','aria-pressed':String(row===r),dataset:{candidate:r.id},onclick:()=>{
          this.inspect(r);this.board.querySelector(`[data-candidate="${r.id}"]`)?.focus?.({preventScroll:true});
        }},r.id==='current'&&r.shell.layout==='orbits'?null:drawing(this.guide.svg,r.id,r.shell),h('span',{text:r.title}));
        return h('th',{scope:'col',dataset:{chosen:String(row===r)}},button);
      }))),
      h('tbody',{},this.matrixRow('위성 수',`≤ ${p.limit}`,r=>[r.total,r.total<=p.limit]),
        ...Object.keys(p.criteria).map((key,i)=>{
          const m=METRICS[key];
          return this.matrixRow(m.short,`${m.minimise?'≤':'≥'} ${p.criteria[key]}${m.unit==='회'?'':' '+m.unit}`,r=>{
            const check=r.score?.checks[i];return [check?.value,check?.met];
          });
        }),
        this.matrixRow('판정','',r=>[r.error?'계산 실패':!r.score.eligible?'상한 초과':r.score.complete?'충족':'미달',r.score?.complete])));
    const detail=h('div',{class:'od-choice'},h('div',{class:'od-heading'},h('h4',{text:row.title}),
      h('strong',{text:`${row.total}기`})));
    if(row.shell.layout!=='orbits')detail.append(h('div',{class:'od-geometry'},
      h('span',{text:`${row.shell.planes}면 × ${row.shell.per_plane}기`}),
      h('span',{text:`${row.shell.altitude_km} km`}),h('span',{text:`${row.shell.inclination_deg}°`})));
    if(row.error)detail.append(h('p',{class:'od-alert',text:row.error}));
    else{
      if(!row.score.eligible)detail.append(h('p',{class:'od-note',text:'위성 수 상한 초과'}));
      for(const check of row.score.checks.filter(c=>!c.met)){
        const m=METRICS[check.key];
        detail.append(h('p',{class:'od-shortfall'},h('span',{text:m.short}),' ',
          check.value===null?h('span',{text:check.key==='wait'&&row.result.opportunity?.unresolved?'분석 종료까지 연결되지 않은 관측이 있습니다.':'유효한 기회 없음'}):
          h('span',{},h('b',{text:display(check.deficit)}),' ',h('span',{text:m.unit==='%'?'퍼센트포인트':m.unit}),' ',h('span',{text:m.minimise?'초과':'부족'}))));
      }
      const use=this.button(row===recommended?'추천 배치로 조정':'선택 배치로 조정',()=>this.use(row),true);
      use.dataset.use=row.id;detail.append(use);
    }
    const errors=rows.filter(r=>r.error);
    const context=Object.keys(this.sites).filter(key=>needs(p,key))
      .map(key=>this.studio.configuration[key+'s']?.find(item=>item.id===p[key])?.name??p[key]);
    if(needs(p,'target'))context.push({all:'주야간',day:'주간',night:'야간'}[p.light]);
    if(own(p.criteria,'wait'))context.push(p.relay?'위성 중계 허용':'직접 연결');
    this.board.replaceChildren(h('div',{class:'od-heading'},h('h3',{text:'배치 비교'}),h('strong',{text:`${p.hours}시간 분석`})),
      h('div',{class:'od-geometry'},...context.map(text=>h('span',{text}))),
      lead,reason,h('div',{class:'od-table-wrap'},table),detail,
      ...(p.hours!==24&&('duration' in p.criteria||'contact' in p.criteria)?[h('p',{class:'od-note',text:dailyNote})]:[]),
      ...(errors.length?[h('p',{class:'od-alert',text:'계산에 실패한 배치는 추천에서 제외했습니다.'})]:[]),
      h('div',{class:'od-actions'},this.button('요구사항 변경',()=>this.guide.go(1)),this.button('다시 비교',()=>this.run())));
    this.studio.previewCandidate(row);
  }
  matrixRow(label,unit,cell){
    const h=this.h;
    return h('tr',{},h('th',{scope:'row'},h('span',{text:label}),h('small',{text:unit})),
      ...this.batch.rows.map(row=>{
        const [value,ok]=cell(row);
        return h('td',{dataset:{chosen:String(this.selected===row),met:String(!!ok)}},
          typeof value==='number'?h('span',{},h('small',{text:ok?'✓':'×'}),' ',h('b',{text:display(value)})):h('span',{text:value??'—'}));
      }));
  }
  use(row){
    if(!this.batch?.rows.includes(row)||!row.result)return;
    this.previewPlan=this.active={...this.plan,criteria:{...this.plan.criteria}};
    this.studio.inputs.hours.value=String(this.plan.hours);
    this.guide.write(row.shell,0);
    this.guide.go(this.guide.state()?3:4);
  }
  paintScore(current){
    const st=this.studio,box=this.guide.score;
    box.hidden=!this.active||!current||st.design?.hours!==this.active.hours;
    if(box.hidden)return;
    const score=evaluate(this.active,st.result,st.design.total),h=this.h;
    const missing=score.checks.filter(c=>!c.met);
    box.replaceChildren(h('strong',{text:`${score.passed} / ${score.checks.length} 충족`}),
      ...(!score.eligible?[h('span',{text:'위성 수 상한 초과'})]:[]),
      ...missing.map(c=>h('span',{text:METRICS[c.key].short,title:unitTitle(METRICS[c.key])})));
    box.dataset.met=String(score.complete);
  }
}
