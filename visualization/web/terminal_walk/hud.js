import {Directions} from './directions.js';
import {WalkMap,destination} from './map.js';
import {clock,messages,paintTimetable} from './board.js';

const write=(element,s)=>{if(element.textContent!==s)element.textContent=s;};
const el=(tag,cls='',text='')=>{
  const node=document.createElement(tag);
  node.className=cls;node.textContent=text;return node;
};
const button=(label,click,cls='')=>{
  const b=el('button',cls,label);
  b.type='button';b.onclick=click;return b;
};
const badge=(parent,tag,cls,text)=>{
  const node=el(tag,cls,text);parent.append(node);return node;
};

export class WalkHud {
  constructor({floor,user,feed,icon,language,translate,close,act}) {
    const t=(ko,en)=>language==='en'?en:ko;
    const name=translate(floor.port.name??floor.port.id);
    Object.assign(this,{floor,user,feed,el,button,t,translate,act,close,lang:language,name});
    this.nextMap=this.nextBoard=this.nextNumbers=0;
    this.savedRate=1;
    this.direction='departure';
    const dialog=this.root=el('dialog','tw');
    dialog.setAttribute('aria-label',name+' '+t('터미널 관리자 시점','Terminal manager view'));
    const iconButton=(key,caption,action)=>{
      const b=button('',action,'tw-icon');
      if(icon)b.append(icon(document,key));
      b.append(el('span','',caption));b.title=caption;b.setAttribute('aria-label',caption);
      return b;
    };
    const glass=badge(dialog,'div','tw-sight');
    this.look=glass;
    this.shade=badge(dialog,'div','tw-shade');
    this.loading=badge(dialog,'div','tw-loading',t('터미널 실내 불러오는 중','Preparing the terminal'));
    this.loading.setAttribute('role','status');
    const bar=badge(dialog,'header','tw-bar');
    const title=badge(bar,'div','tw-tile tw-title');
    badge(title,'span','tw-code',floor.port.id);
    badge(title,'strong','',name);
    this.level=badge(title,'span','tw-level');
    const actions=badge(bar,'div','tw-tile tw-actions');
    this.mapKey=iconButton('map',t('안내도','Map'),()=>this.toggle('map'));
    this.boardButton=iconButton('calendar',t('운항 안내','Flights'),()=>this.toggle('board'));
    this.helpKey=iconButton('info',t('조작 안내','Controls'),()=>this.toggle('help'));
    const exit=iconButton('close',t('나가기','Exit'),close);
    exit.dataset.twExit='';actions.append(this.mapKey,this.boardButton,this.helpKey,exit);
    const guide=badge(dialog,'div','tw-guide');
    this.hint=badge(guide,'div','tw-tile tw-hint');
    this.arrow=badge(this.hint,'span','tw-arrow','↑');
    this.place=badge(this.hint,'span','tw-place');
    this.away=badge(this.hint,'span','tw-away');
    this.action=button('',act,'tw-act');
    guide.append(this.action);
    this.action.setAttribute('aria-live','polite');
    this.progress=badge(guide,'div','tw-tile tw-progress');
    this.step=badge(this.progress,'span','');
    this.gauge=badge(this.progress,'progress','');this.gauge.max=1;
    this.mapBox=badge(dialog,'section','tw-tile tw-map');
    this.mapBox.setAttribute('aria-label',t('실내 안내도','Floor plan'));
    const caption=badge(this.mapBox,'div','tw-map-head');
    this.mapName=badge(caption,'strong','',t('입구','Entrance'));
    this.aim=badge(caption,'select','tw-destination');
    this.aim.setAttribute('aria-label',t('탑승구 선택','Choose gate'));
    this.aim.add(new Option(t('가까운 탑승구','Nearest gate'),''));
    for(const l of floor.lifts)this.aim.add(new Option(l.gate,l.gate));
    this.aim.onchange=()=>{this.selectGate(this.aim.value);this.aim.blur();};
    this.canvas=badge(this.mapBox,'canvas','');
    this.canvas.onclick=e=>{
      const pin=this.map.pick(e);
      if(pin&&floor.lifts.some(l=>l.gate===pin))this.selectGate(pin);
      else this.toggle('map');
    };
    this.legend=badge(this.mapBox,'div','tw-legend',t('파랑  내 위치     노랑  목적지     초록  승객','Blue  You     Gold  Goal     Green  Travellers'));
    this.joy=badge(dialog,'div','tw-joy');
    this.joy.setAttribute('aria-label',t('이동','Move'));
    this.stick=badge(this.joy,'div','tw-stick');
    const foot=badge(dialog,'div','tw-rail');
    this.clockBox=badge(foot,'div','tw-tile tw-clock');
    this.time=badge(this.clockBox,'strong','');
    this.source=badge(this.clockBox,'span','');
    this.transport=badge(foot,'div','tw-tile tw-transport');
    this.prev=button(t('−5분','−5m'),()=>feed?.seek(-300));
    this.pause=button('',()=>this.changeSpeed(feed.rate?0:this.savedRate));
    this.rate=el('select');this.rate.setAttribute('aria-label',t('운항 배속','Operating speed'));
    this.rate.onchange=()=>{this.changeSpeed(Number(this.rate.value));this.rate.blur();};
    this.next=button(t('+5분','+5m'),()=>feed?.seek(300));
    this.live=button(t('실시간','Live'),()=>feed?.seek('live'));
    this.transport.append(this.prev,this.pause,this.rate,this.next,this.live);
    this.keys=badge(foot,'div','tw-tile tw-keys',t('WASD 이동, 드래그로 둘러보기, E 이용','WASD to move, drag to look, E to interact'));
    const stat=this.stat=badge(dialog,'section','tw-tile tw-stat');
    const top=badge(stat,'div','tw-stat-top');
    badge(top,'strong','',t('실내 현황','Inside'));
    this.crowd=badge(top,'span','tw-crowd');
    const numbers=badge(stat,'div','tw-numbers');
    this.counts=[t('인원','People'),t('검색 대기','Queue'),t('시설 이용','Amenities'),t('탑승 대기','Waiting')].map(title=>{
      const item=badge(numbers,'span','',title);return badge(item,'b','');
    });
    this.follow=badge(stat,'div','tw-follow');
    this.follow.hidden=true;
    this.flight=badge(this.follow,'b','');
    this.trip=badge(this.follow,'span','');
    this.first=button('',()=>{
      if(Number.isFinite(this.firstVisit))feed.seek(this.firstVisit-feed.time);
    },'tw-first');
    this.first.title=t('이 편의 첫 승객이 입장한 시각으로 이동','Go to the first arrival at the terminal');
    if(icon)this.first.append(icon(document,'history'));
    this.firstText=badge(this.first,'span','');
    this.follow.append(this.first);
    this.follow.append(iconButton('close',t('편명 선택 해제','Stop following flight'),()=>{this.selected=null;}));
    this.alert=badge(stat,'div','tw-alert');
    this.board=badge(dialog,'section','tw-tile tw-board');
    const tabs=badge(this.board,'div','tw-tabs');
    badge(tabs,'strong','',t('운항 안내','Flight board'));
    this.when=badge(tabs,'span','');
    this.out=button(t('출발','Departures'),()=>this.filter('departure'));
    this.in=button(t('도착','Arrivals'),()=>this.filter('arrival'));
    tabs.append(this.out,this.in,iconButton('close',t('닫기','Close'),()=>this.toggle('board',false)));
    this.body=badge(this.board,'div','tw-table');
    this.body.setAttribute('role','table');this.body.setAttribute('aria-label',t('운항 일정','Schedule'));
    this.note=badge(this.board,'p','tw-note');
    this.help=badge(dialog,'section','tw-tile tw-help');
    const helpHead=badge(this.help,'div','tw-tabs');
    badge(helpHead,'strong','',t('관리자 시점','Manager view'));
    helpHead.append(iconButton('close',t('닫기','Close'),()=>this.toggle('help',false)));
    for(const [keys,ko,en] of [
      ['W A S D','이동, Shift로 빠르게 걷기','Move, hold Shift to walk faster'],
      ['← ↑ ↓ →','시선 이동, 화면 드래그','Look around, drag to turn'],
      ['E','키오스크, 보안 검색대, 승강기 이용','Use kiosk, security gate or lift'],
      ['M / B','안내도 / 운항 안내','Map / Flight board'],
      ['Esc','안내 닫기, 실내에서 나가기','Close panel, leave walk-through']]){
      const row=badge(this.help,'p','');
      row.append(el('kbd','',keys),el('span','',t(ko,en)));
    }
    badge(this.help,'p','tw-about',t('검색대의 녹색 불빛 앞으로 이동하세요. 검색 후 안내도에서 탑승구를 고르면 승강기 방향이 표시됩니다.',
      'Walk to the green reader. After screening, choose a gate on the map to locate its lift.'));
    this.board.hidden=this.help.hidden=this.transport.hidden=this.stat.hidden=true;
    dialog.oncancel=e=>{e.preventDefault();this.escape();};
    dialog.onclose=close;
    document.body.append(dialog);
    this.map=new WalkMap(this.canvas,floor);
    this.directions=new Directions(floor);
    this.filter('departure');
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
    this.out.setAttribute('aria-pressed',String(direction==='departure'));
    this.in.setAttribute('aria-pressed',String(direction==='arrival'));
  }
  toggle(which,on) {
    const value=on??(which==='map'?!this.expanded:this[which].hidden);
    if(which==='map'||value)this.expanded=which==='map'&&value;
    if(which==='board'||value)this.board.hidden=which!=='board'||!value;
    if(which==='help'||value)this.help.hidden=which!=='help'||!value;
    this.mapBox.classList.toggle('tw-wide',Boolean(this.expanded));
    this.root.classList.toggle('tw-overlay',Boolean(this.overlay));
    this.mapKey.setAttribute('aria-expanded',String(Boolean(this.expanded)));
    this.boardButton.setAttribute('aria-expanded',String(!this.board.hidden));
    this.helpKey.setAttribute('aria-expanded',String(!this.help.hidden));
    this.nextMap=this.nextBoard=0;
  }
  escape(){
    if(!this.board.hidden)this.toggle('board',false);
    else if(!this.help.hidden)this.toggle('help',false);
    else if(this.expanded)this.toggle('map',false);
    else this.close();
  }
  get overlay(){return this.expanded||!this.board.hidden||!this.help.hidden;}
  changeSpeed(speed) {
    if(!this.feed||this.busy)return;
    this.busy=true;
    Promise.resolve(this.feed.transport(speed)).catch(()=>{this.failed=true;}).finally(()=>{this.busy=false;});
  }
  updateNumbers(reading) {
    const {t,feed}=this;
    if(!feed){this.clockBox.hidden=true;return;}
    const time=clock(feed.time);
    write(this.time,time);write(this.when,time);
    const hasData=feed.state==='ready';
    const rates=feed.speeds??[];
    this.clockBox.hidden=!Number.isFinite(feed.time);
    write(this.source,feed.live?t('실시간','Live'):feed.kind==='watch'?t('운항 기록','Replay'):
      feed.kind==='single'?t('단일 비행','Single flight'):t('다수 운용','Operations'));
    this.transport.hidden=!rates.length;
    if(rates.length){
      const speedKey=rates.join();
      if(speedKey!==this.speedKey){
        this.rate.replaceChildren(...rates.map(n=>new Option('×'+n,String(n))));
        this.speedKey=speedKey;
      }
      if(feed.rate)this.savedRate=feed.rate;
      if(document.activeElement!==this.rate)this.rate.value=String(this.savedRate);
      this.prev.hidden=this.next.hidden=this.live.hidden=feed.kind!=='watch';
      this.live.setAttribute('aria-pressed',String(!!feed.live));
      write(this.pause,feed.rate?t('일시정지','Pause'):t('재생','Play'));
      this.pause.disabled=this.rate.disabled=Boolean(this.busy);
    }
    this.stat.hidden=!hasData&&feed.state!=='error';
    const state=reading?.congested?'high':reading?.queue>0?'wait':'open';
    this.crowd.dataset.level=state;
    write(this.crowd,state==='high'?t('혼잡','Busy'):state==='wait'?t('대기 발생','Queueing'):t('여유','Quiet'));
    const values=[reading?.occupied,reading?.queue,reading?.visiting,reading?.waiting];
    this.counts.forEach((n,i)=>write(n,hasData?String(values[i]??0):'–'));
    if(this.previousTime-feed.time>43200)this.nextService=false;
    this.previousTime=feed.time;
    const trip=feed.journey?.(this.selected,reading,this.nextService);
    this.follow.hidden=!trip;
    if(trip){
      this.firstVisit=trip.firstVisit;
      this.first.hidden=!Number.isFinite(trip.firstVisit);
      if(!this.first.hidden)write(this.firstText,t('첫 승객 입장 ','First arrival ')+clock(trip.firstVisit,true));
      const stage=trip.done?t('출발','Departed'):trip.upcoming?t('예정','Scheduled'):
        trip.aboard===trip.count?t('탑승 완료','Boarded'):
        trip.deck==='boarding'?t('탑승 중','Boarding'):trip.deck==='gathering'?t('데크 집결','At gate'):
        trip.waiting?t('탑승 대기','Waiting'):t('수속','Check-in');
      write(this.flight,[trip.flight,trip.gate,stage].filter(Boolean).join('  /  '));
      write(this.trip,t('실내 ','Inside ')+trip.indoor+t('명, 탑승 ',', aboard ')+trip.aboard+' / '+trip.count+
        (trip.delay>=3?'  +'+trip.delay+t('분',' min'):''));
      if(trip.gate&&trip.gate!==this.gate&&this.floor.lifts.some(l=>l.gate===trip.gate)){
        this.gate=trip.gate;this.aim.value=trip.gate;
      }
    }
    write(this.alert,feed.state==='error'?t('시간표 연결 재시도 중','Reconnecting to schedule'):
      this.failed?t('재생 상태 확인 필요','Check playback controls'):
      feed.estimate?t('좌석 수 기준 추정','Estimated from seat capacity'):'');
  }
  update(user,reading,scene,now) {
    const {t,floor,feed}=this,ride=user.ride,action=user.action();
    this.loading.hidden=scene.status!=='loading';
    const transition=ride?.lift?(ride.kind==='up'?.84:.31):0;
    const shade=transition?Math.min(1,Math.max(0,1.3-Math.abs(ride.progress-transition)*9)):0;
    this.shade.style.opacity=String(this.loading.hidden?shade:1);
    write(this.level,user.level?t('실외 데크','Deck'):user.cleared?t('탑승 구역','Airside'):t('터미널','Terminal'));
    write(this.mapName,user.level?t('데크','Deck'):user.cleared?t('탑승구','Gates'):t('입구','Entrance'));
    const target=this.directions.guide(user,destination(floor,user,this.gate));
    this.progress.hidden=!ride;
    this.hint.hidden=Boolean(action||ride||!target);
    this.action.hidden=!action;
    if(ride){
      this.gauge.value=ride.progress;
      write(this.step,ride.kind==='screen'?ride.progress<.29?t('신분 확인','Checking ID'):
        ride.progress<.74?t('보안 검색','Screening'):t('통과 완료','Cleared'):
        ride.kind==='up'?t('데크로 올라가는 중','Lift to deck'):t('터미널로 내려가는 중','Lift to terminal'));
    }else if(action){
      const text=action.kind==='kiosk'?t('셀프 수속','Check in'):action.kind==='screen'?t('보안 검색 통과','Pass security'):
        action.kind==='up'?action.lift.gate+t(' 데크로 이동',' lift to deck'):t('터미널로 복귀','Return to terminal');
      write(this.action,(this.root.classList.contains('tw-touch')?'':'[E]  ')+text);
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
      if(!this.board.hidden){
        paintTimetable(this,board);
        write(this.note,feed?.kind==='watch'?t('시각을 누르면 해당 편 직전으로 이동합니다. 편명으로 탑승 현황과 길을 확인하세요.',
          'Select a time to replay the lead-up. Select a flight for boarding and directions.'):feed?t('출발 편명을 누르면 탑승 현황과 승강기 방향이 표시됩니다.','Select a departure for boarding progress and directions.'):board.empty);
      }
    }
  }
  destroy(){
    this.root.onclose=null;
    this.root.close();this.root.remove();
  }
}
