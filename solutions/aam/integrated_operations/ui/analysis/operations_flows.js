import {rankingChart,value,minutes,clock,withCommas} from './operations_charts.js';

const BASE='/api/simulation/analysis';
const ROLE={both:'이착륙 공용',takeoff:'이륙 전용',landing:'착륙 전용',unknown:'기록 없음'};
const OUTCOME={selected:'배정',assigned:'배정',hold:'대기',holding:'순서 대기',granted:'허가',released:'해제',refused:'거절'};
const NODE={allocate:'이착륙장',arrival_gate_after_touchdown:'착륙 후 주기장',gate_admission:'주기장 진입',departure_ground:'지상 이동',terminal_departure:'이륙 경로',terminal_arrival:'접근 경로',slot_arrival:'도착 순서',slot_departure:'출발 순서',departure_slot:'공용 이착륙장 간격'};
const IO={cancelled:'중단',request_started:'요청 시작',received:'수신 완료',accepted_by_data:'저장 접수',failed:'실패',not_modified:'변경 없음',local_response_sent:'로컬 응답 전송',local_send_batch:'로컬 상태 전송',transport_failed:'전송 실패',transport_closed_or_failed:'연결 종료 또는 실패',closed:'연결 종료'};
const KIND={source_cancelled:'수집 중단',source_request:'외부 자료 요청',source_received:'외부 자료 수신',source_registered:'자료 저장 접수',source_error:'수집 오류',source_unchanged:'자료 변경 없음',http_request:'운영 요청 수신',http_result:'운영 응답 전송',stream_delivery:'화면 상태 전송',rehearsal_request:'운영 연습 요청',rehearsal_decision:'운영 연습 판단'};

export function renderFatos(view){
  const active=[],idle=[];
  for(const p of view.report.fatos||[]){
    const used=p.planned_departures||p.planned_arrivals||p.assigned_departures||p.assigned_arrivals||
      p.takeoffs||p.landings||p.terminal_wait_s||p.protected_s||p.hold_decisions;
    (used?active:idle).push(p);
  }
  const rows=view.showIdlePads?[...active,...idle]:active;
  const toggle=idle.length?view.button(
    view.showIdlePads?'미사용 이착륙장 접기':`미사용 이착륙장 ${value(idle.length)}곳 더 보기`,
    ()=>{view.showIdlePads=!view.showIdlePads;view.paintMain();},
    {class:'oa-idle-pads','data-focus':'idle-pads','aria-expanded':String(!!view.showIdlePads)}):null;
  const label=p=>`${view.portName(p.vertiport)} ${p.fato}`;
  view.content.append(view.card('이착륙장별 진입 대기',['비행편별 진입 대기를 더한 시간 (분)','공중 대기와 겹칠 수 있습니다.'],
    rankingChart(view.doc,active.filter(p=>p.terminal_wait_s>0).sort((a,b)=>b.terminal_wait_s-a.terminal_wait_s),{
      label,metric:p=>p.terminal_wait_s,format:minutes,limit:12,onPick:p=>view.drill({vertiport:p.vertiport,fato:p.fato})}),
      view.button('대기 원인 보기',()=>view.open('diagnostics'))),
    view.card('이착륙장별 운항 내역',[`계획 또는 운항 기록이 있는 이착륙장 ${value(active.length)}곳`,'이륙 시점이 없는 기록은 추정하지 않습니다.'],
      toggle,rows.length&&view.table(['버티포트 / 이착륙장','용도','계획 출발 / 도착','배정 출발 / 도착','관측 이륙 / 착륙','진입 대기','경로 보호 시간'],rows.map(p=>[
        view.button(label(p),()=>view.drill({vertiport:p.vertiport,fato:p.fato}),{class:'oa-text-button'}),ROLE[p.role]||p.role,
        `${value(p.planned_departures)} / ${value(p.planned_arrivals)}`,`${value(p.assigned_departures)} / ${value(p.assigned_arrivals)}`,
        `${value(p.takeoffs)} / ${value(p.landings)}`,minutes(p.terminal_wait_s),minutes(p.protected_s)]))),
    Object.assign(view.note('경로 보호 시간과 이착륙장 점유 시간은 다릅니다.'),{title:'같은 이착륙장에서는 접근 간격을 유지합니다. 다른 이착륙장과 경로가 겹치면 먼저 진입한 기체가 벗어날 때까지 기다립니다.'}));
}

