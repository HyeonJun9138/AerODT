// 운용 시나리오 viewer, the data. Every Korean word the viewer shows lives in this file.
// The eleven scenarios are the SN array of the concept page
// (domains/satellite/isdc_concept/isdc_node_dt_scenarios.html) ported word for word: only the keys are renamed.
// This module stands alone (it loads no other module, touches no page object) and everything it exports is
// deep-frozen, so a model, a stage or a test can hand the same objects round without copying them.
//
// Key map of a scenario (concept page -> here):
//   kind 'n', 'a' -> 'normal', 'abnormal';  csrc, src -> sourceShort, source;  c0, sit, b0 -> situation.caption, .text, .state
//   lanes [id, title, subtitle] -> {id, title, subtitle};  ok, sw, dt, more -> checks, software, twin, more
//   step l, t, cap, d, st -> lane, title, caption, detail, state (the '|' line mark of a title is one space here)
//   g2 -> places holds 'G2' and names.G is '지상국 1';  xn -> nodes holds 'X'
// Key map of a state patch:
//   f -> focus;  lk -> links (n normal, r route, rv reverse, p planned, x cut, d unused, h hidden)
//   ch -> chips [{text, type}], type by chipType;  x -> faults;  w -> warnings ('' clears either)
//   tk 'A>B>D:e' -> tokens [{path, kind}] (no class data, w raw, c copy, e alert, f forged)
//   bm -> beams (img image, dl downlink, dl2 downlink_2, ul uplink, dlx downlink_failed)
//   nt [x, y, text, colour] -> notes [{at, text, tone}] (g good, b info, r bad, a warn, q ask); at is a node, a place or a link id
//   a2 [from, label, targets] -> notice {from, text, to}, to always written out
// New here, not on the concept page: start_s (orbit seconds at story 0), nodes, places, names.
// A value the concept page leaves out is null here (ops, more, situation.state).

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

export const PASS = deepFreeze({epoch_utc:'2027-04-05T02:00:00Z', epoch_unix_s:1806890400, orbit_rate:1, build_s:8, mask_deg:10});
export const SATELLITES = deepFreeze(['A','B','C','D']);
export const ROLES = deepFreeze({A:'촬영, 원본', B:'사본 1, 중계', C:'사본 2', D:'지상국 교신'});
export const NAMES = deepFreeze({A:'위성 A', B:'위성 B', C:'위성 C', D:'위성 D', X:'미확인 노드', G:'지상국', G2:'지상국 2', T:'촬영 지역'});
export const PLANES = deepFreeze([{id:'P1', name:'궤도면 1', satellites:['A','B']}, {id:'P2', name:'궤도면 2', satellites:['C','D']}]);
export const LINKS = deepFreeze({AB:['A','B'], CD:['C','D'], AC:['A','C'], BD:['B','D'], XB:['X','B']});
export const LINK_STATES = deepFreeze(['normal','route','reverse','planned','cut','unused','hidden']);
export const ORBITS = deepFreeze({     // circular; degrees and km at PASS.epoch_utc; phase = argument of latitude
  A:{altitude_km:500, inclination_deg:97.401808, raan_deg:354.591579, phase_deg:33.677558},
  B:{altitude_km:500, inclination_deg:97.401808, raan_deg:354.591579, phase_deg:38.077558},
  C:{altitude_km:500, inclination_deg:97.401808, raan_deg:357.091579, phase_deg:35.277558},
  D:{altitude_km:500, inclination_deg:97.401808, raan_deg:357.091579, phase_deg:39.677558},
  X:{altitude_km:560, inclination_deg:97.401808, raan_deg:352.091579, phase_deg:39.577558}});
export const PLACES = deepFreeze({     // where the ground marks stand; the place names themselves are not shown
  G:{kind:'station', latitude:36.37, longitude:127.36},
  G2:{kind:'station', latitude:34.43, longitude:127.54},
  T:{kind:'target', latitude:33.36, longitude:126.53}});
export const BEAMS = deepFreeze({
  image:{from:'A', to:'T', look:'glow', tone:'raw'},
  downlink:{from:'D', to:'G', look:'glow', tone:'data'},
  downlink_2:{from:'C', to:'G2', look:'glow', tone:'data'},
  uplink:{from:'G', to:'D', look:'dash', tone:'ask'},
  downlink_failed:{from:'D', to:'G', look:'dash', tone:'alert'}});
