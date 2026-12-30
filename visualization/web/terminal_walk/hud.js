// What stands over the picture while one walks through a terminal, at the places every page has them: the bar with the way
// out at its left end, the card of the building at the upper right, the plan as the small picture at the lower left, the
// strip with the time of the day on show, and one panel at a time, the timetable or the help.
// `parts`: the shared parts of the page that opens the walk (platform/web/design_system/parts.js).
import {Directions} from './directions.js';
import {WalkMap,destination} from './map.js';
import {clock,messages,paintTimetable} from './board.js';

// Whoever has walked once knows the keys: they are not shown again.
const KEYS_KNOWN='aerodt.terminal.keys';
const write=(element,s)=>{if(element.textContent!==s)element.textContent=s;};
const show=(element,on)=>{if(element.hidden===Boolean(on))element.hidden=!on;};
const mark=(element,name,value)=>{if(element.getAttribute(name)!==String(value))element.setAttribute(name,String(value));};
const el=(tag,cls='',...inside)=>{
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.append(...inside);return node;
};

export class WalkHud {
  constructor({floor,user,feed,parts,language,translate,close,act}) {
    const t=(ko,en)=>language==='en'?en:ko;
    Object.assign(this,{floor,user,feed,parts,t,translate,act,close,el});
    this.nextMap=this.nextBoard=this.nextNumbers=0;
    this.savedRate=1;
    this.direction='departure';
    const name=translate(floor.port.name??floor.port.id);
    const dialog=this.root=el('dialog','tw');
    dialog.setAttribute('aria-label',name+', '+t('실내 보기','Walk inside'));
    this.look=el('div','tw-sight');
    this.shade=el('div','tw-shade');
    const preparing=t('실내 준비 중','Preparing the interior');
    this.loadLine=el('progress');
    this.loadLine.setAttribute('aria-label',preparing);
    this.loading=el('div','tw-word tw-loading tw-progress',preparing,this.loadLine);
    this.loading.setAttribute('role','status');
    dialog.append(this.look,this.shade,this.loading,this.buildBar(name),this.buildGuide(),this.buildCard(),this.buildMap(),this.buildKeys(),this.buildStick());
    this.buildStrip();
    this.buildPanels();
    dialog.oncancel=e=>{e.preventDefault();this.escape();};
    dialog.onclose=close;
    document.body.append(dialog);
    this.map=new WalkMap(this.canvas,floor);
    this.directions=new Directions(floor);
    this.sync();
  }
  button(options){return this.parts.button(document,options);}

