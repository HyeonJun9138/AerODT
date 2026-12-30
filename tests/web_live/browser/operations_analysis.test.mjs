import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {OperationsAnalysis} from '../../../solutions/aam/integrated_operations/ui/analysis/operations_analysis.js';
import {clock} from '../../../solutions/aam/integrated_operations/ui/analysis/operations_charts.js';

const report=JSON.parse(readFileSync(new URL('../fixtures/operations_analysis.json',import.meta.url),'utf8'));

test('empty analysis asks the workspace to use a compact height until data arrives',()=>{
  let changed=0;
  const view=new OperationsAnalysis({document:{},getJSON:async()=>({}),onLayoutChange:()=>changed++});
  view.window={dataset:{}};view.statusNode={textContent:''};view.errorNode={textContent:'',hidden:true};view.caption=()=>'';
  view.paintStatus();assert.equal(view.window.dataset.empty,'true');assert.equal(changed,1);
  view.paintStatus();assert.equal(changed,1);
  view.report={available:true};view.paintStatus();assert.equal(view.window.dataset.empty,'false');assert.equal(changed,2);
});
const summary=()=>{
  const data=structuredClone(report);
  for(const aircraft of data.aircraft)aircraft.hold_sorties=data.sorties.filter(s=>s.aircraft_id===aircraft.id&&s.hold_s>0)
    .map(s=>({flight_id:s.flight_id,hold_s:s.hold_s}));
  delete data.sorties;data.available=true;return data;
};
const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function make(api){
  const document={...fakeDocument,body:new FakeElement('body'),hidden:false};const calls=[],focus=[];
  const get=async url=>{calls.push(url);if(api)return api(url);if(url.includes('/records'))return {records:[{id:'archive',date:'2026-09-10',name:'기록'}]};
    if(url.includes('/diagnostics'))return {available:false};
    if(url.includes('/sorties/'))return {meta:report.meta,row:structuredClone(report.sorties[0])};
    if(url.includes('/sorties?'))return {meta:report.meta,rows:structuredClone(report.sorties),page:1,pages:1,total:8};
    return summary();};
  let visible=true;
  const view=new OperationsAnalysis({document,getJSON:get,isSideVisible:()=>visible,onAircraft:id=>focus.push(id),pollMs:1e8});
  const body=new FakeElement('div');document.body.append(body);view.render(body);
  return {view,document,body,calls,focus,hide:()=>{visible=false;}};
}

test('summary, archive picker, chart drill-down and sortie events use the API contract',async()=>{
  const {view,body,calls,focus}=make();try{
    await settle();assert.match(body.textContent,/착륙 완료/);assert.equal(view.sideSelect.children.length,4);
    view.open('overview');await settle();assert.equal(view.tabs.children.length,3);assert.match(view.content.textContent,/시간대별 계획/);
    assert.doesNotMatch(view.context.textContent,/^null/, 'empty back navigation does not render a literal null');
    assert.equal(view.subtabs.hidden,true);
    view.content.querySelector('.oa-hour-pick').click();await settle();
    assert.equal(view.tab,'sorties');assert.equal(view.filters.hour,0);assert.ok(calls.some(url=>url.includes('hour=0')));
    assert.equal(view.tabs.children[1].getAttribute('aria-selected'),'true');assert.equal(view.subtabs.children.length,4);
    assert.match(view.context.textContent,/이전 보기.*요약.*비행편.*0시/);
    view.rowsNode.querySelector('.oa-text-button').click();await settle();assert.match(view.inspector.textContent,/주기장 출발/);
    view.inspector.querySelector('.oa-locate').click();assert.deepEqual(focus,['A0']);
    view.open('fleet');view.content.querySelector('.oa-rank-row').click();await settle();assert.equal(view.filters.aircraft,'A0');
    view.open('ports');view.content.querySelector('.oa-rank-row').click();await settle();assert.equal(view.filters.vertiport,'V2');
  }finally{view.destroy();}
});