export const TOKEN_KINDS = deepFreeze(['data','raw','copy','alert','forged']);
export const CHIP_TYPES = deepFreeze(['data','original','copy','new','hold','bad','log','warn','alert']);
export const NOTE_TONES = deepFreeze(['good','info','bad','warn','ask','plain']);
export const SOFTWARE = deepFreeze(['영상 선별 AI','운용 판단 AI','보안 SW','데이터 분산 저장 SW','데이터 전달 SW','이상 탐지 복구 AI','노드 운용 SW','구동 SW']);
export const WORDS = deepFreeze({
  page:'운용 시나리오', list:'시나리오', satellite:'위성', player:'재생',
  normal:'정상', abnormal:'비정상', situation:'상황', checks:'확인', software:'관련 SW', twin:'DT에서 재현',
  onboard:'탑재 SW 8종', watching:'상시 감시', acting:'이번 단계 동작',
  play:'재생', pause:'일시정지', replay:'처음부터 재생', previous:'이전 단계', next:'다음 단계', follow:'군집 추적 시점',
  sun:'시나리오 시각',
  cut:'단절', blocked:'차단', failed:'연결 실패',
  legend:{data:'데이터', raw:'원시 영상', copy:'사본', alert:'긴급 경보', forged:'위조 데이터', planned:'계획 경로', unused:'사용 중지'},
  status:{loading:'운용 시나리오 불러오는 중', ready:'', error:'운용 시나리오 표시 실패', imagery_error:'지구 영상 수신 오류',
          no_engine:'지도 엔진 미준비', open_failed:'운용 시나리오 열기 실패'}});
export const TONES = deepFreeze({      // colours; canvas ones are the same in both themes
  canvas:{link:'#8fc6e0', data:'#5cc8f5', raw:'#f3b65c', copy:'#8fe0b4', alert:'#e0705f', ask:'#b29af5',
          forged:'#aab3bf', forged_rim:'#3d3d3d', plane:'#b4c2d6', white:'#ffffff'},
  dom:{dark:{original:'#f3b65c', ask:'#b29af5'}, light:{original:'#8a4a06', ask:'#7a3fc8'}}});

