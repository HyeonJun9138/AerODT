// A flight test's results: its cases, the figures of the one chosen, the graph sheets of the record (flight_analysis.js),
// and one figure across every case. Cases ticked for comparison share the graphs and the figures table.
import {API, askUnder, request, number} from './ui_kit.js';
import {PALETTE, barPlot} from './series_plot.js';
import {FlightAnalysis} from './flight_analysis.js';
import {comparisonCsv, fullTestFile, saveResultFile} from './result_exports.js';

const MAX_COMPARED = 6;
const MAX_RECORDS = 12, MAX_SERIES_BYTES = 64 * 1024 * 1024;

// Only describe inputs that distinguish the cases. Never interpret a missing
// measurement as calm air, zero altitude or a passed test.
function windChanges(item, english) {
  const count = item?.wind_change_count;
  if (!count) return '';
  return english ? 'Wind changed ' + count + (count === 1 ? ' time' : ' times') : '비행 중 바람 변경 ' + count + '회';
}

export function conditionNotes(cases, english=false) {
  const fields=[
    ['wind.speed_mps','풍속','Wind','m/s'], ['wind.from_deg','풍향','From','°'],
    ['plan.cruise_altitude_m','순항 고도','Cruise','m'], ['plan.cruise_speed_mps','순항 속도','Speed','m/s'],
    ['plan.transition_altitude_m','전환 고도','Transition','m'], ['plan.arrival_altitude_m','착륙 고도','Arrival','m'],
    ['plan.hover_s','정지 비행','Hover','s'], ['plan.height_change_m','고도 변화','Height change','m'],
  ].map(([path,...words])=>[...path.split('.'),...words])
    .filter(([source,key])=>new Set(cases.map(item=>item[source]?.[key]).filter(Number.isFinite)).size>1);
  return cases.map(item=>fields.flatMap(([source,key,ko,en,unit])=>{
    const value=item[source]?.[key];
    if(!Number.isFinite(value) || (key==='from_deg'&&item.wind.speed_mps===0))return [];
    if(key==='speed_mps' && value===0)return [english?'Calm':'무풍'];
    return [(english?en:ko)+' '+value+(unit==='°'?'':' ')+unit];
  }).concat(windChanges(item, english)).filter(Boolean).join(', '));
}

export function measurementChange(value,baseline,decimals,unit) {
  if(!Number.isFinite(value)||!Number.isFinite(baseline))return '—';
  const difference=Number((value-baseline).toFixed(decimals));
  return (difference>0?'+':'')+number(difference||0,decimals)+(unit?' '+unit:'');
}

const phaseWords={
  conversion:['순항 전환','Transition to cruise'],
  reconversion:['착륙 전환','Transition to landing'],
};
const phaseMetrics={
  time_s:['전환 시간','Duration'],distance_m:['전환 거리','Distance'],
  height_error_m:['최대 고도 오차','Max altitude error'],height_change_m:['고도 변화','Altitude change'],
  pitch_max_deg:['최대 피치','Max pitch'],pitch_min_deg:['최소 피치','Min pitch'],
  alpha_max_deg:['최대 받음각','Max angle of attack'],alpha_min_deg:['최소 받음각','Min angle of attack'],
};

export function caseOutcome(item, jobStatus) {
  if(item.failure==='stopped'||(item.status==='running'&&['interrupted','stopped'].includes(jobStatus)))return '중단';
  if(item.status==='error')return '계산 오류';
  if(item.status==='running')return '진행 중';
  if(item.status!=='done')return '미실행';
  return item.outcome==='passed'?'통과':'실패';
}

// The server retries unfinished cases and flights explicitly stopped by the user.
const remaining = test=>test.cases.filter(c=>c.status!=='done'||c.failure==='stopped').map(c=>c.index);

export class TestResults {
  constructor({kit, window, studio}) {
    Object.assign(this, {kit, window, studio});
    const record = studio.catalog.test.record;
    this.columns = new Map(record.columns.map(column => [column.id, column]));
    this.groups = record.groups; this.metricGroups = record.metric_groups;
    this.metricInfo = new Map((record.metrics ?? []).map(field => [field.id, field]));
    this.stageNames = Object.fromEntries(record.stages.map(item => [item.id, kit.name(item)]));
    this.records = new Map(); this.plots = [];
    this.reads = new Map();
    this.tab = 'figures';
    this.exportFormat = 'json';
    this.analysis = new FlightAnalysis({kit, window, columns: this.columns, groups: this.groups, stageNames: this.stageNames,
      route: studio.catalog.test.route});
  }

