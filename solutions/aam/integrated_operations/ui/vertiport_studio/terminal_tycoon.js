// VertiSim's terminal: the passenger floor of the vertiport being designed, built and run as a tycoon game is.
// Facilities are placed on the floor from the palette, moved, turned and tuned; "운영 시작" runs the day's
// passengers through it against the deck's own aircraft schedule (POST /terminal/analyze) and the replay shows
// them walking, queueing and sitting, the floor coloured by congestion, with the money, satisfaction and late
// flights beside it. The terminal belongs to the study and is saved with it.
//
// In the studio frame (design_system/DESIGN.md "바깥과 안") the floor fills the page; its view tools stand at its top
// left, and the palette, the settings, the results and the replay float over it as panels (shell/scene_panels.js)
// whose buttons, with 운영 시작, stand in the studio's bar. What it says goes to the studio's state chip.
import {TerminalScene3d,toFloor,TYCOON_CONTROLS} from './terminal_scene3d.js';
import {ScenePanels} from '../../../../../platform/web/shell/scene_panels.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {offerPanel,retitlePanel,failure,sceneInsets} from '../studio_kit.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';

const PALETTE=[
  ['동선',['entrance','exit']],
  ['수속',['kiosk','id_check','security_lane']],
  ['편의',['cafe_counter','table_set','shop','restroom']],
  ['탑승',['lounge_seats','sofa','gate']],
  ['꾸미기',['info_board','queue_post','plant','bin']],
];
const PREFIX={entrance:'IN',exit:'OUT',kiosk:'K',id_check:'ID',security_lane:'SEC',cafe_counter:'CAFE',table_set:'T',shop:'SHOP',
  restroom:'WC',lounge_seats:'LS',sofa:'SOFA',gate:'GATE',info_board:'FIDS',queue_post:'Q',plant:'P',bin:'BIN'};
const SWATCH={entrance:'#8f9aa2',exit:'#5fa57f',kiosk:'#cfd7de',id_check:'#4f7a99',security_lane:'#6c7f8c',cafe_counter:'#9b6d47',
  table_set:'#b48a62',shop:'#c9a15a',restroom:'#7fa3bf',lounge_seats:'#56707f',sofa:'#8c7462',gate:'#3f8f74',info_board:'#27343c',
  queue_post:'#aab4ba',plant:'#4d7f45',bin:'#7d8b93'};
const SPEEDS=[10,30,60,120,300];
const AROUND=2;
const SNAP=0.25;