// The recorded reason is the filter key and remains unchanged in exports.
export function decisionText(recorded){
  if(!recorded)return '';
  const reason=withCommas(recorded);
  const known=REASON.get(reason);
  if(known)return known;
  const link=/^연계 출발편 (\S+) 준비 대기 \(GATE 유지\)$/.exec(reason);
  if(link)return `주기장에서 연결편 ${link[1]} 출발 준비 대기`;
  const stand=/^접지 순서 GATE 배정 (\S+), 지상경로 (\d+)안, 예상 지상 주행 (\d+)초(.*)$/.exec(reason);
  if(!stand)return reason;
  const charge=stand[4].replace('예비 잔량 기준 이하','배터리 예비량 이하').replace('가용 충전기','사용 가능한 충전기');
  return `착륙 순서에 따라 주기장 ${stand[1]} 배정, 지상 경로 ${stand[2]}안, 예상 이동 ${stand[3]}초${charge}`;
}
const REASON=new Map([
  ['접근 진행, 도착 예측 갱신','접근 중, 도착 예정 시각 갱신'],
  ['실제 기체의 도착 수요와 연계 출발 준비 확인','도착 예정 기체와 연결편 출발 준비 확인'],
  ['연결 항로와 FATO별 출발 및 진입 대기 비교','항로와 이착륙장별 출발 및 진입 대기 비교'],
  ['목적지 GATE 수용량 및 연계 출발 준비 대기 (GATE 유지)','주기장에서 목적지 주기 공간과 연결편 출발 준비 대기'],
  ['관측된 구간 이탈','기체가 해당 구간을 벗어남'],
  ['이륙 경로 또는 패드 점유','이륙 경로나 이착륙장을 사용 중'],
  ['접근 허가, 최종 패드 재확인','접근 허가, 착륙할 이착륙장 재확인'],
  ['예측 슬롯 대기','예상 진입 순서 대기'],
  ['출발 슬롯 재확인','출발 순서 재확인'],
]);

export function renderFlows(view){
  const decisions=view.report?.decisions||{};
  const records=decisions.recent||[];
  const table=view.table(['운항 시각','비행편','판단 / 결과','이착륙장','사유 / 관련 기체'],records.map(r=>[
    clock(r.time_s),view.button(r.flight_id,()=>view.drill({query:r.flight_id},r.flight_id),{class:'oa-text-button'}),
    `${NODE[r.node]||r.node}, ${OUTCOME[r.outcome]||r.outcome}`,r.fato||`${r.departure_fato||'—'} → ${r.arrival_fato||'—'}`,
    `${decisionText(r.reason)}${r.blockers?.length?` (${r.blockers.map(b=>b.flight_id).join(', ')})`:''}`,
  ]),{stack:true});
  table.setAttribute('class','oa-table-wrap oa-flow-table');
  view.content.append(view.kpis([
    ['기록된 운항 판단',value(decisions.total),'배정, 대기, 허가, 해제'],
    ['이착륙장 변경',value(decisions.fato_reassignments),'출발과 도착 배정 각각 집계'],
  ]),view.card('대기 사유','같은 사유의 연속 대기는 1회 기록, 판단 횟수와 대기 기체 수는 별개',
    rankingChart(view.doc,decisions.hold_reasons||[],{label:r=>decisionText(r.reason),metric:r=>r.count,limit:12,
      onPick:r=>view.drill({decision_reason:r.reason})})),
    view.card('운항 판단 기록',records.length?`최근 ${value(records.length)}건, 편명으로 비행 기록 보기`:'기록된 판단이 없습니다.',table));
  // Server traffic can span several runs. Load it only on explicit request.
  if(!view.flowHistory){
    view.flowHost=view.e('section',{class:'oa-card'});
    view.flowHistory=view.e('details',{class:'oa-log oa-history'},
      view.e('summary',{text:'데이터 수신과 송신 이력'}),view.flowHost);
    view.flowHistory.ontoggle=()=>{
      if(view.flowHistory?.open){
        paintIO(view);void loadFlows(view,view.flowBefore);
      }else view.flowRequest=(view.flowRequest||0)+1;
    };
  }
  view.content.append(view.flowHistory);
}

