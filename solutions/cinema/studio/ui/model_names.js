import {CONCEPT_AIRCRAFT} from '../../../../platform/web/domains/concept_aircraft.js';
// The names the page shows. The index keeps each model's own title as its maker gave it; a tile has room for a short name
// in the words of the program. What has none here (satellites, own designs) keeps its title.
// What is flown here as well goes by its name there (flight_simulation/mission/catalog.py).
const NAMES={
  kp2a:'KP-2A',kp2a_skid:'KP-2A 스키드',drone_kp2_mini:'KP-2C',joby_s4:'Joby S4',amvlab_evtol:'AMVLab',volocity:'VoloCity',projectairsim_airtaxi:'에어택시',
  drone_camera:'촬영용 쿼드',drone_compact:'소형 쿼드',drone_powered_glider:'모터 글라이더',drone_high_wing:'고익 훈련기',drone_vtol_pusher:'리프트 푸셔 VTOL',
  amvlab_drone:'화물 드론',drone_hex_pro:'헥사로터',drone_utility:'다목적 쿼드',global_hawk:'글로벌 호크',
  aerodt_child_01:'어린이, 빨간 후드',aerodt_child_02:'어린이, 노란 니트',aerodt_child_03:'어린이, 줄무늬 셔츠',aerodt_dog_01:'반려견',
  aerodt_ground_crew_01:'지상 요원, 노란 조끼',aerodt_ground_crew_02:'지상 요원, 주황 조끼',aerodt_pilot_01:'조종사',aerodt_officer_01:'보안 요원',aerodt_staff_01:'터미널 직원',
  aerodt_person_01:'승객, 남색 재킷',aerodt_person_02:'승객, 낙타색 코트',aerodt_person_03:'승객, 회색 후드',aerodt_person_04:'승객, 크림색 니트',
  aerodt_person_05:'승객, 올리브 셔츠',aerodt_person_06:'승객, 하늘색 셔츠',aerodt_person_07:'승객, 흰 티셔츠',aerodt_person_08:'승객, 자주색 재킷',
  poly_flying_gull:'갈매기',vertiport_facilities_boarding_pavilion:'탑승동',vertiport_facilities_charging_station:'충전소',
  vertiport_facilities_gate_lounge:'대기실',vertiport_facilities_gate_lounge_party:'대기실, 승객',
  luggage_carrier_cabin_coral:'기내 가방, 산호색',luggage_carrier_cabin_graphite:'기내 가방, 회색',luggage_carrier_cabin_navy:'기내 가방, 남색',luggage_carrier_cabin_silver:'기내 가방, 은색',
  luggage_carrier_large_burgundy:'큰 가방, 자주색',luggage_carrier_large_sage:'큰 가방, 연두색',luggage_shopping_bag_crimson:'쇼핑백, 빨강',luggage_shopping_bag_ivory:'쇼핑백, 아이보리',
  luggage_briefcase:'서류 가방',luggage_duffel_navy:'더플백, 남색',luggage_duffel_olive:'더플백, 올리브',
  terminal_furniture_bin:'휴지통',terminal_furniture_cafe_counter:'카페',terminal_furniture_entrance:'입구',terminal_furniture_exit:'출구',terminal_furniture_gate:'탑승 게이트',
  terminal_furniture_id_check:'신분 확인대',terminal_furniture_info_board:'안내판',terminal_furniture_kiosk:'키오스크',terminal_furniture_lounge_seats:'대기 의자',terminal_furniture_plant:'화분',
  terminal_furniture_queue_post:'대기선 기둥',terminal_furniture_restroom:'화장실',terminal_furniture_security_lane:'보안 검색대',terminal_furniture_shop:'매장',
  terminal_furniture_sofa:'소파',terminal_furniture_table_set:'테이블',
};
export function modelName(asset){
  const figure=/^kenney_blocky_person_([a-z])$/.exec(asset?.id??'');
  return NAMES[asset?.id]??CONCEPT_AIRCRAFT[asset?.id]?.[0]??(figure?`블록 인형 ${figure[1].toUpperCase()}`:shortTitle(asset?.title));
}
// The whole name, for the page about the model.
export const fullName=asset=>asset?.group==='satellite'?String(asset.title??'').replace(/\s*\(A\)$/,''):modelName(asset);
// A mission is called by its short name where its record gives one: 'Quick Scatterometer (QuikSCAT)' is QuikSCAT.
function shortTitle(title=''){
  const words=String(title).replace(/\s*\(A\)$/,'').replace(/ (?:Satellite|위성) \(/,' ('),named=/^(.{15,}?) \(([^()]+)\)/.exec(words);
  return LONG[words]??(named?named[2]:words.replace(/ \([^()]*\)$/,''));
}
const LONG=Object.freeze({
  'Advanced Composition Explorer':'ACE','Aeronomy of Ice in the Mesosphere':'AIM','Solar and Heliospheric Observatory':'SOHO',
  'Solar Dynamics Observatory':'SDO','Deep Space Climate Observatory (DSCOVR) (Triana)':'DSCOVR','GPM Core Observatory':'GPM',
  'Ocean Surface Topography Mission (OSTM Jason-2)':'Jason-2','Nancy Grace Roman Space Telescope':'Roman','Spitzer Space Telescope':'Spitzer',
  'CubeSat - 2 RU Generic':'2U 큐브샛','CubeSat - ICECube':'IceCube','CubeSat - MiRaTa':'MiRaTA','Sentinel-6 Michael Freilich':'Sentinel-6',
  'SSL-1300 정지궤도 통신위성 버스':'SSL-1300','Jason 계열 해양고도계 위성':'Jason 계열','Swift 감마선 관측위성':'Swift',
  'GOES-R 계열 (GOES 16~19)':'GOES-R 계열','Landsat 1, 2, and 3':'Landsat 1~3','Landsat 4 and 5':'Landsat 4, 5','Starlink형 평판 위성':'Starlink형',
});

// The four kinds of the list. The first two hold what is flown here, the last every group with its heading.
export const KINDS=Object.freeze([
  {id:'aam',label:'AAM',groups:['lab','uam']},{id:'drone',label:'드론',groups:['drone']},
  {id:'satellite',label:'위성',groups:['satellite']},{id:'all',label:'전체',groups:null},
]);
export const kindOf=group=>KINDS.find(kind=>kind.groups?.includes(group))?.id??'all';

// The terms a model is used on, as its record words them.
const RIGHTS={'operator-owned':'자체 보유','AeroDT own work':'자체 제작','project-authored':'자체 제작','AeroDT original':'자체 제작',
  'NASA media guidelines':'NASA 이용 지침','public domain (US Government work)':'공공 저작물, 미국 정부','Project owner/provider review':'제공자 확인 필요',
  'Fab licence (purchased)':'Fab 구매 사용권'};
export const rightsWord=label=>RIGHTS[label]??label??'';

// The motions a model carries, by the names in its file.
const CLIPS={idle:'서 있기',walk:'걷기',sit:'앉기',signal:'수신호',static:'정지',sprint:'달리기',drive:'운전',die:'쓰러지기','pick-up':'줍기','emote-yes':'끄덕이기','emote-no':'고개 젓기',
  'holding-right':'오른손 들기','holding-left':'왼손 들기','holding-both':'양손 들기','holding-right-shoot':'오른손 겨누기','holding-left-shoot':'왼손 겨누기','holding-both-shoot':'양손 겨누기',
  'attack-melee-right':'오른손 휘두르기','attack-melee-left':'왼손 휘두르기','attack-kick-right':'오른발 차기','attack-kick-left':'왼발 차기','interact-right':'오른손 누르기','interact-left':'왼손 누르기',
  'wheelchair-sit':'휠체어 앉기','wheelchair-move-forward':'휠체어 전진','wheelchair-move-back':'휠체어 후진','wheelchair-move-left':'휠체어 왼쪽','wheelchair-move-right':'휠체어 오른쪽'};
export const clipName=(clip,index=0)=>CLIPS[clip]??`동작 ${index+1}`;
// The forms of one model, in the words of the page.
const FORMS={'비행 리그':'움직임용','원본 자료':'원본','model traffic lod':'간략 형상','객실 단면':'객실 단면'};
export const formName=label=>FORMS[label]??(/^flight .* airframe$/.test(label)?'동체 형상':label);
// Who made it, short enough for one line. The whole record is behind 이용 조건.
export function creditWord(credit=''){
  const words=String(credit??'');
  if(/^AeroDT/.test(words))return 'AerODT';
  if(/^purchased on Fab/.test(words))return 'Fab 판매 모델';
  return words.split(/;| \/ | \(/)[0].replace(' 자체 제작','');
}