  render(testId, finishing) {
    const kit = this.kit;
    this.clearPlots();
    this.resetReads();
    this.root = kit.el('div', 'fs-results');
    if (this.testId !== testId) {
      this.cancelExport();
      this.testId = testId; this.test = null; this.records.clear(); this.selected = null; this.compared = new Set();
    }
    this.root.append(this.loader('시험 결과 불러오는 중'));
    void this.load(finishing);
    return this.root;
  }

  loader(text) {
    const kit = this.kit, node = kit.el('div', 'adt-loader');
    const mark = kit.el('span', 'adt-loader__mark'); mark.append(kit.icon('chart', 48) ?? '');
    node.append(mark, kit.el('p', 'adt-loader__label', text), kit.el('span', 'adt-loader__bar'));
    return node;
  }

  async load(finishing) {
    const root = this.root, {signal} = this.readControl;
    let test;
    try {
      const read = () => request(this.window, `/tests/${this.testId}`, {signal});
      test = await read();
      // A visual flight's final write can outlive the socket. Wait for that
      // case alone. Later repeats legitimately remain pending.
      if (Number.isInteger(finishing)) {
        for (const delay of [50,100,200,400,800,1000]) {
          if (test.cases.find(item => item.index === finishing)?.status !== 'pending') break;
          await new Promise(resolve => this.window.setTimeout(resolve,delay));
          if (signal.aborted || root !== this.root) return;
          test = await read();
        }
      }
    }
    catch (error) {if (root === this.root) root.replaceChildren(this.kit.el('p', 'adt-empty', error.message)); return;}
    if (root !== this.root) return;
    this.test = test;
    this.analysis.route = test.route ?? this.studio.catalog.test.route;
    const done = this.test.cases.filter(item => item.status === 'done');
    if (this.selected == null || !done.some(item => item.index === this.selected)) this.selected = done[0]?.index ?? null;
    this.compared=new Set([...this.compared].filter(i=>done.some(c=>c.index===i)));
    if(this.selected!=null)this.prefer(this.selected);
    this.paint();
  }

  prefer(index) {
    const rest=this.compared.size<=1?[]:[...this.compared].filter(i=>i!==index);
    this.compared=new Set([index,...rest.slice(0,MAX_COMPARED-1)]);
    this.selected=index;
  }

  resetReads() {
    this.readControl?.abort();
    this.readControl=new this.window.AbortController();
    this.reads.clear();this.records.clear();this.cacheBytes=0;
    this.analysis.primary=null;this.analysis.records=[];
  }

  async record(index) {
    if(this.records.has(index)){
      const row=this.records.get(index);
      this.records.delete(index);this.records.set(index,row);
      return row;
    }
    if(this.reads.has(index))return this.reads.get(index);
    const id=this.testId, {signal}=this.readControl;
    const job=request(this.window, `/tests/${id}/cases/${index}`,{signal}).then(raw=>{
      const at = Object.fromEntries(raw.columns.map((name, i) => [name, i]));
      // A record kept before a column was added has none of it.
      raw.has = name => name in at;
      raw.series = name => (raw.cache ??= new Map()).get(name) ?? raw.cache.set(name, raw.rows.map(row => row[at[name]])).get(name);
      // Reserve space for both the rows and their lazy column copies. This is
      // an estimate for numeric series, not a claim about the browser heap.
      raw.seriesBudget=raw.rows.length*(64+16*raw.columns.length);
      if(!signal.aborted && this.testId===id && raw.seriesBudget<=MAX_SERIES_BYTES){
        while(this.records.size && (this.records.size>=MAX_RECORDS || this.cacheBytes+raw.seriesBudget>MAX_SERIES_BYTES)){
          const key=this.records.keys().next().value;
          this.cacheBytes-=this.records.get(key).seriesBudget;
          this.records.delete(key);
        }
        this.records.set(index,raw);this.cacheBytes+=raw.seriesBudget;
      }
      return raw;
    });
    this.reads.set(index,job);
    try{return await job;}finally{if(this.reads.get(index)===job)this.reads.delete(index);}
  }

