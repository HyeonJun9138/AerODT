import {iconNode} from './icons.js';
import {studioBrand} from './studio_brand.js';
import {toggleTheme,currentTheme} from '../design_system/theme.js';
import {LANGUAGE_EVENT,homeCardText,homeWords,readHomeLanguage,rememberHomeLanguage} from './home_language.js';
import {solutionsOf,partOf} from './home_domain.js';
import {TaskDirectory} from './task_directory.js';
import {dialogEscape} from './dialog_escape.js';
import {workspaceTasks,directoryTasks,searchTasks,taskDomains} from '../domains/workspace_tasks.js';
import {researchOpen} from './research_access.js';
import {soundCue} from './sound/cue.js';

// The entry is also read by older servers that derive state only from installed modules.
const solutionState=solution=>solution.entry==='planned'?'planned':solution.state;
const canOpen=state=>state==='ready'||state==='needs_link';

export const modeItems=solution=>(solution?.stages??[]).flatMap(stage=>stage.items??[]);
// The solutions home lists under one card of the ring: by home domain, not by the domain they run in (shell/home_domain.js).
export function solutionsFor(catalog,home){return solutionsOf(catalog,home);}

// Home: pick what to do. Choosing never starts a run; it opens a workspace.
// One choice at a time; a failed entry stays on screen with the reason.
export class HomeScreen{
  constructor({root,document=globalThis.document,loadCatalog,loadChoices,onCatalogRetry=()=>{},onSelect,onMode=()=>{},navigateMode=(item,swap)=>swap(),onPickerChange=()=>{},onSwitchDomain=()=>{},onAfterClose=()=>{},onDismiss=()=>{},
    onList=null,onLeaveResearch=()=>{},
    activeDomain=()=>null,canReturn=()=>Boolean(activeDomain()),storage,transitionMs=200,
    reducedMotion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false,
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}){
    Object.assign(this,{root,document,loadCatalog,onCatalogRetry,onSelect,onMode,navigateMode,onPickerChange,onSwitchDomain,onAfterClose,onDismiss,activeDomain,transitionMs,reducedMotion,setTimer,clearTimer});
    this.canReturn=canReturn;this.pendingTask=null;
    // The way from one list to another inside AAM, and out of 연구실 when the cards opened it: app.js says the address.
    this.onList=onList??((domain,pick)=>this.showTasks(domain,undefined,undefined,pick));this.onLeaveResearch=onLeaveResearch;
    this.catalog=null;this.busy=false;this.disposed=false;this.timer=null;this.finishLeave=null;
    this.storage=storage;this.language=readHomeLanguage(storage);this.notice=null;
    // A solution whose modes are on screen instead of the solution cards.
    this.modesOf=null;
    this.main=root.querySelector('.home-main');
    this.pickerAnimation=null;
    this.title=root.querySelector('.home-title');this.line=root.querySelector('[data-home-line]');
    this.workspaceHeading=root.querySelector('[data-home-workspaces]');
    this.languageGroup=root.querySelector('[data-home-languages]');
    if(document.defaultView?.aerodtHosted&&this.languageGroup){
      const account=document.createElement('button');
      account.type='button';
      account.className='adt-btn adt-btn--quiet adt-icon-btn';
      account.title='내 계정';
      account.setAttribute('aria-label',account.title);
      account.append(iconNode(document,'people',{size:18}));
      account.onclick=()=>document.defaultView.open('/account','_blank','noopener');
      if (document.defaultView.aerodtMonitor) {
        this.monitor=document.createElement('button');
        this.monitor.type='button';
        this.monitor.className=account.className;
        this.monitor.append(iconNode(document,'monitor',{size:18}));
        this.monitor.onclick=()=>document.defaultView.open('/account/monitor','_blank','noopener');
        this.languageGroup.before(this.monitor);
      }
      this.languageGroup.before(account);
    }
    this.closeButton=root.querySelector('[data-home-close]');
    this.backButton=root.querySelector('[data-home-back]');
    this.backLabel=root.querySelector('[data-home-back-label]');
    // Going back up is heard as a window closing (shell/sound). The ring's pill presses this control for the same
    // move and carries the same mark (shell/domain_carousel.js).
    if(this.backButton){this.backButton.onclick=()=>this.showSolutions();this.backButton.setAttribute('data-sound','ui.close');}
    this.cards=root.querySelector('[data-home-cards]');this.status=root.querySelector('[data-home-status]');
    const browse=root.querySelector('[data-task-browse]');
    if(browse)this.directory=new TaskDirectory({root,document,browse,cards:this.cards,title:this.title,line:this.line,
      loadChoices,onChange:()=>this.render(),onOpen:(task,choice)=>this.openTask(task,choice),
      onList:(domain,pick)=>this.onList(domain,pick),onLeave:()=>this.onLeaveResearch()});
    this.languageButtons=root.querySelectorAll('[data-home-language]');
    for(const button of this.languageButtons)button.onclick=()=>{
      this.language=button.dataset.homeLanguage;
      rememberHomeLanguage(this.language,this.storage);this.render();
      // The outside of the workspaces (sidebar, bars) follows the home's language at once.
      const Event=this.document?.defaultView?.CustomEvent??globalThis.CustomEvent;
      if(Event&&this.document?.dispatchEvent)this.document.dispatchEvent(new Event(LANGUAGE_EVENT,{detail:{language:this.language}}));
    };
    this.themeButton=root.querySelector('[data-home-theme]');
    // The theme is one of two faces, not a thing switched on: it is heard as a change of view, as the language is.
    if(this.themeButton){this.themeButton.onclick=()=>{toggleTheme({document:this.document});this.paintTheme();};this.themeButton.setAttribute('data-sound','ui.tab');}
    // Escape goes back as the control does, with no press to be heard by, so it says so here.
    this.cancel=event=>{event.preventDefault();if(!this.root.dataset.picking&&this.directory?.leaveResearch())return;if(this.modesOf){soundCue('ui.close',{},this.document);this.showSolutions();}else if(this.canReturn())void this.dismiss();};
    // Keys pressed on home never reach the map's shortcuts behind it.
    this.key=event=>{
      event.stopPropagation();
      // A key moves focus: the focus ring is shown, also on a touch screen (task_directory.css), until the next touch.
      if(['Tab','ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Home','End'].includes(event.key))this.root.dataset.keys='true';
      if(event.key==='Escape')return dialogEscape(event);
      if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.isComposing)return;
      if(this.directory?.active&&!this.root.dataset.picking&&event.key==='/'&&event.target!==this.directory.input){
        event.preventDefault();this.directory.input.focus();this.directory.input.select();return;
      }
      if(!['ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
      const buttons=this.buttons();
      const index=buttons.indexOf(event.target);
      if(index<0)return;
      event.preventDefault();
      const step=event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:1;
      const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+step+buttons.length)%buttons.length;
      buttons[next].focus();
    };
    this.point=()=>{if(this.root.dataset)delete this.root.dataset.keys;};
    root.addEventListener?.('cancel',this.cancel);root.addEventListener?.('keydown',this.key);root.addEventListener?.('pointerdown',this.point);
    this.paintTheme();
  }
  paintTheme(){
    if(!this.themeButton)return;
    const light=currentTheme(this.document)==='light';
    this.themeButton.setAttribute('aria-pressed',String(light));
    const label=light?this.words.dark:this.words.light;
    this.themeButton.setAttribute('aria-label',label);this.themeButton.title=label;
    this.themeButton.replaceChildren(iconNode(this.document,light?'moon':'sun')??'');
  }
  async load(retry=false){
    try{
      const catalog=await this.loadCatalog(retry);
      if(this.disposed)return null;
      this.catalog=catalog;this.setStatus();this.render();
      return catalog;
    }catch(error){
      if(this.disposed)return null;
      this.catalog=null;this.setStatus('catalogError',error.message);this.render();
      return null;
    }
  }
  renderRetry(){
    this.root.dataset.catalogError='true';
    const retry=this.document.createElement('button');retry.type='button';retry.className='adt-btn adt-btn--primary';retry.textContent=this.words.retry;
    retry.disabled=Boolean(this.retryingCatalog);
    retry.onclick=async()=>{
      if(this.retryingCatalog||this.disposed)return;
      this.retryingCatalog=true;retry.disabled=true;
      const catalog=await this.load(true);
      this.retryingCatalog=false;
      if(this.disposed)return;
      if(catalog)this.onCatalogRetry();
      else{this.cards.children[0].disabled=false;this.cards.children[0].focus?.();}
    };
    this.cards.replaceChildren(retry);
  }
  get words(){return homeWords[this.language];}
  buttons(){
    return this.directory?.active?this.directory.buttons():Array.from(this.cards?.children??[]).filter(b=>!b.disabled);
  }
  focusChoice(modeId){
    const buttons=this.buttons(),key=this.directory?.active&&this.directory.lastKey;
    const selected=key&&buttons.find(button=>button.dataset.task===key)
      ||modeId&&buttons.find(button=>button.dataset.mode===modeId);
    (selected||buttons[0])?.focus?.({preventScroll:!selected});
    // The shelf arrives after the task buttons. Do not take focus back from a search or a new visit.
    const last=this.lastChoice,ready=this.directory?.choicesReady;
    this.lastChoice=null;
    if(last&&selected&&last.key===key&&ready)ready.then(()=>{
      if(!this.root.open||this.directory.choicesReady!==ready||this.document.activeElement!==selected)return;
      const card=this.buttons().find(b=>b.dataset.choice===key&&b.dataset.model===last.modelId&&b.dataset.exterior===last.exterior);
      card?.focus?.({preventScroll:true});
      card?.scrollIntoView?.({block:'nearest'});
    });
  }
  // A new visit must not bring along another domain's search or submenu. `pick` is an aircraft or a place already
  // chosen for it (task_directory.js prefer).
  showTasks(domain,modeId,solution,pick){
    const directory=this.directory;
    if(directory){
      // Several tasks share one map mode. Come back to the original button if it is still available.
      const choices=workspaceTasks(this.catalog,domain,this.language).filter(task=>task.open&&
        (!solution||task.solution.id===solution.id)&&(task.item?task.item.id===modeId:Boolean(solution)));
      const current=choices.find(task=>task.key===directory.lastKey)??choices.find(task=>!task.panel)??choices[0];
      const lab=current?.group==='research';
      if(lab&&directory.lastKey===current.key)domain=directory.domain;
      directory.domain=domain;directory.reset(lab||domain==='flight_lab');directory.lastKey=current?.key??null;
      if(pick)directory.prefer(pick);
    }
    this.domain=domain;this.modesOf=null;
    this.setStatus();this.show({modeId});
  }
  openTask(candidate,choice){
    if(!candidate||this.pendingTask||this.busy||this.disposed||!this.root.open||this.modesOf)return false;
    const domain=this.domain??'uam';
    const task=[...directoryTasks(this.catalog,domain,this.language),...searchTasks(this.catalog,domain,this.language)]
      .find(t=>t.key===candidate.key);
    if(!task?.open||task.solution!==candidate.solution||task.item!==candidate.item)return false;
    if(choice&&!this.directory?.ownsChoice(task,choice))return false;
    if(task.group==='research'&&!this.directory?.research&&!researchOpen())return false;
    const {solution,item,panel}=task;
    if(this.directory)this.directory.lastKey=task.key;
    if(!item){void this.choose(solution.domain,solution.id);return true;}
    this.stopPickerAnimation();this.pendingTask=task;
    this.navigateMode(item,()=>{
      if(this.pendingTask!==task)return;
      this.pendingTask=null;
      if(this.disposed||!this.root.open||this.modesOf||this.domain!==domain||this.root.dataset.phase==='leaving')return;
      this.lastChoice=choice?{key:task.key,modelId:choice.modelId,exterior:choice.exterior}:null;
      // Where the flight starts, when the choices came with a shelf of places (the drone home).
      const site=choice?this.directory?.placeOf?.(choice):undefined,flight=choice?this.directory?.flightOf?.(choice):null;
      const aircraft=choice?.modelUrl||choice?.exterior||site||flight?{
        modelId:choice.modelId,exterior:choice.exterior,modelUrl:choice.modelUrl,name:choice.name,preview:choice.preview,
        ...(site?{site}:{}),...flight,
      }:choice?.modelId;
      this.close();this.onMode(solution,item,panel,aircraft);
    });
    return true;
  }
  setStatus(key,detail){
    this.notice=key?{key,detail}:null;
    this.paintStatus();
  }
  paintStatus(){
    if(!this.status)return;
    const text=this.notice?this.words[this.notice.key](this.notice.detail):'';
    if(this.status.textContent!==text)this.status.textContent=text;
    // What could not be opened is said above the list: below it, a long list hides it.
    if(this.notice?.key==='openError')this.root.dataset.openError='true';else delete this.root.dataset.openError;
  }
  render(){
    if(!this.cards)return;
    this.root.lang=this.language;
    const updates=this.root.querySelector('[data-updates-label]');
    if(updates)updates.textContent=this.language==='en'?'Updates':'업데이트 내역';
    this.languageGroup?.setAttribute('aria-label',this.words.language);
    if (this.monitor) {
      this.monitor.title=this.language==='en'?'Connection and performance monitor':'접속과 성능 모니터';
      this.monitor.setAttribute('aria-label',this.monitor.title);
    }
    for(const button of this.languageButtons)button.setAttribute('aria-pressed',String(button.dataset.homeLanguage===this.language));
    const modes=this.modesOf;
    this.root.dataset.level=modes?'modes':'solutions';
    // Whose solutions these are: the domain header above them shows that domain (shell/domain_carousel.js).
    this.root.dataset.homeDomain=this.domain??'uam';
    const [title,line]=modes?homeCardText(this.language,modes):[this.words.title,''];
    if(this.title){
      const brand=modes&&studioBrand(this.document,modes.id,title);
      if(brand)this.title.replaceChildren(brand.mark,brand.name);
      else this.title.textContent=title;
    }
    if(this.workspaceHeading){this.workspaceHeading.hidden=!modes;this.workspaceHeading.textContent=this.words.workspaces;}
    if(this.line){this.line.textContent=line;this.line.hidden=!modes;}
    if(this.backButton){
      this.backButton.hidden=!modes;this.backButton.title=this.words.backLabel;
      this.backButton.setAttribute('aria-label',this.words.backLabel);
      if(this.backLabel)this.backLabel.textContent=this.words.back;
    }
    if(this.closeButton)this.closeButton.textContent=this.words.close;
    this.paintTheme();this.paintStatus();
    if(this.notice?.key!=='catalogError')delete this.root.dataset.catalogError;
    if(this.directory?.render({domain:this.domain,language:this.language,catalog:this.catalog,
      hide:Boolean(modes||this.notice?.key==='catalogError'),busy:this.busy}))return;
    if(this.notice?.key==='catalogError'){this.renderRetry();return;}
    if(modes){
      const items=modeItems(modes);
      this.cards.dataset.count=String(items.length);
      this.cards.replaceChildren(...items.map(item=>this.modeCard(modes,item)));
      return;
    }
    // Whose solutions are listed is chosen on the ring of domains (shell/domain_carousel.js).
    const solutions=solutionsFor(this.catalog,this.domain??'uam');
    this.cards.dataset.count=String(solutions.length);
    this.cards.replaceChildren(...solutions.map(solution=>this.card(solution)));
  }
  card(solution){
    const state=solutionState(solution);
    const card=this.buildCard(solution,null,state);
    card.dataset.solution=solution.id;card.dataset.domain=solution.domain;
    if(canOpen(state))card.onclick=()=>void this.choose(solution.domain,solution.id);
    return card;
  }
  // One mode of a solution: opens only when it is ready, otherwise it is shown and says so.
  modeCard(solution,item){
    const ready=item.state==='ready',card=this.buildCard(solution,item,ready?'ready':item.state==='locked'?'locked':'planned');
    card.className+=' home-card--mode';card.dataset.mode=item.id;
    if(ready)card.onclick=()=>this.chooseMode(solution,item);
    return card;
  }
  buildCard(solution,item,availability){
    const d=this.document,card=d.createElement('button');
    const [label,description]=homeCardText(this.language,solution,item);
    card.type='button';card.className='adt-card home-card';card.dataset.state=availability;
    card.disabled=this.busy||!canOpen(availability);
    const brand=studioBrand(d,item?item.opens??item.id:solution.id,label);
    const title=d.createElement('span');title.className='adt-card__title';
    if(brand)title.append(brand.name);else title.textContent=label;
    const line=d.createElement('span');line.className='adt-card__line';line.textContent=description;
    const state=d.createElement('span');state.className='adt-state home-card__state';state.dataset.state=availability;
    state.textContent=this.words[availability]??availability;
    card.append(brand?.mark??iconNode(d,(item??solution).icon||'dot',{size:28,className:'adt-card__icon'}),title,line,state);
    if(brand&&!item){
      // A solution card carries its mark twice: the mark itself, and large and faint in the corner.
      const ghost=d.createElement('img');ghost.className='home-card__ghost';ghost.src=brand.mark.src;ghost.alt='';
      ghost.setAttribute('aria-hidden','true');card.append(ghost);
    }else if(!item){
      // A solution without a mark of its own is drawn the same way from its line icon (ADR 20261129 한 벌).
      const ghost=iconNode(d,solution.icon||'dot',{size:164,className:'home-card__ghost home-card__ghost--icon'});
      if(ghost)card.append(ghost);
    }
    card.setAttribute('aria-label',`${label}. ${description}. ${state.textContent}`);
    return card;
  }
  showModes(solution){
    if(this.disposed||!solution)return;
    if(this.directory&&taskDomains.includes(partOf(solution))){
      this.domain=partOf(solution);this.directory.reset();this.modesOf=null;this.render();return;
    }
    this.switchPicker(solution);
  }
  showSolutions(){if(!this.disposed&&this.modesOf)this.switchPicker(null);}
  canAnimatePicker(){
    const reduced=this.document.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches??this.reducedMotion;
    return this.root.open&&this.main?.animate&&this.transitionMs>0&&!reduced;
  }
  stopPickerAnimation(){
    this.pickerAnimation?.cancel();this.pickerAnimation=null;
    if(this.pickerTransition){
      this.pickerTransition.skipTransition();this.pickerTransition=null;this.clearMorph();
    }
    if(this.main)this.main.inert=false;
  }
  clearMorph(){
    delete this.document.documentElement.dataset.pickerTransition;
    this.cards.querySelector('[data-morph-card]')?.removeAttribute('data-morph-card');
  }
  morphPicker(solution,paint){
    const doc=this.document;
    const markCard=()=>{
      const card=Array.from(this.cards.children).find(button=>button.dataset.solution===solution.id);
      if(card)card.dataset.morphCard='';
    };
    markCard();
    doc.documentElement.dataset.pickerTransition=this.modesOf?'opening':'closing';
    const transition=doc.startViewTransition(()=>{
      if(this.pickerTransition!==transition)return;
      paint();markCard();
    });
    this.pickerTransition=transition;
    // A backgrounded page or a superseding choice can skip the visual capture.
    transition.ready.catch(()=>{});
    transition.finished.finally(()=>{
      if(this.pickerTransition!==transition)return;
      this.pickerTransition=null;this.clearMorph();
    });
  }
  enterPicker(direction){
    this.pickerAnimation=this.main.animate([
      {opacity:0,transform:`translateX(${direction*16}px)`},
      {opacity:1,transform:'translateX(0)'},
    ],{duration:280,easing:'cubic-bezier(.2,.7,.2,1)'});
  }
  switchPicker(solution){
    const previous=this.modesOf;
    const direction=solution?1:-1;
    this.stopPickerAnimation();
    this.modesOf=solution;
    const paint=()=>{
      this.setStatus();this.render();
      if(!this.root.open)return;
      this.onPickerChange(solution);
      this.root.scrollTop=0;
      const buttons=this.buttons();
      const destination=buttons.find(button=>!solution&&button.dataset.solution===previous?.id);
      const target=destination??buttons.find(button=>!button.disabled);
      target?.focus?.({preventScroll:true});
      target?.scrollIntoView?.({block:'nearest'});
    };
    if(previous===solution||(!solution&&this.root.dataset.level==='solutions')||!this.canAnimatePicker()){
      paint();return;
    }
    if(this.document.startViewTransition){
      this.morphPicker(solution??previous,paint);return;
    }
    this.main.inert=true;
    const exit=this.main.animate([
      {opacity:1,transform:'translateX(0)'},
      {opacity:0,transform:`translateX(${-direction*18}px)`},
    ],{duration:140,easing:'ease-in',fill:'forwards'});
    this.pickerAnimation=exit;
    exit.finished.then(()=>{
      if(this.pickerAnimation!==exit)return;
      this.stopPickerAnimation();paint();this.enterPicker(direction);
    },()=>{}); // A second navigation or closing the dialog cancels the outgoing frame.
  }
  chooseMode(solution,item){
    if(this.busy||this.disposed||item.state!=='ready')return false;
    this.stopPickerAnimation();
    this.navigateMode(item,()=>{
      if(this.disposed||!this.root.open||this.modesOf!==solution)return;
      this.close();this.onMode(solution,item);
    });
    return true;
  }
  // A solution by the domain it runs in and its id, as its address and its card name it.
  find(domain,id){return (this.catalog?.solutions??[]).find(solution=>solution.domain===domain&&solution.id===id)??null;}
  show({modeId,animate=true}={}){
    if(this.disposed)return;
    const opening=!this.root.open;
    const returning=this.root.dataset.phase==='closed';
    // Asked back while fading away: it stays.
    if(this.root.dataset.phase==='leaving')this.cancelLeave(false);
    this.stopPickerAnimation();
    this.render();this.root.dataset.phase='ready';
    this.root.dataset.returning=String(Boolean(this.canReturn()));
    if(!this.root.open)this.root.showModal();
    this.focusChoice(modeId);
    if(animate&&opening&&this.modesOf&&this.canAnimatePicker())this.enterPicker(returning?-1:1);
  }
  leave(){
    this.root.dataset.phase='leaving';
    if(this.reducedMotion||this.transitionMs<=0)return Promise.resolve(true);
    return new Promise(resolve=>{
      this.finishLeave=resolve;
      this.timer=this.setTimer(()=>{this.timer=null;this.finishLeave=null;resolve(true);},this.transitionMs);
    });
  }
  cancelLeave(result=false){
    if(this.timer!==null)this.clearTimer(this.timer);
    this.timer=null;const finish=this.finishLeave;this.finishLeave=null;finish?.(result);
  }
  close(){this.pendingTask=null;this.directory?.cancelChoices?.();this.stopPickerAnimation();if(this.root.open)this.root.close();this.root.dataset.phase='closed';}
  // Back to the work behind home, fading away from it rather than cutting (shell/home_transitions.css).
  async dismiss(){
    if(this.busy||this.disposed||!this.root.open||this.root.dataset.phase==='leaving')return false;
    if(!await this.leave()||this.disposed)return false;
    this.close();this.onDismiss();return true;
  }
  async choose(domain,id){
    if(this.busy||this.disposed)return false;
    const solution=this.find(domain,id);if(!solution||!canOpen(solutionState(solution)))return false;
    // A solution that starts with a choice of mode shows its modes here; no workspace opens yet.
    if(solution.entry==='modes'){
      const first=solution.default_mode&&modeItems(solution).find(item=>item.id===solution.default_mode&&item.state==='ready');
      if(first){this.stopPickerAnimation();this.close();this.onMode(solution,first);return true;}
      this.showModes(solution);return false;
    }
    // A solution that is one studio opens it straight from its card: no workspace, no choice of mode.
    if(solution.entry==='studio'){
      const item=modeItems(solution).find(entry=>entry.state==='ready');
      if(!item)return false;
      this.stopPickerAnimation();this.close();this.onMode(solution,item);return true;
    }
    const active=this.activeDomain();
    if(active&&active!==domain){this.onSwitchDomain(domain,solution);return false;}
    this.busy=true;const buttons=this.cards?.querySelectorAll?.('button')??[];
    for(const button of buttons)button.disabled=true;
    this.setStatus('opening',homeCardText(this.language,solution)[0]);
    try{
      await this.onSelect(domain,solution);
      if(!await this.leave()||this.disposed)return false;
      this.close();this.setStatus();this.onAfterClose(domain,solution);return true;
    }catch(error){
      this.root.dataset.phase='ready';
      this.setStatus('openError',error.message);return false;
    }finally{this.busy=false;this.render();}
  }
  destroy(){this.disposed=true;this.cancelLeave(false);this.close();this.root.removeEventListener?.('cancel',this.cancel);this.root.removeEventListener?.('keydown',this.key);this.root.removeEventListener?.('pointerdown',this.point);}
}
