import {value,minutes} from './operations_charts.js';

const METRICS={off_block_to_touchdown:'주기장 출발 → 착륙',touchdown_to_in_block:'착륙 → 주기장 도착',block:'주기장 출발 → 도착'};
export function renderPlanFit(view,data,actions){
  const fit=data.plan_fit,root=view.e('div',{});
  root.append(view.card('계획과 실제 소요 시간','같은 구간의 이동 시간을 비교합니다. 출발 지연은 제외합니다.',
    view.note('혼잡했던 비행도 포함합니다. 다음 운항 계획에 자동으로 반영하지 않습니다.'),
    ...(data.planning_context?[]:[view.note('수요와 편성 조건이 저장되지 않아 남은 수송 여력을 계산할 수 없습니다.')]),
    view.kpis([['선택한 비행편',value(fit.coverage.selected_sorties),'편'],['보정에서 제외',value(fit.coverage.excluded_sorties),'수동, 대기, 오류, 품질 제한 등'],
      ['판단 기준',value(fit.coverage.minimum_sample_sorties),'비교 가능한 최소 편수']]),
    view.note(fit.provisional?'잠정 결과: 진행 중인 느린 편은 완료편 통계에서 제외, 아래 진행/누락 수 함께 확인':'현재 관측 시점의 결과'),
    view.table(['구간 / 인승','측정 구간','완료 / 진행 / 향후 예정 / 미확인','계획 평균','실제 평균 / P80 / P95','최대','초과 중앙값','근거'],
      fit.groups.flatMap(g=>Object.entries(METRICS).map(([key,label])=>{
        const m=g.metrics[key];return [`${view.portName(g.origin)} → ${view.portName(g.destination)} / ${value(g.seats)}`,label,
          `${value(m.actual.count)} / ${value(m.ongoing_sorties)} / ${value(m.scheduled_sorties)} / ${value(m.missing_sorties)}`,minutes(m.planned.mean_s),
          `${minutes(m.actual.mean_s)} / ${minutes(m.actual.p80_s)} / ${minutes(m.actual.p95_s)}`,minutes(m.actual.max_s),minutes(m.delta.p50_s),
          view.button('편별 확인',()=>actions.inspect(g.sample_flight_ids[0]))];}))),
    view.note(`표시 ${fit.groups.length} / ${fit.row_counts?.groups??fit.groups.length}개 구간, 전체 결과는 조건 좁히기 또는 JSON 내려받기`)),
    view.card('다음 비행까지 남긴 시간','준비를 마칠 계획 시각부터 다음 편의 출발 예정 시각까지입니다.',
      view.table(['이전 편 → 다음 편','계획 여유','도착 지연으로 줄어든 시간 (최소)','실제 준비 완료','확인'],fit.connections.map(r=>[
        `${r.previous_flight_id} → ${r.flight_id}`,minutes(r.planned_margin_s),minutes(r.arrival_overlap_lower_bound_s),'—',
        view.button(r.flight_id,()=>actions.inspect(r.flight_id))])),
      view.note(`표시 ${fit.connections.length} / ${fit.row_counts?.connections??fit.connections.length}개 연결, 하한은 충전과 승하차를 포함한 최종 준비 지연 아님`)));
  return root;
}