test('hidden panel does not poll; closing details leaves the simulation untouched',async()=>{
  const {view,calls,hide,document}=make();try{
    await settle();hide();const n=calls.length;await view.refresh();assert.equal(calls.length,n);
    view.open();await settle();view.close();const closed=calls.length;await view.refresh();assert.equal(calls.length,closed);
    assert.ok(calls.every(url=>url.startsWith('/api/simulation/analysis')));
    document.hidden=true;view.open();const hidden=calls.length;await view.refresh();assert.equal(calls.length,hidden);
  }finally{view.destroy();}
});

test('one summary request in flight and a late response cannot overwrite selected recording',async()=>{
  let resolve,counter=0;
  const {view}=make(url=>{
    if(url.includes('/records'))return {records:[]};counter++;
    if(counter===1)return new Promise(r=>{resolve=r;});
    return {...summary(),meta:{...report.meta,scenario_id:'archive'}};
  });try{
    await view.refresh();assert.equal(counter,1);view.choose('archive');assert.equal(counter,1);
    resolve(summary());await settle();assert.equal(view.report.meta.scenario_id,'archive');assert.equal(counter,2);
  }finally{view.destroy();}
});

test('errors preserve the last valid totals and recover on next successful response',async()=>{
  let fail=false;
  const {view}=make(url=>{if(url.includes('/records'))return {records:[]};if(fail)throw Error('offline');return summary();});
  try{await settle();const t=view.report.totals;fail=true;await view.refresh();assert.equal(view.report.totals,t);assert.match(view.sideContent.textContent,/마지막 수신값/);
    fail=false;await view.refresh();assert.equal(view.error,'');
  }finally{view.destroy();}
});

test('scenario reset clears filters; tab navigation and query controls survive refresh',async()=>{
  let current=summary();const {view}=make(url=>{if(url.includes('/records'))return {records:[]};if(url.includes('/sorties?'))return {meta:current.meta,rows:[],page:1,pages:1,total:0};return current;});
  try{await settle();view.drill({aircraft:'A0'});await settle();const form=view.form;
    await view.refresh();assert.equal(view.form,form);
    view.tabs.children[1].onkeydown({key:'Home',preventDefault(){}});assert.equal(view.tab,'overview');
    await settle();
    current={...summary(),meta:{...report.meta,scenario_id:'new'}};await view.refresh();assert.equal(view.filters.aircraft,'');assert.equal(view.selected,null);
  }finally{view.destroy();}
});

test('docked analysis has one view and pauses requests while hidden without losing filters',async()=>{
  const {view,document,calls,hide}=make();try{
    await settle();hide();view.side.remove();
    const host=new FakeElement('div');document.body.append(host);
    const timer=view.timer;view.mountWorkspace(host);await settle();
    assert.equal(host.children.length,1);assert.equal(view.window,host.children[0]);
    assert.equal(view.timer,timer);assert.match(view.content.textContent,/시간대별 계획/);
    view.content.querySelector('.oa-hour-pick').click();await settle();assert.equal(view.filters.hour,0);
    view.deactivateWorkspace();const paused=calls.length;await view.refresh();assert.equal(calls.length,paused);
    view.activateWorkspace();await settle();assert.equal(view.filters.hour,0);assert.ok(calls.length>paused);
    view.choose('archive');await settle();assert.equal(view.filters.hour,-1);assert.match(view.context.textContent,/기록 변경, 필터 초기화/);
    assert.match(view.window.querySelector('.oa-export').getAttribute('href'),/recording=archive/);
    assert.equal(view.window.querySelector('.oa-export').getAttribute('download'),'','a refused file never replaces the page');
    view.unmountWorkspace();const closed=calls.length;await view.refresh();assert.equal(calls.length,closed);
  }finally{view.destroy();}
});

test('three analysis categories retain detail navigation and drill-down context',async()=>{
  const {view}=make();try{
    await settle();view.open('overview');await settle();
    view.drill({aircraft:'A0'});await settle();assert.equal(view.tab,'sorties');
    assert.match(view.context.textContent,/요약.*운항 내역.*기체 A0/);
    view.context.querySelector('.oa-back').click();await settle();assert.equal(view.tab,'overview');
    assert.equal(view.filters.aircraft,'');
    view.tabs.children[1].click();assert.equal(view.tab,'sorties');
    view.subtabs.querySelector('[data-view=fleet]').click();assert.equal(view.tab,'fleet');
    view.tabs.children[2].click();assert.equal(view.tab,'diagnostics');
    assert.equal(view.subtabs.children.length,3);
    assert.equal(view.tabs.children[2].getAttribute('aria-selected'),'true');
  }finally{view.destroy();}
});