export const SCENARIOS = deepFreeze([
{id:'n1', no:'정상 1', name:'기본 흐름', kind:'normal', sourceShort:'OS-00', card:'촬영에서 지상 수신까지',
 source:'OS-00 (본연구 자료 17, 75쪽)', ops:'n',
 start_s:-12, nodes:['A','B','C','D'], places:['T','G'], names:{},
 situation:{caption:'상황: 위성 A가 촬영 지역 위를 지남',
            text:'위성 A가 영상을 찍어 처리하고 사본을 둔 뒤 지상국으로 보냄', state:null},
 lanes:[{id:'A', title:'위성 A', subtitle:'촬영, 원본'}, {id:'M', title:'위성 B, C, D', subtitle:''}, {id:'G', title:'지상국', subtitle:''}],
 base:{},
 steps:[
  {lane:'A', title:'촬영, 선별', caption:'위성 A가 영상을 찍고 쓸 것을 고름', detail:'영상 선별 AI가 고르고 중요도를 매김',
   state:{focus:'A', beams:['image'], tokens:[{path:['T','A'], kind:'raw'}], chips:{A:[{text:'선별 영상', type:'data'}]}}},
  {lane:'A', title:'보호, 저장', caption:'서명, 암호화 후 원본 저장', detail:'보안 SW가 서명, 암호화, 데이터 분산 저장 SW가 원본 저장',
   state:{focus:'A', chips:{A:[{text:'원본', type:'original'}]}, notes:[{at:'A', text:'서명, 암호화 (PQC)', tone:'good'}]}},
  {lane:'M', title:'사본 2개 배치', caption:'사본을 위성 B, C에 둠', detail:'원본은 A, 사본은 B와 C (복제 수 2)',
   state:{focus:'A', links:{AB:'route', AC:'route'}, tokens:[{path:['A','B'], kind:'copy'}, {path:['A','C'], kind:'copy'}],
          chips:{B:[{text:'사본 1', type:'copy'}], C:[{text:'사본 2', type:'copy'}]}}},
  {lane:'M', title:'지상국 쪽으로 전달', caption:'경로 A → B → D, D가 교신 때 내려보냄', detail:'데이터 전달 SW가 교신 계획으로 경로 계산 (CGR)',
   state:{focus:'A', links:{AB:'route', BD:'route'}, tokens:[{path:['A','B','D'], kind:'data'}], chips:{D:[{text:'전송 대기', type:'hold'}]}}},
  {lane:'G', title:'지상 전송, 수신 확인', caption:'지상국 위를 지날 때 전송, 서명 확인', detail:'지상국이 서명을 검증하고 수신',
   state:{focus:'D', beams:['downlink'], tokens:[{path:['D','G'], kind:'data'}], chips:{D:[]},
          notes:[{at:'G', text:'수신, 서명 확인', tone:'info'}]}}],
 checks:['결과가 지상국에 도착', '사본 2개 유지 (B, C)', '서명 확인 통과'],
 software:'영상 선별 AI, 보안 SW, 데이터 분산 저장 SW, 데이터 전달 SW, 노드 운용 SW',
 twin:'데이터 발생 시각표, 교신 계획, 링크 가시성', more:null},

{id:'n2', no:'정상 2', name:'긴급 이벤트 우선', kind:'normal', sourceShort:'OS-01', card:'긴급 경보를 먼저 지상으로',
 source:'OS-01 (본연구 자료 9쪽)', ops:null,
 start_s:-12, nodes:['A','B','C','D'], places:['T','G'], names:{},
 situation:{caption:'상황: 위성 D에 일반 데이터 3건이 전송 대기 중',
            text:'위성 A가 산불 (예시)을 발견. 이미 쌓인 일반 데이터보다 경보를 먼저 보내야 함', state:null},
 lanes:[{id:'A', title:'위성 A', subtitle:'촬영'}, {id:'M', title:'위성 B, D', subtitle:''}, {id:'G', title:'지상국', subtitle:''}],
 base:{chips:{D:[{text:'일반 3건 대기', type:'hold'}]}},
 steps:[
  {lane:'A', title:'긴급 이벤트 탐지', caption:'영상에서 산불 (예시) 발견', detail:'영상 선별 AI가 긴급으로 분류 (추론 400 ms 이내 목표, 10쪽)',
   state:{focus:'A', beams:['image'], tokens:[{path:['T','A'], kind:'raw'}], chips:{A:[{text:'경보', type:'alert'}]}}},
  {lane:'A', title:'최우선 지정', caption:'경보를 전송 순서 맨 앞에', detail:'운용 판단 AI가 우선순위를 최상으로 지정',
   state:{focus:'A', notes:[{at:'A', text:'우선순위 1 (긴급)', tone:'bad'}]}},
  {lane:'M', title:'경보 먼저 전달', caption:'경보를 A → B → D로', detail:'데이터 전달 SW가 경보부터 보냄, 영상 원본은 A에 보관',
   state:{focus:'A', links:{AB:'route', BD:'route'}, tokens:[{path:['A','B','D'], kind:'alert'}],
          chips:{A:[{text:'원본', type:'original'}], D:[{text:'경보', type:'alert'}, {text:'일반 3건 대기', type:'hold'}]}}},
  {lane:'G', title:'교신 창 첫 순서', caption:'교신이 열리면 경보부터 내려보냄', detail:'지상국이 경보 수신',
   state:{focus:'D', beams:['downlink'], tokens:[{path:['D','G'], kind:'alert'}], chips:{D:[{text:'일반 3건 대기', type:'hold'}]},
          notes:[{at:'G', text:'경보 수신', tone:'bad'}]}},
  {lane:'G', title:'일반 데이터 이어서', caption:'남은 교신 시간에 일반 데이터 전송', detail:'교신 시간이 모자라면 다음 교신으로 넘김',
   state:{focus:'D', beams:['downlink'], tokens:[{path:['D','G'], kind:'data'}], chips:{D:[]},
          notes:[{at:'G', text:'일반 데이터 수신', tone:'info'}]}}],
 checks:['경보가 일반 데이터보다 먼저 도착', '영상 원본은 궤도에 보관'],
 software:'영상 선별 AI, 운용 판단 AI, 데이터 전달 SW',
 twin:'긴급 이벤트가 든 데이터 발생 시각표, 교신 창 길이', more:null},

{id:'n3', no:'정상 3', name:'지상 데이터 요청', kind:'normal', sourceShort:'본 문서 제안', card:'궤도에 둔 데이터를 지상이 요청',
 source:'본 문서 제안 (서비스 창구 미정의, 예비연구 ODT의 DM-02와 같은 형태)', ops:null,
 start_s:-55, nodes:['A','B','C','D'], places:['G'], names:{},
 situation:{caption:'상황: 영상 사본이 위성 C에 있음',
            text:'지상 사용자가 궤도에 둔 영상을 요청. 사본은 위성 C에 있음', state:null},
 lanes:[{id:'G', title:'지상국', subtitle:''}, {id:'D', title:'위성 D', subtitle:'지상국 교신'}, {id:'C', title:'위성 C', subtitle:'사본 보관'}],
 base:{chips:{A:[{text:'원본', type:'original'}], C:[{text:'사본', type:'copy'}]}},
 steps:[
  {lane:'G', title:'데이터 요청', caption:'교신 때 지상국이 요청을 올림', detail:'요청 창구 (서비스 창구)는 현재 SW 8종에 없음 (미정의)',
   state:{focus:'D', beams:['uplink'], tokens:[{path:['G','D'], kind:'data'}], notes:[{at:'G', text:'영상 요청', tone:'ask'}]}},
  {lane:'D', title:'사본 위치 조회', caption:'목록에서 사본 위치 확인 → 위성 C', detail:'운용 판단 AI (SDFI)가 데이터 분산 저장 SW의 Catalog 조회',
   state:{focus:'D', notes:[{at:'D', text:'Catalog 조회: 위성 C', tone:'ask'}]}},
  {lane:'C', title:'사본 받기', caption:'위성 C가 사본을 D로 보냄', detail:'데이터 전달 SW가 C → D 전송',
   state:{focus:'C', links:{CD:'route'}, tokens:[{path:['C','D'], kind:'copy'}], chips:{D:[{text:'요청 데이터', type:'data'}]}}},
  {lane:'G', title:'지상 전송', caption:'교신이 남아 있으면 바로, 아니면 다음 교신 때', detail:'지상국이 수신',
   state:{focus:'D', beams:['downlink'], tokens:[{path:['D','G'], kind:'data'}], chips:{D:[]},
          notes:[{at:'G', text:'요청 데이터 수신', tone:'info'}]}}],
 checks:['요청한 데이터 수신', '사본 위치가 목록과 일치'],
 software:'서비스 창구 (미정의), 운용 판단 AI (SDFI), 데이터 분산 저장 SW (Catalog), 데이터 전달 SW',
 twin:'지상 요청 시각, 교신 계획', more:null},

{id:'a1', no:'비정상 1', name:'위성 간 링크 단절', kind:'abnormal', sourceShort:'OS-02, What-if', card:'링크가 끊겨도 원본 보존, 우회 전달',
 source:'OS-02 (본연구 자료 9쪽), 목표 10쪽', ops:'l',
 start_s:-24, nodes:['A','B','C','D'], places:['G'], names:{},
 situation:{caption:'상황: 위성 A가 B로 데이터를 보내는 중',
            text:'위성 A가 B로 보내던 중 A–B 링크가 끊김 (예: 300 s)',
            state:{focus:'A', links:{AB:'route'}, tokens:[{path:['A','B'], kind:'data'}]}},
 lanes:[{id:'A', title:'위성 A', subtitle:'원본'}, {id:'C', title:'위성 C, D', subtitle:''}, {id:'G', title:'지상국', subtitle:''}],
 base:{chips:{A:[{text:'원본', type:'original'}]}},
 steps:[
  {lane:'A', title:'단절 감지', caption:'A–B 링크 끊김 (예: 300 s)', detail:'OISL 인터페이스 모듈이 신호 끊김을 알리고 구동 SW가 SW에 전달',
   state:{focus:'A', links:{AB:'cut'}}},
  {lane:'A', title:'데이터 보관', caption:'보낼 데이터는 A에 보관, 원본 유지', detail:'데이터 전달 SW가 저장 후 전달로 전환',
   state:{focus:'A', chips:{A:[{text:'원본', type:'original'}, {text:'보관 중', type:'hold'}]}}},
  {lane:'A', title:'우회 경로 계산', caption:'새 경로 A → C → D', detail:'운용 판단 AI가 대기 대신 우회 선택, 데이터 전달 SW가 경로 계산 (CGR)',
   state:{focus:'A', links:{AC:'planned', CD:'planned'}, notes:[{at:'AC', text:'새 경로 A → C → D', tone:'info'}]}},
  {lane:'C', title:'우회 전송', caption:'C가 중계, D가 받음 (30 s 이내 목표)', detail:'우회 전송 완료 30 s 이내 (본연구 자료 10쪽)',
   state:{focus:'A', links:{AC:'route', CD:'route'}, tokens:[{path:['A','C','D'], kind:'data'}],
          chips:{A:[{text:'원본', type:'original'}], D:[{text:'전송 대기', type:'hold'}]}}},
  {lane:'G', title:'지상 수신, 해시 대조', caption:'교신 때 내려보내고 해시 대조', detail:'지상국이 해시와 서명으로 무결성 확인',
   state:{focus:'D', beams:['downlink'], tokens:[{path:['D','G'], kind:'data'}], chips:{D:[]},
          notes:[{at:'G', text:'해시 일치', tone:'good'}]}}],
 checks:['원본 손실 없음', '우회 전송 30 s 이내 (목표)', '해시 일치'],
 software:'데이터 전달 SW, 데이터 분산 저장 SW, 운용 판단 AI, 구동 SW',
 twin:'링크 단절 주입 (시각, 길이), 교신 계획',
 more:'재접속이 빠르면 기다렸다가 B로 다시 보냄'},

{id:'a2', no:'비정상 2', name:'지상 교신 실패', kind:'abnormal', sourceShort:'본 문서 제안', card:'교신 창을 놓쳐도 다음 기회에 전송',
 source:'본 문서 제안 (저장 후 전달: 본연구 자료 17, 89쪽, 교신 계획: ODT 계획 자료 5쪽)', ops:null,
 start_s:-55, nodes:['A','B','C','D'], places:['G','G2'], names:{G:'지상국 1'},
 situation:{caption:'상황: 위성 D가 지상국 1 위를 지나는 중',
            text:'위성 D가 지상국 1과 연결하지 못함 (기상 악화 예시). 다음 교신까지 수 시간', state:null},
 lanes:[{id:'D', title:'위성 D', subtitle:'지상국 교신'}, {id:'C', title:'위성 C', subtitle:''}, {id:'G', title:'지상국 1, 2', subtitle:''}],
 base:{chips:{D:[{text:'전송 대기', type:'hold'}]}},
 steps:[
  {lane:'D', title:'연결 실패', caption:'지상국 1 교신 실패 (기상 악화 예시)', detail:'교신 창 안에 연결이 안 되거나 전송이 끊김',
   state:{focus:'D', beams:['downlink_failed']}},
  {lane:'D', title:'데이터 보관', caption:'보낼 데이터를 D에 보관', detail:'저장 후 전달 (Store-carry-forward)',
   state:{focus:'D', chips:{D:[{text:'보관 중', type:'hold'}]}}},
  {lane:'D', title:'다음 기회 찾기', caption:'교신 계획 확인: 위성 C가 곧 지상국 2 위를 지남', detail:'데이터 전달 SW가 교신 계획으로 가장 빠른 경로 계산 (CGR)',
   state:{focus:'D', notes:[{at:'D', text:'다음 교신: 위성 C, 지상국 2', tone:'info'}]}},
  {lane:'C', title:'위성 C로 넘김', caption:'D → C로 데이터 이동', detail:'C–D는 같은 궤도면 링크 (상시)',
   state:{focus:'C', links:{CD:'reverse'}, tokens:[{path:['D','C'], kind:'data'}],
          chips:{D:[{text:'보관 유지', type:'hold'}], C:[{text:'전송 대기', type:'hold'}]}}},
  {lane:'G', title:'지상국 2로 전송', caption:'위성 C가 지상국 2로 내려보냄', detail:'수신 확인 뒤 D의 보관분 정리',
   state:{focus:'C', beams:['downlink_2'], tokens:[{path:['C','G2'], kind:'data'}], chips:{C:[], D:[]},
          notes:[{at:'G2', text:'지상국 2 수신', tone:'good'}]}}],
 checks:['교신 실패에도 데이터 손실 없음', '다음 교신 기회에 전송'],
 software:'데이터 전달 SW, 노드 운용 SW',
 twin:'교신 실패 주입, 지상국 여러 곳의 교신 계획', more:null},

{id:'a3', no:'비정상 3', name:'노드 장애', kind:'abnormal', sourceShort:'OS-03, What-if', card:'위성 1기 고장, 나머지가 이어받음',
 source:'OS-03 (본연구 자료 9쪽), 목표 10, 41쪽', ops:'f',
 start_s:-24, nodes:['A','B','C','D'], places:['G'], names:{},
 situation:{caption:'상황: 원본 A, 사본 B와 C를 저장한 상태',
            text:'위성 B의 저장 모듈에 이상 발생 (예시). 재시작으로 복구되지 않음', state:null},
 lanes:[{id:'B', title:'위성 B', subtitle:'장애 노드'}, {id:'A', title:'위성 A', subtitle:'원본'}, {id:'M', title:'위성 C, D', subtitle:''}],
 base:{chips:{A:[{text:'원본', type:'original'}], B:[{text:'사본 1', type:'copy'}], C:[{text:'사본 2', type:'copy'}]}},
 steps:[
  {lane:'B', title:'이상 감지', caption:'위성 B 저장 모듈 이상', detail:'이상 탐지 복구 AI가 감시값으로 이상 판정',
   state:{focus:'B', faults:{B:'저장 모듈 이상'}}},
  {lane:'B', title:'재시작, 실패', caption:'모듈 재시작으로 복구 안 됨', detail:'판정에서 복구 명령까지 10 s 이내 (목표, 41쪽)',
   state:{focus:'B', notes:[{at:'B', text:'재시작 → 복구 실패', tone:'bad'}]}},
  {lane:'B', title:'장애 알림, B 제외', caption:'다른 위성에 장애 알림 (A2A), B를 경로와 저장에서 뺌', detail:'운용 판단 AI가 재구성 결정',
   state:{focus:'B', notice:{from:'B', text:'장애 알림 (A2A)', to:['A','C','D']}, links:{AB:'unused', BD:'unused'},
          chips:{B:[{text:'사본 1 못 씀', type:'bad'}]}}},
  {lane:'A', title:'사본 다시 만들기', caption:'원본으로 새 사본을 D에 만듦 (C 중계)', detail:'데이터 분산 저장 SW가 재복제, 데이터 전달 SW는 B를 뺀 경로 사용',
   state:{focus:'A', links:{AC:'route', CD:'route'}, tokens:[{path:['A','C','D'], kind:'copy'}], chips:{D:[{text:'새 사본', type:'new'}]}}},
  {lane:'M', title:'작업 계속', caption:'사본 2개 회복 (60 s 이내 목표)', detail:'복제 수 자동 복구 60 s 이내 (본연구 자료 10, 90쪽)',
   state:{focus:'A', notes:[{at:'CD', text:'사본 2개 회복 (C, D)', tone:'good'}]}}],
 checks:['사본 2개 회복', '장애에서 재구성까지 60 s 이내 (목표)', '작업 중단 없음'],
 software:'이상 탐지 복구 AI, 운용 판단 AI (A2A), 데이터 분산 저장 SW, 데이터 전달 SW',
 twin:'노드 장애 주입, 재시작 결과 (성공, 실패)',
 more:'노드 전체가 멈추면 하트비트 (1 s) 끊김으로 감지 (본연구 자료 90쪽)'},

{id:'a4', no:'비정상 4', name:'저장 공간 부족', kind:'abnormal', sourceShort:'본 문서 제안', card:'저장 공간이 차도 중요한 데이터 보존',
 source:'본 문서 제안 (저장 용량 관리 미정의, 자원 부족: ODT 계획 자료 13쪽)', ops:null,
 start_s:-20, nodes:['A','B','C','D'], places:['G'], names:{},
 situation:{caption:'상황: 교신 공백이 길어 위성 A에 데이터가 쌓임',
            text:'긴 교신 공백 동안 영상이 계속 들어와 위성 A의 저장 공간이 92%까지 참', state:null},
 lanes:[{id:'A', title:'위성 A', subtitle:'저장 부족'}, {id:'C', title:'위성 C', subtitle:'여유 있음'}],
 base:{chips:{A:[{text:'원본', type:'original'}]}, warnings:{A:'저장 92%'}},
 steps:[
  {lane:'A', title:'저장 92% 경고', caption:'저장 공간 경고 (기준 예: 90%)', detail:'노드 운용 SW가 저장량 보고, 운용 판단 AI가 경고 수신',
   state:{focus:'A', notes:[{at:'A', text:'경고 기준 90% (가정)', tone:'warn'}]}},
  {lane:'A', title:'정리 대상 고르기', caption:'지상 전송을 마쳤고 사본이 있는 데이터부터', detail:'긴급 데이터와 원본은 보존 (본 문서 제안 규칙)',
   state:{focus:'A', notes:[{at:'A', text:'보존: 긴급, 원본', tone:'good'}, {at:'A', text:'정리: 전송 완료, 사본 있음', tone:'warn'}]}},
  {lane:'C', title:'일부를 위성 C로', caption:'여유 있는 위성 C로 일부 이동', detail:'데이터 분산 저장 SW가 C에 저장하고 Catalog 갱신',
   state:{focus:'A', links:{AC:'route'}, tokens:[{path:['A','C'], kind:'data'}], chips:{C:[{text:'옮긴 데이터', type:'data'}]}}},
  {lane:'A', title:'정리 후 저장 재개', caption:'저장 70%, 새 영상 저장 계속', detail:'지우거나 옮긴 데이터는 로그로 남김',
   state:{focus:'A', warnings:{A:''},
          chips:{A:[{text:'원본', type:'original'}, {text:'저장 70%', type:'data'}, {text:'로그', type:'log'}]}}}],
 checks:['긴급 데이터와 원본 손실 없음', '저장 재개'],
 software:'저장 용량 관리 (미정의), 데이터 분산 저장 SW, 운용 판단 AI',
 twin:'데이터 발생량, 저장 용량, 교신 공백 길이', more:null},

{id:'a5', no:'비정상 5', name:'연산 자원 부족', kind:'abnormal', sourceShort:'What-if', card:'처리가 밀리면 다른 위성과 분담',
 source:'What-if 연산자원 부족 (ODT 계획 자료 5쪽), 협력 추론 (본연구 자료 103쪽)', ops:null,
 start_s:-20, nodes:['A','B','C','D'], places:['G'], names:{},
 situation:{caption:'상황: 위성 A에 처리할 영상이 쌓이는 중',
            text:'위성 A가 식 구간에 들어가 전력이 제한되는데 처리할 영상이 밀림', state:null},
 lanes:[{id:'A', title:'위성 A', subtitle:'처리 밀림'}, {id:'B', title:'위성 B', subtitle:'여유 있음'}],
 base:{chips:{A:[{text:'처리 대기 12건', type:'warn'}]}},
 steps:[
  {lane:'A', title:'처리 대기 증가', caption:'식 구간 전력 제한, 처리 대기 증가', detail:'노드 운용 SW가 자원 사용량과 대기 건수 보고',
   state:{focus:'A', warnings:{A:'전력 제한 (식 구간)'}}},
  {lane:'A', title:'분담 결정', caption:'위성 B에 처리 일부를 요청 (A2A)', detail:'운용 판단 AI가 협력 추론 요청 (본연구 자료 103쪽)',
   state:{focus:'A', notice:{from:'A', text:'협력 추론 요청 (A2A)', to:['B']}}},
  {lane:'B', title:'일부를 B로', caption:'영상 일부를 B로 보냄', detail:'데이터 전달 SW가 A → B 전송',
   state:{focus:'B', links:{AB:'route'}, tokens:[{path:['A','B'], kind:'data'}],
          chips:{A:[{text:'처리 대기 6건', type:'warn'}], B:[{text:'처리 중 6건', type:'warn'}]}}},
  {lane:'A', title:'결과 합치기', caption:'B의 처리 결과를 A로 돌려받음', detail:'A가 결과를 합쳐 다음 흐름 (보호, 저장, 전달) 진행',
   state:{focus:'A', links:{AB:'reverse'}, tokens:[{path:['B','A'], kind:'data'}], warnings:{A:''},
          chips:{A:[{text:'처리 완료', type:'data'}], B:[]}}}],
 checks:['처리 대기 해소', '결과 누락 없음'],
 software:'연산 자원 관리 (미정의), 운용 판단 AI (A2A), 데이터 전달 SW',
 twin:'전력 (일조, 식) 모델, HW 모델 처리시간', more:null},

{id:'a6', no:'비정상 6', name:'데이터 손상', kind:'abnormal', sourceShort:'본 문서 제안', card:'깨진 사본을 찾아 복구',
 source:'본 문서 제안 (해시 대조: 본연구 자료 9쪽)', ops:null,
 start_s:-20, nodes:['A','B','C','D'], places:['G'], names:{},
 situation:{caption:'상황: 원본 A, 사본 B와 C를 저장한 상태',
            text:'위성 C의 사본을 점검하다 해시 불일치 발견 (비트 오류 예시)', state:null},
 lanes:[{id:'C', title:'위성 C', subtitle:'사본 2'}, {id:'A', title:'위성 A', subtitle:'원본'}],
 base:{chips:{A:[{text:'원본', type:'original'}], B:[{text:'사본 1', type:'copy'}], C:[{text:'사본 2', type:'copy'}]}},
 steps:[
  {lane:'C', title:'손상 발견', caption:'사본 2의 해시가 다름', detail:'데이터 분산 저장 SW가 주기 점검 중 해시 불일치 발견',
   state:{focus:'C', faults:{C:'해시 불일치'}}},
  {lane:'C', title:'손상 사본 격리', caption:'손상 사본을 못 쓰게 표시, 목록 갱신', detail:'Catalog에서 사본 2 제외',
   state:{focus:'C', chips:{C:[{text:'사본 2 못 씀', type:'bad'}]}}},
  {lane:'A', title:'정상 사본 다시 받기', caption:'위성 A의 원본으로 다시 복제', detail:'A → C 재전송',
   state:{focus:'A', links:{AC:'route'}, tokens:[{path:['A','C'], kind:'copy'}], faults:{C:''}, chips:{C:[{text:'새 사본', type:'new'}]}}},
  {lane:'C', title:'해시 확인', caption:'새 사본 해시 일치, 목록 복구', detail:'복제 수 2 회복',
   state:{focus:'C', notes:[{at:'C', text:'해시 일치, 사본 2개', tone:'good'}]}}],
 checks:['손상 사본 사용 안 함', '복제 수 회복'],
 software:'데이터 분산 저장 SW (Catalog), 보안 SW (해시, 서명)',
 twin:'비트 오류 주입', more:null},

{id:'a7', no:'비정상 7', name:'보안 이상', kind:'abnormal', sourceShort:'본 문서 제안 (89쪽 시험)', card:'위조 데이터 차단',
 source:'본 문서 제안 (예비연구 BPSec 위조 50/50 차단, 본연구 자료 89쪽)', ops:null,
 start_s:-20, nodes:['A','B','C','D','X'], places:['G'], names:{},
 situation:{caption:'상황: 인증되지 않은 노드가 접근',
            text:'인증되지 않은 노드가 위성 B에 위조 데이터를 보냄', state:null},
 lanes:[{id:'X', title:'미확인 노드', subtitle:''}, {id:'B', title:'위성 B', subtitle:''}, {id:'M', title:'위성 A, C, D', subtitle:''}],
 base:{links:{XB:'hidden'}},
 steps:[
  {lane:'X', title:'위조 데이터 전송', caption:'미확인 노드 → 위성 B', detail:'서명이 없거나 틀린 번들',
   state:{focus:'B', links:{XB:'route'}, tokens:[{path:['X','B'], kind:'forged'}]}},
  {lane:'B', title:'서명 검증 실패', caption:'보안 SW가 서명 검증 실패', detail:'BPSec 서명 확인 (예비연구 위조 50건 모두 차단, 89쪽)',
   state:{focus:'B', links:{XB:'route'}, notes:[{at:'B', text:'서명 검증 실패', tone:'bad'}]}},
  {lane:'B', title:'차단, 연결 거부', caption:'데이터 폐기, 해당 노드 연결 거부', detail:'OISL 연결 대상에서 제외',
   state:{focus:'B', links:{XB:'cut'}}},
  {lane:'M', title:'알림, 기록', caption:'다른 위성에 보안 알림 (A2A), 다음 교신 때 지상 보고', detail:'로그를 남겨 지상에서 분석',
   state:{focus:'B', notice:{from:'B', text:'보안 알림 (A2A)', to:['A','C','D']}, chips:{B:[{text:'로그', type:'log'}]}}}],
 checks:['위조 데이터 저장, 전달 안 됨', '다른 위성도 같은 노드 거부'],
 software:'보안 SW (BPSec, ZT), 데이터 전달 SW, 운용 판단 AI (A2A)',
 twin:'위조 노드, 위조 번들 주입',
 more:'서명 처리 시 처리시간 3.1~9.0배 (예비연구, 89쪽)'},

{id:'a8', no:'비정상 8', name:'복합 장애', kind:'abnormal', sourceShort:'What-if 복합', card:'장애가 겹쳐도 순서대로 복구',
 source:'What-if 복합 장애, 부분 해제, 복구 (ODT 계획 자료 8, 12쪽)', ops:null,
 start_s:-24, nodes:['A','B','C','D'], places:['G'], names:{},
 situation:{caption:'상황: 위성 A가 B로 데이터를 보내는 중',
            text:'A–B 링크가 끊긴 뒤 우회하려던 위성 C도 고장',
            state:{focus:'A', links:{AB:'route'}, tokens:[{path:['A','B'], kind:'data'}]}},
 lanes:[{id:'A', title:'위성 A', subtitle:'원본'}, {id:'C', title:'위성 C', subtitle:''}, {id:'M', title:'위성 B, D', subtitle:''}],
 base:{chips:{A:[{text:'원본', type:'original'}]}},
 steps:[
  {lane:'A', title:'단절, 우회 시작', caption:'A–B 끊김, C로 우회 시도', detail:'비정상 1과 같은 처리',
   state:{focus:'A', links:{AB:'cut', AC:'planned'}}},
  {lane:'C', title:'우회 경로도 장애', caption:'위성 C 고장, 우회 불가', detail:'C가 장애 알림 (A2A), C 쪽 링크 사용 중지',
   state:{focus:'C', faults:{C:'노드 장애'}, links:{AC:'unused', CD:'unused'},
          notice:{from:'C', text:'장애 알림 (A2A)', to:['A','B','D']}}},
  {lane:'A', title:'보관, 순서 조정', caption:'데이터 보관, 긴급분부터 보내도록 순서 조정', detail:'운용 판단 AI가 남은 링크와 교신 계획으로 재계획',
   state:{focus:'A', chips:{A:[{text:'원본', type:'original'}, {text:'보관 중', type:'hold'}]}}},
  {lane:'M', title:'A–B 복구, 전송', caption:'A–B 링크 복구 (부분 해제), 보관분 전송', detail:'B → D → 지상국',
   state:{focus:'A', links:{AB:'route', BD:'route'}, tokens:[{path:['A','B','D'], kind:'data'}], chips:{A:[{text:'원본', type:'original'}]}}},
  {lane:'C', title:'C 복구, 사본 맞춤', caption:'C 복구 뒤 빠진 사본과 목록 맞춤', detail:'메타데이터 동기화 99% 이상 목표 (본연구 자료 10쪽)',
   state:{focus:'C', faults:{C:''}, links:{AC:'route', CD:'normal'}, tokens:[{path:['A','C'], kind:'copy'}],
          chips:{C:[{text:'사본 맞춤', type:'copy'}]}}}],
 checks:['장애가 겹쳐도 데이터 손실 없음', '복구 순서대로 정상화'],
 software:'운용 판단 AI, 데이터 전달 SW, 데이터 분산 저장 SW, 이상 탐지 복구 AI',
 twin:'장애 여러 개를 시각을 달리해 주입, 부분 해제', more:null}
]);

