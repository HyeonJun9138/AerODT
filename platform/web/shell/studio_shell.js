import {iconNode} from './icons.js';
import {loadingWord} from '../loading.js';
import {DOMAIN_LOADING_WORDS} from './domain_loading.js';
import {studioBrand} from './studio_brand.js';
import {StudioToolbar} from './studio_toolbar.js';
import {workspaceIcon,workspaceLabel,pageBack,pageTitle} from '../domains/workspace_tasks.js';
import {LANGUAGE_EVENT,readHomeLanguage,shellWords,homeWords} from './home_language.js';
import {partOf,sameField} from './home_domain.js';
import {soundCue} from './sound/cue.js';
import {pageFrame,paintNote} from './page_frame.js';
import {BarFit} from './page_bar.js';
import {leavePage} from './leave_guard.js';
import {go} from './route.js';

// Whose page an opened page is: one page can be opened by several solutions (each domain's Library opens the
// model page with its own models), and a page is made for the solution that opened it.
const ownerOf=solution=>solution?`${solution.domain}/${solution.id}`:null;

// The full-screen place a solution's mode opens in when it needs no globe: a
// title bar with the way back to the mode cards, and one page a mode. A page's
// code is loaded the first time its mode is opened and the page is kept after
// that, so going back to the cards and returning shows the same unsaved work.
export class StudioShell{
  // keep: how many pages stay alive at once. A desktop keeps every page of the domain; a handheld browser, which
  // closes a page that holds too much (visualization/memory_class.js), is given one: the page in hand.
  // onSelect: a page with steps of its own (설계) turned to another of its solution's items.
  constructor({document=globalThis.document,root,directory=null,pages={},sidebar=()=>null,onBack=()=>{},onOpen=()=>{},onSelect=()=>{},onClose=()=>{},keep=Infinity}){
    Object.assign(this,{document,root});
    this.configure({directory,pages,sidebar,onBack,onOpen,onSelect,onClose,keep});
    this.title=root.querySelector('[data-studio-title]');this.body=root.querySelector('[data-studio-body]');
    this.back=root.querySelector('[data-studio-back]');
    // One bar for the frame and the page (DESIGN.md "바깥과 안"): a page's views stand beside the title, its
    // tools at the end. Each page has its own pair of slots; only the page in sight shows its own.
    this.bar=root.querySelector('.studio-shell__bar');
    this.barViews=this.document.createElement('div');this.barViews.className='studio-shell__views';
    this.barTools=this.document.createElement('div');this.barTools.className='studio-shell__tools';
    this.note=this.document.createElement('span');this.note.className='adt-bar__note';this.note.hidden=true;
    if(this.title?.after){
      this.title.after(this.note,this.barViews);
      const spacer=this.bar?.querySelector?.('.studio-shell__spacer');
      (spacer??this.barViews).after(this.barTools);
    }
    this.barFit=new BarFit({bar:this.bar,watch:[this.barViews,this.barTools],page:()=>this.opened.get(this.current)?.frame.bar,onOwn:()=>this.toolbar.apply('wide')});
    this.toolbar=new StudioToolbar(this.document,this.bar,this.title,this.barViews,this.barTools,()=>this.barFit.owns);this.toolbar.note=this.note;
    this.opened=new Map();this.current=null;this.solution=null;this.item=null;this.backWords={};
    // The frame speaks the home's language (shell/home_language.js); a page's inside is the page's own.
    this.language=readHomeLanguage();
    this.languageChanged=event=>{this.language=event.detail?.language==='en'?'en':'ko';if(this.isOpen&&this.item)this.paintFrame();};
    this.document.addEventListener?.(LANGUAGE_EVENT,this.languageChanged);
    this.directoryTransition=null;this.swapPending=false;
    if(this.back)this.back.onclick=()=>void leavePage(()=>this.returnToDirectory());
    // Whoever changes the theme, the open page repaints in it; one asleep under home (app.js) does so as it wakes.
    this.asleep=false;
    this.themeChanged=()=>{if(this.isOpen&&!this.asleep)this.opened.get(this.current)?.studio?.activate?.();};
    this.document.addEventListener?.('aerodt-theme',this.themeChanged);
    // Keys typed in a studio never reach the map shortcuts behind it.
    root.addEventListener?.('keydown',event=>event.stopPropagation());
  }
  configure({directory,pages,sidebar,onBack,onOpen,onSelect,onClose,keep}){
    Object.assign(this,{directory,pages,sidebar,onBack,onOpen,onSelect,onClose});
    this.keep=Number.isFinite(keep)?Math.max(1,Math.floor(keep)):Infinity;
    return this;
  }
  get isOpen(){return this.root.hidden===false;}
  focusPage(){
    if(this.isOpen)(this.failure?.retry??this.title)?.focus?.({preventScroll:true});
  }
  can(item){return Boolean(item?.opens&&this.pages[item.opens]);}
  directoryCard(item){
    return Array.from(this.directory?.querySelectorAll('[data-mode]')??[]).find(card=>card.dataset.mode===item?.id);
  }
  clearDirectoryTransition(){
    this.directoryTransition=null;this.swapPending=false;
    delete this.document.documentElement.dataset.studioTransition;
    this.directory.querySelector('[data-studio-target]')?.removeAttribute('data-studio-target');
  }
  navigateDirectory(item,direction,swap){
    if(this.swapPending)return;
    if(this.directoryTransition){
      this.directoryTransition.skipTransition();
      this.clearDirectoryTransition();
    }
    const doc=this.document,card=this.directoryCard(item);
    const reduced=doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if(!card||!doc.startViewTransition||reduced){swap(false);return;}
    card.dataset.studioTarget='';
    doc.documentElement.dataset.studioTransition=direction;
    this.swapPending=true;
    const transition=doc.startViewTransition(()=>{
      if(this.directoryTransition!==transition)return;
      this.swapPending=false;
      swap(true);
      // Opening the directory rebuilds its rows before the incoming capture.
      this.directoryCard(item)?.setAttribute('data-studio-target','');
    });
    this.directoryTransition=transition;
    transition.ready.catch(()=>{});
    const finish=()=>{if(this.directoryTransition===transition)this.clearDirectoryTransition();};
    transition.finished.then(finish,finish);
  }
  returnToDirectory(){
    const {solution,item}=this;
    if(!this.isOpen||!item)return;
    const own=this.opened.get(this.current)?.frame.state.back;
    if(own?.go){own.go();return;}
    const back=this.visit?.returnTo;
    if(back){
      const studio=this.opened.get(this.current)?.studio;
      this.close();
      back(studio);
      return;
    }
    const above=this.above();
    if(above?.address){go(above.address);return;}
    this.navigateDirectory(item,'closing',animated=>{
      this.close();
      this.onBack(solution,item,animated);
    });
  }
  // `backLabel` and `backTitle` name the way back when it is not the solution's modes (a solution that is one studio).
  get words(){return shellWords[this.language]??shellWords.ko;}
  name(solution,item=null){return workspaceLabel(this.language,solution,item);}
  above(){
    if(this.backWords.backLabel)return {label:this.backWords.backLabel,title:this.backWords.backTitle??this.backWords.backLabel};
    return pageBack(this.language,this.solution,this.item);
  }
  // The title and the way back, in the frame's language.
  paintFrame(){
    this.toolbar.label(this.language);
    const {solution,item}=this,own=this.opened.get(item.opens)?.frame.state;
    if(this.title){
      const label=own?.title??pageTitle(this.language,solution,item,this.visit?.panel);
      this.title.textContent=label;this.document.title=label+' | AerODT';
    }
    if(this.back){
      // Only an inner page has a way back in the bar: its own (frame.back), or the page above its place.
      const above=own?.back??this.above();
      this.back.hidden=!above;
      const span=this.back.querySelector?.('span');if(span)span.textContent=above?.label??'';
      this.back.title=above?.title??'';this.back.setAttribute('aria-label',above?.title??'');
    }
    paintNote(this.document,this.note,own);this.barFit.fit();
  }
  clearFailure(){
    this.failure?.host.remove();
    this.failure=null;
  }
  // The page in sight says which item it shows now: the title, the address and the sidebar follow. Nothing is
  // opened or made again.
  select(key,id){
    if(this.current!==key||!this.item||this.item.id===id)return false;
    const item=(this.solution?.stages??[]).flatMap(stage=>stage.items??[]).find(entry=>entry.id===id);
    if(!item)return false;
    this.item=item;this.paintFrame();this.onOpen?.(this.solution,item,this.visit?.panel);this.onSelect?.(this.solution,item);
    return true;
  }
  async open(solution,item,options={}){
    if(!this.can(item))return null;
    // `owner` names whose page this is when several solutions open the same one (the analysis room).
    const {backLabel,backTitle,initialModel,returnTo,onReady,owner=ownerOf(solution)}=options;
    // The studio can be reused. Its caller and selection belong to this visit.
    const visit=this.visit={returnTo,panel:options.panel??null};
    const ready=async entry=>{
      const studio=await entry.loading;
      if(this.visit===visit&&studio)onReady?.(studio);
      return studio;
    };
    this.clearFailure();
    this.solution=solution;this.item=item;this.root.hidden=false;this.root.dataset.mode=item.opens;
    this.root.dataset.pageEntry=this.directoryTransition?'morph':'slide';
    this.onOpen?.(solution,item,visit.panel);
    this.backWords={backLabel,backTitle};this.language=readHomeLanguage();
    this.toolbar.watch(item.opens,this.language);
    this.paintFrame();
    if(!options.covered)this.focusPage();
    for(const [key,entry] of this.opened){
      entry.host.hidden=key!==item.opens;entry.bar.views.hidden=entry.bar.tools.hidden=key!==item.opens;
      if(key!==item.opens)entry.studio?.deactivate?.();
    }
    this.current=item.opens;
    let entry=this.opened.get(item.opens);
    // Opened now for another solution than the one it was made for: it is let go and made again for this one.
    if(entry&&entry.owner!==owner){this.drop(item.opens,entry);entry=null;}
    if(entry){
      // The page in hand is the newest: where only some are kept, it is the last to go.
      this.opened.delete(item.opens);this.opened.set(item.opens,entry);this.trim();
      this.paintLayout();entry.studio?.activate?.();soundCue('trn.enter',{},this.document);return ready(entry);
    }
    const host=this.document.createElement('div');host.className='studio-shell__page';this.body.append(host);
    const slot=()=>{const node=this.document.createElement('div');node.className='studio-shell__slot';return node;};
    const bar={views:slot(),tools:slot()};this.barViews.append?.(bar.views);this.barTools.append?.(bar.tools);
    // What a page may use of the frame: its two slots in the bar, scene() to fill everything under the bar, and
    // select(id) to say which of its solution's items is in sight; and what every page has (page_frame.js).
    const sight=()=>this.isOpen&&this.current===item.opens&&this.opened.get(item.opens)?.host===host;
    const frame=pageFrame({document:this.document,views:bar.views,tools:bar.tools,stage:host,inSight:sight,
      sidebar:{fill:node=>this.sidebar()?.fill(node),badge:(page,mark)=>this.sidebar()?.badge(page,mark)},
      paint:()=>{if(this.current===item.opens&&this.opened.get(item.opens)?.host===host)this.paintFrame();}});
    host.studioFrame={...frame,views:bar.views,tools:bar.tools,key:item.opens,displayHost:this.bar,select:id=>this.select(item.opens,id),
      // Home stays open while the next scene is prepared behind its arrival screen (home.js).
      coveredByHome:()=>this.directory?.open===true && this.directory.dataset?.leaving===undefined,
      loadingWords:DOMAIN_LOADING_WORDS[this.language],
      scene:()=>{host.dataset.layout='scene';if(this.current===item.opens)this.paintLayout();}};
    // `domain` is the part the page is kept for (shell/home_domain.js), as the operator moves between the cards.
    entry={host,bar,frame,studio:null,loading:null,domain:partOf(solution,item),owner};this.opened.set(item.opens,entry);
    // The pages before it go first, so the new page's scene is never built beside theirs.
    this.trim();
    this.paintLayout();
    // A caller holding a full-screen arrival already owns the progress and the live region.
    // In that case compose the actual page behind it, including the first render.
    const loader=options.covered?null:this.loader(item);
    if(loader){host.dataset.loading='';host.append(loader);}
    const track=loader?.querySelector('.adt-loader__bar'),status=loader?.querySelector('.adt-loader__status');
    let shown=0;
    const advance=host.studioFrame.loadProgress=(share,words)=>{
      if(host.studioFrame.loadProgress!==advance||this.opened.get(item.opens)!==entry||!Number.isFinite(share))return;
      if(share<shown)return;
      shown=Math.min(1,share);
      if(sight())options.onProgress?.(shown,words);
      if(!track)return;
      const value=Math.floor(shown*100);
      track.setAttribute('aria-valuenow',String(value));
      track.style.setProperty('--loading-progress',value+'%');
      if(words&&status)status.textContent=loadingWord(words);
    };
    const settle=()=>{
      if(this.opened.get(item.opens)!==entry)return;
      // The page is there: it is heard arriving as its cover goes (shell/sound).
      if(this.current===item.opens)soundCue('trn.enter',{},this.document);
      if(!loader?.isConnected)return;
      loader.dataset.leaving='';
      const remove=()=>{loader.remove();delete host.dataset.loading;};
      if(this.document.defaultView?.setTimeout)this.document.defaultView.setTimeout(remove,220);else remove();
    };
    entry.loading=Promise.resolve().then(()=>this.pages[item.opens](host,item,initialModel)).then(async studio=>{
      if(this.opened.get(item.opens)!==entry){studio?.destroy?.();return null;}
      entry.studio=studio;
      if(this.current!==item.opens)studio?.deactivate?.();
      // A renderer can return its controls before its first model is drawn.
      const shown=await studio?.firstView;
      if(this.opened.get(item.opens)!==entry)return null;
      if(shown!==false)advance(1);
      host.studioFrame.loadProgress=null;
      settle();
      return studio;
    }).catch(error=>{
      loader?.remove?.();
      if(this.opened.get(item.opens)!==entry)return null;
      // A failed host cannot be reused. Leaving it in the body would push
      // every subsequent scene below the viewport, including a valid retry.
      this.drop(item.opens,entry);
      if(this.current!==item.opens)return null;
      this.paintLayout();
      const panel=this.document.createElement('section');
      panel.className='studio-shell__error';panel.setAttribute('role','alert');
      const note=this.document.createElement('p');
      const hint=error?.uiHint || this.words.openFailed(this.name(solution,item));
      note.textContent=hint;
      const retry=this.document.createElement('button');
      retry.type='button';retry.className='adt-btn adt-btn--primary';
      retry.textContent=homeWords[this.language].retry;
      retry.onclick=()=>{
        if(this.failure?.host===panel)return this.open(solution,item,{...options,covered:false});
      };
      this.failure={host:panel,retry,hint};
      panel.append(note,retry);this.body.append(panel);
      if(!options.covered)this.focusPage();
      return null;
    });
    return ready(entry);
  }
  // Scene pages fill everything under the bar; other pages keep the sheet with its margin.
  paintLayout(){
    const layout=this.opened.get(this.current)?.host?.dataset?.layout;
    if(layout)this.root.dataset.layout=layout;else delete this.root.dataset.layout;
  }
  loader(item){
    const d=this.document,box=d.createElement('div');box.className='studio-shell__loading';box.setAttribute('role','status');
    if(this.solution)box.dataset.domain=partOf(this.solution,item);
    const inner=d.createElement('div');inner.className='adt-loader';
    const name=this.solution?this.name(this.solution,item):item.label;
    const brand=studioBrand(d,item.opens,name);
    const mark=brand?.mark??iconNode(d,workspaceIcon(this.solution,item),{size:44,className:'adt-loader__mark'});
    if(mark?.classList)mark.classList.add('adt-loader__mark');
    const label=d.createElement('p');label.className='adt-loader__label';label.textContent=name;
    const status=d.createElement('span');status.className='adt-loader__status';status.textContent=this.words.preparing;
    const bar=d.createElement('div');bar.className='adt-loader__bar';
    bar.setAttribute('role','progressbar');bar.setAttribute('aria-label',name);
    const ring=d.createElement('div');ring.className='workspace-approach';ring.setAttribute('aria-hidden','true');
    if(mark)ring.append(mark);
    inner.append(ring,label,bar,status);box.append(inner);
    return box;
  }
  close(){
    this.visit=null;
    this.toolbar.reset();
    this.clearFailure();
    const wasOpen=this.isOpen;
    if(this.current)this.opened.get(this.current)?.studio?.deactivate?.();
    this.root.hidden=true;this.current=null;this.item=null;
    if(wasOpen){soundCue('trn.leave',{},this.document);this.onClose?.();}
  }
  // Studios are kept while the operator stays in their field, so going back to the
  // cards and returning shows the same unsaved work. The three parts of AAM are one field. Moving to
  // another field lets them go: destroyed, their page removed, nothing of theirs left waiting.
  releaseOtherDomains(domain){
    for(const [key,entry] of [...this.opened]){
      if(!entry.domain||sameField(entry.domain,domain)||key===this.current)continue;
      this.drop(key,entry);
    }
  }
  // No more pages than `keep`: the oldest go, never the page in hand. Their unsaved work goes with them, which is
  // what a browser that would otherwise close the whole page leaves room for.
  trim(){
    for(const [key,entry] of [...this.opened]){
      if(this.opened.size<=this.keep)break;
      if(key!==this.current)this.drop(key,entry);
    }
  }
  // A kept page let go: destroyed, its page and its slots in the bar removed.
  drop(key,entry){
    if(entry.host.studioFrame)entry.host.studioFrame.loadProgress=null;
    this.opened.delete(key);entry.studio?.destroy?.();entry.frame?.release();entry.host.remove();entry.bar?.views.remove?.();entry.bar?.tools.remove?.();
  }
  // One kept page let go by name, so that the next visit makes it anew (a design handed over is read as it starts).
  letGo(key){
    const entry=this.opened.get(key);
    if(!entry)return false;
    this.drop(key,entry);return true;
  }
  // Which studios are kept, by domain: for the lifecycle check and the tests.
  kept(){return [...this.opened].map(([key,entry])=>({key,domain:entry.domain,active:key===this.current}));}
  destroy(){
    this.visit=null;
    this.toolbar.reset();
    this.clearFailure();
    if(this.directoryTransition){
      this.directoryTransition.skipTransition();this.clearDirectoryTransition();
    }
    this.barFit.destroy();
    for(const entry of this.opened.values()){entry.studio?.destroy?.();entry.frame?.release();entry.bar?.views.remove?.();entry.bar?.tools.remove?.();}
    this.opened.clear();this.root.hidden=true;delete this.root.dataset.layout;
    this.document.removeEventListener?.('aerodt-theme',this.themeChanged);
    this.document.removeEventListener?.(LANGUAGE_EVENT,this.languageChanged);
  }
}