test('clock labels preserve dates across midnight and unknown values',()=>{
  assert.equal(clock(null),'—');assert.equal(clock(86460),'+1일 00:01:00');
  assert.equal(clock(23827.6),'06:37:08');
  assert.equal(clock(86399.6),'+1일 00:00:00');
});

test('aircraft hold bar divides the cumulative total by sortie and keeps the whole-aircraft drill-down',async()=>{
  const {view}=make();try{
    await settle();view.open('fleet');await settle();
    const row=view.content.querySelector('.oa-rank-row'),parts=row.querySelectorAll('.oa-hold-segment');
    assert.deepEqual(parts.map(part=>part.getAttribute('data-flight-id')),['F0','F2']);
    assert.deepEqual(parts.map(part=>part.style.width),['40%','60%']);
    assert.match(parts[1].getAttribute('title'),/F2, 공중 대기 5분, 60%/);
    assert.match(row.getAttribute('aria-label'),/대기 발생 2편/);
    row.click();await settle();assert.equal(view.filters.aircraft,'A0');
  }finally{view.destroy();}
});

test('older server loads held sorties only for visible top aircraft without a new API',async()=>{
  const legacy=summary();delete legacy.aircraft[0].hold_sorties;delete legacy.aircraft[1].hold_sorties;
  const calls=[];const {view}=make(url=>{
    calls.push(url);
    if(url.includes('/records'))return {records:[]};
    if(url.includes('/sorties?')){
      const q=new URL(url,'http://localhost').searchParams;
      const rows=report.sorties.filter(s=>s.aircraft_id===q.get('aircraft')&&s.hold_s>0);
      return {meta:legacy.meta,rows,page:1,pages:1,total:rows.length};
    }
    return legacy;
  });
  try{
    await settle();assert.equal(calls.filter(url=>url.includes('/sorties?')).length,0);
    view.open('fleet');await settle();
    assert.equal(calls.filter(url=>url.includes('/sorties?')).length,1);
    assert.equal(view.content.querySelectorAll('.oa-hold-segment').length,2);
    await view.refresh();await settle();assert.equal(calls.filter(url=>url.includes('/sorties?')).length,1);
  }finally{view.destroy();}
});

test('FATO and decision charts drill into the exact assigned pad and recorded reason',async()=>{
  const data=summary();data.fatos=[{vertiport:'V2',fato:'F4',role:'both',planned_departures:3,planned_arrivals:4,assigned_departures:2,assigned_arrivals:4,takeoffs:2,landings:3,terminal_wait_s:120,protected_s:500}];
  data.decisions={total:4,fato_reassignments:1,hold_reasons:[{reason:'교차 경로',count:2}],recent:[]};
  const {view,calls}=make(url=>{
    if(url.includes('/flows?'))return {available:true,health:{written:1,dropped:0,pending:0},rows:[]};
    if(url.includes('records'))return {records:[]};
    if(url.includes('/sorties?'))return {meta:data.meta,rows:[],page:1,pages:1,total:0};
    return data;
  });
  try{
    await settle();view.open('fatos');await settle();
    assert.match(view.content.textContent,/이착륙 공용/);
    view.content.querySelector('.oa-rank-row').click();await settle();
    assert.equal(view.filters.fato,'F4');assert.equal(view.filters.vertiport,'V2');
    assert.ok(calls.some(url=>url.includes('fato=F4')));
    view.open('flows');await settle();assert.match(view.content.textContent,/데이터 수신과 송신 이력/);
    view.content.querySelector('.oa-rank-row').click();await settle();
    assert.equal(view.filters.decision_reason,'교차 경로');
  }finally{view.destroy();}
});

