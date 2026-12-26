import {buildElement} from '../dom_builder.js';
import {iconNode} from './icons.js';
import {lockResearch,requestResearch,researchOpen} from './research_access.js';
import {isAam} from './home_domain.js';
import {shellWords} from './home_language.js';
import {domainPresentation,directoryTasks,matchTask,searchTasks,taskGroups,searchable,workspaceTasks} from '../domains/workspace_tasks.js';

const words={
  ko:{search:'작업 검색',searchAll:'기체, 장소, 작업 검색',clear:'검색 지우기',models:'3D 모델',
    unavailable:'기체 목록 수신 실패',retry:'다시 시도',
    none:'일치하는 작업 없음',results:n=>'검색 결과 '+n+'개',ways:'비행 방식',
    available:'작업 선택',empty:'열 수 있는 작업 없음'},
  en:{search:'Search tasks',searchAll:'Search aircraft, places, tasks',clear:'Clear search',models:'3D models',
    unavailable:'Aircraft list unavailable',retry:'Retry',
    none:'No results',results:n=>n===1?'1 result':n+' results',ways:'Way of flying',
    available:'Choose a task',empty:'No tasks available'},
};
// How often the row of 동시 접속 비행 asks who is flying.
const PILOTS_MS=4000;

// Search, shortcuts and research all use the same installed actions.
export class TaskDirectory{
  // `onList(field, pick)` goes to another field's list, with an aircraft or a place already chosen there; `onLeave`
  // leaves 연구실 when it was opened from the cards of AAM and not from a list.
  constructor({root,document,cards,title,line,browse,onChange,onOpen,onList=()=>{},onLeave=()=>{},loadChoices,unlock=requestResearch}){
    Object.assign(this,{root,document,cards,title,line,browse,onChange,onOpen,onList,onLeave,loadChoices,unlock});
    this.actions=root.querySelector('[data-task-actions]');
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.el=el;
    this.lab=el('button',{class:'task-button task-button--gallery',type:'button','data-research':'open',
      'data-sound':'ui.tab',onclick:async()=>{
        if(this.leaveResearch())return;
        if(!await unlock(this.document,this.language)||!this.active||!this.root.open)return;
        this.reset(true);this.onChange();this.buttons()[0]?.focus?.({preventScroll:true});
      }});
    this.input=el('input',{type:'search',autocomplete:'off',maxlength:'80','aria-keyshortcuts':'/',
      oninput:()=>this.filter(),onkeydown:event=>{
        if(event.isComposing||event.altKey||event.ctrlKey||event.metaKey)return;
        if(event.key==='Escape'&&this.input.value){
          event.preventDefault();event.stopPropagation();this.clear();return;
        }
        if(event.key==='Enter'||event.key==='ArrowDown'){
          event.preventDefault();event.stopPropagation();
          const first=this.buttons()[0];
          if(event.key==='Enter'&&this.input.value.trim())first?.click();else first?.focus();
        }
      }});
    this.clearButton=el('button',{type:'button',class:'adt-btn adt-btn--quiet adt-icon-btn',onclick:()=>this.clear()},this.icon('close',16));
    this.keyHint=el('kbd',{'aria-hidden':'true',text:'/'});
    this.field=el('div',{class:'task-search'},this.icon('search',17),this.input,this.keyHint,this.clearButton);
    this.gallery=el('div',{class:'task-gallery'});
    browse.append(this.field,this.gallery,this.lab);
    // How the chosen aircraft is flown, over the buttons that start it (the list of 비행 시뮬레이션).
    this.ways=el('div',{class:'task-ways'});this.ways.hidden=true;
    this.actions.before?.(this.ways);
    this.reset();
  }
  icon(name,size=20){return iconNode(this.document,name,{size,className:'adt-icon'});}
  get active(){return this.root.dataset.directory==='tasks';}
  reset(research=false){this.research=research;this.input.value='';this.lastKey=null;}
  leaveResearch(){
    if(!this.research)return false;
    lockResearch();
    if(this.domain==='flight_lab'){this.reset();this.onLeave();return true;}
    this.reset();this.onChange();this.lab.focus?.({preventScroll:true});return true;
  }
  // An aircraft or a place asked for from elsewhere: a design from 설계, a search made on another list. The shelf is
  // fetched when the list is drawn, so the wish waits for it.
  prefer(pick){this.wish=pick??null;}
  grantWish(){
    const wish=this.wish;this.wish=null;
    if(!wish||!this.choices)return;
    const choice=wish.modelId&&this.offered.find(item=>item.modelId===wish.modelId&&(!wish.exterior||item.exterior===wish.exterior));
    if(choice){
      this.preference={key:choice.task.key,modelId:choice.modelId,exterior:choice.exterior};
      // Asked for by its name, an aircraft is flown the way it can be flown.
      if(this.choices.limitOf?.(this.way,choice))this.way=choice.concept?'plan':'free';
    }
    if(wish.way&&this.choices.ways?.some(way=>way.id===wish.way))this.way=wish.way;
    if(wish.place&&this.choices.places?.items.some(item=>item.id===wish.place))this.flyTo(wish.place);
  }
  clear(){this.input.value='';this.filter();this.input.focus();}
  buttons(){
    return [this.actions,this.cards,this.gallery].flatMap(node=>node.hidden?[]:Array.from(node.querySelectorAll('button')))
      .filter(button=>!button.disabled);
  }
  clearPreview(){
    this.previewImage=null;this.previewChoice=null;
    this.shownPreview?.remove();this.shownPreview=null;
  }
  preview(choice){
    if(!choice?.preview||this.previewChoice===choice||this.busy||this.root.dataset.picking
      ||this.root.dataset.filtering||!this.ownsChoice(choice.task,choice))return;
    const art=this.root.querySelector('.domain-hero__art');
    if(!art)return;
    // A slow image must never restore an earlier selection.
    this.clearPreview();
    const image=this.previewImage=this.el('img',{alt:'',decoding:'async'});
    this.previewChoice=choice;
    image.onload=()=>{
      if(this.previewImage!==image)return;
      this.shownPreview=this.el('span',{class:'task-preview','aria-hidden':'true'},image);
      art.append(this.shownPreview);
    };
    image.onerror=()=>{if(this.previewImage===image)this.clearPreview();};
    image.src=choice.preview;
  }
  cancelChoices(){
    this.clearPreview();
    this.choiceRequest?.abort();this.choiceRequest=null;this.choices=null;
    this.reachRequest?.abort();this.reachRequest=null;this.reach=null;
    this.leavePilots();this.concepts=null;this.ways.hidden=true;this.ways.replaceChildren();this.wayButtons=null;
    this.startButton=null;this.placeButtons=null;this.portNote=null;this.portTabs=null;
    delete this.root.dataset.choices;
  }
  // The aircraft of this visit, or those a search on another list reaches, with the concept aircraft of a planned flight
  // once they are read.
  get offered(){return [...(this.choices??this.reach)?.groups.flatMap(group=>group.items)??[],...this.concepts??[]];}
  ownsChoice(task,choice){
    if(!choice||!task?.open||!this.offered.includes(choice))return false;
    const opened=this.taskOf(choice);
    return [choice.task,opened].some(own=>own?.key===task.key&&own.item===task.item);
  }
  // The screen that the chosen way and place open for an aircraft.
  taskOf(choice,way=this.way){return this.choices?.taskFor?.(way,choice,this.placeOf(choice))??choice?.task;}
  // What 시작 hands on beside the aircraft itself.
  flightOf(choice){
    if(!this.choices?.ways?.length)return null;
    return {way:this.way,...(this.way==='together'?{nickname:this.nickname?.value??''}:{}),
      ...(choice?.plan?{plan:choice.plan}:{}),...(choice?.vdt?{vdt:choice.vdt}:{})};
  }
  // A catalogue refresh can change the available items or their language.
  // Resolve the selection against this visit, including the mode and exterior.
  get selectedChoice(){
    const pick=this.preference;
    if(!pick||!this.choices)return;
    return this.offered.find(c=>c.task.key===pick.key&&c.modelId===pick.modelId&&c.exterior===pick.exterior);
  }
  usable(choice){return !this.choices?.limitOf?.(this.way,choice);}
  choiceStart(label,task){
    const start=this.el('button',{class:'task-button task-button--primary',type:'button',
      'data-task':this.preference?.key??task.key,'data-sound':'ui.tick','aria-disabled':'true',
      onclick:()=>{
        if(this.startButton!==start||this.busy||this.root.dataset.picking||this.actions.hidden)return;
        const choice=this.selectedChoice,opened=choice&&this.taskOf(choice);
        if(opened&&this.usable(choice)&&this.ownsChoice(opened,choice))this.onOpen(opened,choice);
      }},this.icon('start',18),this.el('span',{text:label}),this.icon('forward',16));
    return start;
  }
  selectChoice(choice){
    if(!this.startButton||this.busy||this.root.dataset.picking||!this.ownsChoice(choice.task,choice)||!this.usable(choice))return;
    this.preference={key:choice.task.key,modelId:choice.modelId,exterior:choice.exterior};
    this.choices.remember?.(this.way,choice);
    this.paintStart();this.paintLine();this.paintPlaces();
    this.preview(choice);
  }
  paintStart(){
    const choice=this.selectedChoice,opened=choice&&this.taskOf(choice);
    if(!this.startButton||!opened)return;
    this.startButton.setAttribute('data-task',opened.key);
    this.startButton.setAttribute('data-mode',opened.item.id);
    this.startButton.removeAttribute('aria-disabled');
  }
  // --- how it is flown ------------------------------------------------------------------------------------------
  wayRow(){
    const {el}=this,{ways}=this.choices;
    if(!ways?.length)return;
    const group=el('div',{class:'adt-seg',role:'group','aria-label':this.w.ways});
    this.wayButtons=ways.map(way=>{
      const button=el('button',{type:'button','data-way':way.id,'data-sound':'ui.tab',text:way.label,
        onclick:()=>{if(!this.busy&&!this.root.dataset.picking)this.setWay(way.id);}});
      group.append(button);
      return button;
    });
    const shared=this.choices.together,name=this.nickname=el('input',{type:'text',class:'adt-input',autocomplete:'off',
      maxlength:String(shared.max),'data-nickname':'',oninput:()=>shared.remember(name.value),
      onkeydown:event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();this.startButton?.click?.();}}});
    name.value=shared.value;
    this.pilotChip=el('span',{class:'adt-chip','data-tone':'idle',role:'status','data-pilots':''});
    this.pilotRow=el('div',{class:'task-pilots'},el('label',{},el('span',{text:shared.label}),name),this.pilotChip);
    this.ways.replaceChildren(group,this.pilotRow);
    this.ways.hidden=ways.length<2;
  }
  setWay(id){
    if(this.way===id||!this.choices?.ways.some(way=>way.id===id))return;
    this.way=id;this.fitChoice();
    this.filter();this.paintWay();
    this.wayButtons?.find(button=>button.dataset.way===id)?.focus?.({preventScroll:true});
  }
  // The aircraft stays when it can be flown this way, and from `place` where one was asked for, else the first that can
  // takes its place.
  fitChoice(place){
    const flies=choice=>choice&&this.usable(choice)&&(!place||this.placeOf(choice)===place),chosen=this.selectedChoice;
    const choice=flies(chosen)?chosen:[this.choices.first,...this.offered].find(one=>flies(one)&&!one.concept);
    if(!choice)return;
    this.preference={key:choice.task.key,modelId:choice.modelId,exterior:choice.exterior};
    this.choices.remember?.(this.way,choice);
  }
  // A place that was asked for is flown at in 자유 비행, the one way that has places.
  flyTo(place){
    this.place=place;this.choices.places.remember?.(place);
    this.way='free';this.fitChoice(place);
  }
  paintWay(){
    if(!this.wayButtons)return;
    for(const button of this.wayButtons)button.setAttribute('aria-pressed',String(button.dataset.way===this.way));
    this.root.dataset.way=this.way;
    this.pilotRow.hidden=this.way!=='together';
    if(this.way==='together')this.watchPilots();else this.leavePilots();
    if(this.way==='plan')void this.readConcepts();
    this.paintStart();this.paintLine();
  }
  // Which concept aircraft a planned flight has is asked when that way is chosen or somebody searches, not when the list is opened.
  async readConcepts(){
    const choices=this.choices??this.reach;
    if(this.concepts||!choices?.concepts)return;
    let rows=[];
    try{rows=await choices.concepts();}catch{/* the line-up stays */}
    if((this.choices??this.reach)!==choices||this.concepts||!rows.length)return;
    this.concepts=rows;
    // A design without a planned flight was found out with the same answer.
    if(this.selectedChoice&&!this.usable(this.selectedChoice))this.preference={key:choices.first.task.key,modelId:choices.first.modelId,exterior:choices.first.exterior};
    if(this.way==='plan'||this.input.value.trim())this.filter();
  }
  // Who is flying together now, while that way is chosen and the list is in sight.
  watchPilots(){
    if(this.pilotWatch||!this.choices)return;
    const watch=this.pilotWatch={stop:new AbortController(),timer:null},shared=this.choices.together;
    const ask=async()=>{
      if(this.pilotWatch!==watch)return;
      if(this.root.open&&!this.document.hidden){
        let summary=null;
        try{summary=await shared.summary(watch.stop.signal);}catch{/* said on the chip */}
        if(this.pilotWatch!==watch)return;
        this.pilots=summary;this.paintPilots();
      }
      watch.timer=setTimeout(ask,PILOTS_MS);
    };
    this.pilots=undefined;this.paintPilots();
    void ask();
  }
  leavePilots(){
    const watch=this.pilotWatch;this.pilotWatch=null;
    watch?.stop.abort();clearTimeout(watch?.timer);
  }
  paintPilots(){
    const {el}=this,shared=this.choices?.together,summary=this.pilots;
    if(!shared||!this.pilotChip)return;
    this.pilotChip.hidden=summary===undefined;
    if(summary===undefined)return;
    const full=Boolean(summary?.capacity&&summary.count>=summary.capacity),text=shared.say(summary);
    if(this.pilotChip.textContent!==text)this.pilotChip.textContent=text;
    this.pilotChip.dataset.tone=!summary?'caution':full?'caution':summary.count?'ok':'idle';
    if(!this.pilotList)return;
    const rows=(summary?.pilots??[]).map(pilot=>el('div',{class:'task-pilot'},
      el('b',{text:pilot.gate??''}),el('span',{},el('strong',{text:pilot.nickname??''}),
        el('span',{text:this.pilotPlace(pilot)}))));
    const free=summary?Math.max(0,summary.capacity-summary.count):0;
    // The vertiport all of them start from, with the gates that are left.
    const port=this.choices.places?.items.find(item=>item.id===this.choices.togetherPlace);
    if(port||free)rows.unshift(el('div',{class:'task-pilot','data-port':''},port?.preview?el('img',{src:port.preview,alt:'',decoding:'async'}):null,
      el('span',{},el('strong',{text:port?.name??''}),el('span',{text:summary?shared.free(free):shared.say(summary)}))));
    const key=JSON.stringify([summary?.pilots?.map(pilot=>[pilot.gate,pilot.nickname,pilot.model,pilot.exterior,pilot.vertiport]),free]);
    if(this.pilotList.dataset.key!==key){this.pilotList.dataset.key=key;this.pilotList.replaceChildren(...rows);}
    this.pilotList.parentNode.hidden=!rows.length;
  }
  pilotPlace(pilot){
    const craft=this.offered.find(choice=>choice.vdt&&choice.vdt.id===pilot.model&&(!pilot.exterior||choice.exterior===pilot.exterior));
    return [craft?.name??pilot.model_name??'',pilot.vertiport_name??''].filter(Boolean).join(', ');
  }
  pilotSection(){
    const {el}=this,title=this.choices.together.title;
    this.pilotList=el('div',{class:'task-pilots__items'});
    const section=el('section',{class:'task-choices task-pilots__list','aria-label':title},
      el('div',{class:'task-choices__heading'},el('h3',{},this.icon('people'),el('span',{text:title}))),this.pilotList);
    section.hidden=true;
    return section;
  }
  // The line under the title is the choice itself: the aircraft and where it is flown.
  paintLine(){
    const choice=this.selectedChoice;
    if(!choice)return;
    const places=this.choices?.places?.items,at=this.way==='together'?this.choices.togetherPlace:this.way==='plan'?null:this.placeOf(choice);
    this.line.textContent=[choice.name,places?.find(item=>item.id===at)?.name].filter(Boolean).join(', ');
    this.line.hidden=!this.line.textContent;
  }
  // A second shelf beside the choices (the drone home's flying places). One place is always chosen; a choice
  // that flies from the home place only (`homeOnly`) holds the shelf there.
  placeOf(choice=this.selectedChoice){
    const places=this.choices?.places;
    if(!places)return undefined;
    if(choice?.homeOnly)return places.home;
    return places.items.some(item=>item.id===this.place)?this.place:places.selected;
  }
  paintPlaces(){
    const places=this.choices?.places;
    if(!places||!this.placeButtons)return;
    const choice=this.selectedChoice,chosen=this.placeOf(choice);
    // Another aircraft may fly from another place: the shelf turns to the kind of place it stands in.
    if(this.placedChoice!==choice){
      this.placedChoice=choice;
      if(!this.placeButtons.some(button=>button.getAttribute('data-place')===chosen)&&this.showPlace?.(chosen))return;
    }
    if(this.portNote)this.portNote.hidden=!choice?.homeOnly;
    for(const button of this.placeButtons){
      const id=button.getAttribute('data-place');
      button.setAttribute('aria-pressed',String(id===chosen));
      button.disabled=Boolean(this.busy||(choice?.homeOnly&&id!==places.home));
    }
  }
  placeButton(item,places){
    const {el}=this;
    const button=el('button',{type:'button',class:'task-place','data-place':item.id,'data-sound':'ui.tick',
      'aria-label':[item.name,item.hint].filter(Boolean).join('. '),title:[item.name,item.hint].filter(Boolean).join(', '),
      onclick:()=>{
        if(this.busy||this.root.dataset.picking||button.disabled||!this.placeButtons?.includes(button))return;
        this.place=item.id;places.remember?.(item.id);
        this.paintPlaces();this.paintLine();this.paintStart();
      }});
    const photo=el('span',{class:'task-place__photo','aria-hidden':'true'});
    const fallback=()=>photo.replaceChildren(this.icon(item.vertiport?'vertiport':'map',24));
    if(item.preview){
      const image=el('img',{alt:'',loading:'lazy',decoding:'async'});
      image.onerror=fallback;image.src=item.preview;photo.append(image);
    }else fallback();
    button.append(photo);
    if(item.vertiport)button.append(el('span',{class:'task-place__code','aria-hidden':'true',text:item.vertiport}));
    button.append(el('span',{class:'task-place__name',text:item.label}));
    return button;
  }
  // One shelf of places with a tab for each kind of place: the airfield and the landmarks, and the vertiports by area.
  placeList(){
    const {el}=this,places=this.choices.places,areas=new Map();
    for(const item of places.items){
      const area=item.vertiport?places.portArea?.(item.area)??item.area:places.fieldTitle??places.title;
      if(!areas.has(area))areas.set(area,[]);
      areas.get(area).push(item);
    }
    const list=el('div',{class:'task-places__items'}),tabs=el('div',{class:'task-choices__tabs',role:'group','aria-label':places.title});
    this.portNote=el('span',{class:'task-ports__note',text:places.restriction});
    this.portTabs=[];
    const show=area=>{
      const items=areas.get(area);
      this.placeButtons=items.map(item=>this.placeButton(item,places));
      list.replaceChildren(...this.placeButtons);
      list.dataset.kind=items[0]?.vertiport?'vertiports':'fields';
      list.style?.setProperty?.('--places',String(items.length));
      list.style?.setProperty?.('--places-half',String(Math.ceil(items.length/2)));
      for(const tab of this.portTabs)tab.setAttribute('aria-pressed',String(tab.getAttribute('data-port-area')===area));
      this.paintPlaces();
    };
    for(const [area,items] of areas){
      const tab=el('button',{type:'button',class:'task-choice-tab','data-port-area':area,'data-sound':'ui.tab',
        onclick:()=>{if(!this.busy&&!this.root.dataset.picking&&this.portTabs?.includes(tab))show(area);}},
        el('span',{text:area}),el('span',{class:'task-choices__count',text:items.length}));
      this.portTabs.push(tab);tabs.append(tab);
    }
    const areaOf=id=>[...areas].find(([,items])=>items.some(item=>item.id===id))?.[0];
    this.showPlace=id=>{const area=areaOf(id);if(area)show(area);return Boolean(area);};
    show(areaOf(this.placeOf())??areas.keys().next().value);
    const heading=el('div',{class:'task-choices__heading'},
      el('h3',{},this.icon('map'),el('span',{text:places.title}),this.portNote));
    if(areas.size>1)heading.append(tabs);
    return [el('section',{class:'task-choices task-places','aria-label':places.title},heading,list)];
  }
  async readChoices(){
    if(!this.startButton||!this.loadChoices||this.busy||this.root.dataset.picking)return;
    const controller=this.choiceRequest=new AbortController();
    let choices,concepts=null;
    try{
      choices=await this.loadChoices(this.domain,this.tasks,this.language,controller.signal);
      if(!controller.signal.aborted)this.wish??=choices?.wish;
      if(this.wish?.concept)concepts=await choices.concepts();
    }catch{choices=null;}
    if(controller.signal.aborted||!this.active||this.root.dataset.picking)return;
    if(!choices?.groups?.length){
      this.line.textContent=this.w.unavailable;
      this.startButton.textContent=this.w.retry;
      this.startButton.removeAttribute('aria-disabled');
      this.startButton.onclick=()=>{if(this.choiceRequest===controller)this.onChange();};
      return;
    }
    this.choices=choices;this.concepts=concepts?.length?concepts:null;
    if(!choices.ways?.some(way=>way.id===this.way))this.way=choices.way??'free';
    if(!this.preference&&choices.first)this.preference={key:choices.first.task.key,modelId:choices.first.modelId,exterior:choices.first.exterior};
    this.grantWish();
    if(this.selectedChoice&&!this.usable(this.selectedChoice))this.way='free';
    this.root.dataset.choices='true';
    this.wayRow();
    const active=this.document.activeElement;
    this.filter();this.paintWay();
    if(active?.dataset?.task&&this.input.value.trim())this.buttons().find(b=>b.dataset.task===active.dataset.task)?.focus?.({preventScroll:true});
  }
  // The aircraft and places of another list are looked up once somebody searches here, not before.
  reachChoices(){
    if(this.reachRequest||this.research||!this.loadChoices||!isAam(this.domain))return;
    const controller=this.reachRequest=new AbortController();
    Promise.resolve().then(()=>this.loadChoices('drone',workspaceTasks(this.catalog,'drone',this.language),this.language,controller.signal))
      .then(choices=>{
        if(controller.signal.aborted||!this.active||!choices)return;
        this.reach=choices;
        if(this.input.value.trim())this.filter();
      }).catch(()=>{});
  }
  // A place among the results of a search: chosen here, or on the list that has the shelf.
  placeResult(place){
    const {el}=this;
    const button=el('button',{type:'button',class:'task-choice task-choice--result','data-place-result':place.id,'data-sound':'ui.tick',
      'aria-label':[place.name,place.hint].filter(Boolean).join('. '),title:[place.name,place.hint].filter(Boolean).join(', '),
      onclick:()=>{
        if(this.busy||this.root.dataset.picking)return;
        if(!this.choices){this.onList('drone',{place:place.id});return;}
        this.flyTo(place.id);
        this.input.value='';this.filter();this.paintWay();this.startButton?.focus?.();
      }});
    const icon=()=>this.icon(place.vertiport?'vertiport':'map',32);
    if(place.preview){
      const image=el('img',{alt:'',loading:'lazy',decoding:'async'});
      image.onerror=()=>image.replaceWith(icon());image.src=place.preview;button.append(image);
    }else button.append(icon());
    button.append(el('span',{class:'task-choice__name',text:place.name}),el('span',{class:'task-choice__hint',text:place.hint}));
    return button;
  }
  // A row leads to its screen; 자유 비행 to the page with the aircraft; a row of 연구실 asks for the number first.
  async press(task){
    if(this.busy||this.root.dataset.picking)return;
    if(task.list){
      if(task.list!==this.domain||(task.way&&this.choices&&this.way!==task.way)){this.onList(task.list,task.way&&{way:task.way});return;}
      this.input.value='';this.filter();this.startButton?.focus?.();return;
    }
    if(task.asks&&!researchOpen()&&(!await this.unlock(this.document,this.language)||!this.active||!this.root.open))return;
    this.onOpen(task);
  }
  choiceButton(choice,search=false,selected=false){
    const {el}=this;
    const {task,name,hint,preview,modelId,purpose}=choice;
    // What cannot be flown the chosen way is grey and says why on itself.
    const limit=search?'':this.choices?.limitOf?.(this.way,choice)??'';
    const button=el('button',{type:'button',class:'task-choice'+(search?' task-choice--result':''),
      'data-choice':task.key,'data-model':modelId,'data-exterior':choice.exterior,'data-sound':'ui.tick',
      'aria-pressed':String(selected),
      'aria-label':[name,limit||hint].filter(Boolean).join('. '),title:[name,limit||hint,limit?'':purpose].filter(Boolean).join(', '),
      onclick:()=>{
        if(search&&!this.choices&&!this.busy&&!this.root.dataset.picking){this.onList('drone',{modelId,exterior:choice.exterior,concept:choice.concept});return;}
        if(!this.ownsChoice(task,choice)||this.busy||this.root.dataset.picking)return;
        if(search&&!this.usable(choice))this.way=choice.concept?'plan':'free';
        this.selectChoice(choice);
        if(search){
          this.input.value='';this.filter();this.paintWay();this.startButton?.focus?.();
        }else{
          for(const card of this.cards.querySelectorAll('.task-choice'))card.setAttribute('aria-pressed',String(card===button));
        }
      }});
    if(limit)button.disabled=true;
    if(preview){
      const image=el('img',{alt:'',loading:'lazy',decoding:'async'});
      image.onerror=()=>image.replaceWith(this.icon(task.icon,40));image.src=preview;button.append(image);
    }
    button.append(el('span',{class:'task-choice__name',text:name}));
    if(limit)button.append(el('span',{class:'task-choice__hint',text:limit}));
    if(search)button.append(el('span',{class:'task-choice__hint',text:hint}));
    return button;
  }
  choiceList(){
    const {el}=this,{groups,title}=this.choices;
    const list=el('div',{class:'task-choices__items'});
    const tabs=el('div',{class:'task-choices__tabs',role:'group','aria-label':title});
    const section=el('section',{class:'task-choices','aria-label':title},
      el('div',{class:'task-choices__heading'},el('h3',{},this.icon('plane'),el('span',{text:title})),tabs),list);
    const pick=(group,current=this.selectedChoice)=>{
      // A tab whose aircraft cannot be flown the chosen way is shown as it is; the choice stays where it was.
      const selected=group.items.includes(current)&&this.usable(current)?current:group.items.find(choice=>this.usable(choice));
      if(selected)this.selectChoice(selected);
      for(const button of tabs.children)button.setAttribute('aria-pressed',String(button.getAttribute('data-pick')===group.id));
      list.dataset.count=String(group.items.length);
      list.replaceChildren(...group.items.map(choice=>this.choiceButton(choice,false,choice===selected)));
    };
    for(const group of groups){
      tabs.append(el('button',{type:'button',class:'task-choice-tab','data-pick':group.id,'data-sound':'ui.tab',
        onclick:()=>pick(group)},el('span',{text:group.label}),el('span',{class:'task-choices__count',text:group.items.length})));
    }
    const selected=this.selectedChoice;
    const own=groups.find(group=>group.items.includes(selected));
    if(selected&&!own){
      // A concept aircraft is chosen: the line-up is shown beside it, nothing of it is.
      const shown=groups.find(group=>group.id==='aam')??groups[0];
      for(const button of tabs.children)button.setAttribute('aria-pressed',String(button.getAttribute('data-pick')===shown.id));
      list.dataset.count=String(shown.items.length);
      list.replaceChildren(...shown.items.map(choice=>this.choiceButton(choice)));
      this.selectChoice(selected);
    }else pick(own??groups.find(group=>group.items.some(choice=>this.usable(choice)))??groups[0],selected);
    return section;
  }
  conceptList(){
    const {el}=this,title=this.choices.conceptTitle,selected=this.selectedChoice;
    return el('section',{class:'task-choices','aria-label':title},
      el('div',{class:'task-choices__heading'},el('h3',{},this.icon('plane'),el('span',{text:title}))),
      el('div',{class:'task-choices__items'},...this.concepts.map(choice=>this.choiceButton(choice,false,choice===selected))));
  }
  render({domain,language,catalog,hide,busy}){
    this.cancelChoices();
    if(this.domain!==domain){this.reset();this.preference=null;this.place=null;this.way=null;}
    Object.assign(this,{domain,language,busy,catalog});
    const copy=domainPresentation[domain]?.[language];
    this.browse.hidden=Boolean(hide||!copy);
    this.actions.hidden=true;this.actions.replaceChildren();this.gallery.replaceChildren();
    delete this.root.dataset.directory;delete this.root.dataset.filtering;delete this.root.dataset.research;
    if(this.browse.hidden)return false;
    this.root.dataset.directory='tasks';
    const w=this.w=words[language];
    const all=directoryTasks(catalog,domain,language);
    const research=all.filter(t=>t.group==='research');
    // 연구실 opened from the cards has no other list behind it: the way back in the header is enough.
    this.lab.hidden=!research.length||domain==='flight_lab';this.lab.disabled=busy;
    this.research=Boolean(research.length&&(this.research||domain==='flight_lab'));
    const names=shellWords[language].domains;
    this.lab.setAttribute('data-research',this.research?'close':'open');
    this.lab.replaceChildren(this.icon(this.research?'back':'lab',18),
      this.el('span',{text:this.research?names[domain==='flight_lab'?'aam':domain]:names.flight_lab}));
    this.tasks=this.research?research:all.filter(t=>t.group!=='research');
    this.rows=this.research?research:searchTasks(catalog,domain,language);
    this.input.disabled=busy;
    const placeholder=isAam(domain)&&!this.research?w.searchAll:w.search;
    this.input.placeholder=placeholder;this.input.setAttribute('aria-label',placeholder);
    this.clearButton.title=w.clear;this.clearButton.setAttribute('aria-label',w.clear);
    const featured=this.tasks.filter(t=>t.group==='featured');
    if(this.research)this.root.dataset.research='true';
    const lab=domainPresentation.flight_lab[language];
    this.title.textContent=this.research?lab[0]:featured.length?copy[0]:w.available;
    this.line.textContent=this.research?lab[1]:featured.length?copy[1]:'';
    this.line.hidden=!this.line.textContent;
    if(domain==='uam'&&!this.research)this.drawMap();
    const label=domainPresentation[domain].choiceStart?.[language];
    if(label&&featured.length){
      this.line.setAttribute('aria-live','polite');
      this.startButton=this.choiceStart(label,featured[0]);
      const records=this.tasks.filter(t=>t.item?.opens==='flight_records');
      this.actions.replaceChildren(this.startButton,...records.map(task=>this.button(task,'secondary')));
    }else{
      this.line.removeAttribute('aria-live');
      this.actions.replaceChildren(...featured.map((task,i)=>this.button(task,i===0?'primary':'secondary')));
    }
    const gallery=this.tasks.find(t=>t.group==='library');
    if(gallery)this.gallery.append(this.button(gallery,'gallery'));
    this.filter();this.choicesReady=this.readChoices();return true;
  }
  // 운용 shows the network it runs behind its title. The list is complete without it, so a failure is not worth a word.
  drawMap(){
    void import('./operations_map.js').then(({showOperationsMap})=>
      showOperationsMap(this.document,this.title.parentElement,this.language)).catch(()=>{});
  }
  button(task,style='row'){
    const {el}=this;
    const button=el('button',{type:'button',class:'task-button task-button--'+style,'data-task':task.key,
      'data-mode':task.item?.id,'data-sound':'ui.tick',onclick:()=>this.press(task)});
    button.disabled=this.busy||!task.open;
    const icon=this.icon(task.icon,style==='row'?20:18);
    const label=style==='gallery'?this.w.models:task.label;
    button.setAttribute('aria-label',[label,style==='row'?task.where:'',task.hint].filter(Boolean).join('. '));
    if(style!=='row'){
      button.append(icon,el('span',{text:label}));button.title=task.hint;
      if(style==='primary')button.append(this.icon('forward',16));
      return button;
    }
    const name=el('strong',{text:label});
    if(task.where)name.append(el('span',{class:'task-button__part',text:task.where}));
    const text=el('span',{class:'task-button__copy'},name,el('span',{text:task.hint||task.product}));
    button.append(el('span',{class:'task-button__mark'},icon),text);
    if(task.hint)button.title=task.hint;
    return button;
  }
  filter(){
    const {el,w}=this,query=this.input.value.trim();
    const nodes=[];
    this.clearButton.hidden=!this.input.value;this.keyHint.hidden=!this.clearButton.hidden;
    this.actions.hidden=Boolean(query)||!this.actions.children.length;
    this.ways.hidden=Boolean(query)||!(this.wayButtons?.length>1);
    this.gallery.hidden=Boolean(query)||!this.gallery.children.length;
    if(query){
      this.clearPreview();this.root.dataset.filtering='true';
      const shelf=this.choices??this.reach;
      if(shelf)void this.readConcepts();else if(!this.startButton)this.reachChoices();
      const says=(...texts)=>matchTask({search:searchable(texts.filter(Boolean).join(' '))},query);
      const found=this.research?[]:this.offered.filter(choice=>says(choice.name,choice.modelId,choice.hint,choice.keywords));
      const rows=this.rows.filter(t=>matchTask(t,query));
      const places=this.research?[]:(shelf?.places?.items??[]).filter(place=>says(place.name,place.label,place.hint));
      // An aircraft asked for by its name comes first, then the tasks, the places, and what only belongs to the word.
      const named=found.filter(choice=>says(choice.name,choice.modelId,choice.name.replace(/^KP2/,'KP-2')));
      const count=rows.length+found.length+places.length;
      nodes.push(el('p',{class:'task-results',role:'status',text:count?w.results(count):w.none}));
      const selected=this.selectedChoice,model=choice=>this.choiceButton(choice,true,choice===selected);
      nodes.push(...named.map(model),...rows.map(task=>this.button(task)),...places.map(place=>this.placeResult(place)),
        ...found.filter(choice=>!named.includes(choice)).map(model));
    }else{
      delete this.root.dataset.filtering;
      if(this.research){
        for(const task of this.tasks)nodes.push(this.button(task));
      }else{
        const groups=taskGroups(this.tasks.filter(t=>!['research','library'].includes(t.group)),this.language);
        for(const group of groups){
          const heading=el('h3',{},this.icon(group.icon,18),el('span',{text:group.title}));
          const items=el('div',{class:'task-group__items'},...group.rows.map(task=>this.button(task)));
          nodes.push(el('section',{class:'task-group','data-group':group.id,'aria-label':group.title},heading,items));
        }
        // A planned flight has its two ends on the next page, and all who fly together start at the same vertiport.
        if(this.choices)nodes.push(this.choiceList());
        if(this.way==='plan'&&this.concepts?.length)nodes.push(this.conceptList());
        this.pilotList=null;
        if(this.way==='together'&&this.choices)nodes.push(this.pilotSection());
        if(this.choices?.places&&(this.way??'free')==='free')nodes.push(...this.placeList());
        if(!nodes.length&&this.actions.hidden&&this.gallery.hidden){
          nodes.push(el('p',{class:'task-results',role:'status',text:w.empty}));
        }
      }
    }
    this.cards.dataset.count=String(nodes.length);
    this.cards.replaceChildren(...nodes);
    if(this.pilotList)this.paintPilots();
  }
}
