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
// writes on the buttons, `views` and `ways` by their ids. With `adjust` the rows of the view in sight stand under them
// (viewAdjust), brought up to date by `paint()`.
export function viewChoices(document,say,{onView,onWay,adjust=null}){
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
  const rows=adjust?viewAdjust(document,say,adjust):null;
  return {views,ways,nodes:[group(say('비행 시점','Flight views'),box('flight-views',...views.values())),
    group(behind.textContent,box('flight-ways',behind,box('adt-seg',...ways.values()))),...(rows?[rows.root]:[])],paint:()=>rows?.paint()};
}

// What can be set in the view in sight, the same rows on every page (2026-12-30, user request: 시뮬레이션과 운용은 모두
// 똑같이, 공용으로). Behind the aircraft: the side it is seen from and the angle over it. In the seat: where to look, the
// display to frame, the units of the glass, the height of the eyes and the lens. A lower value stands left, a higher one
// right, 기본 at the end.
export const AIRCRAFT_SIDES=Object.freeze([
  Object.freeze({id:'front',ko:'앞에서',en:'Front'}),Object.freeze({id:'side',ko:'옆에서',en:'Side'}),Object.freeze({id:'rear',ko:'뒤에서',en:'Rear'})]);
export const SEAT_LOOKS=Object.freeze([
  Object.freeze({id:'pilot',ko:'정면',en:'Ahead'}),Object.freeze({id:'overhead',ko:'천장 패널',en:'Overhead panel'}),
  Object.freeze({id:'cabin',ko:'객실',en:'Cabin'}),Object.freeze({id:'seat',ko:'승객석',en:'Passenger seat'})]);
export const SEAT_PANELS=Object.freeze([
  Object.freeze({id:'all',ko:'계기판 전체',en:'Full panel'}),Object.freeze({id:'pfd',ko:'PFD (주비행)',en:'PFD (Flight)'}),
  Object.freeze({id:'nav',ko:'NAV (항법)',en:'NAV (Navigation)'}),Object.freeze({id:'system',ko:'VISION (전력)',en:'VISION (Electrical)'}),
  Object.freeze({id:'console',ko:'조종면',en:'Flight controls'}),Object.freeze({id:'standby',ko:'예비 자세계',en:'Standby attitude'})]);