test('empty operations analysis explains which records to choose and opens a setup only on request',async()=>{
  const {view}=make(url=>url.includes('/records')?{records:[]}:{available:false});
  const requested=[];view.onSetup=key=>requested.push(key);
  try{
    await settle();view.open('overview');await settle();
    // A short heading; which records to choose is said on hover over it, not in a sentence under it (DESIGN.md 글).
    assert.match(view.content.textContent,/^분석 자료 없음/);
    assert.doesNotMatch(view.content.textContent,/있습니다|없습니다/,'no sentence stands under it');
    assert.match(readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/analysis/operations_analysis.js',import.meta.url),'utf8'),
      /title:days\.length\|\|this\.error\?null:'운항 기록을 고르면 비행 편수, 지연, 버티포트별 실적 표시'/,'which records to choose is said on hover');
    assert.deepEqual(requested,[]);
    assert.equal(view.window.querySelector('.oa-export').hidden,true);
    view.content.querySelector('.oa-start-multi').click();
    view.content.querySelector('.oa-start-records').click();
    assert.deepEqual(requested,['multi','records']);
    view.report=summary();view.paintMain();
    assert.equal(view.window.querySelector('.oa-export').hidden,false);
    assert.equal(view.content.querySelector('.oa-start-multi'),null);
  }finally{view.destroy();}
});

test('day results explain what the counts represent and hide a redundant breadcrumb',async()=>{
  const {view}=make();
  try{
    await settle();view.open('overview');await settle();
    assert.equal(view.context.hidden,true);
    assert.match(view.content.textContent,/도착한 편의 배정 인원/);
    assert.match(view.content.textContent,/대기 지시/);
    assert.doesNotMatch(view.content.textContent,/도래|인회|미이행/);
    view.tabs.children[1].click();await settle();
    assert.equal(view.tab,'sorties');
    assert.deepEqual(view.subtabs.children.map(button=>button.textContent),['비행편','버티포트','기체','FATO']);
    assert.doesNotMatch(view.content.textContent,/소티/);
    view.tabs.children[2].click();await settle();
    assert.deepEqual(view.subtabs.children.map(button=>button.textContent),['대기 원인','계획과 실제','운항 판단']);
  }finally{view.destroy();}
});

test('the archive arriving after an empty report offers the latest and a day covering its scheduled end',async()=>{
  let deliver;const records=new Promise(resolve=>{deliver=resolve;});
  const {view,calls}=make(url=>url.includes('/records')?records:url.includes('recording=full')?summary():{available:false});
  try{
    await settle();view.open('overview');await settle();
    assert.equal(view.content.querySelector('.oa-recent'),null);
    deliver({records:[
      {id:'physical:one',source:'physical',date:'2026-12-14',recorded:true,flights:12},
      {id:'partial',recorded:true,date:'2026-12-14',observed_s:24020,planned_end_s:26602,flights:8},
      {id:'full',recorded:true,date:'2026-12-13',observed_s:29772,planned_end_s:26602,flights:8},
    ]});await settle();
    assert.equal(view.recording,'current');
    const buttons=view.content.querySelectorAll('.oa-recent');
    assert.equal(buttons.length,2);
    assert.match(buttons[0].textContent,/2026-12-14.*06:40:20/);
    assert.match(buttons[1].textContent,/2026-12-13.*08:16:12.*8편/);
    buttons[1].click();await settle();
    assert.equal(view.recording,'full');
    assert.equal(view.context.hidden,true,'selecting from an empty result has no filters to reset');
    assert.ok(calls.some(url=>url.endsWith('recording=full')));
    assert.equal(view.window.querySelector('.oa-export').hidden,false);
    assert.match(view.content.textContent,/시간대별 계획/);
  }finally{view.destroy();}
});

test('changing a flight search clears the previous detail and keeps the context on that view only',async()=>{
  const {view}=make();try{
    await settle();view.open('sorties');await settle();
    view.rowsNode.querySelector('.oa-text-button').click();await settle();
    assert.match(view.inspector.textContent,/주기장 출발/);
    view.form.querySelector('[name=query]').value='new flight';
    view.form.onsubmit({preventDefault(){}});await settle();
    assert.equal(view.inspector.textContent,'');assert.equal(view.selected,null);
    assert.equal(view.context.hidden,false);assert.match(view.context.textContent,/new flight/);
    view.open('overview');await settle();
    assert.equal(view.context.hidden,true);
  }finally{view.destroy();}
});