function paintIO(view){
  if(!view.flowHost||view.tab!=='flows')return;
  const data=view.flowData;
  const picker=view.e('select',{'aria-label':'입출력 기록 실행',onchange:e=>{view.flowRun=e.target.value;view.flowBefore=null;view.flowData=null;void loadFlows(view);}},
    view.e('option',{value:'',text:'현재 서버 실행'}),...(view.flowRecords||[]).filter(r=>r.id!==data?.health?.run_id).map(r=>view.e('option',{value:r.id,text:r.id})));
  // Keep an explicitly selected archive even when it is the displayed run.
  if(view.flowRun&&!Array.from(picker.children).some(o=>o.value===view.flowRun))picker.append(view.e('option',{value:view.flowRun,text:view.flowRun}));
  picker.value=view.flowRun||'';
  view.flowHost.replaceChildren(
    Object.assign(view.note('서버 실행별 기록, 실제 시각 기준'),{title:'서버 통신 내역에는 다른 운항의 자료도 포함될 수 있습니다.'}),
    picker,view.button('입출력 새로고침',()=>void loadFlows(view)));
  if(view.flowError)view.flowHost.append(view.note(view.flowError));
  if(!data){view.flowHost.append(view.note('불러오는 중'));return;}
  const health=data.health||{};
  view.flowHost.append(view.note(`기록 ${value(health.written)}건, 기록 대기 ${value(health.pending)}건, 누락 ${value(health.dropped)}건${health.complete===null?', 종료 상태 미확인':''}`),
    Object.assign(view.note('전송 성공: 서버의 로컬 전송 완료 기준, 상대 수신 확인 없음'),{title:'상태 스트림은 10초 단위 건수, 바이트, 해시로 기록'}),
    view.table(['실제 시각','흐름','대상 / 결과','입출력과 판단 근거'],(data.rows||[]).map(r=>{
      const detail=view.e('details',{},view.e('summary',{text:'기록 보기'}),
        view.e('pre',{class:'oa-flow-json',text:JSON.stringify(r,null,2)}));
      if(r.payload_ref)detail.append(view.button('수신, 요청, 응답 내용 보기',async()=>{
        try{const result=await view.get(`${BASE}/flow-payload/${encodeURIComponent(r.payload_ref)}?${new URLSearchParams({run_id:data.health?.run_id||''})}`);
          detail.append(view.e('pre',{class:'oa-flow-json',text:JSON.stringify(result.payload,null,2)}));
        }catch{detail.append(view.note('보관된 내용 조회 실패'));}
      }));
      return [new Date(r.timestamp*1000).toLocaleString('ko-KR'),KIND[r.kind]||r.kind,
        `${r.source||r.path||r.actor?.name||'상태 스트림'}: ${IO[r.outcome]||r.outcome||(r.kind==='source_received'?'수신 완료':'요청')}${r.status!=null?', HTTP '+r.status:''}${r.locally_sent!=null?', '+value(r.locally_sent)+'건':''}`,detail];
    })),view.button('이전 입출력 기록',()=>void loadFlows(view,data.next_before),{disabled:!data.next_before}));
}

export async function loadFlows(view,before=null){
  if(!view.window||view.tab!=='flows'||!view.flowHistory?.open)return;
  view.flowBefore=before;
  const request=view.flowRequest=(view.flowRequest||0)+1,run=view.flowRun||'';
  try{
    const parameters=new URLSearchParams({run_id:run});if(before)parameters.set('before',before);
    const data=await view.get(`${BASE}/flows?${parameters}`);
    if(request!==view.flowRequest||view.destroyed||!view.window||view.tab!=='flows'||run!==(view.flowRun||''))return;
    const changed=JSON.stringify(data)!==JSON.stringify(view.flowData);
    view.flowData=data;view.flowError='';if(changed||!view.flowHost?.querySelector('table'))paintIO(view);
    if(!view.flowRecords){
      const archived=await view.get(`${BASE}/flow-records`);
      if(request===view.flowRequest&&!view.destroyed){view.flowRecords=archived.records||[];paintIO(view);}
    }
  }catch{if(request===view.flowRequest){view.flowError='입출력 기록 연결 실패, 마지막 기록 유지';paintIO(view);}}
}