  // ---- the bar: 나가기 where every inner page has its way back, the place, what can be opened
  buildBar(name) {
    const {t}=this;
    const tool=(id,icon,label,text=true)=>{
      const node=this.button({label,icon,kind:'bare',iconOnly:!text,title:label,press:()=>this.toggle(id)});
      node.setAttribute('aria-label',label);return node;
    };
    const exit=this.button({label:t('나가기','Leave'),icon:'back',press:()=>this.close()});
    exit.dataset.twExit='';
    this.level=el('span','adt-chip');
    this.tools={map:tool('map','map',t('안내도','Map')),
      ...(this.feed?{board:tool('board','calendar',t('시간표','Timetable'))}:{}),help:tool('help','help',t('도움말','Help'),false)};
    return el('header','tw-bar',exit,el('strong','',name),this.level,el('span','tw-space'),...Object.values(this.tools));
  }
  // ---- over the strip: where the way leads, or the one thing that can be done here
  buildGuide() {
    this.arrow=el('span','tw-arrow','↑');
    this.place=el('span');this.away=el('span','tw-away');
    this.hint=el('div','tw-word tw-hint',this.arrow,this.place,this.away);
    this.action=this.button({label:'',kind:'main',size:'l',press:this.act});
    this.action.append(el('kbd','','E'));
    this.action.setAttribute('aria-live','polite');
    this.step=el('span');
    this.gauge=el('progress');this.gauge.max=1;
    this.progress=el('div','tw-word tw-progress',this.step,this.gauge);
    return el('div','tw-guide',this.hint,this.action,this.progress);
  }
  // ---- the card of the building: how many are inside, and the flight that is followed
  buildCard() {
    const {t}=this;
    this.crowd=el('span','tw-crowd');
    this.counts=[t('인원','People'),t('검색 대기','Queue'),t('시설 이용','Amenities'),t('탑승 대기','Waiting')].map(label=>this.parts.reading(document,label));
    this.flight=el('b');this.trip=el('span');
    this.first=this.button({label:'',icon:'history',size:'s',title:t('첫 승객이 들어온 때로','To the first arrival inside'),press:()=>{
      if(Number.isFinite(this.firstVisit))this.feed.seek(this.firstVisit-this.feed.time);
    }});
    this.follow=el('div','tw-follow',this.flight,
      this.button({label:t('선택 해제','Let go'),icon:'close',kind:'bare',size:'s',iconOnly:true,press:()=>{this.selected=null;}}),this.trip,this.first);
    this.alert=el('div','tw-alert');
    this.stat=el('section','tw-card tw-stat',el('div','tw-head',el('strong','',t('실내 현황','Inside')),this.crowd),
      el('div','tw-numbers',...this.counts.map(item=>item.root)),this.follow,this.alert);
    this.stat.hidden=this.follow.hidden=true;
    return this.stat;
  }
  // ---- the plan of the floor
  buildMap() {
    const {t,floor}=this;
    this.mapName=el('strong','',t('입구','Entrance'));
    this.aim=el('select','adt-select adt-select--s');
    this.aim.setAttribute('aria-label',t('주기장 선택','Choose a stand'));
    this.aim.add(new Option(t('가까운 주기장','Nearest stand'),''));
    for(const l of floor.lifts)this.aim.add(new Option(l.gate,l.gate));
    this.aim.onchange=()=>{this.selectGate(this.aim.value);this.aim.blur();};
    this.canvas=el('canvas');
    this.canvas.onclick=e=>{
      const pin=this.map.pick(e);
      if(pin&&floor.lifts.some(l=>l.gate===pin))this.selectGate(pin);
      else this.toggle('map');
    };
    this.mapClose=this.button({label:t('닫기','Close'),icon:'close',kind:'bare',size:'s',iconOnly:true,press:()=>this.toggle('map',false)});
    const key=(tone,label)=>{const dot=el('i');dot.dataset.tone=tone;return el('span','',dot,label);};
    this.mapBox=el('section','tw-card tw-map',el('div','tw-head',this.mapName,this.aim,this.mapClose),this.canvas,
      el('div','tw-legend',key('you',t('내 위치','You')),key('goal',t('목적지','Goal')),key('people',t('승객','Passengers'))));
    this.mapBox.setAttribute('aria-label',t('안내도','Map'));
    return this.mapBox;
  }
  buildKeys() {
    let known=false;
    try{known=Boolean(localStorage.getItem(KEYS_KNOWN));}catch{/* shown */}
    const {t}=this,caps=(...keys)=>keys.map(key=>el('kbd','',key));
    this.keys=el('div','tw-card tw-keys',...caps('W','A','S','D'),el('span','',t('이동','Walk')),...caps('E'),el('span','',t('이용','Use')));
    this.keys.hidden=known;
    return this.keys;
  }
  // The first steps were taken: the keys go for good.
  walked() {
    if(this.keys.hidden)return;
    this.keys.hidden=true;
    try{localStorage.setItem(KEYS_KNOWN,'1');}catch{/* shown again next time */}
  }
  buildStick() {
    this.stick=el('div','tw-stick');
    this.joy=el('div','tw-joy',this.stick);
    this.joy.setAttribute('aria-label',this.t('이동','Walk'));
    return this.joy;
  }
  // ---- the time of the day on show: live as on 실시간 모니터링, otherwise pause and speed
  buildStrip() {
    const {t,feed,parts}=this,seek=delta=>()=>feed?.seek(delta);
    this.strip=parts.bottomStrip(document,this.root,{label:t('시간','Time')});
    this.strip.root.hidden=true;
    this.time=parts.reading(document,'');
    this.earlier=this.button({label:t('10분 전','10 min ago'),icon:'history',kind:'soft',press:seek(-600)});
    this.prev=this.button({label:t('−5분','−5 min'),kind:'bare',press:seek(-300)});
    this.pause=this.button({label:t('일시정지','Pause'),icon:'pause',kind:'bare',iconOnly:true,press:()=>this.changeSpeed(0)});
    this.play=this.button({label:t('재생','Play'),icon:'start',kind:'bare',iconOnly:true,press:()=>this.changeSpeed(this.savedRate)});
    this.rate=this.button({label:'×1',title:t('배속','Speed'),press:()=>parts.openMenu(this.rate,(feed.speeds??[]).map(value=>
      ({label:'×'+value,checked:value===this.savedRate,press:()=>this.changeSpeed(value)})),{label:t('배속','Speed'),side:'above'})});
    this.next=this.button({label:t('+5분','+5 min'),kind:'bare',press:seek(300)});
    this.live=this.button({label:t('실시간','Live'),press:seek('live')});
    this.strip.add(this.time.root,el('div','tw-play',this.earlier,this.prev,this.pause,this.play,this.rate,this.next,this.live));
  }
  // ---- the panel: the timetable, or the help in its place
  buildPanels() {
    const {t,parts}=this,changed=()=>this.sync();
    this.board=parts.sidePanel(document,this.root,{title:t('시간표','Timetable'),open:false,onToggle:changed,value:'departure',
      tabs:[{id:'departure',label:t('출발','Departures')},{id:'arrival',label:t('도착','Arrivals')}],onTab:id=>this.filter(id)});
    this.body=this.board.body;
    this.help=parts.sidePanel(document,this.root,{title:t('도움말','Help'),open:false,onToggle:changed});
    this.help.body.append(...[[['W','A','S','D'],t('이동','Walk')],[['Shift'],t('빠르게 걷기','Walk faster')],
      [['←','→','↑','↓'],t('시선, 화면 끌기','Look, or drag the picture')],[['E'],t('수속기, 검색대, 승강기 이용','Use a kiosk, a lane or a lift')],
      [['M'],t('안내도','Map')],...(this.feed?[[['B'],t('시간표','Timetable')]]:[]),[['Esc'],t('닫기, 나가기','Close, leave')]]
      .map(([keys,label])=>parts.line(document,label,el('span','tw-caps',...keys.map(key=>el('kbd','',key))))));
  }