test('flight details show major events first and keep the expanded log across live refresh',async()=>{
  const {view}=make(url=>{
    if(url.includes('/records'))return {records:[]};
    if(url.includes('/sorties/'))return {meta:report.meta,row:{...report.sorties[0],events:[
      {kind:'ground_route_proposals',time_s:18000},{kind:'takeoff',time_s:18003},{kind:'touchdown',time_s:18040}]}};
    if(url.includes('/sorties?'))return {meta:report.meta,rows:structuredClone(report.sorties),page:1,pages:1,total:8};
    return summary();
  });
  try{
    await settle();view.open('sorties');await settle();
    assert.equal(Boolean(view.content.querySelector('.oa-search').open),false);
    view.rowsNode.querySelector('.oa-text-button').click();await settle();
    const timeline=view.inspector.querySelector('.oa-milestones');
    assert.match(timeline.textContent,/이륙 개시.*착륙/);
    assert.doesNotMatch(timeline.textContent,/ground_route_proposals/);
    const details=view.inspector.querySelector('details');
    assert.match(details.textContent,/전체 기록 3건/);
    details.open=true;details.ontoggle();assert.match(details.textContent,/지상 경로 후보/);
    await view.refresh();
    assert.equal(view.inspector.querySelector('details').open,true);
    view.inspector.querySelector('.oa-return').click();
    assert.equal(view.selected,null);assert.equal(view.inspector.textContent,'');
  }finally{view.destroy();}
});

test('a saved and finished day is read once, manual refresh and active days still poll',async()=>{
  const archived=summary();
  Object.assign(archived.meta,{scenario_id:'saved',state:'finished',recorded:true});
  const {view,calls}=make(url=>url.endsWith('/records')?{records:[]}:structuredClone(archived));
  try{
    await settle();view.choose('saved');await settle();
    const first=calls.length;
    view.open('overview');await settle();await view.refresh({automatic:true});
    assert.equal(calls.length,first);
    await view.refresh();assert.equal(calls.length,first+1);
    view.error='연결 실패';await view.refresh({automatic:true});assert.equal(calls.length,first+2);
    view.report.meta.state='playing';await view.refresh({automatic:true});assert.equal(calls.length,first+3);
    view.choose('current');await settle();
    const next=calls.length;
    await view.refresh({automatic:true});assert.equal(calls.length,next+1);
    view.report.meta.scenario_id='other';view.recording='saved';
    await view.refresh({automatic:true});
    assert.deepEqual(calls.slice(next+1).map(url=>url.slice(url.indexOf('/analysis')+9)),['?recording=saved','/records'],
      'when the source changes, refresh the report and reload the list of days');
  }finally{view.destroy();}
});

test('the clock can open a failed flight from the current day while an archive was selected',async()=>{
  const row={...report.sorties[0],flight_id:'FPL000005',status:'failed',events:[
    {kind:'pilot_failed',time_s:23827.6,reason:'물리 비행이 계획 고도 범위 아래로 이탈했습니다'}]};
  const {view,calls}=make(url=>{
    if(url.includes('/records'))return {records:[]};
    if(url.includes('/sorties/'))return {meta:report.meta,row};
    if(url.includes('/sorties?'))return {meta:report.meta,rows:[row],page:1,pages:1,total:1};
    return summary();
  });
  try{
    await settle();view.choose('archive');view.open('overview');await settle();
    view.openFailedFlight('FPL000005');await settle();
    assert.equal(view.recording,'current');assert.equal(view.tab,'sorties');
    assert.equal(view.filters.query,'FPL000005');assert.equal(view.filters.status,'failed');
    assert.equal(view.selected,'FPL000005');
    assert.ok(calls.some(url=>url.includes('/sorties/FPL000005?recording=current')));
    assert.match(view.inspector.querySelector('.oa-failure').textContent,/계획 고도/);
    view.returnToFlights();await view.refresh();assert.equal(view.selected,null);
    assert.equal(view.inspector.querySelector('.oa-failure'),null);
  }finally{view.destroy();}
});

