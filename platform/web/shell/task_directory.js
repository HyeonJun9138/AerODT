import {buildElement} from '../dom_builder.js';
import {iconNode} from './icons.js';
import {lockResearch,requestResearch} from './research_access.js';
import {domainPresentation,directoryTasks,matchTask,taskGroups,searchable} from '../domains/workspace_tasks.js';

const words={
  ko:{search:'작업 검색',clear:'검색 지우기',models:'3D 모델',lab:'연구',back:'작업 목록',
    unavailable:'기체 목록을 불러오지 못했습니다.',retry:'다시 시도',
    labLine:'정식 공개 전의 기능을 시험할 수 있습니다.',
    none:'일치하는 작업이 없습니다. 짧은 단어로 다시 검색해 보세요.',results:n=>'검색 결과 '+n+'개',
    available:'작업 선택',empty:'지금 열 수 있는 작업이 없습니다.'},
  en:{search:'Search tasks',clear:'Clear search',models:'3D models',lab:'Research',back:'Tasks',
    unavailable:'Could not load the aircraft list.',retry:'Retry',
    labLine:'Preview features in development.',
    none:'No results. Try a shorter search.',results:n=>n===1?'1 result':n+' results',
    available:'Choose a task',empty:'No tasks are available here.'},
};

// Search, shortcuts and research all use the same installed actions.
export class TaskDirectory{
  constructor({root,document,cards,title,line,browse,onChange,onOpen,loadChoices,unlock=requestResearch}){
    Object.assign(this,{root,document,cards,title,line,browse,onChange,onOpen,loadChoices});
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
    this.reset();
  }
  icon(name,size=20){return iconNode(this.document,name,{size,className:'adt-icon'});}
  get active(){return this.root.dataset.directory==='tasks';}
  reset(research=false){this.research=research;this.input.value='';this.lastKey=null;}
  leaveResearch(){
    if(!this.research)return false;
    lockResearch();
    this.reset();this.onChange();this.lab.focus?.({preventScroll:true});return true;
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
    this.startButton=null;this.placeButtons=null;this.portNote=null;this.portTabs=null;
    delete this.root.dataset.choices;
  }
  ownsChoice(task,choice){
    return Boolean(choice&&task?.open&&choice.task?.key===task.key&&choice.task.item===task.item
      &&this.choices?.groups.some(g=>g.items.includes(choice)));
  }
  // A catalogue refresh can change the available items or their language.
  // Resolve the selection against this visit, including the mode and exterior.
  get selectedChoice(){
    const pick=this.preference;
    if(!pick||!this.choices)return;
    for(const group of this.choices.groups){
      const choice=group.items.find(c=>c.task.key===pick.key&&c.modelId===pick.modelId&&c.exterior===pick.exterior);
      if(choice)return choice;
    }
  }
  choiceStart(label,task){
    const start=this.el('button',{class:'task-button task-button--primary',type:'button',
      'data-task':this.preference?.key??task.key,'data-sound':'ui.tick','aria-disabled':'true',
      onclick:()=>{
        if(this.startButton!==start||this.busy||this.root.dataset.picking||this.actions.hidden)return;
        const choice=this.selectedChoice;
        if(this.ownsChoice(choice?.task,choice))this.onOpen(choice.task,choice);
      }},this.icon('start',18),this.el('span',{text:label}),this.icon('forward',16));
    return start;
  }
  selectChoice(choice){
    if(!this.startButton||this.busy||this.root.dataset.picking||!this.ownsChoice(choice.task,choice))return;
    this.preference={key:choice.task.key,modelId:choice.modelId,exterior:choice.exterior};
    this.startButton.setAttribute('data-task',choice.task.key);
    this.startButton.setAttribute('data-mode',choice.task.item.id);
    this.startButton.removeAttribute('aria-disabled');
    this.paintLine();this.paintPlaces();
    this.preview(choice);
  }
  // Keep the three selections together visually and pause between them in the live announcement.
  paintLine(){
    const choice=this.selectedChoice;
    if(!choice)return;
    const at=this.placeOf(choice),place=this.choices?.places?.items.find(item=>item.id===at);
    const parts=[];
    for(const [icon,value] of [['plane',choice.name],['yoke',choice.hint],['map',place?.name]]){
      if(!value)continue;
      if(parts.length)parts.push(this.el('span',{class:'adt-visually-hidden',text:', '}));
      parts.push(this.el('span',{class:'task-selection'},this.icon(icon,16),this.el('span',{text:value})));
    }
    this.line.replaceChildren(...parts);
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
    if(this.portNote){
      this.portNote.hidden=!choice?.homeOnly;
      for(const button of this.portTabs)button.disabled=Boolean(this.busy||choice?.homeOnly);
    }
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
        this.paintPlaces();this.paintLine();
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
  placeList(){
    const {el}=this,places=this.choices.places,sections=[],fields=[],regions=new Map();
    for(const item of places.items){
      if(!item.vertiport){fields.push(this.placeButton(item,places));continue;}
      if(!regions.has(item.area))regions.set(item.area,[]);
      regions.get(item.area).push(item);
    }
    this.placeButtons=fields;
    if(fields.length){
      const list=el('div',{class:'task-places__items'},...fields);
      list.style?.setProperty?.('--places',String(fields.length));
      list.style?.setProperty?.('--places-half',String(Math.ceil(fields.length/2)));
      sections.push(el('section',{class:'task-choices task-places','aria-label':places.title},
        el('div',{class:'task-choices__heading'},el('h3',{},this.icon('map'),el('span',{text:places.title}))),list));
    }
    if(regions.size){
      const list=el('div',{class:'task-places__items task-ports__items'});
      const tabs=el('div',{class:'task-choices__tabs',role:'group','aria-label':places.portTitle});
      this.portNote=el('span',{class:'task-ports__note',text:places.portRestriction});
      this.portTabs=[];
      const show=area=>{
        const cards=regions.get(area).map(item=>this.placeButton(item,places));
        list.replaceChildren(...cards);
        this.placeButtons=[...fields,...cards];
        for(const tab of this.portTabs)tab.setAttribute('aria-pressed',String(tab.getAttribute('data-port-area')===area));
        this.paintPlaces();
      };
      for(const [area,items] of regions){
        const tab=el('button',{type:'button',class:'task-choice-tab','data-port-area':area,'data-sound':'ui.tab',
          onclick:()=>{
            if(this.busy||this.root.dataset.picking||tab.disabled||!this.portTabs?.includes(tab))return;
            show(area);
          }},el('span',{text:area}),el('span',{class:'task-choices__count',text:items.length}));
        this.portTabs.push(tab);tabs.append(tab);
      }
      const last=places.items.find(item=>item.vertiport&&item.id===(this.place??places.selected));
      show(last?.area??regions.keys().next().value);
      const heading=el('div',{class:'task-choices__heading'},
        el('h3',{},this.icon('vertiport'),el('span',{text:places.portTitle}),this.portNote));
      if(regions.size>1)heading.append(tabs);
      sections.push(el('section',{class:'task-choices task-places task-ports','aria-label':places.portTitle},heading,list));
    }
    this.paintPlaces();
    return sections;
  }
  async readChoices(){
    if(!this.startButton||!this.loadChoices||this.busy||this.root.dataset.picking)return;
    const controller=this.choiceRequest=new AbortController();
    let choices;
    try{
      choices=await this.loadChoices(this.domain,this.tasks,this.language,controller.signal);
    }catch{choices=null;}
    if(controller.signal.aborted||!this.active||this.root.dataset.picking)return;
    if(!choices?.groups?.length){
      this.line.textContent=this.w.unavailable;
      this.startButton.textContent=this.w.retry;
      this.startButton.removeAttribute('aria-disabled');
      this.startButton.onclick=()=>{if(this.choiceRequest===controller)this.onChange();};
      return;
    }
    this.choices=choices;
    this.root.dataset.choices='true';
    this.input.placeholder=choices.placeholder;this.input.setAttribute('aria-label',choices.placeholder);
    const active=this.document.activeElement;
    this.filter();
    if(active?.dataset?.task&&this.input.value.trim())this.buttons().find(b=>b.dataset.task===active.dataset.task)?.focus?.({preventScroll:true});
  }
  choiceButton(choice,search=false,selected=false){
    const {el}=this;
    const {task,name,hint,preview,modelId,purpose}=choice;
    const button=el('button',{type:'button',class:'task-choice'+(search?' task-choice--result':''),
      'data-choice':task.key,'data-model':modelId,'data-exterior':choice.exterior,'data-sound':'ui.tick',
      'aria-pressed':String(selected),
      'aria-label':[name,hint].filter(Boolean).join('. '),title:[name,hint,purpose].filter(Boolean).join(', '),
      onclick:()=>{
        if(!this.ownsChoice(task,choice)||this.busy||this.root.dataset.picking)return;
        this.selectChoice(choice);
        if(search){
          this.input.value='';this.filter();this.startButton?.focus?.();
        }else{
          for(const card of this.cards.querySelectorAll('.task-choice'))card.setAttribute('aria-pressed',String(card===button));
        }
      }});
    if(preview){
      const image=el('img',{alt:'',loading:'lazy',decoding:'async'});
      image.onerror=()=>image.replaceWith(this.icon(task.icon,40));image.src=preview;button.append(image);
    }
    button.append(el('span',{class:'task-choice__name',text:name}));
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
      const selected=group.items.includes(current)?current:group.items[0];
      this.selectChoice(selected);
      for(const button of tabs.children)button.setAttribute('aria-pressed',String(button.getAttribute('data-pick')===group.id));
      list.dataset.count=String(group.items.length);
      list.replaceChildren(...group.items.map(choice=>this.choiceButton(choice,false,choice===selected)));
    };
    for(const group of groups){
      tabs.append(el('button',{type:'button',class:'task-choice-tab','data-pick':group.id,'data-sound':'ui.tab',
        onclick:()=>pick(group)},el('span',{text:group.label}),el('span',{class:'task-choices__count',text:group.items.length})));
    }
    const selected=this.selectedChoice;
    pick(groups.find(g=>g.items.includes(selected))||groups[0],selected);
    return section;
  }
  render({domain,language,catalog,hide,busy}){
    this.cancelChoices();
    if(this.domain!==domain){this.reset();this.preference=null;this.place=null;}
    Object.assign(this,{domain,language,busy});
    const copy=domainPresentation[domain]?.[language];
    this.browse.hidden=Boolean(hide||!copy);
    this.actions.hidden=true;this.actions.replaceChildren();this.gallery.replaceChildren();
    delete this.root.dataset.directory;delete this.root.dataset.filtering;delete this.root.dataset.research;
    if(this.browse.hidden)return false;
    this.root.dataset.directory='tasks';
    const w=this.w=words[language];
    const all=directoryTasks(catalog,domain,language);
    const research=all.filter(t=>t.group==='research');
    this.lab.hidden=!research.length;this.lab.disabled=busy;
    if(!research.length)this.research=false;
    this.lab.setAttribute('data-research',this.research?'close':'open');
    this.lab.replaceChildren(this.icon(this.research?'back':'lab',18),
      this.el('span',{text:this.research?w.back:w.lab}));
    this.tasks=this.research?research:all.filter(t=>t.group!=='research');
    this.input.disabled=busy;
    this.input.placeholder=w.search;this.input.setAttribute('aria-label',w.search);
    this.clearButton.title=w.clear;this.clearButton.setAttribute('aria-label',w.clear);
    const featured=this.tasks.filter(t=>t.group==='featured');
    if(this.research)this.root.dataset.research='true';
    this.title.textContent=this.research?w.lab:featured.length?copy[0]:w.available;
    this.line.textContent=this.research?w.labLine:featured.length?copy[1]:'';
    this.line.hidden=!this.line.textContent;
    const label=domainPresentation[domain].choiceStart?.[language];
    if(label&&featured.length){
      this.line.setAttribute('aria-live','polite');
      this.startButton=this.choiceStart(label,featured[0]);
      this.actions.replaceChildren(this.startButton);
    }else{
      this.line.removeAttribute('aria-live');
      this.actions.replaceChildren(...featured.map((task,i)=>this.button(task,i===0?'primary':'secondary')));
    }
    const gallery=this.tasks.find(t=>t.group==='library');
    if(gallery)this.gallery.append(this.button(gallery,'gallery'));
    this.filter();this.choicesReady=this.readChoices();return true;
  }
  button(task,style='row'){
    const {el}=this;
    const button=el('button',{type:'button',class:'task-button task-button--'+style,'data-task':task.key,
      'data-mode':task.item?.id,'data-sound':'ui.tick',onclick:()=>this.onOpen(task)});
    button.disabled=this.busy||!task.open;
    const icon=this.icon(task.icon,style==='row'?20:18);
    const label=style==='gallery'?this.w.models:task.label;
    button.setAttribute('aria-label',[label,task.hint].filter(Boolean).join('. '));
    if(style!=='row'){
      button.append(icon,el('span',{text:label}));button.title=task.hint;
      if(style==='primary')button.append(this.icon('forward',16));
      return button;
    }
    const text=el('span',{class:'task-button__copy'},el('strong',{text:label}),
      el('span',{text:task.hint||task.product}));
    button.append(el('span',{class:'task-button__mark'},icon),text);
    if(task.hint)button.title=task.hint;
    return button;
  }
  filter(){
    const {el,w}=this,query=this.input.value.trim();
    const nodes=[];
    this.clearButton.hidden=!this.input.value;this.keyHint.hidden=!this.clearButton.hidden;
    this.actions.hidden=Boolean(query)||!this.actions.children.length;
    this.gallery.hidden=Boolean(query)||!this.gallery.children.length;
    if(query){
      this.clearPreview();this.root.dataset.filtering='true';
      const hits=this.tasks.filter(t=>matchTask(t,query));
      const matched=hits.filter(t=>!this.startButton||t.group!=='featured');
      const items=this.choices?.groups.flatMap(g=>g.items)??[];
      const named=items.filter(choice=>
        matchTask({search:searchable([choice.name,choice.modelId,choice.hint,choice.keywords].join(' '))},query));
      const models=named.length?named:items.filter(choice=>hits.includes(choice.task));
      const count=matched.length+models.length;
      nodes.push(el('p',{class:'task-results',role:'status',text:count?w.results(count):w.none}));
      const selected=this.selectedChoice;
      for(const choice of models)nodes.push(this.choiceButton(choice,true,choice===selected));
      for(const task of matched)nodes.push(this.button(task));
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
        if(this.choices)nodes.push(this.choiceList());
        if(this.choices?.places)nodes.push(...this.placeList());
        if(!nodes.length&&this.actions.hidden&&this.gallery.hidden){
          nodes.push(el('p',{class:'task-results',role:'status',text:w.empty}));
        }
      }
    }
    this.cards.dataset.count=String(nodes.length);
    this.cards.replaceChildren(...nodes);
  }
}
