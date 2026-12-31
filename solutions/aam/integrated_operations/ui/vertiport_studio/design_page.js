// What the two design pages (버티포트, 항로) share, so that both are used the same way (DESIGN.md v3):
//   the bar     the document ▾ (what can be opened, drawn small, and the file rows), the steps, the state (저장, 점검), 시뮬레이션 시작
//   the stage   the drawing, its choice (도면, 3D) at the upper left, the tools under it, the map tools at the lower right
//   the panel   what is chosen, or the whole; the conditions; the results
//   the strip   the replay, at the foot
// A page says what each holds; the places, the keys, opening, saving and asking are here.
import {StudioKit} from '../studio_kit.js';
import {PageBar} from '../../../../../platform/web/shell/page_bar.js';
import {moreRows,stageTools} from '../../../../../platform/web/shell/stage_tools.js';
import {edgeRight} from '../../../../../platform/web/design_system/screen_edges.js';
import {iconNode} from '../../../../../platform/web/shell/icons.js';
import {codeName} from '../../../../../platform/web/shell/interior_language.js';
import {soundCue} from '../../../../../platform/web/shell/sound/cue.js';
import {updateReadout} from '../../../../../platform/web/dom_builder.js';
import {PHONE,ask,bottomStrip,button,closeMenu,dialogWindow,enable,openMenu,reading,segmented,sidePanel,slider,toggle} from '../../../../../platform/web/design_system/parts.js';

const GAP=12,SAVE_AFTER_MS=1200;
import {checkWords} from './check_words.js';
const typing=node=>Boolean(node?.matches?.('input:not([type=range]):not([type=checkbox]),select,textarea'));

export class DesignPage extends StudioKit{
  // A press on a grey thing says why it is grey (parts.js enable); every other word goes through say().
  get phone(){return Boolean(this.window?.matchMedia?.(PHONE)?.matches);}