test('a flight can be read and dismissed from its first control even after a live refresh',async()=>{
  const {view,document}=make();
  try{
    await settle();view.open('sorties');await settle();
    const pick=()=>view.rowsNode.querySelector('.oa-text-button');
    const first=()=>view.inspector.querySelector('button');
    pick().click();await settle();
    assert.ok(first()===view.inspector.querySelector('.oa-return'));
    assert.match(first().textContent,/목록으로/);
    const button=first();
    const shadow={activeElement:button};
    view.inspector.getRootNode=()=>shadow;
    document.activeElement=view.window;
    const original=view.button.bind(view);
    view.button=(...args)=>{
      const el=original(...args);
      el.focus=()=>{shadow.activeElement=el;};
      return el;
    };
    await view.refresh();await settle();
    assert.ok(first()!==button&&shadow.activeElement===first());
    assert.equal(pick().getAttribute('aria-expanded'),'true');
    const event={key:'Escape',preventDefault(){this.consumed=true;},stopPropagation(){this.stopped=true;}};
    view.inspector.onkeydown(event);
    assert.ok(event.consumed&&event.stopped);
    assert.equal(view.selected,null);
    assert.equal(pick().getAttribute('aria-expanded'),'false');
    assert.equal(view.tab,'sorties');
  }finally{view.destroy();}
});

test('returning from an event that left the live list takes the keyboard to search',async()=>{
  const {view}=make();
  try{
    await settle();view.open('sorties');await settle();view.rowsNode.querySelector('.oa-text-button').click();await settle();
    let focused=false;
    view.search.querySelector('summary').focus=()=>{focused=true;};
    view.rowsNode.replaceChildren();
    view.returnToFlights();
    assert.ok(focused);assert.equal(view.selected,null);
  }finally{view.destroy();}
});

test('a decision opens its own flight with one action, while server traffic is opt-in',async()=>{
  const data=summary(),row=report.sorties[0];
  const stand='접지 순서 GATE 배정 G2, 지상경로 1안, 예상 지상 주행 163초, 예비 잔량 기준 이하, 가용 충전기 C2';
  const hold='연계 출발편 FPL000006 준비 대기 (GATE 유지)';
  data.decisions={total:1,hold_reasons:[{reason:hold,count:1}],recent:[{
    flight_id:row.flight_id,node:'arrival_gate_after_touchdown',outcome:'assigned',time_s:26001,reason:stand,
  }]};
  const {view,calls}=make(url=>{
    if(url.includes('/records')||url.includes('/flow-records'))return {records:[]};
    if(url.includes('/flows?'))return {health:{written:5,pending:0,dropped:0},rows:[]};
    if(url.includes('/sorties/'))return {meta:data.meta,row};
    if(url.includes('/sorties?'))return {meta:data.meta,rows:[row],page:1,pages:1,total:1};
    return data;
  });
  try{
    await settle();view.open('flows');await settle();
    const transfers=()=>calls.filter(url=>url.includes('/flows?')).length;
    const panel=()=>view.content.querySelector('.oa-history');
    assert.ok(panel());assert.equal(!!panel().open,false);assert.equal(transfers(),0);
    const text=view.content.textContent;
    assert.match(text,/주기장 G2.*1안.*163초.*충전기 C2/);
    assert.doesNotMatch(text,/GATE|주기장 배정.*배정.*배정/);
    assert.match(text,/FPL000006/);
    view.content.querySelector('.oa-rank-row').click();await settle();
    assert.equal(view.filters.decision_reason,hold);
    view.back();await settle();
    view.content.querySelector('.oa-text-button').click();await settle();
    assert.equal(view.tab,'sorties');assert.equal(view.selected,row.flight_id);
    assert.ok(view.inspector.querySelector('.oa-return'));
    view.returnToFlights();view.back();await settle();
    assert.equal(transfers(),0);
    panel().open=true;panel().ontoggle();await settle();
    assert.ok(transfers()>0);
    assert.match(panel().textContent,/기록 5건/);
    panel().open=false;panel().ontoggle();await settle();
    const before=transfers();await view.refresh();await settle();
    assert.equal(transfers(),before);assert.equal(panel().open,false);
    assert.equal(data.decisions.recent[0].reason,stand);
  }finally{view.destroy();}
});

