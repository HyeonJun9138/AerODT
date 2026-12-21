// SatelliteTwin's synchronisation settings (동기화 설정): one engineering model (EM) is
// brought into step with the twin here, before it is used in a hybrid run.
//
// The EM only computes. The twin sends it one satellite's situation and it answers with
// commands and its device status. This page names the execution target of one satellite,
// draws the line to it with what the server measures on it, and sends single inputs with
// values set by hand to see what the target answers. Such an answer is shown and never
// carried out by the run.
// Everything shown is the body of GET /api/sdc, read once a second while the page is on
// screen. The page holds nothing of its own but what is typed into its forms, and there is
// no 3D scene on it: its picture is the line itself.
import {iconNode} from '../../../../../../platform/web/shell/icons.js';
import {ScenePanels} from '../../../../../../platform/web/shell/scene_panels.js';
import {DEFAULTS,KEEP,KINDS,KIT,START_COMMAND,answerFacts,bindingOf,injectBlock,injectionBody,injectionProgress,inputFacts,lineFigures,lineState,
  recentNotes,refusal,satelliteChoices,targetAddress,targetFacts,twinFacts} from './sdc_sync_model.js';

const STYLE=new URL('./sdc_sync.css',import.meta.url).href;
const POLL_MS=1000;
const ANSWER_VIEWS=[['result','실행'],['injected','주입']];