const won=value=>`${Math.round(value).toLocaleString('ko-KR')}원`;
// A choice's name without the note in brackets at its end: "식음·상점 뒤에 보안 검색 (연구의 동선)" → "식음·상점 뒤에 보안 검색".
export const shortLabel=label=>String(label??'').replace(/\s*\([^()]*\)\s*$/,'')||String(label??'');
const seconds=value=>!Number.isFinite(value)?'—':value<60?`${Math.round(value)}초`:`${Math.floor(value/60)}분 ${Math.round(value%60)}초`;
const clock=s=>{const t=Math.max(0,s),h=Math.floor(t/3600),m=Math.floor(t%3600/60),r=Math.floor(t%60);return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(r).padStart(2,'0')}`;};

export class TerminalTycoon{
  // toggles, primary: where the panels' buttons and 운영 시작 go (the studio's bar); onStatus: what the terminal says.
  constructor({host,document=globalThis.document,window:win=globalThis.window,api,kinds=[],areas=[],screening=[],studio,terminal=null,onChange=()=>{},
    onChecks=()=>{},toggles=null,primary=null,onStatus=null}){
    Object.assign(this,{host,document,window:win,api,studio,onChange,onChecks,toggles,primary,onStatus});
    this.kinds=new Map(kinds.map(kind=>[kind.id,kind]));this.kindList=kinds;
    this.areas=areas;this.screening=screening;
    this.terminal=terminal;this.selected=null;this.tool=null;this.checks=[];this.result=null;this.stale=false;
    this.undo=[];this.redo=[];this.heat=true;this.busy=false;this.disposed=false;
    this.play={t:0,playing:false,speed:60,frame:null,last:null};
    this.build();
  }
  h(tag,props={},...children){
    const node=this.document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(value===undefined||value===null||value===false)continue;
      if(name==='class')node.className=value;else if(name==='text')node.textContent=value;
      else if(name.startsWith('on'))node[name]=value;else if(name==='dataset')Object.assign(node.dataset,value);
      else if(name in node&&name!=='list')node[name]=value;else node.setAttribute(name,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined&&child!==false));
    return node;
  }
  button(label,{onclick,title,primary,pressed,cls=''}={}){
    return this.h('button',{type:'button',class:`adt-btn adt-btn--s${primary?' adt-btn--primary':''} ${cls}`,onclick,title:title??label,
      'aria-pressed':pressed===undefined?undefined:String(pressed)},this.h('span',{text:label}));
  }
  // A button that is only its mark: its name (and key) in its tooltip and for screen readers.
  iconButton(icon,title,onclick){
    return this.h('button',{type:'button',class:'adt-btn adt-btn--s adt-icon-btn',title,'aria-label':title,onclick},
      iconNode(this.document,icon,{size:16,className:'adt-icon'}));
  }

  build(){
    const h=this.h.bind(this);
    this.root=h('div',{class:'tt-root'});
    this.root.addEventListener?.('keydown',event=>this.key(event));
    this.root.tabIndex=-1;
    // The floor fills the place; its own view tools stand at its top left.
    this.sceneHost=h('div',{class:'tt-scene'});
    this.view=h('div',{class:'tt-view',role:'group','aria-label':'보기'},
      this.iconButton('rotate_left','왼쪽으로 돌려 보기 (Q)',()=>this.scene?.turn(-45)),
      this.iconButton('rotate_right','오른쪽으로 돌려 보기 (E)',()=>this.scene?.turn(45)),
      this.button('전체',{title:'전체 보기 (0)',onclick:()=>this.scene?.fit()}),
      this.heatButton=this.button('혼잡도',{title:'바닥에 혼잡도 색 표시',pressed:this.heat,onclick:()=>{this.heat=!this.heat;this.heatButton.setAttribute('aria-pressed',String(this.heat));this.frameAt(this.play.t);}}),
      // The floor laid out again under the deck as it is drawn now: its size, its shape, a gate at each stand's core.
      this.button('데크 크기에 맞춤',{title:'버티포트 데크의 크기와 모양대로 터미널 다시 배치, 되돌리기 가능',onclick:()=>void this.fitToDeck()}));
    this.toolsRow=h('div',{class:'vs-scene-tools tt-tools'},this.view);
    // What goes in the panels: the palette, what is chosen or how passengers behave, what the run found, the replay.
    this.palette=h('nav',{class:'tt-palette','aria-label':'시설 놓기'});
    this.side=h('div',{class:'tt-side'});
    this.hud=h('div',{class:'tt-hud',role:'status'});
    this.resultBody=h('div',{class:'tt-result__body'});
    this.resultBox=h('div',{class:'tt-result'},this.hud,this.resultBody);
    this.clock=h('span',{class:'tt-clock',text:'—'});
    this.runButton=this.button('운영 시작',{primary:true,onclick:()=>void this.run()});
    this.playButton=this.button('재생',{onclick:()=>this.toggle()});
    this.slider=h('input',{type:'range',min:0,max:1000,value:0,class:'tt-slider','aria-label':'재생 시각',
      oninput:()=>{const [a,b]=this.window_s();this.seek(a+(b-a)*Number(this.slider.value)/1000);}});
    // A ladder of speeds, as under the deck's replay: each step has its own note (shell/sound/press_cues.js).
    this.speeds=h('div',{class:'adt-seg tt-speeds',role:'group','aria-label':'재생 속도'},
      ...SPEEDS.map(s=>h('button',{type:'button',text:`${s}×`,'aria-pressed':String(s===this.play.speed),'data-sound':'ui.step',onclick:()=>this.setSpeed(s)})));
    this.playbar=h('div',{class:'tt-playbar'},this.playButton,this.clock,this.slider,this.speeds);
    this.root.append(this.sceneHost,this.toolsRow);
    // Without the studio's bar (a page of its own) the buttons and what it says stand on the floor's top right.
    const own=this.toggles&&this.primary?null:h('div',{class:'tt-bar'});
    if(own)this.root.append(own);
    if(!this.onStatus){this.hint=h('div',{class:'tt-hint',role:'status',title:TYCOON_CONTROLS});this.root.append(this.hint);}
    this.host.append(this.root);
    const P=this.panels=new ScenePanels({document:this.document,host:this.root,toggles:this.toggles??own,page:'vertiport_terminal',sceneTools:true});
    P.group.className+=' vs-panel-toggles';
    // At first only the palette is open, so the floor is in sight; 설정 opens when something on the floor is chosen.
    P.add({id:'palette',title:'시설 놓기',icon:'plus',dock:'left',open:true,body:this.palette});
    this.sidePanel=P.add({id:'side',title:'설정',icon:'sliders',dock:'right',open:false,body:this.side});
    this.resultPanel=P.add({id:'result',title:'운영 결과',icon:'chart',dock:'right',open:false,body:this.resultBox});
    P.add({id:'transport',title:'재생',icon:'play',dock:'bottom',open:true,body:this.playbar,width:'640px'});
    (this.primary??own).append(this.runButton);
    this.renderPalette();this.renderHud();this.renderResult();this.renderPlaybar();
    this.watchDocks();
  }
  // What of the floor the panels and the view tools cover: the view keeps the floor's middle in what they leave, and
  // follows when a panel opens or closes.
  refit(){this.scene?.setCover?.(sceneInsets(this.root,{panels:this.panels,topRow:this.toolsRow}));}
  watchDocks(){
    const Observer=this.window?.MutationObserver;if(!Observer||!this.panels)return;
    this.dockWatch=new Observer(()=>{
      if(this.refitFrame!=null)return;
      this.refitFrame=(this.window.requestAnimationFrame??(fn=>fn()))(()=>{this.refitFrame=null;if(!this.disposed)this.refit();});
    });
    this.dockWatch.observe(this.panels.root,{attributes:true,attributeFilter:['data-left','data-right','data-bottom']});
  }
  // Shown only while the terminal is: its panels' buttons and 운영 시작 in the studio's bar.
  showFrame(shown){
    if(this.panels)this.panels.group.hidden=!shown;
    this.runButton.hidden=!shown;
  }

  async start(){
    try{
      if(!this.terminal){
        const drawn=await this.api.terminalTemplate({design:this.studio.design()});
        this.terminal=drawn.terminal;this.checks=drawn.checks??[];this.onChange(this.terminal,false);
      }
      this.scene=new TerminalScene3d({host:this.sceneHost,document:this.document,window:this.window,kinds:this.kindList});
      await this.scene.ready;
      if(this.disposed){this.scene.destroy();return this;}
      this.pointer();
      // An explicit, read-only handle for browser checks, as the map gives one (?diagnostics).
      if(new URLSearchParams(this.window.location?.search??'').has('diagnostics'))globalThis.aerodtTycoon=this;
      this.renderAll();this.refit();this.scene.fit();
      this.scheduleCheck();
    }catch(error){this.fail('열기 실패',error);}
    return this;
  }
  say(text,level='',tip=text){
    if(this.onStatus){this.onStatus(text||'',text?level:'',tip||'');return;}
    this.hint.textContent=text||'';this.hint.dataset.level=text?level:'';
  }
  fail(word,error){const {text,detail}=failure(word,error);this.say(text,'danger',detail||text);}
  renderAll(){this.renderScene();this.renderSide();this.renderHud();this.renderResult();this.renderPlaybar();}
  renderScene(){
    if(!this.scene||!this.terminal)return;
    const flagged=new Set(this.checks.flatMap(check=>check.level==='error'||check.code==='overlap'?check.ids??[]:[]));
    this.scene.setTerminal(this.terminal,{selected:this.selected,flagged});
  }

  // ---- the palette ---------------------------------------------------------------------------------------
  renderPalette(){
    const h=this.h.bind(this);
    this.palette.replaceChildren(...PALETTE.map(([group,kinds])=>h('div',{class:'tt-group'},h('span',{class:'tt-group__title',text:group}),
      ...kinds.filter(kind=>this.kinds.has(kind)||!this.kinds.size).map(kind=>{
        const spec=this.kinds.get(kind),label=spec?.label??kind;
        return h('button',{type:'button',class:'tt-tool',title:`${label} 놓기`,'aria-pressed':String(this.tool===kind),
          dataset:{kind},onclick:()=>this.setTool(this.tool===kind?null:kind)},
          h('span',{class:'tt-swatch',style:`--swatch:${SWATCH[kind]??'#999'}`}),h('span',{class:'tt-tool__label',text:label}));
      }))));
  }
  setTool(kind){
    this.tool=kind;this.renderPalette();
    this.say(kind?`${this.kinds.get(kind)?.label??kind} 놓기`:'',kind?'info':'');
  }

  // ---- editing -------------------------------------------------------------------------------------------
  edit(change,{record=true,check=true}={}){
    const next=change(this.terminal);
    if(!next||next===this.terminal)return;
    if(record){this.undo.push(this.terminal);this.redo=[];if(this.undo.length>100)this.undo.shift();}
    this.terminal=next;this.markStale();this.onChange(next,true);
    this.renderScene();this.renderSide();
    if(check)this.scheduleCheck();
  }
  markStale(){if(this.result&&!this.stale){this.stale=true;this.pause();this.scene?.setPassengers([],0);this.scene?.setHeat(null);this.renderHud();this.renderResult();}}
  nextId(kind){
    const prefix=PREFIX[kind]??kind.toUpperCase().slice(0,4),taken=new Set(this.terminal.facilities.map(f=>f.id));
    for(let k=1;;k++)if(!taken.has(`${prefix}${k}`))return `${prefix}${k}`;
  }
  snap(value){return Math.round(value/SNAP)*SNAP;}
  inside(x,y){const {width_m:w,depth_m:d}=this.terminal.floor;return [Math.max(-w/2,Math.min(w/2,x)),Math.max(-d/2,Math.min(d/2,y))];}
  place(kind,[x,y]){
    const [px,py]=this.inside(this.snap(x),this.snap(y)),id=this.nextId(kind);
    const item={id,kind,x:px,y:py,heading_deg:this.lastHeading??0};
    if(kind==='gate'){
      const used=new Set(this.terminal.facilities.filter(f=>f.kind==='gate').map(f=>f.stand));
      item.stand=this.studio.design().stands.map(s=>s.id).find(id=>!used.has(id))??null;
    }
    this.edit(t=>({...t,facilities:[...t.facilities,item]}));
    this.select(id);
    // Put down and taken away are heard here as on the deck drawing (plan_view.js). Moving, turning and undo are not.
    soundCue('ui.place',{},this.document);
  }
  update(id,changes,options){this.edit(t=>({...t,facilities:t.facilities.map(f=>f.id===id?{...f,...changes}:f)}),options);}
  remove(id){if(!id)return;this.selected=null;this.edit(t=>({...t,facilities:t.facilities.filter(f=>f.id!==id)}));soundCue('ui.remove',{},this.document);}
  rotate(id,by=90){
    const item=this.terminal.facilities.find(f=>f.id===id);if(!item)return;
    const heading=((item.heading_deg+by)%360+360)%360;this.lastHeading=heading;this.update(id,{heading_deg:heading});
  }
  back(){if(!this.undo.length)return;this.redo.push(this.terminal);this.terminal=this.undo.pop();this.markStale();this.onChange(this.terminal,true);this.renderScene();this.renderSide();this.scheduleCheck();}
  forward(){if(!this.redo.length)return;this.undo.push(this.terminal);this.terminal=this.redo.pop();this.markStale();this.onChange(this.terminal,true);this.renderScene();this.renderSide();this.scheduleCheck();}
  // Something chosen on the floor is shown in 설정, which opens for it (the choice kept for the panel is not written over).
  select(id){
    this.selected=id;this.renderScene();this.renderSide();
    if(id&&this.panels&&!this.panels.isOpen('side'))this.panels.set('side',true,{save:false});
  }
  async fitToDeck(){
    try{
      const drawn=await this.api.terminalTemplate({design:this.studio.design()});
      if(this.disposed)return;
      this.selected=null;this.edit(()=>drawn.terminal);this.checks=drawn.checks??this.checks;this.renderScene();this.scene?.fit();
      this.say(`데크 크기에 맞춤, ${drawn.terminal.floor.width_m}×${drawn.terminal.floor.depth_m} m`,'ok');
    }catch(error){this.fail('맞춤 실패',error);}
  }
  setTerminal(terminal){this.terminal=terminal;this.result=null;this.stale=false;this.undo=[];this.redo=[];this.selected=null;
    this.pause();this.scene?.setPassengers([],0);this.scene?.setHeat(null);this.renderAll();this.scheduleCheck();}

  key(event){
    const target=event.target;if(target?.tagName==='INPUT'||target?.tagName==='SELECT')return;
    const k=event.key;
    if(k==='Escape'){this.setTool(null);this.select(null);}
    else if((k==='r'||k==='R')&&this.selected)this.rotate(this.selected,event.shiftKey?-90:90);
    else if((k==='Delete'||k==='Backspace')&&this.selected)this.remove(this.selected);
    else if((event.ctrlKey||event.metaKey)&&(k==='z'||k==='Z'))event.shiftKey?this.forward():this.back();
    else if((event.ctrlKey||event.metaKey)&&(k==='y'||k==='Y'))this.forward();
    else if(k==='q'||k==='Q')this.scene?.turn(-45);
    else if(k==='e'||k==='E')this.scene?.turn(45);
    else if(k==='0')this.scene?.fit();
    else if(k===' '){event.preventDefault();this.toggle();}
    else return;
    event.preventDefault?.();
  }
  pointer(){
    const canvas=this.scene.scene.canvas;let drag=null;
    const at=event=>{const r=canvas.getBoundingClientRect();return [event.clientX-r.left,event.clientY-r.top];};
    canvas.addEventListener('pointerdown',event=>{
      if(event.button!==0)return;
      this.root.focus?.({preventScroll:true});
      const [x,y]=at(event),floor=this.scene.floorAt(x,y);
      if(this.tool){if(floor)this.place(this.tool,floor);return;}
      const id=this.scene.facilityAt(x,y);
      if(id){
        this.select(id);
        const item=this.terminal.facilities.find(f=>f.id===id);
        drag={kind:'move',id,start:floor,origin:[item.x,item.y],moved:false,pointer:event.pointerId};
      }else{
        if(this.selected)this.select(null);
        drag={kind:'pan',x:event.clientX,y:event.clientY,pointer:event.pointerId};
      }
      canvas.setPointerCapture?.(event.pointerId);
    });
    canvas.addEventListener('pointermove',event=>{
      if(!drag||drag.pointer!==event.pointerId)return;
      if(drag.kind==='pan'){this.scene.panBy(event.clientX-drag.x,event.clientY-drag.y);drag.x=event.clientX;drag.y=event.clientY;this.scene.applyCamera();return;}
      const floor=this.scene.floorAt(...at(event));if(!floor||!drag.start)return;
      const [x,y]=this.inside(this.snap(drag.origin[0]+floor[0]-drag.start[0]),this.snap(drag.origin[1]+floor[1]-drag.start[1]));
      const item=this.terminal.facilities.find(f=>f.id===drag.id);
      if(item&&(x!==item.x||y!==item.y)){drag.moved=true;drag.to=[x,y];this.scene.preview({...item,x,y});}
    });
    const end=event=>{
      if(!drag||drag.pointer!==event.pointerId)return;
      if(drag.kind==='move'&&drag.moved)this.update(drag.id,{x:drag.to[0],y:drag.to[1]});
      drag=null;
    };
    canvas.addEventListener('pointerup',end);canvas.addEventListener('pointercancel',end);
  }

  // ---- checks --------------------------------------------------------------------------------------------
  scheduleCheck(){
    this.window.clearTimeout?.(this.checkTimer);
    this.checkTimer=this.window.setTimeout?.(()=>void this.runCheck(),350);
  }
  async runCheck(){
    const sequence=this.checkSeq=(this.checkSeq??0)+1,terminal=this.terminal;
    try{
      const drawn=await this.api.terminalCheck({design:this.studio.design(),terminal});
      if(sequence!==this.checkSeq||this.disposed)return;
      this.checks=drawn.checks??[];
    }catch(error){
      if(sequence!==this.checkSeq||this.disposed)return;
      this.checks=[{level:'error',code:'invalid',message:failure('점검 실패',error).text,ids:[]}];
    }
    this.renderScene();this.renderSide();
  }

  // ---- the run -------------------------------------------------------------------------------------------
  async run(){
    if(this.busy)return;
    this.busy=true;this.runButton.disabled=true;this.say('계산 중','info');
    const started=Date.now();
    try{
      const terminal=this.terminal;
      const result=await this.api.terminalAnalyze({design:this.studio.design(),operations:this.studio.operations(),fees:this.studio.fees(),
        terminal,replications:this.replications??10});
      if(this.disposed)return;
      if(terminal!==this.terminal){this.say('배치 변경, 다시 운영','caution');return;}
      this.result=result;this.stale=false;this.checks=result.checks??this.checks;
      const first=Math.min(...result.replay.passengers.map(p=>p.track[0]).filter(Number.isFinite),result.window_s[1]);
      this.play.t=Math.max(result.window_s[0],first);this.say('');
      // Heard arriving, as the deck's analysis is, and before the panel opens so that it adds no second sound.
      soundCue('ntf.done',{elapsedMs:Date.now()-started},this.document);
      // Asked for, the results are shown: their panel opens.
      if(!this.panels.isOpen('result'))this.panels.set('result',true);
      this.renderAll();this.frameAt(this.play.t);this.start_();
    }catch(error){this.fail('운영 실패',error);}
    finally{this.busy=false;this.runButton.disabled=false;}
  }
  window_s(){return this.result?.window_s??[0,3600];}
  start_(){if(!this.result||this.stale)return;this.play.playing=true;this.play.last=null;this.renderPlaybar();this.loop();}
  pause(){this.play.playing=false;if(this.play.frame!=null)this.window.cancelAnimationFrame?.(this.play.frame);this.play.frame=null;this.renderPlaybar();}
  // The button and the space bar: one switch, heard as what it became. A replay that starts with its run, runs
  // out, or is stopped by an edit is not heard.
  toggle(){
    const was=this.play.playing;
    was?this.pause():this.start_();
    if(this.play.playing!==was)soundCue(was?'ui.off':'ui.on',{},this.document);
  }
  setSpeed(speed){this.play.speed=speed;for(const b of this.speeds.children)b.setAttribute('aria-pressed',String(b.textContent===`${speed}×`));}
  seek(t){this.play.t=t;this.frameAt(t);}
  loop(){
    this.play.frame=this.window.requestAnimationFrame(now=>{
      if(!this.play.playing||this.disposed)return;
      const dt=this.play.last==null?0:Math.min(.1,(now-this.play.last)/1000);this.play.last=now;
      const [, end]=this.window_s();
      this.play.t=Math.min(end,this.play.t+dt*this.play.speed);
      this.frameAt(this.play.t);
      if(this.play.t>=end){this.pause();return;}
      this.loop();
    });
  }
  frameAt(t){
    if(!this.result||this.stale||!this.scene)return;
    const shown=this.scene.setPassengers(this.result.replay.passengers,t);
    const [a,b]=this.window_s();
    this.clock.textContent=clock(t);this.slider.value=String(Math.round((t-a)/Math.max(1,b-a)*1000));
    const bin=Math.max(0,Math.floor((t-a)/this.result.bin_s));
    if(this.heat){
      const areas={};
      for(const [area,series] of Object.entries(this.result.series))areas[area]={rings:this.rings(area),value:series.congestion[bin]??0};
      this.scene.setHeat(areas,this.terminal.congestion.very_congested);
    }else this.scene.setHeat(null);
    this.panels?.setMeta('transport',`터미널 안 ${shown}명`);
    if(this.marker){const x=this.chartX(t);this.marker.setAttribute('x1',x);this.marker.setAttribute('x2',x);}
  }
  // The floor an area covers: what stands in it, with room round each, as the server counts it.
  rings(area){
    const counters=this.terminal.facilities.some(f=>f.kind==='cafe_counter');
    return this.terminal.facilities.filter(item=>{
      const spec=this.kinds.get(item.kind);if(!spec)return false;
      let own=spec.area;
      if(spec.role==='seats')own=item.kind==='table_set'&&counters?'fnb':'lounge';
      if(item.kind==='entrance')own='checkin';if(item.kind==='exit')own='arrivals';
      return own===area;
    }).map(item=>{const [w,d]=this.kinds.get(item.kind).size_m;
      return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([sx,sz])=>toFloor(item,[sx*(w/2+AROUND),sz*(d/2+AROUND)]));});
  }

  // ---- what is shown beside the floor -----------------------------------------------------------------------
  // The run's figures head the results panel; while the floor has changed since, they stand faded and the state says so.
  renderHud(){
    const h=this.h.bind(this),r=this.result,s=r?.summary;
    const tile=(label,value,note,level)=>h('div',{class:'tt-kpi',dataset:{level:level??''}},h('span',{class:'tt-kpi__label',text:label}),
      h('strong',{class:'tt-kpi__value',text:value}),note?h('span',{class:'tt-kpi__note',text:note}):null);
    if(!s){this.hud.replaceChildren();this.hud.dataset.stale='';return;}
    const late=s.late_flights.mean,net=r.economics.net,sat=s.satisfaction.mean;
    this.hud.replaceChildren(
      tile('여객',`${Math.round(s.passengers.mean).toLocaleString('ko-KR')}명`,`출발 ${Math.round(s.departing.mean)}, 도착 ${Math.round(s.arriving.mean)}`),
      tile('평균 대기',seconds(s.mean_wait_s.mean),`${s.replications}회 평균`),
      tile('만족도',`${Math.round(sat)}%`,null,sat<70?'danger':sat<85?'caution':'ok'),
      tile('순이익',won(net),`식음 ${won(r.economics.fnb.mean)}, 상점 ${won(r.economics.shop.mean)}`,net<0?'danger':''),
      tile('늦어질 운항',`${Math.round(late*10)/10}편`,s.missed.mean>0?`놓친 탑승 ${Math.round(s.missed.mean*10)/10}명`:'놓친 탑승 없음',late>0?'caution':'ok'),
      tile('병목',s.bottleneck.label,`평균 대기 ${seconds(s.bottleneck.mean_wait_s)}`));
    this.hud.dataset.stale=this.stale?'true':'';
    if(this.stale)this.say('배치 변경, 다시 운영','caution');
  }
  renderResult(){
    if(!this.resultBody)return;
    retitlePanel(this.resultPanel,this.stale?'지난 운영 결과':'운영 결과');
    if(!this.result){this.resultBody.replaceChildren(this.h('p',{class:'adt-empty',text:'운영 결과 없음'}));return;}
    this.resultBody.replaceChildren(...this.resultCard());
  }
  // The replay is there once there is a run that still matches the floor.
  renderPlaybar(){
    const ready=Boolean(this.result&&!this.stale);
    offerPanel(this.panels,'transport',ready,true);
    this.playButton.disabled=!ready;this.slider.disabled=!ready;
    this.playButton.firstChild.textContent=this.play.playing?'일시정지':'재생';
    this.runButton.firstChild.textContent=this.result?'다시 운영':'운영 시작';
  }
  // The settings panel: the chosen facility, or how passengers behave; the panel's head names which.
  renderSide(){
    const h=this.h.bind(this);
    const parts=[];
    const item=this.selected&&this.terminal?.facilities.find(f=>f.id===this.selected);
    if(item){
      const spec=this.kinds.get(item.kind)??{};
      retitlePanel(this.sidePanel,spec.label??item.kind,item.id);parts.push(this.facilityCard(item));
    }else{retitlePanel(this.sidePanel,'여객과 혼잡도');parts.push(this.passengerCard());}
    // The problems, each a way to the facility; whether there are any is the studio's check chip.
    const problems=this.checks.filter(check=>check.level==='error'||check.level==='warning');
    if(problems.length)parts.push(h('div',{class:'vs-checks tt-checks'},h('h3',{class:'adt-section-title vs-checks__title',text:'점검 항목'}),
      ...problems.map(check=>h('button',{type:'button',class:'vs-checks__item tt-check',dataset:{level:check.level},text:check.message,
        onclick:()=>check.ids?.[0]&&this.select(check.ids[0])}))));
    this.side.replaceChildren(...parts);
    this.onChecks(problems);
  }
  // A part of a panel: its fields, no title of its own (the panel's head names it) and no frame round it.
  card(...children){return this.h('section',{class:'tt-card'},...children);}
  field(label,input,unit,tip){return this.h('label',{class:'tt-field',title:tip},this.h('span',{class:'tt-field__label',text:label}),input,unit?this.h('span',{class:'tt-unit',text:unit}):null);}
  number(value,{min,max,step=1,onchange}){
    return this.h('input',{type:'number',class:'adt-input adt-input--s tt-number',value:String(value),min,max,step,onchange:event=>{
      const v=Number(event.target.value);if(Number.isFinite(v))onchange(Math.max(min,Math.min(max,v)));}});
  }
  facilityCard(item){
    const h=this.h.bind(this),spec=this.kinds.get(item.kind)??{},rows=[];
    rows.push(h('p',{class:'tt-sub',text:`${spec.size_m?.join(' × ')} m, ${Math.round(item.heading_deg)}°`}));
    if(['server','dwell','gate'].includes(spec.role)){
      const what=item.kind==='restroom'?'칸':item.kind==='security_lane'?'검색 인원':item.kind==='kiosk'?'대':'창구';
      rows.push(this.field(`동시에 처리 (${what})`,this.number(item.servers??1,{min:1,max:24,onchange:v=>this.update(item.id,{servers:Math.round(v)})})));
    }
    if(item.service_s){
      rows.push(this.field('처리 시간 평균',this.number(item.service_s[0],{min:.5,max:3600,step:.1,onchange:v=>this.update(item.id,{service_s:[v,item.service_s[1]]})}),'초'));
      rows.push(this.field('표준편차',this.number(item.service_s[1],{min:0,max:3600,step:.1,onchange:v=>this.update(item.id,{service_s:[item.service_s[0],v]})}),'초'));
    }
    if(item.kind==='gate'){
      const select=h('select',{class:'adt-select adt-select--s','aria-label':'탑승구의 주기장',onchange:event=>this.update(item.id,{stand:event.target.value||null})},
        h('option',{value:'',text:'가장 가까운 곳'}),
        ...this.studio.design().stands.map(s=>h('option',{value:s.id,text:s.id,selected:item.stand===s.id})));
      rows.push(this.field('주기장',select));
    }
    const stat=this.result&&!this.stale?this.result.facilities.find(f=>f.id===item.id):null;
    if(stat)rows.push(h('dl',{class:'tt-stats'},
      h('dt',{text:'처리한 여객'}),h('dd',{text:`${Math.round(stat.served)}명`}),
      h('dt',{text:'평균, 95% 대기'}),h('dd',{text:`${seconds(stat.mean_wait_s)}, ${seconds(stat.p95_wait_s)}`}),
      h('dt',{text:'가장 긴 줄'}),h('dd',{text:`${stat.max_queue}명`}),
      h('dt',{text:'가동률'}),h('dd',{text:`${Math.round(stat.utilization*100)}%`})));
    rows.push(h('div',{class:'tt-actions'},this.button('회전',{title:'회전 (R)',onclick:()=>this.rotate(item.id)}),
      this.button('삭제',{title:'삭제 (Delete)',onclick:()=>this.remove(item.id)})));
    return this.card(...rows);
  }
  passengerCard(){
    const h=this.h.bind(this),p=this.terminal?.passengers;if(!p)return this.card(h('p',{class:'adt-empty',text:'여객 설정 없음'}));
    const set=(changes)=>this.edit(t=>({...t,passengers:{...t.passengers,...changes}}));
    const share=(label,key)=>this.field(label,this.number(Math.round(p[key]*100),{min:0,max:100,onchange:v=>set({[key]:v/100})}),'%');
    const pair=(label,key,unit='분')=>this.field(label,this.number(p[key][0],{min:0,max:240,step:.5,onchange:v=>set({[key]:[v,p[key][1]]})}),unit);
    // The orders' names are long: each choice shows its name alone, the note in brackets (연구의 동선, 공항식) with the
    // whole name in its tooltip, and the row gives the choice all the room its short label leaves.
    const chosen=this.screening.find(o=>o.id===p.screening);
    const order=h('select',{class:'adt-select adt-select--s','aria-label':'여객 동선',title:chosen?.label,onchange:event=>set({screening:event.target.value})},
      ...this.screening.map(o=>h('option',{value:o.id,text:shortLabel(o.label),title:o.label,selected:p.screening===o.id})));
    const route=this.field('동선',order);route.className+=' tt-field--choice';
    const weights=this.terminal.congestion.weights;
    const weight=(label,k)=>this.field(label,this.number(weights[k],{min:0,max:1,step:.05,onchange:v=>{
      const next=[...weights];next[k]=v;this.edit(t=>({...t,congestion:{...t.congestion,weights:next}}));}}));
    return this.card(
      pair('탑승 전 도착','arrive_before_min'),share('키오스크 이용','kiosk_share'),share('식음 이용','fnb_share'),
      pair('식음 체류','fnb_min'),share('상점 이용','shop_share'),share('화장실 이용','restroom_share'),
      this.field('탑승 안내',this.number(p.boarding_call_min,{min:1,max:60,onchange:v=>set({boarding_call_min:v})}),'분 전'),
      route,
      h('h4',{class:'tt-subtitle',text:'혼잡도 가중치',title:'혼잡도 D = 이용객, 대기, 점유의 가중합(연구의 식), 0.7 이상 매우 혼잡'}),
      weight('이용객',0),weight('대기',1),weight('점유',2),
      this.field('반복 실행',this.number(this.replications??10,{min:1,max:50,onchange:v=>{this.replications=Math.round(v);}}),'회'));
  }
  resultCard(){
    const h=this.h.bind(this),r=this.result;
    const rows=r.areas.filter(a=>a.area_m2>0||a.max_occupants>0).map(a=>h('tr',{dataset:{hot:String(a.very_congested_share>0.05)}},
      h('th',{text:a.label}),h('td',{text:`${a.mean_occupants} / ${a.max_occupants}`}),h('td',{text:seconds(a.mean_wait_s)}),
      h('td',{text:`${Math.round(a.max_occupancy*100)}%`}),h('td',{text:`${Math.round(a.very_congested_share*100)}%`})));
    const table=h('table',{class:'tt-table'},h('thead',{},h('tr',{},...['구역','인원 평균/최대','평균 대기','최대 점유','매우 혼잡'].map(t=>h('th',{text:t})))),h('tbody',{},...rows));
    return [table,...this.chart()];
  }
  chartX(t){const [a,b]=this.window_s();return 30+(t-a)/Math.max(1,b-a)*280;}
  // The three busiest parts of the floor over the day, and which line is which (page text, so it keeps its size).
  chart(){
    const ns='http://www.w3.org/2000/svg',doc=this.document,el=(tag,attrs)=>{const n=doc.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
    const svg=el('svg',{viewBox:'0 0 320 140',class:'tt-chart',role:'img','aria-label':'구역별 혼잡도 변화'});
    const y=v=>128-v*112,threshold=this.terminal.congestion.very_congested;
    svg.append(el('line',{x1:30,x2:310,y1:y(threshold),y2:y(threshold),class:'tt-chart__limit'}));
    const label=el('text',{x:310,y:y(threshold)-4,class:'tt-chart__note','text-anchor':'end'});label.textContent=`매우 혼잡 ${threshold}`;svg.append(label);
    // each as its mean over 15-minute spans so the day reads at a glance
    const series=this.result.series,peak=area=>Math.max(0,...(series[area]?.congestion??[]));
    const shown=Object.keys(series).filter(area=>peak(area)>0).sort((a,b)=>peak(b)-peak(a)).slice(0,3);
    const legend=this.h('div',{class:'vs-legend tt-legend'});
    shown.forEach((area,k)=>{
      const values=series[area].congestion,n=values.length,step=Math.max(1,Math.round(900/this.result.bin_s));
      const points=[];for(let i=0;i<n;i+=step){const window=values.slice(i,i+step);
        points.push(`${(30+(i+window.length/2)/Math.max(1,n)*280).toFixed(1)},${y(window.reduce((s,v)=>s+v,0)/window.length).toFixed(1)}`);}
      svg.append(el('polyline',{points:points.join(' '),class:`tt-chart__line tt-chart__line--${k}`}));
      legend.append(this.h('span',{class:`vs-legend__item tt-legend__item--${k}`,text:this.areas.find(a=>a.id===area)?.label??area}));
    });
    for(const [v,t] of [[0,'0'],[1,'1']]){const n=el('text',{x:24,y:y(v)+4,class:'tt-chart__note','text-anchor':'end'});n.textContent=t;svg.append(n);}
    this.marker=el('line',{x1:this.chartX(this.play.t),x2:this.chartX(this.play.t),y1:12,y2:128,class:'tt-chart__now'});svg.append(this.marker);
    return [svg,legend];
  }

  activate(){
    this.scene?.visibility?.();this.scene?.request();
    (this.window?.requestAnimationFrame??(fn=>fn()))(()=>{if(!this.disposed)this.refit();});
  }
  destroy(){
    this.disposed=true;this.pause();this.window.clearTimeout?.(this.checkTimer);this.dockWatch?.disconnect();this.scene?.destroy();
    this.panels?.destroy();this.panels=null;this.runButton.remove();this.root.remove();
  }
}