// The scenario of an id, or null.
export function scenarioById(id) {
  return SCENARIOS.find(scenario => scenario.id === id) ?? null;
}

// The type of a chip from its words, the first rule that holds: 경보 alert; 처리 대기, 처리 중 warn; 대기, 보관 hold;
// 못 씀 bad; 새 사본 new; 사본 copy; 원본 original; 로그 log; anything else data.
// Every chip written above carries the type this gives.
export function chipType(text) {
  const words = String(text ?? '');
  if (words.includes('경보')) return 'alert';
  if (words.includes('처리 대기') || words.includes('처리 중')) return 'warn';
  if (words.includes('대기') || words.includes('보관')) return 'hold';
  if (words.includes('못 씀')) return 'bad';
  if (words.includes('새 사본')) return 'new';
  if (words.includes('사본')) return 'copy';
  if (words.includes('원본')) return 'original';
  if (words.includes('로그')) return 'log';
  return 'data';
}

function patchTexts(patch, add) {
  if (!patch) return;
  for (const chips of Object.values(patch.chips ?? {})) for (const chip of chips) add(chip.text);
  for (const text of Object.values(patch.faults ?? {})) add(text);
  for (const text of Object.values(patch.warnings ?? {})) add(text);
  for (const note of patch.notes ?? []) add(note.text);
  if (patch.notice) add(patch.notice.text);
}