  // ---- the frame ------------------------------------------------------------------------------------------------
  // steps: [{id,label}]; choices: how the scene can be seen; layers: the nodes that are the scene.
  lay({className,steps,panelId,choices=[],layers=[]}){
    const h=this.h.bind(this),d=this.document,frame=this.host.studioFrame??null;
    Object.assign(this,{steps,folds:new Map(),documentGroup:null,active:true});
    this.root=h('div',{class:`vs-root dp-root ${className}`,dataset:{step:this.step}});
    this.stage=h('div',{class:'dp-stage adt-stage'});
    if(frame){frame.scene?.();this.bar=frame.bar;}
    if(!this.bar){
      // A bare host (a test, a page of its own): the same bar, in a row of the page's own.
      const views=frame?.views??h('div',{class:'dp-bar__slot'}),tools=frame?.tools??h('div',{class:'dp-bar__slot'});
      if(!frame)this.root.append(h('header',{class:'dp-bar'},views,tools));
      this.bar=new PageBar({document:d,views,tools});
    }
    this.root.append(this.stage);this.host.append(this.root);

    // The state: a word that passes, whether it is saved (it saves by itself; 저장 only after that failed), and the checks.
    this.notice=h('span',{class:'adt-chip dp-notice',role:'status',hidden:true});
    this.savedWord=h('span',{class:'dp-saved',role:'status',hidden:true});
    this.saveButton=button(d,{label:'저장',icon:'save',kind:'soft',size:'s',title:'저장 (Ctrl S)',press:()=>void this.save()});this.saveButton.hidden=true;
    this.staleChip=h('span',{class:'adt-chip',dataset:{tone:'caution'},text:'지난 결과',hidden:true});
    this.checkChip=h('button',{type:'button',class:'adt-chip dp-check',onclick:()=>this.openChecks()});
    this.state=h('div',{class:'dp-state'},this.notice,this.savedWord,this.saveButton,this.staleChip,this.checkChip);

    this.choice=segmented(d,{items:choices,value:choices[0]?.id,label:'장면',onChange:id=>this.setView(id)});
    this.choice.root.className+=' adt-seg--float dp-choice';this.choice.root.hidden=choices.length<2;
    this.palette=h('div',{class:'dp-palette',role:'toolbar','aria-label':'그리기 도구','aria-orientation':'vertical'});
    this.mapTools=h('div',{class:'dp-map-tools',role:'group','aria-label':'지도 도구'});
    this.stage.append(...layers,this.choice.root,this.palette,this.mapTools);
    this.panel=sidePanel(d,this.stage,{id:panelId,title:'',open:!this.phone,onToggle:()=>{this.paintBar();this.settle();}});
    this.layStrip();

    this.root.addEventListener?.('keydown',event=>{this.keys(event);event.stopPropagation();});
    // Nothing on the page has the keyboard yet: its keys work all the same, before the map behind hears them.
    this.bodyKeys=event=>{
      if(!this.active||this.root.contains?.(event.target)||d.querySelector?.('dialog[open],.adt-menu:popover-open'))return;
      // A button of the bar or the sidebar that was pressed last keeps only the keys that move among such buttons and press them.
      if(event.target!==d.body&&/^( |Enter|Tab|Home|End|Arrow.*)$/.test(event.key))return;
      if(this.keys(event))event.stopImmediatePropagation();
    };
    d.addEventListener?.('keydown',this.bodyKeys,true);
    this.resize=()=>this.settle();
    this.window?.addEventListener?.('resize',this.resize);
    // The stage has its size only once the page is in sight.
    const Sizes=this.window?.ResizeObserver;
    if(Sizes){this.sizes=new Sizes(()=>this.settle());this.sizes.observe(this.stage);}
  }
  unlay(){
    closeMenu();this.keyWindow?.root.remove();
    this.document.removeEventListener?.('keydown',this.bodyKeys,true);
    this.window?.removeEventListener?.('resize',this.resize);this.sizes?.disconnect();
    this.panel.destroy();this.bar.destroy();this.root.remove();
  }
  next(run){return (this.window?.requestAnimationFrame?.bind(this.window)??(fn=>fn()))(run);}
  // What covers the stage changed: the drawing that the hand has not moved is fitted again, at once and when the panel stands.
  settle(){
    if(this.settling||this.disposed)return;this.settling=true;
    this.next(()=>{this.settling=false;if(this.disposed)return;this.refit();this.window?.setTimeout?.(()=>{if(!this.disposed)this.refit();},260);});
  }
  // How much of the stage its parts cover, from each edge: the drawing is fitted into the rest.
  covers(){
    const box=this.stage.getBoundingClientRect?.(),none={left:0,right:0,top:0,bottom:0};
    if(!box?.width||!box?.height)return none;
    const at=node=>{const r=node&&!node.hidden?node.getBoundingClientRect?.():null;return r?.width&&r?.height?r:null;};
    const palette=at(this.palette),choice=at(this.choice.root),strip=at(this.strip.root),panel=this.panel.isOpen?at(this.panel.root):null;
    let {left,right,top,bottom}=none;
    if(choice)top=choice.bottom-box.top+GAP;
    // The tools stand in a column at the left, on a phone in a row at the top.
    if(palette){if(palette.width>palette.height)top=Math.max(top,palette.bottom-box.top+GAP);else left=palette.right-box.left+GAP;}
    if(strip)bottom=box.bottom-strip.top+GAP;
    if(panel){if(panel.width>box.width*.7)bottom=Math.max(bottom,box.bottom-panel.top+GAP);else right=box.right-panel.left+GAP;}
    return {left,right:right+edgeRight(this.window),top,bottom};
  }

