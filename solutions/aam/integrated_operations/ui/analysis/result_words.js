// The words of a recorded day: how a flight ended, what happened on it, why it waited. The recorded text stays the key of
// a filter and of what is saved; only what is shown is put into the words of the pages.
export const STATES = {completed: '도착', active: '운항 중', scheduled: '예정', overdue: '미출발', cancelled: '취소', failed: '비행 오류'};
export const TONES = {completed: 'ok', active: 'info', scheduled: 'idle', overdue: 'caution', cancelled: 'idle', failed: 'danger'};
export const CAUSES = {terminal_protection: '출발과 접근 경로 보호', pad_occupancy: 'FATO 사용 중', ground_conflict: '지상 이동 순서', destination_admission: '목적지 수용', arrival_stand: '도착 주기장', slot_sequence: '도착 순서', charging: '충전', airborne_hold: '공중 대기 지시', mixed: '여러 원인', unknown: '원인 기록 없음'};
export const EVENTS = {ground_route_proposals: '지상 경로 후보', holding_route_assigned: '대기 경로 배정', taxi_requested: '지상 이동 요청', ground_decision: '지상 이동 판단', stand_cleared: '주기장 출발 확인', pilot_guidance: '비행 유도',
  pilot_energy_advisory: '도착 배터리 예측', holding_movement: '대기 위치 이동', holding_rejoin_complete: '접근 경로 복귀', circular_wait: '순환 대기', circular_wait_ended: '순환 대기 해소', final_arrival_authorized: '최종 착륙 허가', gate_reassigned: '주기장 변경',
  arrival_gate_assigned: '도착 주기장 배정', approach_suspended: '접근 일시 중단', battery_low: '배터리 부족', battery_critical: '배터리 위험', battery_depleted: '배터리 소진', battery_flight_start: '출발 배터리', battery_flight_end: '도착 배터리', battery_sample: '배터리 기록',
  charging_connected: '충전기 연결', charging_disconnected: '충전기 분리', charging_complete: '충전 완료', charging_unavailable: '충전기 없음', psu_decision: '관제 판단', takeoff: '이륙', off_block: '주기장 출발', touchdown: '착륙', in_block: '주기장 도착', hold: '대기 지시',
  hold_released: '대기 해제', cancelled: '취소', pilot_failed: '비행 오류', arrival_request: '접근 요청', traffic_advisory: '교통 안내'};
export const MILESTONES = new Set(['off_block', 'takeoff', 'hold', 'hold_released', 'touchdown', 'in_block', 'cancelled', 'pilot_failed', 'battery_flight_start', 'battery_flight_end', 'gate_reassigned', 'final_arrival_authorized']);
export const DECISIONS = {allocate: 'FATO', arrival_gate_after_touchdown: '착륙 뒤 주기장', gate_admission: '주기장 진입', departure_ground: '지상 이동', terminal_departure: '이륙 경로', terminal_arrival: '접근 경로', slot_arrival: '도착 순서', slot_departure: '출발 순서', departure_slot: '공용 FATO 간격'};
export const OUTCOMES = {selected: '배정', assigned: '배정', hold: '대기', holding: '순서 대기', granted: '허가', released: '해제', refused: '거절'};
const REASONS = new Map([['접근 진행, 도착 예측 갱신', '접근 중, 도착 예정 시각 갱신'], ['실제 기체의 도착 수요와 연계 출발 준비 확인', '도착 예정 기체와 연결편 출발 준비 확인'], ['연결 항로와 FATO별 출발 및 진입 대기 비교', '항로와 FATO별 출발, 진입 대기 비교'],
  ['목적지 GATE 수용량 및 연계 출발 준비 대기 (GATE 유지)', '주기장에서 목적지 주기 공간과 연결편 준비 대기'], ['관측된 구간 이탈', '구간을 벗어남'], ['이륙 경로 또는 패드 점유', '이륙 경로나 FATO 사용 중'], ['접근 허가, 최종 패드 재확인', '접근 허가, 착륙할 FATO 재확인'], ['예측 슬롯 대기', '예상 진입 순서 대기'], ['출발 슬롯 재확인', '출발 순서 재확인']]);
// Older records join their words with a middle dot.
const plain = text => String(text).replace(/\s*[·]\s*/g, ', ');
export function decisionText(recorded) {
  if (!recorded) return '';
  const reason = plain(recorded), known = REASONS.get(reason);
  if (known) return known;
  const link = /^연계 출발편 (\S+) 준비 대기 \(GATE 유지\)$/.exec(reason);
  if (link) return `주기장에서 연결편 ${link[1]} 출발 준비 대기`;
  const stand = /^접지 순서 GATE 배정 (\S+), 지상경로 (\d+)안, 예상 지상 주행 (\d+)초(.*)$/.exec(reason);
  if (stand) return `착륙 순서에 따라 주기장 ${stand[1]} 배정, 지상 경로 ${stand[2]}안, 예상 이동 ${stand[3]}초${stand[4].replace('예비 잔량 기준 이하', '배터리 예비량 이하').replace('가용 충전기', '사용 가능한 충전기')}`;
  return reason.replace(/이착륙장/g, 'FATO').replace(/\bGATE\b/g, '주기장').replace(/패드/g, 'FATO');
}
export const number = (value, digits = 0) => Number.isFinite(value) ? value.toLocaleString('ko-KR', {maximumFractionDigits: digits}) : '–';
export const percent = value => Number.isFinite(value) ? `${number(value, 1)} %` : '–';
export const minutes = seconds => Number.isFinite(seconds) ? `${number(seconds / 60, 1)}분` : '–';
export const clock = seconds => Number.isFinite(seconds) ? [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60].map(part => String(part).padStart(2, '0')).join(':') : '–';
export const recordName = record => [record.date || '날짜 없음', Number.isFinite(record.flights) ? `${number(record.flights)}편` : plain(record.name || '운항 기록'), Number.isFinite(record.observed_s) && Number.isFinite(record.planned_end_s) && record.observed_s < record.planned_end_s - 60 ? `${clock(record.observed_s)}까지` : ''].filter(Boolean).join(', ');