const PANEL_UNITS=Object.freeze([Object.freeze({id:'aviation',ko:'KT, FT',en:'KT, FT'}),Object.freeze({id:'si',ko:'M/S, M',en:'M/S, M'})]);
// `page.read()` says what there is to set now, or null: {sides, angle} or {looks, at, panels, units, people, eye, lens},
// `sides` true, `looks` and `panels` ids of the lists above, `at` the look in sight, `people` whether the seats are shown
// taken, `angle` (degrees), `eye` (cm) and `lens` (degrees) each {value, min, max}. A row without one is left out. What a
// row does is the page's: from(side), angle(steps), look(id), near(id), panel(id), units(id), people(), eye(steps),
// lens(steps); a step of 0 is 기본.
function viewAdjust(document,say,page){
  const el=(tag,name,text)=>{const node=document.createElement(tag);if(name)node.className=name;if(text)node.textContent=text;return node;};
  const root=el('div','flight-adjust'),rows=new Map();
  root.setAttribute('role','group');root.setAttribute('aria-label',say('시점 조정','View settings'));
  const act=run=>()=>{run();paint();};
  const press=(label,run,title=label)=>{
    const node=el('button',null,label);node.type='button';node.onclick=act(run);
    if(title!==label){node.setAttribute('aria-label',title);node.title=title;}
    return node;
  };
  const row=(id,label,control)=>{
    const node=el('div','flight-adjust__row'),name=el('span',null,label);
    node.setAttribute('data-adjust',id);node.append(name,control);root.append(node);rows.set(id,node);
    return node;
  };
  const list=(id,label,items,run)=>{
    const track=el('div','adt-seg'),buttons=new Map(items.map(item=>[item.id,press(say(item.ko,item.en),()=>run(item.id))]));
    track.setAttribute('role','group');track.setAttribute('aria-label',label);
    track.append(...buttons.values());row(id,label,track);
    return buttons;
  };
  const steps=(id,label,run)=>{
    const box=el('div','flight-adjust__steps'),value=el('output');
    const lower=press('−',()=>run(-1),label+' '+say('낮추기','lower')),higher=press('+',()=>run(1),label+' '+say('높이기','higher'));
    const usual=press(say('기본','Default'),()=>run(0),label+' '+say('기본','default'));
    for(const node of [lower,higher,usual])node.className='adt-btn adt-btn--s';
    box.append(lower,value,higher,usual);row(id,label,box);
    return {value,lower,higher};
  };
  list('sides',say('방향','Side'),AIRCRAFT_SIDES,id=>page.from?.(id));
  const looks=list('looks',say('보는 곳','Look'),SEAT_LOOKS,id=>page.look?.(id));
  for(const [id,node] of looks){node.onpointerenter=()=>page.near?.(id);node.onpointerleave=()=>page.near?.(null);}
  const glass=el('select','adt-select adt-select--s'),blank=el('option',null,say('선택','Choose'));
  blank.value='';blank.disabled=blank.hidden=true;
  glass.append(blank,...SEAT_PANELS.map(({id,ko,en})=>{const node=el('option',null,say(ko,en));node.value=id;return node;}));
  glass.value='';glass.setAttribute('aria-label',say('계기 보기','Instrument view'));
  glass.onchange=()=>{const id=glass.value;glass.value='';if(id)act(()=>page.panel?.(id))();};
  row('panels',say('계기 보기','Instruments'),glass);
  const units=list('units',say('계기 단위','Panel units'),PANEL_UNITS,id=>page.units?.(id));
  const people=press(say('표시','Show'),()=>page.people?.());people.className='adt-btn adt-btn--s';
  row('people',say('탑승 인원','People on board'),people);
  const values={angle:steps('angle',say('시점 각도','View angle'),n=>page.angle?.(n)),eye:steps('eye',say('눈높이','Eye height'),n=>page.eye?.(n)),
    lens:steps('lens',say('화각','Angle of view'),n=>page.lens?.(n))};
  const hide=(node,on)=>{if(node.hidden!==on)node.hidden=on;};
  const mark=(node,on)=>{if(node.getAttribute('aria-pressed')!==String(on))node.setAttribute('aria-pressed',String(on));};
  function paint(){
    const now=page.read?.()??null;
    hide(root,!now);
    if(!now)return;
    hide(rows.get('sides'),!now.sides);
    hide(rows.get('looks'),!now.looks?.length);
    for(const [id,node] of looks){hide(node,!now.looks?.includes(id));mark(node,id===now.at);}
    hide(rows.get('panels'),!now.panels?.length);
    for(const option of [...glass.children].slice(1))option.disabled=option.hidden=!(option.value==='all'||now.panels?.includes(option.value));
    hide(rows.get('units'),!now.units);
    for(const [id,node] of units)mark(node,id===now.units);
    hide(rows.get('people'),typeof now.people!=='boolean');mark(people,now.people===true);
    for(const [id,{value,lower,higher}] of Object.entries(values)){
      const at=now[id];
      hide(rows.get(id),!at);
      if(!at)continue;
      const size=Math.round(at.value)||0,text=(size>0&&id!=='lens'?'+':'')+size+(id==='eye'?' cm':'°');
      if(value.textContent!==text)value.textContent=text;
      const least=at.value<=at.min+.01,most=at.value>=at.max-.01;
      if(lower.disabled!==least)lower.disabled=least;
      if(higher.disabled!==most)higher.disabled=most;
    }
  }
  paint();
  return {root,paint};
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