function loadStyle(document){
  const head=document.head,present=head.querySelector('link[data-sdc-sync-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-sdc-sync-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}

export class SdcSyncStudio{
  constructor({document=globalThis.document,window=document?.defaultView,host,fetch=(...args)=>globalThis.fetch(...args),style=loadStyle,
    now=()=>Date.now(),setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    Object.assign(this,{document,window,host,fetch,style,now,setTimer,clearTimer});
    this.active=false;this.timer=null;this.copyTimer=null;this.generation=0;this.status=null;this.failed=false;this.busy=false;
    this.satellite=DEFAULTS.satellite;this.kind=DEFAULTS.kind;this.adopted=null;this.answerView='result';this.pending=null;
    this.notice={link:'',inject:''};this.ui={};this.keys={};
    this.onVisible=()=>{if(this.active&&!this.document.hidden)this.schedule(0);};
  }
  async start(){
    await this.style(this.document);
    this.build();this.activate();
    return this;
  }
  // Entering, and again when the shell changes the theme: the second call has nothing to do.
  activate(){
    if(this.active||!this.root)return;
    this.active=true;this.document.addEventListener?.('visibilitychange',this.onVisible);
    this.paint();this.schedule(0);
  }
  // Off screen it asks nothing, and an answer still on its way is not taken.
  deactivate(){
    this.active=false;this.generation++;this.busy=false;this.pending=null;
    for(const key of ['timer','copyTimer']){if(this[key]!==null)this.clearTimer(this[key]);this[key]=null;}
    this.text(this.ui.copy,'복사');
    this.document.removeEventListener?.('visibilitychange',this.onVisible);
  }
  destroy(){this.deactivate();this.footWatch?.disconnect();this.footWatch=null;this.panels?.destroy();this.panels=null;
    for(const node of this.frameNodes??[])node.remove?.();this.frameNodes=[];this.root?.remove();this.root=null;}
  schedule(ms){
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=this.setTimer(()=>{this.timer=null;void this.poll();},ms);
  }
  async call(path,{method='GET',body}={}){
    const sending=body!==undefined;
    const response=await this.fetch(path,{method,cache:'no-store',headers:sending?{'Content-Type':'application/json'}:{},
      ...(sending?{body:JSON.stringify(body)}:{}),signal:globalThis.AbortSignal?.timeout?.(5000)});
    let value=null;
    try{value=await response.json();}catch{/* an answer without a body is still an answer */}
    if(!response.ok)throw new Error(refusal(response.status,value));
    return value;
  }
  async poll(){
    if(!this.active||this.document.hidden)return;
    const generation=this.generation;
    let status=null;
    try{status=await this.call('/api/sdc');}catch{/* said below: no reading is not an empty reading */}
    if(generation!==this.generation)return;
    try{
      if(Array.isArray(status?.satellites)){this.failed=false;this.take(status);}
      else{this.failed=true;this.paint();}
    }finally{
      if(generation===this.generation&&this.active)this.schedule(POLL_MS);
    }
  }
  take(status){
    this.status=status;
    if(!satelliteChoices(status).some(choice=>choice.id===this.satellite)){this.satellite=satelliteChoices(status)[0].id;this.pending=null;}
    this.adopt();this.paint();
  }
  // The form shows the target a satellite already has, once: when the satellite is chosen
  // or its target changes. What is being typed is not written over by the next reading.
  adopt(){
    const binding=bindingOf(this.status,this.satellite);
    const key=`${this.satellite}|${binding?`${binding.kind}|${binding.host}|${binding.port}`:''}`;
    if(key===this.adopted)return;
    this.adopted=key;
    if(!binding)return;
    this.kind=binding.kind==='sw'?'sw':'em';
    this.ui.host.value=String(binding.host);this.ui.port.value=String(binding.port);
  }

  // ---- frame
  h(tag,props={},...children){
    const node=this.document.createElement(tag);
    for(const [name,value] of Object.entries(props)){
      if(value===undefined||value===null||value===false)continue;
      if(name==='class')node.className=value;else if(name==='text')node.textContent=value;
      else if(name.startsWith('on'))node[name]=value;else if(name==='dataset')Object.assign(node.dataset,value);
      else if(name in node&&name!=='list'&&name!=='form')node[name]=value;else node.setAttribute(name,value===true?'':String(value));
    }
    node.append(...children.filter(child=>child!==null&&child!==undefined&&child!==false));
    return node;
  }
  icon(name){return iconNode(this.document,name,{size:16,className:'adt-icon'});}
  button(text,onclick){return this.h('button',{type:'button',class:'adt-btn adt-btn--s',text,onclick});}
  field(label,control,unit,tag='label'){
    return this.h(tag,{class:'vs-field'},this.h('span',{class:'vs-field__label',text:label}),
      this.h('span',{class:'vs-field__control'},control,unit?this.h('span',{class:'vs-field__unit',text:unit}):null));
  }
  select(label,options,onchange){
    const select=this.h('select',{class:'adt-select adt-select--s ssy-select','aria-label':label,onchange},...options.map(([value,text])=>this.h('option',{value,text})));
    select.value=options[0]?.[0]??'';
    return select;
  }
  seg(label,options,current,onPick){
    return this.h('div',{class:'adt-seg',role:'group','aria-label':label},...options.map(([id,text])=>
      this.h('button',{type:'button',text,dataset:{pick:id},'aria-pressed':String(id===current),onclick:()=>onPick(id)})));
  }
  // The line fills the page (DESIGN.md "바깥과 안"): the twin, the target and the arrows between them with what the
  // server measures on it. Which satellite stands beside the frame's title, the panels' buttons at the bar's end. The
  // connection, the kit, the session's notes, what went over the line and the injection float over it and are shown
  // when wanted (shell/scene_panels.js): the connection and what went over the line at first. Without the frame (a
  // test's bare host) the same bar stands at the top of the page.
  build(){
    const h=this.h.bind(this),frame=this.host.studioFrame??null;
    this.root=h('div',{class:'vs-root ssy-root',role:'region','aria-label':'동기화 설정'});
    const bar=this.buildBar();
    this.body=h('div',{class:'ssy-body'},this.buildLine());
    this.root.append(...(frame?[]:[bar.bar]),this.body);
    this.host.append(this.root);
    if(frame){frame.scene();frame.views.append(bar.views);}
    const P=this.panels=new ScenePanels({document:this.document,host:this.body,toggles:frame?frame.tools:bar.end,page:'sdc_sync'});
    P.add({id:'link',title:'연결',icon:'link',dock:'left',open:true,body:this.buildLink()});
    P.add({id:'kit',title:'연동 자료',icon:'download',dock:'left',open:false,body:this.buildKit()});
    P.add({id:'notes',title:'기록',icon:'history',dock:'left',open:false,body:this.buildNotes()});
    const exchange=P.add({id:'exchange',title:'송수신',icon:'send',dock:'bottom',open:true,body:this.buildExchange(),width:'760px'});
    P.add({id:'inject',title:'상태 주입',icon:'sliders',dock:'right',open:false,body:this.buildInjection()});
    this.frameNodes=frame?[bar.views]:[];
    this.watchFoot(exchange.panel);
  }
  // The line stands in the middle of the room the open panels really leave. 송수신 at the foot is as tall as what it
  // holds (a line each side while no target is bound, the lists once one is), so its height is measured as it changes
  // and the line is not lifted over room the panel does not take. Without a ResizeObserver the stylesheet keeps the room
  // the panel can take at most. On a phone held upright every panel is one sheet along the foot (shell/scene_panels.js
  // sheet()): the line has the page's width above it, and the sheet's height is measured the same way (--ssy-sheet).
  watchFoot(panel){
    const Observer=this.window?.ResizeObserver;
    if(!Observer||!panel||!this.body?.style)return;
    const sheet=this.panels?.root??null;
    const set=(name,value)=>{if(this.body&&this.body.style.getPropertyValue(name)!==value)this.body.style.setProperty(name,value);};
    this.footWatch=new Observer(()=>{
      set('--ssy-foot',`${panel.hidden?0:Math.ceil(panel.offsetHeight||0)}px`);
      if(sheet)set('--ssy-sheet',`${this.panels?.sheet?.()?Math.ceil(sheet.offsetHeight||0):0}px`);
    });
    if(sheet)this.footWatch.observe(sheet);
    this.footWatch.observe(panel);
  }
  // In the bar: the satellite whose line this is, beside the title. Without the frame the panels' buttons follow.
  buildBar(){
    const h=this.h.bind(this),ui=this.ui;
    ui.satellite=this.select('위성',[[this.satellite,this.satellite]],()=>this.choose(ui.satellite.value));
    ui.satellite.title='동기화할 위성';
    const views=h('div',{class:'ssy-bar__views'},ui.satellite);
    const end=h('div',{class:'ssy-bar__end'});
    return {views,end,bar:h('header',{class:'ssy-bar'},views,h('span',{class:'ssy-bar__spacer'}),end)};
  }
  // 연결: what runs the chosen satellite's functions, and where.
  buildLink(){
    const h=this.h.bind(this),ui=this.ui,enter=event=>{if(event.key==='Enter')void this.connect();};
    ui.kinds=this.seg('실행 대상 종류',KINDS,this.kind,kind=>{this.kind=kind;this.paint();});
    ui.host=h('input',{type:'text',class:'adt-input adt-input--s ssy-address',inputMode:'decimal',autocomplete:'off',value:DEFAULTS.host,
      'aria-label':'IPv4 주소',title:'이 PC, 내부망 또는 VPN의 IPv4 주소',onkeydown:enter});
    ui.port=h('input',{type:'number',class:'adt-input adt-input--s ssy-number',min:1024,max:65535,value:String(DEFAULTS.port),'aria-label':'포트',onkeydown:enter});
    ui.connect=this.button('연결',()=>void this.connect());
    ui.release=this.button('해제',()=>void this.release());
    ui.linkNotice=h('p',{class:'ssy-notice',role:'alert'});
    return h('div',{class:'ssy-form','aria-label':'연결'},
      this.field('종류',ui.kinds,null,'div'),this.field('IPv4 주소',ui.host),this.field('포트',ui.port),
      h('div',{class:'ssy-actions'},ui.connect,ui.release),ui.linkNotice);
  }
  // 연동 자료: what to hand the other team.
  buildKit(){
    const h=this.h.bind(this),ui=this.ui;
    // The command as words, so that a line is broken between its arguments and never inside one.
    ui.command=h('code',{},...START_COMMAND.match(/--\S+ \S+|\S+/g).flatMap((word,index)=>[index?h('span',{text:' '}):null,h('span',{class:'ssy-arg',text:word})]));
    ui.copy=h('button',{type:'button',class:'adt-btn adt-btn--s adt-btn--quiet',text:'복사',title:'기준 운용 SW 시작 명령 복사',onclick:()=>void this.copy()});
    return h('div',{class:'ssy-form','aria-label':'연동 자료'},
      h('div',{class:'ssy-kit'},...KIT.map(item=>h('a',{class:'adt-btn adt-btn--s',href:item.href,download:item.file,title:item.file},
        h('span',{text:item.label}),h('small',{text:item.file.split('.').pop()})))),
      h('div',{class:'ssy-command'},ui.command,ui.copy));
  }
  // 기록: what the session noted, newest first.
  buildNotes(){
    this.ui.notes=this.h('ol',{class:'ssy-notes','aria-label':'기록'});
    return this.ui.notes;
  }
  // The scene: the line itself, the twin on one side and the target on the other, what the server measures under it.
  buildLine(){
    const h=this.h.bind(this),ui=this.ui;
    const sub=key=>ui[key]=h('span',{class:'ssy-node__sub',text:'—'});
    const node=(id,icon,title,name,...rows)=>h('div',{class:'ssy-node',dataset:{node:id}},h('header',{},this.icon(icon),h('span',{text:title})),
      ui[name]=h('strong',{class:'ssy-node__name',text:'—'}),...rows);
    const flow=(dir,title,key)=>h('div',{class:'ssy-flow',dataset:{dir}},h('span',{class:'ssy-flow__title',text:title}),
      h('i',{class:'ssy-flow__line','aria-hidden':'true'}),ui[key]=h('span',{class:'ssy-flow__sub',text:'—'}));
    const tile=(label,key)=>h('div',{class:'ssy-tile'},h('span',{text:label}),ui[key]=h('strong',{text:'—'}));
    ui.lineState=h('strong',{class:'adt-state ssy-state',role:'status',text:'확인 중'});
    ui.lineDetail=h('p',{class:'ssy-detail'});
    ui.functions=h('span',{class:'ssy-chips'});
    return h('div',{class:'ssy-stage'},
      h('section',{class:'ssy-line','aria-label':'디지털 트윈과 실행 대상 사이의 연동'},
        h('div',{class:'ssy-diagram'},
          node('twin','globe','디지털 트윈','twinSatellite',sub('twinRun'),sub('twinTime')),
          h('div',{class:'ssy-flows'},flow('out','모의 운용데이터','flowOut'),ui.lineState,flow('in','처리 결과와 장비 상태','flowIn')),
          node('target','satellite','실행 대상','targetName',sub('targetAddress'),sub('targetSoftware'),ui.functions)),
        ui.lineDetail,
        h('div',{class:'ssy-figures'},
          h('div',{class:'ssy-group'},h('h4',{text:'응답'}),h('div',{class:'ssy-tiles'},tile('최근 지연','latencyLast'),tile('지연 p95','latencyP95'),tile('시계 차','clockOffset'))),
          h('div',{class:'ssy-group'},h('h4',{},h('span',{text:'장비 상태'}),ui.age=h('small',{text:'—'})),
            h('div',{class:'ssy-tiles'},tile('CPU 부하','cpu'),tile('메모리','memory'),tile('온도','temperature'))))));
  }
  // 송수신: the last input that went out and the last commands that came back, side by side.
  buildExchange(){
    const h=this.h.bind(this),ui=this.ui;
    ui.inputTag=h('span',{class:'ssy-tag',hidden:true});ui.inputMeta=h('span',{class:'ssy-meta'});
    ui.inputRows=h('dl',{class:'ssy-rows'});ui.inputEmpty=h('p',{class:'ssy-empty',text:'보낸 입력 없음'});
    ui.answerViews=this.seg('받은 명령 보기',ANSWER_VIEWS,this.answerView,view=>{this.answerView=view;this.paint();});
    ui.answerMeta=h('span',{class:'ssy-meta'});ui.commands=h('ol',{class:'ssy-commands'});ui.answerEmpty=h('p',{class:'ssy-empty'});
    return h('div',{class:'ssy-panes'},
      h('section',{class:'ssy-pane','aria-label':'보낸 입력'},h('header',{class:'ssy-head'},h('h3',{text:'보낸 입력'}),ui.inputTag),ui.inputMeta,ui.inputRows,ui.inputEmpty),
      h('section',{class:'ssy-pane','aria-label':'받은 명령'},h('header',{class:'ssy-head'},h('h3',{text:'받은 명령'}),ui.answerViews),ui.answerMeta,ui.commands,ui.answerEmpty));
  }
  // 상태 주입: one input with values set by hand.
  buildInjection(){
    const h=this.h.bind(this),ui=this.ui;
    const blank=(label,key,unit,props={})=>this.field(label,ui[key]=h('input',{type:'number',class:'adt-input adt-input--s ssy-number',min:0,step:'any',placeholder:'그대로','aria-label':label,...props}),unit);
    const choice=(label,key,options)=>this.field(label,ui[key]=this.select(label,[[KEEP,'그대로'],...options]));
    const set=(label,key,value,unit,props)=>this.field(label,ui[key]=h('input',{type:'number',class:'adt-input adt-input--s ssy-number',min:0,value,'aria-label':label,...props}),unit);
    ui.scene=h('input',{type:'checkbox',onchange:()=>this.paint()});
    ui.sceneFields=h('div',{class:'ssy-scene',hidden:true},set('운량','cloud','0.2','0–1',{max:1,step:.05}),set('객체 수','objects','3','개',{max:1000,step:1}),
      set('크기','size','150','MB',{max:100000,step:'any'}));
    ui.sendAsIs=this.button('현재 상태 그대로 보내기',()=>void this.send(false));
    // What an injection does to the run (nothing) is the button's tooltip, not a line of small print.
    ui.sendInjected=this.button('주입해서 보내기',()=>void this.send(true));
    ui.sendInjected.title='주입한 입력의 응답은 화면에만 표시, 실행에는 미반영';
    ui.injectReason=h('p',{class:'ssy-reason',role:'status'});
    ui.progress=h('p',{class:'adt-state ssy-progress',role:'status',hidden:true});
    ui.injectNotice=h('p',{class:'ssy-notice',role:'alert'});
    return h('div',{class:'ssy-form ssy-inject','aria-label':'상태 주입'},
      blank('배터리 잔량','battery','%',{max:100}),choice('일조','sunlit',[['yes','일조'],['no','음영']]),choice('연산 중','busy',[['yes','예'],['no','아니오']]),
      blank('저장 사용량','storage','MB'),choice('지상국 가시','ground',[['yes','보임']]),blank('다음 지상 접속까지','contact','s'),
      h('label',{class:'adt-check ssy-check'},ui.scene,h('span',{text:'영상 추가'})),ui.sceneFields,
      h('div',{class:'ssy-actions'},ui.sendAsIs,ui.sendInjected),ui.injectReason,ui.progress,ui.injectNotice);
  }

  // ---- what the last reading says
  text(node,value){if(node&&node.textContent!==value)node.textContent=value;}
  primary(button,on){const name=`adt-btn adt-btn--s${on?' adt-btn--primary':''}`;if(button.className!==name)button.className=name;}
  // A list is rebuilt only when what it shows has changed.
  list(name,box,key,make){
    if(this.keys[name]===key)return;
    this.keys[name]=key;box.replaceChildren(...make());
  }
  paint(){
    if(!this.root)return;
    const ui=this.ui,h=this.h.bind(this),status=this.status,binding=bindingOf(status,this.satellite);
    const line=lineState(status,binding,this.failed),block=injectBlock(status,binding,this.failed);
    this.root.dataset.line=line.level;
    // The satellite (in the bar), the connection and the notes. The connection and the injection are the chosen satellite's.
    const choices=satelliteChoices(status);
    this.list('choices',ui.satellite,choices.map(choice=>`${choice.id}:${choice.label}`).join(),()=>choices.map(choice=>h('option',{value:choice.id,text:choice.label})));
    if(ui.satellite.value!==this.satellite)ui.satellite.value=this.satellite;
    this.panels?.setMeta('link',this.satellite);this.panels?.setMeta('inject',this.satellite);
    for(const button of ui.kinds.children)button.setAttribute('aria-pressed',String(button.dataset.pick===this.kind));
    // One primary action on the page: naming the target until the line is up, sending after.
    this.primary(ui.connect,Boolean(block));this.primary(ui.sendInjected,!block);
    ui.connect.disabled=this.busy;ui.release.disabled=this.busy||!binding;
    ui.release.title=binding?`${this.satellite}의 실행 대상 해제`:'지정된 실행 대상 없음';
    this.text(ui.linkNotice,this.notice.link);
    const notes=recentNotes(status);
    this.list('notes',ui.notes,JSON.stringify([Boolean(status),notes]),()=>notes.length?notes.map(note=>h('li',{},h('time',{text:note.at}),h('span',{text:note.message})))
      :status?[h('li',{class:'ssy-empty',text:'기록 없음'})]:[]);
    this.panels?.setMeta('notes',notes.length?`${notes.length}건`:'');
    // The scene: the line
    const twin=twinFacts(status),target=targetFacts(binding),figures=lineFigures(binding);
    this.text(ui.twinSatellite,this.satellite);this.text(ui.twinRun,this.failed?'응답 없음':`${twin.state}, ${twin.pace}`);this.text(ui.twinTime,`모사 ${twin.time}`);
    this.text(ui.flowOut,binding?`보냄 ${figures.sent}, 응답 대기 ${figures.waiting}`:'—');
    this.text(ui.flowIn,binding?`받음 ${figures.received}, 누락 ${figures.missing}, 늦음 ${figures.late}`:'—');
    ui.flowIn.dataset.troubled=String(figures.troubled);
    this.text(ui.lineState,line.label);ui.lineState.dataset.level=line.level;
    this.text(ui.lineDetail,line.detail);ui.lineDetail.dataset.level=line.level;ui.lineDetail.title=line.title??'';
    this.text(ui.targetName,target.name);ui.targetName.title=target.name;
    this.text(ui.targetAddress,target.address);this.text(ui.targetSoftware,target.software);ui.targetSoftware.title=target.software;
    this.list('functions',ui.functions,target.functions.join('|'),()=>target.functions.map(name=>h('span',{text:name})));
    for(const key of ['latencyLast','latencyP95','clockOffset','cpu','memory','temperature'])this.text(ui[key],figures[key]);
    this.text(ui.age,figures.age);
    // 송수신: what went out, what came back
    const input=inputFacts(binding);
    ui.inputTag.hidden=!input;this.text(ui.inputTag,input?.kind??'');ui.inputTag.dataset.injected=String(input?.injected===true);
    this.text(ui.inputMeta,input?`${input.seq}, ${input.step}, ${input.at}`:'');
    ui.inputEmpty.hidden=Boolean(input);ui.inputRows.hidden=!input;
    this.list('input',ui.inputRows,JSON.stringify(input?.rows??[]),()=>(input?.rows??[]).flatMap(([name,value])=>[h('dt',{text:name}),h('dd',{text:value})]));
    for(const button of ui.answerViews.children)button.setAttribute('aria-pressed',String(button.dataset.pick===this.answerView));
    const answer=answerFacts(binding,this.answerView),awaited=this.pending?.satellite===this.satellite?this.pending.seq:null;
    // While an injection is out, the answer on show may still be the one to the injection before it.
    const earlier=this.answerView==='injected'&&answer&&awaited!==null&&answer.number!==awaited;
    this.text(ui.answerMeta,answer?`${answer.seq}${earlier?' (이전 주입)':''}, 지연 ${answer.latency}, ${answer.at}`:'');
    ui.answerEmpty.hidden=Boolean(answer?.commands.length);ui.commands.hidden=!answer?.commands.length;
    this.text(ui.answerEmpty,answer?'명령 없음':this.answerView==='injected'?'주입 응답 없음':'받은 응답 없음');
    this.list('commands',ui.commands,JSON.stringify(answer?.commands??[]),()=>(answer?.commands??[]).map(row=>h('li',{title:row.wire},
      h('span',{text:row.function}),h('strong',{text:row.command}),h('code',{text:row.data}),h('span',{text:row.detail}))));
    // 상태 주입
    ui.sceneFields.hidden=!ui.scene.checked;
    ui.sendAsIs.disabled=ui.sendInjected.disabled=this.busy||Boolean(block);
    this.text(ui.injectReason,block);
    const progress=injectionProgress(this.pending?.satellite===this.satellite?this.pending:null,binding,this.now());
    ui.progress.hidden=progress.state==='idle';ui.progress.dataset.state=progress.state;this.text(ui.progress,progress.text);
    this.text(ui.injectNotice,this.notice.inject);
  }

  // ---- what the operator asks for
  choose(satellite){
    this.satellite=satellite;this.pending=null;this.notice={link:'',inject:''};
    this.adopt();this.paint();
  }
  // One request at a time. Its answer is dropped if the page was left meanwhile.
  async act(where,run,taken=()=>{}){
    if(this.busy)return;
    const generation=this.generation;
    this.busy=true;this.notice[where]='';this.paint();
    try{
      const answer=await run();
      if(generation!==this.generation)return;
      // Naming and releasing a target answer with the whole status: it is the newest reading.
      if(Array.isArray(answer?.satellites)){this.failed=false;this.status=answer;this.adopt();}
      taken(answer);
    }catch(error){
      if(generation===this.generation)this.notice[where]=error.message;
    }finally{
      if(generation===this.generation){this.busy=false;this.paint();if(this.active)this.schedule(250);}
    }
  }
  connect(){
    const wanted=targetAddress(this.ui.host.value,this.ui.port.value),satellite=this.satellite;
    if(wanted.error){this.notice.link=wanted.error;this.paint();return Promise.resolve();}
    return this.act('link',()=>this.call(`/api/sdc/targets/${encodeURIComponent(satellite)}`,{method:'PUT',body:{kind:this.kind,host:wanted.host,port:wanted.port}}));
  }
  release(){
    const satellite=this.satellite;
    return this.act('link',()=>this.call(`/api/sdc/targets/${encodeURIComponent(satellite)}`,{method:'DELETE'}));
  }
  form(){
    const ui=this.ui;
    return {battery:ui.battery.value,sunlit:ui.sunlit.value,busy:ui.busy.value,storage:ui.storage.value,ground:ui.ground.value,contact:ui.contact.value,
      scene:ui.scene.checked,cloud:ui.cloud.value,objects:ui.objects.value,size:ui.size.value};
  }
  // One view to the target: as the run has it, or with the values set here.
  send(injected){
    const satellite=this.satellite;
    if(injectBlock(this.status,bindingOf(this.status,satellite),this.failed))return Promise.resolve();
    const made=injected?injectionBody(this.form(),this.status?.run?.sim_time_s):{body:{}};
    if(made.error){this.notice.inject=made.error;this.paint();return Promise.resolve();}
    return this.act('inject',()=>this.call(`/api/sdc/targets/${encodeURIComponent(satellite)}/inject`,{method:'POST',body:made.body}),answer=>{
      // The answer arrives a moment later, in bindings[].last_injected under this number.
      if(!Number.isFinite(answer?.seq))return;
      this.pending={satellite,seq:answer.seq,sentAt:this.now()};this.answerView='injected';
    });
  }
  async copy(){
    let copied=false;
    try{const clipboard=this.window?.navigator?.clipboard;if(clipboard){await clipboard.writeText(START_COMMAND);copied=true;}}catch{/* not allowed here */}
    // Where the clipboard may not be written the command is selected, ready for Ctrl+C.
    if(!copied)try{this.window?.getSelection?.()?.selectAllChildren?.(this.ui.command);}catch{/* nothing to select with */}
    if(!this.active)return;
    this.text(this.ui.copy,copied?'복사됨':'선택됨');
    if(this.copyTimer!==null)this.clearTimer(this.copyTimer);
    this.copyTimer=this.setTimer(()=>{this.copyTimer=null;this.text(this.ui.copy,'복사');},1600);
  }
}