test('result tables keep headings with values and explain percentiles without duplicating the inspector',async()=>{
  const {view}=make();
  try{
    await settle();view.open('ports');await settle();
    const grid=view.content.querySelector('.oa-measures');
    assert.ok(grid);
    const headers=grid.querySelectorAll('th').map(h=>h.textContent);
    const labels=grid.querySelectorAll('.oa-field-name').slice(0,headers.length);
    assert.deepEqual(labels.map(h=>h.textContent),headers);
    assert.ok(labels.every(h=>h.getAttribute('aria-hidden')==='true'));
    assert.match(grid.querySelector('.oa-percentile').textContent,/P95.*95%/);
    grid.querySelector('.oa-text-button').click();await settle();
    assert.ok(view.filters.vertiport);
    assert.equal(view.rowsNode.querySelector('.oa-measures'),null);
    assert.equal(view.content.querySelector('.oa-percentile'),null);
  }finally{view.destroy();}
});

test('pad results lead with planned, used and waiting pads, with idle facilities on demand',async()=>{
  const data=summary(),pad={role:'both',vertiport:'V2',terminal_wait_s:0,protected_s:0};
  data.fatos=[{...pad,fato:'F1',planned_arrivals:1},{...pad,fato:'F2',hold_decisions:1},
    {...pad,fato:'F3',protected_s:7},{...pad,fato:'F4',takeoffs:2},{...pad,fato:'F5'}];
  const {view}=make(url=>url.includes('/records')?{records:[]}:data);
  try{
    await settle();view.open('fatos');await settle();
    const buttons=()=>view.content.querySelectorAll('.oa-text-button').map(b=>b.textContent);
    assert.equal(buttons().length,4);assert.ok(buttons().every(b=>!b.includes('F5')));
    const toggle=()=>view.content.querySelector('.oa-idle-pads');
    assert.match(toggle().textContent,/1곳/);
    toggle().click();
    assert.equal(buttons().length,5);assert.ok(buttons().at(-1).includes('F5'));
    view.paintMain();assert.equal(buttons().length,5);
    toggle().click();assert.equal(buttons().length,4);
    data.fatos[4].assigned_arrivals=1;
    await view.refresh();assert.equal(buttons().length,5);
    assert.equal(toggle(),null);
  }finally{view.destroy();}
});

test('live data keeps the inner table position and open percentile explanation on the same view only',async()=>{
  const {view}=make();
  try{
    await settle();view.open('ports');await settle();
    const table=()=>view.content.querySelector('.oa-table-wrap');
    const summary=()=>view.content.querySelector('.oa-percentile');
    table().scrollTop=173;summary().open=true;
    view.paintMain();
    assert.equal(table().scrollTop,173);assert.equal(summary().open,true);
    view.open('fleet');await settle();
    assert.ok(!table().scrollTop&&!summary().open);
  }finally{view.destroy();}
});

test('only the visible report controls the background traffic, including minimize and restore',async()=>{
  const {view,document,hide}=make(),sources=[];
  try{
    await settle();hide();
    view.onRecording=id=>sources.push(id);
    const host=new FakeElement('div');document.body.append(host);
    view.mountWorkspace(host);await settle();
    view.choose('archive');await settle();
    assert.deepEqual(sources,['current','archive']);
    view.deactivateWorkspace();
    assert.equal(sources.at(-1),'current');
    view.choose('physical');
    assert.equal(sources.at(-1),'current');
    view.activateWorkspace();await settle();
    assert.equal(sources.at(-1),'physical');
    view.unmountWorkspace();
    assert.deepEqual(sources,['current','archive','current','physical','current']);
    view.open();view.close();
    assert.deepEqual(sources.slice(-2),['physical','current']);
  }finally{view.destroy();}
});

test('a reason recorded with a middle dot reads like one recorded with a comma',async()=>{
  const {decisionText}=await import('../../../solutions/aam/integrated_operations/ui/analysis/operations_flows.js');
  assert.equal(decisionText('접근 진행 \u00b7 도착 예측 갱신'),'접근 중, 도착 예정 시각 갱신');
  assert.equal(decisionText('접근 진행, 도착 예측 갱신'),'접근 중, 도착 예정 시각 갱신');
  assert.equal(decisionText('배정 \u00b7 확인'),'배정, 확인');
});