  // ---- the bar --------------------------------------------------------------------------------------------------
  // The page gives: documentName, undoState() {undo, redo, back, forward}, checkState() {list}, hasResult, stale, dirty, running,
  // viewTool() (시점 while the scene is 3D) and helpRows().
  paintBar(){
    if(!this.bar||!this.panel)return;
    const name=this.documentName,undo=this.undoState(),ready=this.hasResult;
    if(this.shownName!==name){this.shownName=name;this.bar.set({doc:{label:name,title:'열기와 파일',open:anchor=>this.openDocuments(anchor)}});}
    const reason='시뮬레이션 뒤 표시';
    this.bar.set({
      views:{kind:'steps',label:'작업 단계',value:this.step,onChange:id=>this.setStep(id),
        items:this.steps.map(step=>step.id==='result'&&!ready?{...step,disabled:true,reason}:step)},
      tools:[...stageTools({view:this.viewTool?.()??null}),
        {id:'undo',icon:'undo',folds:true,label:'되돌리기',value:'Ctrl Z',press:undo.back,disabled:!undo.undo,reason:'되돌릴 변경 없음'},
        {id:'redo',icon:'redo',folds:true,label:'다시 하기',value:'Ctrl Y',press:undo.forward,disabled:!undo.redo,reason:'다시 할 변경 없음'},
        ...stageTools({panel:{label:this.panelName,pressed:this.panel.isOpen,press:()=>this.panel.toggle()}})],
      menu:()=>moreRows({rows:[{icon:'focus',label:'전체 보기',hint:'0',press:()=>this.viewed?.()?.fit?.()}],help:()=>this.openHelp(),document:this.document}),
      primary:{label:ready?'다시 시작':'시뮬레이션 시작',short:'시작',icon:'start',busy:this.running,press:()=>void this.run()},
    });
    if(!this.stateShown){this.stateShown=true;this.bar.set({state:this.state});}
    this.staleChip.hidden=!(ready&&this.stale);this.paintSaved();
    this.root.dataset.step=this.step;
    this.paintCheck();
  }
  paintSaved(){
    this.saveButton.hidden=!this.saveFailed;this.savedWord.hidden=this.saveFailed||!(this.dirty||this.saving||this.stored);
    updateReadout(this.savedWord,this.dirty||this.saving?'저장 중':'저장됨');
  }
  paintCheck(){
    const list=this.checkList(),chip=this.checkChip;
    chip.hidden=!list;if(!list)return;
    const errors=list.filter(item=>item.level==='error').length;
    updateReadout(chip,list.length?`문제 ${list.length}건`:'점검 통과');
    chip.dataset.tone=errors?'danger':list.length?'caution':'ok';chip.dataset.count=String(list.length);chip.disabled=!list.length;
  }
  // The list under the state: a press shows the place.
  openChecks(anchor=this.checkChip,list=this.checkList()??[]){
    if(!list.length)return;
    openMenu(anchor,[...list.slice(0,40).map(item=>({label:checkWords(item.message),press:()=>this.showPlace(item)})),...this.checkRows(list)],
      {label:'문제',align:'end',className:'dp-checks'});
  }
  checkRows(){return [];}
  // The first line of a result that was made from a drawing with open problems (list: those of the run); a press lists them.
  doubt(list){
    if(!list?.length)return null;
    const node=this.h('button',{type:'button',class:'dp-warn dp-doubt',onclick:()=>this.openChecks(node,list)},
      this.h('span',{text:`문제 ${list.length}건, 결과 참고용`}),iconNode(this.document,'forward',{size:14,className:'adt-icon'}));
    return node;
  }
  // A run that could not be made names its reasons where they are listed, each with the way to its place.
  runFailed(error){
    if(!(this.checkList()??[]).some(item=>item.level==='error')){this.fail('시뮬레이션 실패',error);return;}
    this.say('시뮬레이션 실패','caution');this.openChecks();
  }
  // A word about what just happened. A failure stays until the next word; the rest pass by themselves.
  say(text,level='',tip=text){
    this.notice.hidden=!text;this.notice.dataset.tone=level||'idle';this.notice.title=tip;updateReadout(this.notice,text);
    if(this.noticeTimer!=null)this.clearTimer(this.noticeTimer);
    this.noticeTimer=text&&level!=='danger'?this.setTimer(()=>{this.noticeTimer=null;if(!this.disposed)this.say('');},4200):null;
  }

