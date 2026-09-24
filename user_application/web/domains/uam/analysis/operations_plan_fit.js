import {value,minutes} from './operations_charts.js';

const METRICS={off_block_to_touchdown:'주기장 출발 → 착륙',touchdown_to_in_block:'착륙 → 주기장 도착',block:'주기장 출발 → 도착'};
export function renderPlanFit(view,data,actions){
  const fit=data.plan_fit,root=view.e('div',{});
  root.append(view.card('계획 소요시간과 관측 결과','기록된 같은 시작·종료 시점만 비교합니다. 출발 지연은 구간 소요에 더하지 않습니다.',
    view.note('완료 표본에는 혼잡이 포함됩니다. 정상 소요시간으로 자동 적용하지 않습니다. 경로·정책 조건 일치도 별도 확인해야 합니다.'),
    ...(data.planning_context?[]:[view.note('이 기록에는 수요 산정 및 생성 파라미터가 보존되어 있지 않습니다. 수요 대비 계획 여유는 추가 자료가 필요합니다.')]),
    view.kpis([['선택 표본',value(fit.coverage.selected_sorties),'편'],['보정 후보 제외',value(fit.coverage.excluded_sorties),'수동·대기·오류·품질 제한 등'],
      ['가설 최소 표본',value(fit.coverage.minimum_sample_sorties),'완료 비교 5편 미만은 단정하지 않음']]),
    view.note(fit.provisional?'잠정 결과: 진행 중인 느린 편은 완료편 통계에 포함되지 않습니다. 아래 진행/누락 수를 함께 보세요.':'현재 관측 시점의 결과입니다.'),
    view.table(['구간 / 인승','측정 구간','완료 / 진행 / 향후 예정 / 미확인','계획 평균','관측 평균 / P80 / P95','최대','초과 중앙값','근거'],
      fit.groups.flatMap(g=>Object.entries(METRICS).map(([key,label])=>{
        const m=g.metrics[key];return [`${view.portName(g.origin)} → ${view.portName(g.destination)} / ${value(g.seats)}`,label,
          `${value(m.actual.count)} / ${value(m.ongoing_sorties)} / ${value(m.scheduled_sorties)} / ${value(m.missing_sorties)}`,minutes(m.planned.mean_s),
          `${minutes(m.actual.mean_s)} / ${minutes(m.actual.p80_s)} / ${minutes(m.actual.p95_s)}`,minutes(m.actual.max_s),minutes(m.delta.p50_s),
          view.button('편별 확인',()=>actions.inspect(g.sample_flight_ids[0]))];}))),
    view.note(`표시 ${fit.groups.length} / ${fit.row_counts?.groups??fit.groups.length}개 구간. 조건을 좁히거나 JSON으로 전체 결과를 내려받으세요.`)),
    view.card('반복편 연결 여유','다음 편 예정 출발 − 이전 편 계획 준비 완료. 실제 준비 완료가 없으면 충전 완료를 추정하지 않습니다.',
      view.table(['이전 편 → 다음 편','계획 여유','도착으로 소진된 여유 하한','실제 준비 완료','확인'],fit.connections.map(r=>[
        `${r.previous_flight_id} → ${r.flight_id}`,minutes(r.planned_margin_s),minutes(r.arrival_overlap_lower_bound_s),'—',
        view.button(r.flight_id,()=>actions.inspect(r.flight_id))])),
      view.note(`표시 ${fit.connections.length} / ${fit.row_counts?.connections??fit.connections.length}개 연결. 하한은 충전·승하차를 포함한 최종 준비 지연이 아닙니다.`)));
  return root;
}
