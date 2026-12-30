// What the checks of a vertiport (models/src/vertiport_design.cpp) and of a route network (route_design_graph.cpp) say, as the
// short rows of the list under the state. A message without a rule here stands as it came.
const RULES=[
  [/^(.+)에서 (.+)로 가는 길이 없습니다$/,'$1 → $2 유도로 없음'],
  [/^FATO와 주기장을 오가는 길이 없습니다.*$/,'주기장과 FATO 사이 유도로 없음'],
  [/^(.+)와 (.+)가 (\S+) m 겹칩니다$/,'$1, $2 겹침 $3 m'],
  [/^(.+) 경로가 (.+) 위를 지납니다$/,'$1 경로 아래 $2'],
  [/^버티포트가 둘 이상 있어야 합니다$/,'버티포트 2곳부터'],
  [/^(.+)에서 나가는 출항 경로가 없습니다$/,'$1 출항 경로 없음'],
  [/^(.+)으로 들어오는 입항 경로가 없습니다$/,'$1 입항 경로 없음'],
  [/^(.+)이\(가\) 어느 항로에도 이어져 있지 않습니다$/,'$1, 이어진 항로 없음'],
  [/^항로로 이어진 버티포트 쌍이 하나도 없습니다$/,'이어진 버티포트 없음'],
  [/^(.+) 항로가 없습니다$/,'$1 항로 없음'],
  [/^(.+)에 (이륙|착륙)할 수 있는 FATO가 없습니다$/,'$1 $2 FATO 없음'],
  [/^(이륙|착륙)할 수 있는 FATO가 없습니다$/,'$1 FATO 없음'],
  [/^주기장이 없습니다$/,'주기장 없음'],
];
export function checkWords(message){
  const rule=RULES.find(([form])=>form.test(message));
  return rule?message.replace(rule[0],rule[1]):message;
}