  // ---- the panel ------------------------------------------------------------------------------------------------
  // Writes the panel. The field that had the keyboard has it again, and the panel stays where it was scrolled while it
  // shows the same thing (`scope`).
  paintPanel(scope,title,nodes,foot=[]){
    const body=this.panel.body,active=this.document.activeElement,held=active&&body.contains?.(active)?codeName(active):null;
    const top=this.panelScope===scope?body.scrollTop:0;this.panelScope=scope;
    this.panel.title(title);body.replaceChildren(...nodes.filter(Boolean));this.panel.foot.replaceChildren(...foot.filter(Boolean));
    body.scrollTop=top;
    if(held)[...body.querySelectorAll('input,select,button')].find(node=>codeName(node)===held)?.focus?.({preventScroll:true});
  }
  // A part of the panel under its name. note: one value at the right of the name.
  part(title,note,...children){
    return this.h('section',{class:'dp-part'},title?this.h('h3',{},title,note?this.h('span',{text:note}):null):null,...children.filter(Boolean));
  }
  // A part that opens. What it holds is told by its value while it is shut; it stays as the hand left it.
  fold(key,title,summary,children,open=false){
    const node=this.h('details',{class:'dp-fold',open:this.folds.get(key)??open},
      this.h('summary',{},this.h('span',{text:title}),summary?this.h('small',{text:summary}):null,iconNode(this.document,'down',{size:14,className:'adt-icon'})),
      this.h('div',{class:'dp-fold__body'},...children.filter(Boolean)));
    node.ontoggle=()=>{if(node.isConnected!==false)this.folds.set(key,node.open);};
    return node;
  }
  // The first numbers of a panel, three side by side. list: [{label, value, unit, tone, tip}].
  figures(list){
    return this.h('div',{class:'dp-figures'},...list.filter(Boolean).map(({label,value,unit='',tone,tip})=>{
      const part=reading(this.document,label,unit);part.set(value);if(tone)part.root.dataset.tone=tone;if(tip)part.root.title=tip;return part.root;}));
  }

  // A number that is typed, its unit inside the box, held between its ends. blank: what an empty box means; it then gives null.
  numberBox({label,value,min,max,step=1,unit='',blank,tip,onChange}){
    const shown=value==null?'':String(value);
    const input=this.h('input',{type:'number',min,max,step,inputMode:'decimal',placeholder:blank,'aria-label':label});input.value=shown;
    input.onchange=()=>{
      const raw=Number(input.value);
      if(input.value===''){if(blank)onChange(null);else input.value=shown;return;}
      if(!Number.isFinite(raw)){input.value=shown;return;}
      const held=Math.min(max??raw,Math.max(min??raw,raw));input.value=String(held);onChange(held);
    };
    return this.h('span',{class:'adt-number',title:tip},input,unit?this.h('em',{text:unit}):null);
  }
  // One row of the panel: its name at the left, its control at the right.
  row(label,control,tip){return this.h('div',{class:'adt-line',title:tip},this.h('span',{text:label}),control);}
  numberRow(item){return this.row(item.label,this.numberBox(item),item.tip);}
  pickRow(label,options,value,onChange,tip){
    const select=this.h('select',{class:'adt-select','aria-label':label},...options.map(o=>this.h('option',{value:o.id,text:o.label})));
    select.value=value;select.onchange=()=>onChange(select.value);return this.row(label,select,tip);
  }
  // A choice of two or three under its name, as wide as the panel. options: [[id, text]].
  segRow(label,options,value,onChange){
    return this.h('div',{class:'dp-choose'},this.h('span',{text:label}),
      segmented(this.document,{items:options.map(([id,text])=>({id,label:text})),value,label,full:true,onChange}).root);
  }
  slideRow(item){return slider(this.document,{edit:true,...item}).root;}
  switchRow(label,value,onChange){return toggle(this.document,{label,value,onChange}).root;}