  clearPlots() {for (const stop of this.plots.splice(0)) stop(); this.analysis?.clear();}
  leave() {this.cancelExport(); this.root = this.view = null; this.clearPlots();this.resetReads();}

  cancelExport() {
    if (!this.exportJob) return;
    this.exportJob.control.abort(); this.exportJob = null;
    this.updateExportTools();
  }

  updateExportTools() {
    const job = this.exportJob;
    this.exportButton.disabled = this.formatSelect.disabled = Boolean(job);
    this.exportProgress.textContent = job ? (job.done === job.total ? '파일 만드는 중' : `${job.done} / ${job.total}`) : '';
    this.exportProgress.hidden = !job;
  }

  async saveAll() {
    if (this.exportJob) return;
    const id = this.testId, format = this.exportFormat;
    const job = {control: new this.window.AbortController(), done: 0, total: this.test.cases.length};
    this.studio.note();
    this.exportJob = job; this.updateExportTools();
    try {
      const file = await fullTestFile(this.window, id, this.studio.catalog.test.record, format, job.control.signal, (done, total) => {
        if (this.exportJob === job) {Object.assign(job, {done, total}); this.updateExportTools();}
      });
      if (this.exportJob === job) saveResultFile(this.kit, this.window, id + '-all.' + format, file);
    } catch (error) {
      if (this.exportJob === job) this.studio.note(error.message, true);
    } finally {
      if (this.exportJob === job) {this.exportJob = null; this.updateExportTools();}
    }
  }