  show(){
    this.root.showModal();
    this.root.focus({preventScroll:true});
  }
  selectGate(gate,flight,nextService=false){
    this.selected=flight;this.nextService=nextService;
    this.gate=gate;this.aim.value=gate;
    this.toggle('board',false);
    this.toggle('map',false);
  }
  filter(direction){
    this.direction=direction;this.nextBoard=0;this.body.scrollTop=0;
  }
  shown(which){return which==='map'?Boolean(this.expanded):this[which].isOpen;}
  toggle(which,on=!this.shown(which)) {
    if(which==='board'&&!this.feed)return;
    if(which==='map'||on)this.expanded=which==='map'&&on;
    for(const other of ['board','help'])if(other!==which&&on)this[other].close();
    if(which!=='map')this[which].set(on);
    this.sync();
  }
  sync() {
    this.mapBox.classList.toggle('tw-wide',Boolean(this.expanded));
    this.root.classList.toggle('tw-overlay',Boolean(this.overlay));
    for(const [id,node] of Object.entries(this.tools))mark(node,'aria-pressed',this.shown(id));
    this.nextMap=this.nextBoard=0;
  }
  escape(){
    const open=['board','help','map'].find(id=>this.shown(id));
    if(open)this.toggle(open,false);
    else this.close();
  }
  get overlay(){return this.expanded||this.board.isOpen||this.help.isOpen;}
  changeSpeed(speed) {
    if(!this.feed||this.busy)return;
    this.busy=true;
    Promise.resolve(this.feed.transport(speed)).then(()=>{this.failed=false;},()=>{this.failed=true;}).finally(()=>{this.busy=false;});
  }
  updateStrip() {
    const {t,feed,parts}=this,rates=feed.speeds??[],watch=feed.kind==='watch',live=Boolean(feed.live);
    show(this.strip.root,Number.isFinite(feed.time));
    this.time.set(clock(feed.time));
    write(this.time.root.firstChild,live?t('실시간','Live'):watch?t('다시 보기','Replay'):feed.kind==='single'?t('계획 비행','Planned flight'):t('다중 운용','Many flights'));
    mark(this.time.root,'data-tone',live?'ok':watch?'caution':'');
    if(feed.rate)this.savedRate=feed.rate;
    write(this.rate.querySelector('.adt-btn__label'),'×'+this.savedRate);
    show(this.earlier,rates.length&&live);
    for(const node of [this.prev,this.next,this.live])show(node,rates.length&&watch&&!live);
    show(this.rate,rates.length&&!live);
    show(this.pause,rates.length&&!live&&feed.rate);show(this.play,rates.length&&!live&&!feed.rate);
    for(const node of [this.pause,this.play,this.rate])parts.enable(node,!this.busy);
  }
  updateNumbers(reading) {
    const {t,feed}=this;
    if(!feed)return;
    this.updateStrip();
    const hasData=feed.state==='ready';
    show(this.stat,hasData||feed.state==='error');
    const state=reading?.congested?'high':reading?.queue>0?'wait':'open';
    mark(this.crowd,'data-level',state);
    write(this.crowd,state==='high'?t('혼잡','Busy'):state==='wait'?t('대기 있음','Queueing'):t('여유','Quiet'));
    const values=[reading?.occupied,reading?.queue,reading?.visiting,reading?.waiting];
    this.counts.forEach((n,i)=>n.set(hasData?String(values[i]??0):'–'));
    if(this.previousTime-feed.time>43200)this.nextService=false;
    this.previousTime=feed.time;
    const trip=feed.journey?.(this.selected,reading,this.nextService);
    show(this.follow,trip);
    if(trip){
      this.firstVisit=trip.firstVisit;
      show(this.first,Number.isFinite(trip.firstVisit));
      if(!this.first.hidden)write(this.first.querySelector('.adt-btn__label'),t('첫 승객 ','First passenger ')+clock(trip.firstVisit,true));
      const stage=trip.done?t('출발','Departed'):trip.upcoming?t('예정','Scheduled'):
        trip.aboard===trip.count?t('탑승 완료','Boarded'):
        trip.deck==='boarding'?t('탑승 중','Boarding'):trip.deck==='gathering'?t('데크 집결','On the deck'):
        trip.waiting?t('탑승 대기','Waiting'):t('수속','Check-in');
      write(this.flight,[trip.flight,trip.gate,stage].filter(Boolean).join(', '));
      write(this.trip,t('실내 ','Inside ')+trip.indoor+t('명, 탑승 ',', aboard ')+trip.aboard+' / '+trip.count+
        (trip.delay>=3?t(', 지연 ',', late ')+trip.delay+t('분',' min'):''));
      if(trip.gate&&trip.gate!==this.gate&&this.floor.lifts.some(l=>l.gate===trip.gate)){
        this.gate=trip.gate;this.aim.value=trip.gate;
      }
    }
    write(this.alert,feed.state==='error'?t('시간표 다시 연결 중','Reconnecting to the timetable'):
      this.failed?t('재생 전환 실패','Playback did not change'):'');
    const about=feed.estimate?t('좌석 수로 추정','Estimated from the seats'):'';
    if(this.stat.title!==about)this.stat.title=about;
  }
  update(user,reading,scene,now) {
    const {t,floor,feed}=this,ride=user.ride,action=user.action();
    show(this.loading,scene.status==='loading');
    if(!this.loading.hidden){
      if(Number.isFinite(scene.progress))this.loadLine.value=scene.progress;
      else this.loadLine.removeAttribute('value');
    }
    const transition=ride?.lift?(ride.kind==='up'?.84:.31):0;
    const shade=transition?Math.min(1,Math.max(0,1.3-Math.abs(ride.progress-transition)*9)):0;
    this.shade.style.opacity=String(this.loading.hidden?shade:1);
    const area=user.level?t('데크','Deck'):user.cleared?t('탑승 구역','Airside'):t('터미널','Terminal');
    write(this.level,area);
    write(this.mapName,user.level||user.cleared?area:t('입구','Entrance'));
    const target=this.directions.guide(user,destination(floor,user,this.gate));
    show(this.progress,ride);
    show(this.hint,!(action||ride||!target));
    show(this.action,action);
    if(ride){
      this.gauge.value=ride.progress;
      write(this.step,ride.kind==='screen'?ride.progress<.29?t('신분 확인','Checking ID'):
        ride.progress<.74?t('보안 검색','Screening'):t('통과','Cleared'):
        ride.kind==='up'?t('데크로 올라가는 중','Lift to the deck'):t('터미널로 내려가는 중','Lift to the terminal'));
    }else if(action){
      write(this.action.querySelector('.adt-btn__label'),action.kind==='kiosk'?t('셀프 수속','Check in'):action.kind==='screen'?t('보안 검색','Security'):
        action.kind==='up'?action.lift.gate+t(' 데크로',' to the deck'):t('터미널로','To the terminal'));
    }else if(target){
      this.arrow.style.transform='rotate('+target.angle+'rad)';
      const label=user.level?t('터미널 입구','Terminal'):user.cleared?t('승강기','Lift'):t('보안 검색','Security');
      write(this.place,(user.ticket&&!user.cleared?t('수속 완료, ','Checked in, '):'')+target.name+' '+label);
      write(this.away,target.away.toFixed(target.away<10?1:0)+' m');
    }
    if(now>=this.nextMap){
      this.nextMap=now+100;
      this.map.draw(user,reading?.people??[],target,this.expanded,this.selected);
    }
    if(now>=this.nextNumbers){
      this.nextNumbers=now+120;
      this.updateNumbers(reading);
    }
    if(now>=this.nextBoard||this.lastState!==feed?.state||Math.abs((this.boardTime??0)-(feed?.time??0))>=15){
      this.nextBoard=now+700;this.lastState=feed?.state;this.boardTime=feed?.time;
      const board=messages(feed,t,this.translate);
      const panel={...board,departures:board.departures.slice(0,5),arrivals:board.arrivals.slice(0,4)};
      scene.layer.showTerminalLife(floor.port.id,panel,{}, {roster:false});
      if(this.board.isOpen)paintTimetable(this,board);
    }
  }
  destroy(){
    this.board.destroy();this.help.destroy();this.strip.destroy();
    this.root.onclose=null;
    this.root.close();this.root.remove();
  }
}