  // ---- the tools on the stage -----------------------------------------------------------------------------------
  // tools: [{id, label, key, icon}].
  paintPalette(tools,active,pick,shown){
    this.palette.hidden=!shown;
    if(this.paletteNodes?.length!==tools.length){
      this.paletteNodes=tools.map(tool=>this.h('button',{type:'button',class:'dp-tool',title:`${tool.label} (${tool.key.toUpperCase()})`,'aria-label':tool.label,
        dataset:{tool:tool.id},onclick:()=>pick(tool.id)},this.icon(tool.icon,20)));
      this.palette.replaceChildren(...this.paletteNodes);
    }
    for(const node of this.paletteNodes)node.setAttribute('aria-pressed',String(node.dataset.tool===active));
  }
  // view: () => what is zoomed now (the drawing or the 3D), with zoomBy(factor) and fit(). An opened panel covers these
  // tools; 전체 보기 stays in ⋯ and under its key.
  layMapTools(view){
    this.viewed=view;
    this.mapTools.replaceChildren(...[['plus','확대',()=>view()?.zoomBy?.(1.25)],['minus','축소',()=>view()?.zoomBy?.(.8)],['focus','전체 보기',()=>view()?.fit?.()]]
      .map(([icon,label,run])=>this.h('button',{type:'button',class:'dp-tool',title:label,'aria-label':label,onclick:run},this.icon(icon,20))));
  }

  // ---- the strip: the replay ------------------------------------------------------------------------------------
  // The page gives: play {t, playing, speed}, span() [from, to] or null, clockText(t), speeds, moment() readings, togglePlayback(), seek(t).
  layStrip(){
    const d=this.document,h=this.h.bind(this);
    this.strip=bottomStrip(d,this.stage,{label:'재생'});this.strip.root.className+=' dp-strip';
    this.playButton=button(d,{label:'재생',icon:'start',iconOnly:true,press:()=>this.togglePlayback()});
    this.clockLabel=h('b',{class:'dp-clock'});
    this.slider=h('input',{type:'range',class:'adt-range dp-slider',min:0,max:1,step:'any',value:'0','aria-label':'재생 시각'});
    this.slider.oninput=()=>this.seek(Number(this.slider.value));
    this.speedButton=button(d,{label:'×1',title:'배속',press:()=>openMenu(this.speedButton,this.speeds.map(value=>({label:`×${value}`,checked:value===this.play.speed,
      press:()=>{this.play.speed=value;this.paintStrip();}})),{label:'배속',side:'above',className:'dp-speeds'})});
    this.speedButton.append(iconNode(d,'down',{size:14,className:'adt-icon adt-btn__down'}));
    this.speedButton.setAttribute('aria-haspopup','menu');this.speedButton.setAttribute('aria-label','배속');
    // A ladder of speeds is heard as steps (shell/sound/press_cues.js).
    this.speedButton.setAttribute('data-sound','ui.step');
    this.moments=h('div',{class:'dp-moments'});
    this.strip.add(this.playButton,this.clockLabel,this.slider,this.speedButton,this.moments);
    this.strip.root.hidden=true;
  }
  paintStrip(){
    const span=this.step==='result'?this.span():null,was=this.strip.root.hidden;
    this.strip.root.hidden=!span;
    if(span){
      this.slider.min=String(span[0]);this.slider.max=String(span[1]);
      const label=this.play.playing?'일시정지':'재생';
      if(this.playButton.title!==label||!this.playIcon){
        this.playIcon=this.play.playing?'pause':'start';this.playButton.title=label;this.playButton.setAttribute('aria-label',label);
        this.playButton.replaceChildren(iconNode(this.document,this.playIcon,{size:18,className:'adt-icon'}));
      }
      updateReadout(this.speedButton.querySelector('.adt-btn__label'),`×${this.play.speed}`);
      this.paintMoment();
    }
    if(was!==this.strip.root.hidden)this.settle();
  }
  paintMoment(readings=this.moment()){
    updateReadout(this.clockLabel,this.clockText(this.play.t));
    this.slider.value=String(this.play.t);this.slider.setAttribute('aria-valuetext',this.clockText(this.play.t));
    if(this.momentParts?.length!==readings.length){
      this.momentParts=readings.map(([label,,unit])=>reading(this.document,label,unit));
      this.moments.replaceChildren(...this.momentParts.map(part=>part.root));
    }
    readings.forEach(([,value],i)=>this.momentParts[i].set(value));
  }