  paint(focusIndex=null,checkbox=false) {
    const scroll=this.root.querySelector('.fs-cases')?.scrollTop??0;
    let focusTarget;
    const kit = this.kit, test = this.test;
    this.clearPlots();
    const counts=new Map();
    for(const item of test.cases){
      const name=caseOutcome(item,test.status);
      counts.set(name,(counts.get(name)??0)+1);
    }
    const waiting=remaining(test);
    const multiple=test.cases.length>1;
    const comparable=test.cases.filter(item=>item.status==='done').length>1;
    if(!comparable && this.tab==='compare')this.tab='figures';
    // The head: what was flown, and the downloads.
    const head = kit.el('header', 'fs-results__head');
    const title = kit.el('div', 'fs-results__title');
    title.append(kit.el('h2', null, test.name));
    for(const [label,tone] of [['통과','ok'],['실패','danger'],['중단','caution'],['계산 오류','danger'],['미실행','idle'],['진행 중','idle']]){
      if(counts.has(label))title.append(kit.chip(label+' '+counts.get(label),tone));
    }
    const model = this.studio.catalog.models.find(item => item.id === test.model)?.name ?? test.model;
    const route = this.analysis.route;
    const meta = [model, test.controller?.name || '기본 제어기'];
    if(!multiple && test.cases.length)meta.push(test.cases[0].label);
    if(!multiple && test.cases[0]?.wind_change_count)meta.push(windChanges(test.cases[0],kit.english));
    if (route?.destination_name) meta.unshift(route.origin_name + ' 출발', route.destination_name + ' 도착');
    const context=kit.el('span','fs-results__meta',meta.join(', '));
    if(test.receipt?.aero_name)context.title='AeroDB '+test.receipt.aero_name;
    title.append(context);
    const tools = kit.el('div', 'fs-results__tools');
    if(waiting.length && test.status!=='running')tools.append(kit.button(`남은 시험 ${waiting.length}건 계산`,
      ()=>void this.resume(waiting),{icon:'play',title:'대상 '+waiting.map(i=>i+1).join(', ')+'번'}));
    const selectedCsv = kit.button(multiple?'선택 시험 CSV':'시간별 데이터 CSV', () => kit.download(`${API}/tests/${test.id}/cases/${this.selected}/csv`), {icon: 'download', title: '선택한 시험의 시간 기록 전체'});
    selectedCsv.disabled = this.selected == null;
    const all = kit.el('div', 'fs-results__export'); all.setAttribute('role', 'group'); all.setAttribute('aria-label', '전체 데이터 저장');
    this.formatSelect = kit.select([['json', '전체 기록 JSON'], ['csv', '전체 시계열 CSV']], this.exportFormat,
      value => {this.exportFormat = value;}, {label: '전체 데이터 파일 형식'});
    this.exportButton = kit.button('전체 데이터 저장', () => void this.saveAll(), {icon: 'download'});
    this.exportProgress = kit.el('output', 'fs-results__progress'); this.exportProgress.setAttribute('aria-live', 'polite');
    all.append(this.formatSelect, this.exportButton);
    this.updateExportTools();
    const files = kit.el('details','fs-files');
    const summary = kit.el('summary','adt-btn adt-btn--s');
    summary.append(kit.icon('download') ?? '',kit.el('span',null,'결과 관리'),kit.icon('down',14) ?? '');
    const choices=kit.el('div','fs-files__options');
    choices.append(all,kit.button('요약 CSV', () => kit.download(`${API}/tests/${test.id}/summary.csv`),
      {icon: 'download', title: '모든 시험의 조건과 지표'}));
    choices.append(selectedCsv);
    const discard=kit.button('시험 삭제', () => {files.open=false;void this.remove(summary);}, {icon: 'trash',kind: 'quiet',title: '이 시험과 기록 삭제'});
    choices.append(discard);
    files.append(summary,choices);
    files.onkeydown=event=>{
      if(event.key!=='Escape'||!files.open)return;
      event.preventDefault();event.stopPropagation();
      files.open=false;summary.focus();
    };
    files.onfocusout=event=>{
      if(event.relatedTarget&&!files.contains(event.relatedTarget))files.open=false;
    };
    this.root.onpointerdown=event=>{if(files.open&&!files.contains(event.target))files.open=false;};
    tools.append(this.exportProgress,files);
    head.append(title, tools);
    // Left: the cases. Right: the chosen case in three views.
    const list = kit.el('div', 'fs-cases'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', '시험 목록');
    const order = [...this.compared];
    const differences=conditionNotes(test.cases,kit.english);
    if (multiple) for (const [positionInTest,item] of test.cases.entries()) {
      const row = kit.el('div', 'fs-case');
      row.setAttribute('role', 'option'); row.tabIndex = 0;
      row.setAttribute('aria-selected', String(item.index === this.selected));
      row.dataset.state = item.status === 'done' ? item.outcome : item.status;
      const badge = kit.el('span', 'fs-case__n', String(item.index + 1));
      const position = order.indexOf(item.index);
      if (position >= 0) badge.style.setProperty('--tone', PALETTE[position % PALETTE.length]);
      badge.dataset.compared = String(position >= 0);
      const body = kit.el('span', 'fs-case__body');
      const outcome=caseOutcome(item,test.status);
      const state=outcome==='실패'?['실패',this.stageNames[item.failed_stage],item.failure_name].filter(Boolean).join(' / '):outcome;
      if(outcome==='중단')row.dataset.state='stopped';
      body.append(kit.el('strong', null, item.label), kit.el('small', null, state + (item.metrics?.flight_time_s != null ? `, ${number(item.metrics.flight_time_s, 0)} 초` : '')));
      if(differences[positionInTest]){
        const context=kit.el('span','fs-case__changes',differences[positionInTest]);
        context.title=differences[positionInTest];
        body.append(context);
      }
      const tick = kit.el('input', 'fs-case__tick'); tick.type = 'checkbox'; tick.title = '그래프와 지표에 함께 표시';
      if(item.index===focusIndex)focusTarget=checkbox?tick:row;
      tick.setAttribute('aria-label', `${item.index + 1}번 시험 비교`);
      tick.checked = this.compared.has(item.index); tick.disabled = item.status !== 'done';
      tick.onclick = event => event.stopPropagation();
      tick.onchange = () => {
        if (tick.checked) {if (this.compared.size >= MAX_COMPARED) {tick.checked = false; return;} this.compared.add(item.index);}
        else if (this.compared.size > 1) this.compared.delete(item.index); else tick.checked = true;
        if (!this.compared.has(this.selected)) this.selected = [...this.compared][0];
        this.paint(item.index,true);
      };
      const pick = () => {
        if (item.status !== 'done') return;
        // Choosing a case shows it alone unless several are being compared, when it joins them.
        this.prefer(item.index);this.paint(item.index);
      };
      row.onclick = pick; row.onkeydown = event => {
        if(event.target!==tick && (event.key==='Enter'||event.key===' ')){event.preventDefault();pick();}
      };
      row.append(badge, body, tick);
      list.append(row);
    }
    const views = [{id:'figures',name:'비행 지표'}, {id:'graphs',name:'그래프 분석',
      tip:'자세 추종, 제어 출력, 로터, 배터리 등 묶음 그래프'}];
    if(comparable)views.push({id:'compare',name:'조건 비교',tip:'한 지표를 모든 시험에 걸쳐 비교'});
    const tabs=kit.seg(views,this.tab,value=>{
      this.tab=value;this.paint();
      this.root.querySelector('.fs-results__bar')?.querySelector('[aria-pressed=true]')?.focus?.({preventScroll:true});
    },'결과 보기');
    this.view = kit.el('div', 'fs-results__view');
    const main = kit.el('div', 'fs-results__main');
    const bar = kit.el('div', 'fs-results__bar');
    this.readout = kit.el('span', 'fs-results__readout');
    bar.append(tabs, this.readout);
    main.append(bar, this.view);
    const body = kit.el('div', 'fs-results__body');
    if(multiple)body.append(list);
    else{
      body.dataset.single='true';
      const item=test.cases[0];
      if(item?.failure_name)bar.append(kit.el('span','fs-results__issue',
        [this.stageNames[item.failed_stage],item.failure_name].filter(Boolean).join(', ')));
    }
    body.append(main);
    this.root.replaceChildren(head, body);
    list.scrollTop=scroll;
    focusTarget?.focus?.({preventScroll:true});
    if (this.selected == null) {this.view.append(kit.el('p', 'adt-empty', '완료된 시험 없음')); return;}
    if (this.tab === 'figures') void this.paintFigures();
    else if (this.tab === 'graphs') void this.paintGraphs();
    else this.paintCompare();
  }

  async resume(indices) {
    const id=this.testId,root=this.root;
    if(this.resuming)return;
    this.resuming=true;
    try{
      const latest=await request(this.window,`/tests/${id}`,{signal:this.readControl.signal});
      if(root!==this.root||this.testId!==id)return;
      if(latest.status==='running'||remaining(latest).join(',')!==indices.join(',')){
        this.studio.note('계산 대상 변경, 최신 목록 확인 필요',true);
        await this.load();return;
      }
      await this.studio.computeRest();
    }catch(error){if(root===this.root)this.studio.note(error.message,true);}
    finally{this.resuming=false;}
  }

  ask(anchor, asks) {return askUnder(this.studio.root, anchor, asks);}
  async remove(anchor) {
    const id=this.testId,root=this.root;
    if(this.removing)return;
    const answer=await this.ask(anchor,{text:`시험과 기록 ${this.test.cases.length}건 영구 삭제`,
      answers:[['삭제',null,true],['취소']]});
    if(answer!==0||root!==this.root||id!==this.testId)return;
    this.removing=true;
    try {await request(this.window, `/tests/${id}`, {method: 'DELETE'});}
    catch (error) {if(root===this.root)this.studio.note(error.message, true); return;}
    finally{this.removing=false;}
    if(root!==this.root||id!==this.testId||id!==this.studio.testId)return;
    this.studio.testId = null; this.testId = null;
    await this.studio.loadRecent();
    this.studio.showList();
  }

  // A summary already has every measured value. Older servers and retired
  // metric IDs carry the descriptions only inside the archived flight.
  async figures(index) {
    const item=this.test.cases.find(row=>row.index===index);
    const values=item?.metrics, keys=Object.keys(values??{});
    if(!keys.length || !keys.every(key=>this.metricInfo.has(key)))return this.record(index);
    const metrics=[];
    for(const field of this.metricInfo.values()){
      if(Object.hasOwn(values,field.id))metrics.push({...field,value:values[field.id]});
    }
    return {metrics,failure:item.failure};
  }

  readError(again) {
    const kit=this.kit, row=kit.el('div','fs-retry');
    row.setAttribute('role','alert');
    row.append(kit.el('p',null,'선택한 시험 기록 불러오기 실패'),
      kit.button('다시 시도',again));
    return row;
  }

  highlights(metrics) {
    const kit=this.kit, lead=kit.el('dl','fs-highlights');
    const featured=['flight_time_s','distance_km','energy_kwh','pad_error_m'];
    for(const id of featured) {
      const metric=metrics.find(m=>m.id===id);
      if(!metric)continue;
      const cell=kit.el('div'), value=kit.el('dd');
      value.append(kit.el('strong',null,number(metric.value,metric.decimals)));
      if(Number.isFinite(metric.value))value.append(kit.el('small',null,metric.unit));
      cell.append(kit.el('dt',null,kit.name(metric)),value);
      lead.append(cell);
    }
    return {lead,featured};
  }

  // The figures of the compared cases, a column each.
  async paintFigures() {
    const kit = this.kit, view = this.view, cases = [...this.compared];
    const records = await Promise.all(cases.map(index => this.figures(index).catch(() => null)));
    if (view !== this.view) return;
    const rows=records.filter(record=>record?.metrics?.length);
    const retry=this.readError(()=>void this.paintFigures());
    if(!rows.length){view.replaceChildren(retry);return;}
    const fields=new Map();
    for(const record of rows)for(const metric of record.metrics)fields.set(metric.id,metric);
    const summary=cases.length===1?this.highlights([...fields.values()]):null;
    const wrap = kit.el('div', 'fs-figures');
    wrap.dataset.columns=String(cases.length);
    for (const group of this.metricGroups) {
      const table = kit.el('table', 'fs-figtable');
      const heading=phaseWords[group.id]?.[kit.english?1:0]??kit.name(group);
      const head = kit.el('tr'); head.append(kit.el('th', null, heading));
      cases.forEach((index, at) => {
        const th = kit.el('th', null, cases.length > 1 ? (kit.english ? `#${index+1}` : `${index + 1}번`) : '');
        if (cases.length > 1) th.style.setProperty('--tone', PALETTE[at % PALETTE.length]);
        head.append(th);
      });
      const thead = kit.el('thead'); thead.append(head);
      const tbody = kit.el('tbody');
      // A quantity that none of these flights has is no row.
      const known=id=>records.some(record=>Number.isFinite(record?.metrics?.find(item=>item.id===id)?.value));
      const metrics=[...fields.values()].filter(metric=>metric.group===group.id&&!summary?.featured.includes(metric.id)&&known(metric.id));
      if(!metrics.length)continue;
      for (const metric of metrics) {
        const tr = kit.el('tr');
        const short=phaseWords[group.id] && phaseMetrics[metric.id.slice(group.id.length+1)];
        const name=kit.el('th',null,short?.[kit.english?1:0]??kit.name(metric));
        if(short)name.title=kit.name(metric);
        tr.append(name);
        for (const record of records) {
          const value = record?.metrics?.find(item => item.id === metric.id)?.value;
          const td = kit.el('td');
          td.append(kit.el('strong', null, number(value, metric.decimals)));
          if(Number.isFinite(value))td.append(kit.el('small', null, ' ' + metric.unit));
          tr.append(td);
        }
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
    }
    view.replaceChildren(wrap);
    if(summary?.lead.children.length)view.prepend(summary.lead);
    if(rows.length!==cases.length)view.prepend(retry);
    if (records[cases.indexOf(this.selected)]?.failure === 'power_limit' && this.test.model === 'kp2c_v21') {
      view.prepend(kit.el('p', 'fs-results__meta', '접지 직전 8초, 모터 3개 이상 출력 한계, ‘KP-2C 절전 비행’ 선택 시 착륙 전력 절약'));
    }
  }

  // The graph sheets of the compared cases (flight_analysis.js).
  async paintGraphs() {
    const view = this.view, cases = [...this.compared];
    if(cases.some(index=>!this.records.has(index)))view.replaceChildren(this.loader('그래프 불러오는 중'));
    const records = await Promise.all(cases.map(index => this.record(index).catch(() => null)));
    if (view !== this.view) return;
    if(!records[cases.indexOf(this.selected)]){
      view.replaceChildren(this.readError(()=>void this.paintGraphs()));
      return;
    }
    this.analysis.render(view, {records, cases, selected: this.selected, readout: this.readout, testId: this.testId});
  }

  // One figure across every case that was flown.
  paintCompare() {
    const kit = this.kit, test = this.test, view = this.view;
    const done = test.cases.filter(item => item.status === 'done');
    const names = new Map(this.metricInfo);
    for (const record of this.records.values()) for (const metric of record.metrics) names.set(metric.id, metric);
    const keys = [...new Set(done.flatMap(item => Object.keys(item.metrics ?? {})))];
    const usable=keys.filter(key=>done.some(item=>Number.isFinite(item.metrics?.[key])));
    this.metric = usable.includes(this.metric) ? this.metric : (usable.includes('flight_time_s') ? 'flight_time_s' : usable[0]);
    if(!this.metric){view.replaceChildren(kit.el('p','adt-empty','비교할 측정값 없음'));return;}
    const wrap = kit.el('div', 'fs-compare');
    const label = key => names.get(key) ? `${kit.name(names.get(key))}${names.get(key).unit ? ' [' + names.get(key).unit + ']' : ''}` : key;
    const select = kit.select(usable.map(key => ({id: key, name: label(key)})), this.metric, value => {this.metric = value; this.paint();}, {label: '비교할 지표'});
    const figure = kit.el('figure', 'fs-graph fs-graph--wide');
    const canvas = kit.el('canvas'); canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', label(this.metric) + (kit.english?' by test':' 시험별 비교'));
    const head = kit.el('figcaption', 'fs-graph__head'); head.append(kit.field('지표', select));
    const metric = this.metric;
    const exportCsv = kit.button('CSV', () => saveResultFile(kit, this.window, `${test.id}-compare-${metric}.csv`,
      comparisonCsv(done, metric, names.get(metric)?.unit)), {icon: 'download', title: '이 그래프의 표시 데이터 저장 (CSV)'});
    exportCsv.disabled = !metric;
    head.append(exportCsv);
    figure.append(head, canvas);
    const danger = '#d64550', accent = PALETTE[0];
    this.plots.push(barPlot(canvas, {yLabel: label(this.metric),xLabel:kit.english?'Test number':'시험 번호',
      bars: done.map(item => ({name: String(item.index + 1), value: item.metrics?.[this.metric], color: item.outcome === 'passed' ? accent : danger}))}));
    const table = kit.el('table', 'fs-figtable fs-figtable--cases');
    const top = kit.el('tr');
    const baseline=done.find(item=>Number.isFinite(item.metrics?.[metric]));
    const difference=kit.english?'Change vs. #'+(baseline.index+1):(baseline.index+1)+'번과 차이';
    for (const word of ['번호', '조건', '결과', label(this.metric),difference]) top.append(kit.el('th', null, word));
    const thead = kit.el('thead'); thead.append(top);
    const tbody = kit.el('tbody');
    const differences=conditionNotes(done,kit.english);
    const {decimals=2,unit=''}=names.get(metric)??{};
    for (const [index,item] of done.entries()) {
      const tr = kit.el('tr');
      const description=kit.el('td',null,item.label);
      if(differences[index])description.append(kit.el('span','fs-case__changes',differences[index]));
      const change=item===baseline?(kit.english?'Baseline':'기준'):
        measurementChange(item.metrics?.[metric],baseline.metrics[metric],decimals,unit);
      const measure=kit.el('td',null,number(item.metrics?.[metric],decimals));
      const delta=kit.el('td','fs-change',change);
      measure.dataset.label=label(metric);
      delta.dataset.label=difference;
      tr.append(kit.el('td',null,String(item.index+1)),description,kit.el('td',null,caseOutcome(item,test.status)),measure,delta);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.append(figure, table);
    view.replaceChildren(wrap);
    // A legacy catalog may only have the field descriptions inside its first record.
    if (!names.size && done.length && !this.records.has(done[0].index)) {
      void this.record(done[0].index).then(() => {if (view === this.view && this.tab === 'compare') this.paint();}).catch(() => {});
    }
  }

  destroy() {this.leave();}
}