function leafTexts(value, add) {
  if (typeof value === 'string') add(value);
  else if (value !== null && typeof value === 'object') for (const child of Object.values(value)) leafTexts(child, add);
}

function collectTexts() {
  const seen = new Set();
  const add = text => { if (typeof text === 'string' && text !== '') seen.add(text); };
  for (const scenario of SCENARIOS) {
    for (const key of ['no', 'name', 'card', 'sourceShort', 'source']) add(scenario[key]);
    add(scenario.situation.caption);
    add(scenario.situation.text);
    for (const lane of scenario.lanes) add(lane.title);
    for (const name of Object.values(scenario.names)) add(name);
    for (const step of scenario.steps) {
      add(step.title);
      add(step.caption);
      add(step.detail);
      patchTexts(step.state, add);
    }
    patchTexts(scenario.base, add);
    patchTexts(scenario.situation.state, add);
    for (const check of scenario.checks) add(check);
    add(scenario.software);
    add(scenario.twin);
    add(scenario.more);
  }
  leafTexts(NAMES, add);
  leafTexts(ROLES, add);
  for (const plane of PLANES) add(plane.name);
  leafTexts(SOFTWARE, add);
  leafTexts(WORDS, add);
  const normal = SCENARIOS.filter(scenario => scenario.kind === 'normal').length;
  add(`${WORDS.normal} ${normal}종`);
  add(`${WORDS.abnormal} ${SCENARIOS.length - normal}종`);
  add(`${SCENARIOS.length}종`);
  return Object.freeze([...seen]);
}

const TEXTS = collectTexts();

// Every string that can reach the screen, each once, first seen first (the English phrasebook is checked against it).
// A list of its own each call, so a caller may sort or filter it.
export function scenarioTexts() {
  return TEXTS.slice();
}