  // ---- the document ---------------------------------------------------------------------------------------------
  // The page gives: documentGroups() [{id, label, items: [{id, name, note, picture() (a node or a promise of one), current, open()}], none, more (a node under them)}],
  // loadDocuments(), createNew(), duplicate(), rename(name), removeDocument(), fileBody(), readFile(body), stored (has a place on the server).
  openDocuments(anchor){
    openMenu(anchor,()=>[{node:this.documentsNode()},'rule',...this.fileRows()],{label:'열기와 파일',className:'dp-docs-menu'});
  }
  fileRows(){
    const other='저장된 것만 삭제';
    return [{icon:'plus',label:'새로 만들기',press:()=>void this.createNew()},{icon:'copy',label:'복제',press:()=>void this.duplicate()},
      {icon:'edit',label:'이름 바꾸기',press:()=>this.askName()},{icon:'upload',label:'가져오기',press:()=>this.pickFile()},
      ...this.exportRows(),{icon:'trash',label:'삭제',danger:true,disabled:!this.stored,reason:this.stored?null:other,press:()=>void this.askRemove()}];
  }
  exportRows(){return [{icon:'download',label:'내보내기',press:()=>this.saveFile(this.documentName,this.fileBody())}];}
  documentsNode(){
    const h=this.h.bind(this),box=h('div',{class:'dp-docs'}),grid=h('div',{class:'dp-docs__grid'});
    const paint=()=>{
      const groups=this.documentGroups();
      const group=groups.find(item=>item.id===this.documentGroup)??groups.find(item=>item.items.length)??groups[0];
      const tabs=segmented(this.document,{items:groups.map(({id,label})=>({id,label})),value:group.id,label:'묶음',full:true,onChange:id=>{this.documentGroup=id;paint();}});
      grid.replaceChildren(...(group.items.length?group.items.map(item=>this.documentTile(item)):[h('p',{class:'dp-docs__none',text:group.none})]));
      box.replaceChildren(tabs.root,grid,...(group.more?[group.more]:[]));
    };
    paint();
    // The lists are read again each time; what is known stands meanwhile.
    Promise.resolve(this.loadDocuments()).then(()=>{if(box.isConnected)paint();}).catch(error=>this.fail('목록 읽기 실패',error));
    return box;
  }
  documentTile(item){
    const h=this.h.bind(this),place=h('span',{class:'dp-doc__picture'});
    const picture=item.picture?.();
    if(typeof picture?.then==='function')picture.then(node=>{if(node)place.replaceChildren(node);}).catch(()=>{});else if(picture)place.append(picture);
    return h('button',{type:'button',class:'adt-tile dp-doc',dataset:{document:item.id},'aria-pressed':String(Boolean(item.current)),title:item.name,
      onclick:()=>{closeMenu();void this.leave().then(go=>{if(go)void item.open();});}},place,h('span',{text:item.name}),h('small',{text:item.note}));
  }
  // The document of last time stands there again after a reload and on the next visit.
  get lastKey(){return `aerodt.design-page.${this.panel.root.id}.last.v1`;}
  get lastDocument(){try{return this.window?.localStorage?.getItem(this.lastKey)||null;}catch{return null;}}
  remember(id=this.studyId){try{const store=this.window?.localStorage;if(id)store?.setItem(this.lastKey,id);else store?.removeItem(this.lastKey);}catch{/* a browser without a store */}}
  // Another document lies on the board: the keys of the tools are for it, not for the button that opened it.
  holdBoard(node){this.next(()=>{if(!this.disposed&&this.document.activeElement?.closest?.('header'))node?.focus?.({preventScroll:true});});}
  // ---- saving: by itself, a moment after the last change ----
  // The page gives fileBody() (what is stored), store(body) (writes it, gives the id) and `studyId`.
  // Only the name changed: what was run stays what it is.
  keepResult(change){const stale=this.stale;change();this.stale=stale;this.applyOverlay();this.paint();}
  touch(){
    this.dirty=true;
    // What failed was said of the drawing as it was.
    if(this.notice.dataset.tone==='danger')this.say('');
    if(this.saveTimer!=null)this.clearTimer(this.saveTimer);
    this.saveTimer=this.setTimer(()=>{this.saveTimer=null;if(!this.disposed)void this.save();},SAVE_AFTER_MS);
  }
  async save(){
    if(this.saveTimer!=null){this.clearTimer(this.saveTimer);this.saveTimer=null;}
    if(!this.dirty)return true;
    // One at a time: what changed while one was on its way goes with the next.
    if(this.saving){await this.saving;return this.save();}
    const session=this.session,body=this.fileBody();
    this.dirty=false;
    this.saving=(async()=>{
      try{const id=await this.store(body);if(session===this.session){this.studyId=id;this.saveFailed=false;this.remember();}return true;}
      catch(error){
        if(session===this.session){this.dirty=true;this.saveFailed=true;this.fail('저장 실패',error);soundCue('ntf.error',{},this.document);}
        return false;
      }
    })();
    const done=await this.saving;this.saving=null;
    if(!this.disposed){this.paintBar();}
    return done;
  }
  // Another document in place of this one: what is not saved yet is saved first. Asked only if that cannot be done.
  async leave(){
    if(!this.dirty&&!this.saving||await this.save())return true;
    return this.askFirst(this.document,{title:'저장하지 못한 변경',detail:this.documentName,action:'버리고 열기',danger:true});
  }
  askName(){
    const h=this.h.bind(this),d=this.document;
    const input=h('input',{type:'text',class:'adt-input dp-name',value:this.documentName,maxLength:80,'aria-label':'이름'});
    const win=dialogWindow(d,{title:'이름 바꾸기',width:'400px',onClose:()=>win.root.remove()});
    const done=()=>{const name=input.value.trim();if(name)this.rename(name);win.close();};
    input.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing)done();};
    win.body.append(input);win.foot.append(button(d,{label:'취소',press:()=>win.close()}),button(d,{label:'바꾸기',kind:'main',press:done}));
    win.open();input.focus?.();input.select?.();
  }
  async askRemove(){
    if(!this.stored||!await this.askFirst(this.document,{title:'설계 삭제',detail:this.documentName,action:'삭제',danger:true}))return;
    try{await this.removeDocument();this.say('삭제됨','ok');}catch(error){this.fail('삭제 실패',error);}
  }
  saveFile(name,body){
    const url=URL.createObjectURL(new Blob([JSON.stringify(body,null,2)],{type:'application/json'}));
    const link=this.h('a',{href:url,download:`${name}.json`});
    this.root.append(link);link.click();link.remove();this.setTimer(()=>URL.revokeObjectURL(url),1000);
  }
  pickFile(){
    const input=this.h('input',{type:'file',accept:'.json,application/json',hidden:true});
    input.onchange=async()=>{
      const file=input.files?.[0];input.remove();
      if(!file||!await this.leave())return;
      try{await this.readFile(JSON.parse(await file.text()));this.touch();this.paintBar();}
      catch(error){this.fail('가져오기 실패',error);}
    };
    this.root.append(input);input.click();
  }

  // ---- keys and help --------------------------------------------------------------------------------------------
  // The drawing hears its own keys first (plan_view.js, map_view.js); what comes here was not for it.
  keys(event){
    if(event.defaultPrevented)return false;
    const key=event.key,mod=event.ctrlKey||event.metaKey,done=()=>{event.preventDefault();return true;};
    if(mod&&!event.shiftKey&&key.toLowerCase()==='s'){void this.save();return done();}
    if(typing(event.target))return false;
    if(key==='?'){this.openHelp();return done();}
    const pressed=event.target?.closest?.('button,summary,a');
    if(key===' '&&!pressed&&this.step==='result'&&this.span()){this.togglePlayback();return done();}
    if(pressed&&(key===' '||key==='Enter'))return false;
    this.boardKey(event);
    return Boolean(event.defaultPrevented);
  }
  openHelp(){
    const h=this.h.bind(this);
    this.keyWindow?.root.remove();
    const win=this.keyWindow=dialogWindow(this.document,{title:'조작과 단축키',width:'460px'});
    win.body.append(h('dl',{class:'dp-keys'},...this.helpRows().flatMap(([keys,what])=>[h('dt',{text:keys}),h('dd',{text:what})])));
    win.open();
  }
}
DesignPage.prototype.askFirst=ask;
export {enable};
