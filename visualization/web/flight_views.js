// The views and the keys of a flight, the same wherever an aircraft is flown (2026-12-26, AAM in three parts): the
// flight room (solutions/aam/flight_simulation/ui) and the flights on the map read this one list. A view that a
// flight does not have is left out and leaves its number free: the others keep theirs.
//
//   pilot   the seat: left out for a drone, a fixed wing model and an aircraft without a cockpit record
//   chase   behind the aircraft, in one of two ways (CHASE_WAYS)
//   fpv     the aircraft's own camera
//   ground  the eye of a person standing at the start
//   top     straight down from above
const word=(ko,en)=>Object.freeze({ko,en});
export const FLIGHT_VIEWS=Object.freeze([
  Object.freeze({id:'pilot',key:'1',icon:'yoke',ko:'조종석',en:'Cockpit'}),
  Object.freeze({id:'chase',key:'2',icon:'plane',ko:'추적',en:'Chase'}),
  Object.freeze({id:'fpv',key:'3',icon:'camera',ko:'기체 카메라',en:'Aircraft camera'}),
  Object.freeze({id:'ground',key:'4',icon:'eye',ko:'육안',en:'Ground view'}),
  Object.freeze({id:'top',key:'5',icon:'top_view',ko:'상공',en:'Overhead'}),
]);
// The way held to the heading comes first and is the one a first visit gets. The choice is kept under one name for
// every flight, the room's and the map's (CHASE_WAY_KEY is chase_follow.js's FOLLOW_STYLE_KEY).
export const CHASE_WAYS=Object.freeze([
  Object.freeze({id:'heading',ko:'진행 방향 고정',en:'Held to heading'}),
  Object.freeze({id:'free',ko:'자유 시점',en:'Free view'}),
]);
export const CHASE_WAY_KEY='aerodt.camera.followStyle';
export const chaseWay=value=>CHASE_WAYS.some(way=>way.id===value)?value:CHASE_WAYS[0].id;

const byCode=new Map(FLIGHT_VIEWS.flatMap(view=>[['Digit'+view.key,view.id],['Numpad'+view.key,view.id]]));
// The view a key asks for, or null. Pass the views this flight has: a number whose view is missing does nothing.
export function viewKey(code,available=null){
  const id=byCode.get(code)??null;
  return id&&available&&!Array.from(available).includes(id)?null:id;
}
export const flightViews=available=>available?FLIGHT_VIEWS.filter(view=>Array.from(available).includes(view.id)):[...FLIGHT_VIEWS];
export const viewLabel=(id,language='ko')=>FLIGHT_VIEWS.find(view=>view.id===id)?.[language==='en'?'en':'ko']??'';
// The menu 시점 of the flight room and of the map: the number of its key, the name and a tick at the view in sight, under
// them the ways behind the aircraft (styles: flight-views and flight-ways of platform/web/shell/app_sidebar.css).
// `say(ko, en)` is the page's word in its language. What is pressed and what this flight does not have the page
// writes on the buttons, `views` and `ways` by their ids.
export function viewChoices(document,say,{onView,onWay}){
  const button=(kind,{id,ko,en},press)=>{
    const node=document.createElement('button');
    node.type='button';node.textContent=say(ko,en);node.onclick=()=>press(id);
    node.setAttribute('data-'+kind,id);node.setAttribute('aria-pressed','false');
    return node;
  };
  const box=(name,...children)=>{const node=document.createElement('div');node.className=name;node.append(...children);return node;};
  const group=(label,node)=>{node.setAttribute('role','group');node.setAttribute('aria-label',label);return node;};
  const views=new Map(FLIGHT_VIEWS.map(view=>{
    const node=button('view',view,onView);
    node.className='adt-btn adt-btn--s adt-btn--quiet';node.title=`${say(view.ko,view.en)} (${view.key})`;
    node.setAttribute('aria-keyshortcuts',view.key);
    return [view.id,node];
  }));
  const ways=new Map(CHASE_WAYS.map(way=>[way.id,button('chase',way,onWay)]));
  const behind=document.createElement('span');behind.textContent=say('추적','Chase');
  return {views,ways,nodes:[group(say('비행 시점','Flight views'),box('flight-views',...views.values())),
    group(behind.textContent,box('flight-ways',behind,box('adt-seg',...ways.values())))]};
}
// Flying by hand begins in the seat where there is one. An automatic flight and a replay begin behind the aircraft.
export const firstView=({seat=false,automatic=false}={})=>seat&&!automatic?'pilot':'chase';

// What a key does, in vertical flight and on the wing. `keys` are the caps to draw, `codes` what a keyboard sends.
// A row with one word for both has the same object twice.
const row=(id,keys,codes,vertical,wing=vertical)=>Object.freeze({id,keys:Object.freeze(keys),codes:Object.freeze(codes),
  vertical:Object.freeze(vertical),wing:Object.freeze(wing)});
export const FLIGHT_KEYS=Object.freeze([
  row('power',['W','S'],['KeyW','KeyS'],[word('상승','Climb'),word('하강','Descend')],[word('가속','Speed up'),word('감속','Slow down')]),
  row('yaw',['A','D'],['KeyA','KeyD'],[word('왼쪽 회전','Turn left'),word('오른쪽 회전','Turn right')]),
  row('yaw_near',['Q','E'],['KeyQ','KeyE'],[word('왼쪽 회전','Turn left'),word('오른쪽 회전','Turn right')]),
  row('move',['↑','↓','←','→'],['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'],
    [word('전진','Forward'),word('후진','Back'),word('왼쪽 이동','Move left'),word('오른쪽 이동','Move right')],
    [word('하강','Descend'),word('상승','Climb'),word('좌선회','Bank left'),word('우선회','Bank right')]),
  row('height',['Z','X'],['KeyZ','KeyX'],[word('상승','Climb'),word('하강','Descend')]),
  row('cruise',['T'],['KeyT'],[word('순항으로 전환','Change to cruise')],[word('수직 비행으로 전환','Change to vertical flight')]),
  row('start',['Space'],['Space'],[word('이륙, 자동 착륙','Take off, land automatically')]),
  row('fine',['Shift'],['ShiftLeft','ShiftRight'],[word('정밀 조작','Fine control')]),
  row('pause',['P'],['KeyP'],[word('일시정지','Pause')]),
  row('photo',['C'],['KeyC'],[word('사진','Photo')]),
  row('film',['V'],['KeyV'],[word('녹화','Record')]),
  row('nose',['Home'],['Home'],[word('기수 정면','Look ahead')]),
  row('views',['1','2','3','4','5'],['Digit1','Digit2','Digit3','Digit4','Digit5'],FLIGHT_VIEWS.map(view=>word(view.ko,view.en))),
  row('leave',['Esc'],['Escape'],[word('조종석 나가기','Leave the cockpit')]),
]);
// The button of the T key says where the aircraft is, not what the key will do.
export const FLIGHT_STATES=Object.freeze({
  vertical:word('수직 비행','Vertical flight'),transition:word('천이 중','In transition'),cruise:word('순항','Cruise')});
