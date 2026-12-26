// The solution picker groups workspaces without changing their runtime domains. Large cards stand on a ring;
// the one in front is in colour and can be entered, the others wait greyed at its sides,
// and a press to either side turns the ring to bring that card to the front.
//
// A card is not a domain's registration. What a domain shows and may write stays in
// domains/domain_catalog.js. A card is open when the solution catalogue has something of
// that domain to open, and says it is not ready otherwise. Nothing here starts a domain:
// choosing only tells the home screen whose solutions to list. The ring lives inside the
// home dialog and is on screen while the dialog says data-picking="domain". Nothing is
// remembered between visits, except the one arrival a change of domain leaves for the page
// it opens (shell/home_transitions.js).
//
// Every move between the ring and the solutions is carried by the card itself
// (shell/home_transitions.js): entering, its picture and name fly into the domain header above
// the solutions; going back, they fly home again. Given `prepareDomain`, entering first opens
// the card over the whole screen as the domain's loading screen, which it holds while it
// gets the domain ready (shell/domain_loading.js), and the solutions arrive from there.
import {arrivalStage,morph,rememberArrival,riseCards} from './home_transitions.js';
import {iconSvg} from './icons.js';
import {shellWords} from './home_language.js';
import {homeDomainOf,isAam} from './home_domain.js';
import {soundCue} from './sound/cue.js';

const STYLE=new URL('./domain_carousel.css',import.meta.url).href;
export const domainArt=id=>id==='flight_design'?new URL('../../../solutions/aam/aircraft_design/ui/plan.svg',import.meta.url).href:
  id==='flight_lab'?new URL('../../../solutions/aam/aircraft_analysis/ui/kp2_flow.png',import.meta.url).href:
  new URL(`./branding/domains/${id==='aam'?'uam':id}.webp`,import.meta.url).href;

// The flight card shares the KP-2 artwork through its loading transition.
const cardArt=card=>domainArt(card.art??card.id);
const called=id=>({ko:shellWords.ko.domains[id],en:shellWords.en.domains[id]});

// A card's id is the field its solutions name (shell/home_domain.js). The ids stay as they are in addresses, pictures
// and stored choices, whatever the card is called: `drone` is 비행 시뮬레이션, `uam` is 운용. Cinema opens the combined
// model studio.
export const DOMAIN_CARDS=Object.freeze([
  Object.freeze({id:'uam',tone:'#0b84cc',label:called('uam'),line:{ko:'버티포트와 항로, 다수 비행, 실시간 모니터링',en:'Vertiports and routes, multiple flights, live monitoring'}}),
  Object.freeze({id:'drone',tone:'#138fba',label:called('drone'),line:{ko:'기체 한 대의 자유 비행과 계획 비행',en:'Free and planned flights of one aircraft'}}),
  Object.freeze({id:'satellite',tone:'#6a62d8',label:{ko:'Satellite',en:'Satellite'},line:{ko:'위성 궤도 모니터링 및 시뮬레이션',en:'Satellite orbit monitoring and simulation'}}),
  Object.freeze({id:'cinema',tone:'#d88031',label:{ko:'Cinema',en:'Cinema'},line:{ko:'3D 모델 촬영 및 비행 영상 제작',en:'3D model capture and flight video production'}}),
]);

// AAM in three parts (2026-12-26, docs/adr/20261226_aam_frame.md): one aircraft is made, one is flown, many are
// operated. 연구실 is a button beside the cards, not a fourth one.
export const AAM_CARDS=Object.freeze([
  {id:'flight_design',tone:'#1878bb',label:called('flight_design'),
    line:{ko:'기체 형상, 비행 모델, 제어기와 검증 비행',en:'Airframe, flight model, controller, test flights'}},
  {...DOMAIN_CARDS[1],art:'uam'},
  DOMAIN_CARDS[0],
]);
// The three top-level solutions shown on home.
export const SOLUTION_CARDS=Object.freeze([
  {id:'aam',tone:'#0b84cc',label:{ko:'AAM',en:'AAM'},
    line:{ko:'설계, 비행 시뮬레이션, 운용',en:'Design, flight simulation, operations'}},
  ...DOMAIN_CARDS.filter(card=>card.id==='satellite'||card.id==='cinema')
]);

export const domainWords={
  ko:{title:'솔루션 선택',previous:'이전 솔루션',next:'다음 솔루션',ready:'사용 가능',planned:'준비 중',open:'시작',
    back:'솔루션 선택',backLabel:'솔루션 선택으로 돌아가기',backAam:'AAM',backAamLabel:'AAM으로 돌아가기',backSolutions:'작업 목록',backSolutionsLabel:'작업 목록으로 돌아가기',
    switchTitle:label=>`${label} 솔루션으로 바꿀까요?`,switchYes:'바꾸기',switchNo:'취소'},
  en:{title:'Select a solution',previous:'Previous solution',next:'Next solution',ready:'Available',planned:'Coming soon',open:'Start',
    back:'Solutions',backLabel:'Back to solutions',backAam:'AAM',backAamLabel:'Back to AAM',backSolutions:'Tasks',backSolutionsLabel:'Back to tasks',
    switchTitle:label=>`Switch to the ${label} solution?`,switchYes:'Switch',switchNo:'Cancel'},
};

const OPENABLE=new Set(['ready','needs_link']);
const RING_ARRIVAL_MS=1200;
// A domain can be entered when the catalogue has at least one solution listed under it that opens.
export function domainState(catalog,id){
  if(id==='aam')return AAM_CARDS.some(c=>domainState(catalog,c.id)==='ready')?'ready':'planned';
  return (catalog?.solutions??[]).some(solution=>homeDomainOf(solution)===id&&solution.entry!=='planned'&&OPENABLE.has(solution.state))?'ready':'planned';
}
// Where card `index` stands when card `front` is in front: the ring is read clockwise from above.
export function slotOf(index,front,count){
  const ahead=((index-front)%count+count)%count;
  // Only the two cards next to the front one stand at its sides; on larger rings the others stand behind. The sides
  // carry the names the home transitions move them by, and a name may be on one card only (home_transitions.css).
  return ahead===0?'front':ahead===1?'right':ahead===count-1?'left':'back';
}

// The ring's own stylesheet, asked for once and waited for so the cards are not seen bare. The start asks before the
// ring is built (app.js), so that it is here by the time the loading screen leaves.
export function loadDomainStyle(document){
  const head=document.head;
  const present=head.querySelector('link[data-domain-carousel-style]');
  if(present)return present.ready??Promise.resolve();
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=STYLE;link.setAttribute('data-domain-carousel-style','');
  link.ready=new Promise(resolve=>{link.onload=link.onerror=()=>resolve();});
  head.append(link);
  return link.ready;
}
function sessionStore(){try{return globalThis.sessionStorage;}catch{return null;}}

const chevron=side=>iconSvg(side==='previous'?'back':'forward',{size:22,className:'domain-chevron'});

export class DomainCarousel{
  // `confirmSwitch(domain)` answers what to ask before entering `domain` would close the work of
  // another one, or nothing; `onSwitch(domain)` then opens the page again for it.
  constructor({root,document=root?.ownerDocument??globalThis.document,cards=DOMAIN_CARDS,catalog=()=>null,language=()=>'ko',
    onEnter=()=>{},onShow=()=>{},current=()=>null,atSolutions=()=>true,canLeaveSolutions=()=>true,style=loadDomainStyle,
    confirmSwitch=()=>null,onSwitch=()=>{},onResearch=null,transition=morph,storage=sessionStore(),prepareDomain=null,now=()=>Date.now(),
    setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    // `current` says whose solutions the home screen lists now: the ring is shown from that card.
    // `prepareDomain(domain, stage, {since, expanded})` can fetch immediately and defer
    // GPU work until the card fills the screen. It resolves when the screen may give way.
    Object.assign(this,{root,document,cards,catalog,language,onEnter,onShow,current,atSolutions,canLeaveSolutions,style,
      confirmSwitch,onSwitch,onResearch,transition,storage,prepareDomain,now,setTimer,clearTimer});
    // How many cards the ring has been turned on by; the card in front is this modulo the count.
    this.turn=0;this.nodes=new Map();this.stage=null;this.back=null;this.hero=null;
    this.subcards=cards.some(c=>c.id==='aam')?AAM_CARDS:[];
    this.allCards=[...cards,...this.subcards];
    this.choices=new Map();
    // The domain a question is open for, and whether the page is on its way to another domain.
    this.asking=null;this.departing=false;this.arrivalTimer=null;
    this.cancel=event=>{
      // Escape first closes a question, then goes back up from the solutions to the domains
      // while no workspace is open behind. On its way to another domain the page keeps going.
      if(this.departing){event.preventDefault();event.stopImmediatePropagation?.();return;}
      if(this.asking){event.preventDefault();event.stopImmediatePropagation?.();this.dismiss({focus:true});return;}
      if(this.active&&this.branch){
        event.preventDefault();event.stopImmediatePropagation?.();this.setAamTask(null,true);return;
      }
      if(this.active||this.root.dataset.research||this.root.dataset.catalogError||!this.atSolutions()||!this.canLeaveSolutions())return;
      event.preventDefault();soundCue('ui.close',{},this.document);this.goBack();
    };
    this.closed=()=>{this.dismiss();this.hide();};
    this.relabel=()=>this.render();
    this.keys=event=>{
      if(this.departing||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.isComposing)return;
      if(this.branch){
        if(this.asking)return;
        const i=this.subcards.findIndex(c=>this.choices.get(c.id)===event.target);
        const n=this.subcards.length;
        const to={ArrowRight:(i+1)%n,ArrowLeft:i<0?n-1:(i+n-1)%n,Home:0,End:n-1}[event.key];
        if(Number.isInteger(to)){event.preventDefault();this.choices.get(this.subcards[to].id)?.focus();}
        return;
      }
      if(event.key==='Home'||event.key==='End'){
        event.preventDefault();this.turnTo(event.key==='Home'?0:this.cards.length-1);
        this.front.node.focus?.({preventScroll:true});
        return;
      }
      const step=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
      if(!step)return;
      // A key turns the ring with no press to be heard by, so the turn is said here (shell/sound). An arrow is
      // marked with its sound, a dot is one of a set, and a card at the side is a card pressed.
      event.preventDefault();this.turnBy(step);soundCue('ui.tab',{},this.document);this.front.node.focus?.({preventScroll:true});
    };
  }
  // Fetches the stylesheet and builds the ring, hidden, with the way back to it. Called once
  // the page is up, not by constructing.
  prepare(){this.mount();this.render();return this.style(this.document);}
  get words(){return domainWords[this.language()]??domainWords.ko;}
  get active(){return this.root.dataset.picking==='domain';}
  get frontIndex(){const count=this.cards.length;return ((this.turn%count)+count)%count;}
  get front(){const card=this.cards[this.frontIndex];return {card,node:this.nodes.get(card.id),state:domainState(this.catalog(),card.id)};}
  label(card){return card.label[this.language()]??card.label.ko;}
  el(tag,className,text){
    const node=this.document.createElement(tag);
    if(className)node.className=className;
    if(text!==undefined)node.textContent=text;
    return node;
  }
  mount(){
    if(this.stage)return;
    const stage=this.stage=this.el('section','domain-stage');
    stage.setAttribute('aria-roledescription','carousel');
    this.title=this.el('h2','domain-title');this.title.id='domain-title';
    const ring=this.el('div','domain-ring');
    this.ring=this.el('div','domain-ring__cards');
    this.ring.style.setProperty('--domain-count',String(this.cards.length));
    this.arrows={};
    for(const side of ['previous','next']){
      const arrow=this.arrows[side]=this.el('button',`adt-btn adt-icon-btn domain-arrow domain-arrow--${side}`);
      arrow.type='button';arrow.innerHTML=chevron(side);arrow.setAttribute('data-sound','ui.tab');
      arrow.onclick=()=>this.turnBy(side==='next'?1:-1);
    }
    this.dots=this.el('div','domain-dots');this.dots.setAttribute('role','group');
    this.cards.forEach((card,index)=>{
      const node=this.el('button','domain-card');
      node.type='button';node.dataset.domain=card.id;node.style.setProperty('--i',String(index));node.style.setProperty('--tone',card.tone);
      const picture=this.el('span','domain-card__art'),image=this.el('img');
      image.src=domainArt(card.id);image.alt='';image.decoding='async';image.draggable=false;
      picture.append(image);
      if(card.id==='aam'){
        image.dataset.vehicle='uam';
        const drone=this.el('img');drone.alt='';drone.src=domainArt('drone');drone.decoding='async';
        drone.draggable=false;drone.dataset.vehicle='drone';picture.append(drone);
      }
      const name=this.el('span','domain-card__name'),line=this.el('span','domain-card__line'),state=this.el('span','adt-state domain-card__state');
      const action=this.el('span','domain-card__open');
      action.setAttribute('aria-hidden','true');
      node.append(picture,name,line,state,action);
      node.onclick=event=>this.press(index,event?.detail>0);
      this.ring.append(node);
      const dot=this.el('button','domain-dot');dot.type='button';
      dot.onclick=()=>{this.turnTo(index);this.front.node.focus?.({preventScroll:true});};
      this.dots.append(dot);
      Object.assign(node,{parts:{name,line,state,dot,action}});
      this.nodes.set(card.id,node);
    });
    // The question asked before a change of domain closes the work of another one. It floats
    // over the cards, in front of the one it is about; nothing on the screen moves for it
    // (the operator, 2026-11-19: the cards must not rise to make room for it below).
    const question=this.question=this.el('div','domain-confirm');
    question.hidden=true;question.setAttribute('role','alertdialog');question.setAttribute('aria-labelledby','domain-confirm-title');
    this.questionTitle=this.el('p','domain-confirm__title');this.questionTitle.id='domain-confirm-title';
    this.questionLine=this.el('p','domain-confirm__line');this.questionLine.id='domain-confirm-line';
    question.setAttribute('aria-describedby',this.questionLine.id);
    const actions=this.el('div','domain-confirm__actions');
    this.questionYes=this.el('button','adt-btn adt-btn--primary adt-btn--s domain-confirm__yes');this.questionYes.type='button';
    this.questionNo=this.el('button','adt-btn adt-btn--s domain-confirm__no');this.questionNo.type='button';
    this.questionYes.onclick=()=>{const card=this.allCards.find(item=>item.id===this.asking);if(card)this.depart(card);};
    this.questionNo.onclick=()=>this.dismiss({focus:true});
    actions.append(this.questionYes,this.questionNo);
    question.append(this.questionTitle,this.questionLine,actions);
    ring.append(this.arrows.previous,this.ring,this.arrows.next,question);
    if(this.subcards.length){
      const row=this.row=this.el('div','aam-choices');
      // The shell restores focus on page entry, even on a touch screen. Only a
      // deliberate navigation key starts a focus preview. Pointer movement takes it back.
      this.previewKeys=event=>{
        if(this.active&&['Tab','ArrowLeft','ArrowRight','Home','End','Enter',' '].includes(event.key))row.dataset.keyboard='';
      };
      this.root.addEventListener?.('keydown',this.previewKeys,true);
      row.onpointermove=row.onpointerdown=()=>{if('keyboard' in row.dataset)delete row.dataset.keyboard;};
      for(const card of this.subcards){
        const button=this.el('button','aam-choice');
        button.type='button';button.dataset.domain=card.id;
        const picture=this.el('span','aam-choice__art'),image=this.el('img');
        image.alt='';image.src=cardArt(card);image.decoding='async';image.draggable=false;picture.append(image);
        if(card.id==='flight_design'){
          const drawing=this.document.querySelector?.('#kp2-drafting')?.content;
          if(drawing)picture.append(drawing.cloneNode(true));
        }
        const name=this.el('span','aam-choice__name'),line=this.el('span','aam-choice__line');
        const arrow=this.el('span','aam-choice__arrow');arrow.innerHTML=chevron('next');
        button.parts={name,line};button.append(picture,name,line,arrow);
        button.onclick=()=>this.chooseCard(card);
        row.append(button);this.choices.set(card.id,button);
      }
      ring.append(row);
    }
    stage.append(this.title,ring,this.dots);
    if(this.subcards.length&&this.onResearch){
      // 연구실, beside the three cards and behind its number (shell/research_access.js).
      this.lab=this.el('button','task-button task-button--gallery aam-lab');
      this.lab.type='button';this.lab.setAttribute('data-sound','ui.tab');
      this.labName=this.el('span');
      this.lab.innerHTML=iconSvg('lab',{size:18,className:'adt-icon'});this.lab.append(this.labName);
      this.lab.onclick=()=>{if(!this.departing&&!this.asking)this.onResearch();};
      this.title.after?.(this.lab);
    }
    stage.addEventListener?.('keydown',this.keys);
    const main=this.root.querySelector('.home-main'),picker=this.root.querySelector('.home-picker');
    if(picker)picker.before(stage);else main.append(stage);
    // With the list of solutions: the way back up, and the domain the list is of. The way back
    // is a key hint at the top left beside the logo, as on a selection screen (2026-11-19, the
    // operator's choice); its key is shown while Escape does the same. The header holds every
    // domain's picture and name; the stylesheet shows the one home lists
    // (#home[data-home-domain]), so it is right whichever way home was reached.
    const heading=this.root.querySelector('.home-heading');
    if(heading){
      const back=this.back=this.el('button','domain-back');
      back.type='button';back.setAttribute('data-sound','ui.close');
      const key=this.el('kbd','domain-back__key');key.textContent='Esc';key.setAttribute('aria-hidden','true');
      const arrow=this.el('span','domain-back__arrow');arrow.innerHTML=chevron('previous');
      this.backLabel=this.el('span','domain-back__label');
      back.append(key,arrow,this.backLabel);
      // One way back for the whole of home (2026-11-29, ADR 20261129): from a solution's modes the same pill goes
      // up to the solutions, pressing the home screen's own control so its transition and focus stay its own.
      back.onclick=()=>{
        if(this.active&&this.branch){this.setAamTask(null,true);return;}
        if(this.atModes)this.root.querySelector('[data-home-back]')?.click();else this.goBack();
      };
      const Observer=this.document.defaultView?.MutationObserver;
      if(Observer){this.levelWatch=new Observer(()=>this.paintBack());this.levelWatch.observe(this.root,{attributes:true,attributeFilter:['data-level','data-picking','data-home-domain']});}
      const spacer=this.root.querySelector('.home-top__spacer'),first=heading.children[0];
      if(spacer)spacer.before(back);else if(first)first.before(back);else heading.append(back);
      const hero=this.hero=this.el('div','domain-hero');
      const pictures=this.el('span','domain-hero__art'),names=this.el('span','domain-hero__names');
      this.heroNames=new Map();
      for(const card of this.allCards){
        const image=this.el('img');image.src=domainArt(card.id);image.alt='';image.decoding='async';image.draggable=false;
        image.dataset.domain=card.id;image.style.setProperty('--tone',card.tone);pictures.append(image);
        const name=this.el('span','domain-hero__name');name.dataset.domain=card.id;names.append(name);
        this.heroNames.set(card.id,name);
      }
      hero.append(pictures,names);
      const title=heading.querySelector('.home-title');
      if(title)title.before(hero);else heading.append(hero);
    }
    // Capture: the home screen's own handler runs after this one and must still see the event.
    this.root.addEventListener?.('cancel',this.cancel,true);
    this.root.addEventListener?.('close',this.closed);
    this.root.querySelector('[data-home-languages]')?.addEventListener?.('click',this.relabel);
  }
  render(){
    if(!this.stage)return;
    const words=this.words,language=this.language(),count=this.cards.length,front=this.frontIndex,catalog=this.catalog();
    this.title.textContent=this.branch?shellWords[language==='en'?'en':'ko'].domains.aam:words.title;this.stage.setAttribute('aria-label',this.title.textContent);
    for(const card of this.subcards){
      const node=this.choices.get(card.id);
      node.parts.name.textContent=this.label(card);
      node.disabled=domainState(catalog,card.id)!=='ready';
      node.parts.line.textContent=node.disabled?words.planned:card.line[language]??card.line.ko;
      const hero=this.heroNames?.get(card.id);
      if(hero)hero.textContent=card.id==='uam'?'Advanced Air Mobility':this.label(card);
    }
    if(this.labName){
      this.labName.textContent=shellWords[language==='en'?'en':'ko'].domains.flight_lab;
      this.lab.hidden=domainState(catalog,'flight_lab')!=='ready';
    }
    this.dots.setAttribute('aria-label',words.title);
    for(const side of ['previous','next']){this.arrows[side].setAttribute('aria-label',words[side]);this.arrows[side].title=words[side];}
    this.paintBack();
    this.ring.style.setProperty('--domain-turn',String(this.turn));
    this.cards.forEach((card,index)=>{
      const node=this.nodes.get(card.id),{name,line,state,dot,action}=node.parts;
      const availability=domainState(catalog,card.id),slot=slotOf(index,front,count),label=this.label(card);
      node.dataset.slot=slot;node.dataset.state=availability;
      if(name.textContent!==label)name.textContent=label;
      const description=card.line[language]??card.line.ko;
      if(line.textContent!==description)line.textContent=description;
      state.dataset.state=availability;
      if(action.textContent!==words.open)action.textContent=words.open;
      if(slot==='front')node.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight Enter');
      else node.removeAttribute('aria-keyshortcuts');
      if(state.textContent!==words[availability])state.textContent=words[availability];
      node.tabIndex=slot==='front'?0:-1;
      // A rear card can win hit-testing in a 3D stack even while the front card covers it.
      node.inert=slot==='back';
      if(slot==='front')node.setAttribute('aria-current','true');else node.removeAttribute('aria-current');
      // In front and not ready it still takes focus and says so; it only does not open.
      if(slot==='front'&&availability!=='ready')node.setAttribute('aria-disabled','true');else node.removeAttribute('aria-disabled');
      node.setAttribute('aria-label',`${label}. ${line.textContent}. ${state.textContent}`+(slot==='front'&&availability==='ready'?'. '+words.open:''));
      if(dot.textContent!==label)dot.textContent=label;
      dot.setAttribute('aria-label',label);dot.setAttribute('aria-pressed',String(slot==='front'));
      const heroName=this.heroNames?.get(card.id);
      const category={uam:'Advanced air mobility',drone:'Flight training',satellite:'Space'}[card.id]??label;
      if(heroName&&heroName.textContent!==category)heroName.textContent=category;
    });
    this.questionYes.textContent=words.switchYes;this.questionNo.textContent=words.switchNo;
    const asked=this.allCards.find(card=>card.id===this.asking);
    if(asked)this.questionTitle.textContent=words.switchTitle(this.label(asked));
  }
  turnBy(step){
    if(this.departing)return;
    if(this.asking)this.dismiss();
    this.turn+=step;this.render();
  }
  // The short way round to a given card.
  turnTo(index){
    const count=this.cards.length,ahead=((index-this.frontIndex)%count+count)%count;
    this.turnBy(ahead*2>count?ahead-count:ahead);
  }
  // A card at the side comes to the front; the one in front opens, if it can. Opening one
  // that closes another domain's work asks first.
  press(index,pointer=false){
    if(this.departing)return false;
    if(index!==this.frontIndex){this.turnTo(index);this.nodes.get(this.cards[index].id).focus?.({preventScroll:true});return false;}
    const {card,state}=this.front;
    if(state!=='ready')return false;
    if(card.id==='aam'){this.setAamTask(AAM_CARDS[0].id,true,pointer);return true;}
    return this.chooseCard(card);
  }
  setAamTask(domain,animate=false,pointer=false){
    if(!this.row)return;
    const update=()=>{
      if(!this.stage)return;
      this.branch=domain;
      if(!domain)delete this.row.dataset.keyboard;
      if(domain)this.stage.dataset.aam='true';else delete this.stage.dataset.aam;
      for(const [id,card] of this.choices)card.dataset.chosen=String(id===domain);
      this.render();
      if(animate){
        this.root.scrollTop=0;
        this.onShow(domain?'aam':undefined);
        // Pointer entry lands over the middle card. Keep the heading in the keyboard
        // navigation path without drawing another selected card under the pointer.
        if(pointer){
          this.title.tabIndex=-1;
          this.title.focus?.({preventScroll:true});
        }else this.focusFront();
      }
    };
    if(!animate){update();return;}
    soundCue(domain?'trn.enter':'trn.leave',{},this.document);
    this.transition(this.document,domain?'aam-open':'aam-close',update);
  }
  focusFront(){
    const target=this.branch?this.choices.get(this.branch):this.front.node;
    (target?.disabled?[...this.choices.values()].find(c=>!c.disabled):target)?.focus?.({preventScroll:true});
  }
  chooseCard(card){
    if(this.departing||this.asking||domainState(this.catalog(),card.id)!=='ready')return false;
    if(this.branch)this.setAamTask(card.id);
    const question=card.beside?null:this.confirmSwitch(card.id);
    if(question){this.ask(card,question);return false;}
    this.enter(card);
    return true;
  }
  // The card carries itself into its domain's solutions: picture and name to the header,
  // glass into the row of solutions, which then rise in turn. With a domain to prepare, it
  // opens over the whole screen first and the solutions arrive from there once it is ready.
  enter(card){
    this.dismiss();
    if(typeof this.prepareDomain!=='function'){
      this.transition(this.document,'entering',()=>{
        this.onEnter(card.id);
        riseCards(this.root,{setTimer:this.setTimer,clearTimer:this.clearTimer});
      });
      return Promise.resolve(true);
    }
    if(this.departing)return Promise.resolve(false);
    this.departing=true;
    const since=this.now(),stage=arrivalStage(this.document,{domain:card.id,label:this.label(card),art:cardArt(card),tone:card.tone});
    stage.dataset.loading='domain';
    const opened=this.transition(this.document,'departing',()=>{this.root.append(stage);this.root.dataset.departing='true';});
    const ready=Promise.resolve().then(()=>this.prepareDomain(card.id,stage,{since,expanded:opened.finished})).catch(()=>null);
    return Promise.all([opened.finished,ready]).then(()=>{
      const moved=this.transition(this.document,'arriving',()=>{
        stage.remove();delete this.root.dataset.departing;
        // onEnter moves focus into the solution list. It cannot do that while the shell is hidden.
        this.onEnter(card.id);
        riseCards(this.root,{setTimer:this.setTimer,clearTimer:this.clearTimer});
      });
      return Promise.resolve(moved.finished);
    }).finally(()=>{this.departing=false;stage.remove();delete this.root.dataset.departing;}).then(()=>true);
  }
  ask(card,question){
    this.asking=card.id;
    this.questionLine.textContent=question;
    this.question.hidden=false;this.stage.dataset.asking='true';
    this.render();
    this.questionYes.focus?.({preventScroll:true});
  }
  dismiss({focus=false}={}){
    if(!this.asking)return;
    this.asking=null;
    if(this.question)this.question.hidden=true;
    if(this.stage)delete this.stage.dataset.asking;
    if(focus)this.focusFront();
  }
  // The card opens over the whole screen, the arrival is remembered for the page that opens
  // next, and that page is asked for. The next page draws the same screen first, so the
  // change of page is not seen as one (index.html, #domain-arrival).
  depart(card){
    if(this.departing)return Promise.resolve(false);
    this.departing=true;
    const details={domain:card.id,label:this.label(card),art:cardArt(card),tone:card.tone};
    const stage=arrivalStage(this.document,details);
    const moved=this.transition(this.document,'departing',()=>{
      this.dismiss();
      this.root.append(stage);this.root.dataset.departing='true';
    });
    return Promise.resolve(moved.finished).then(()=>{
      rememberArrival(this.storage,details);
      this.onSwitch(card.id);
      return true;
    });
  }
  // From the list of solutions back up to the domains: the header's picture and name fly
  // back into the card, which gathers the solutions back into itself.
  goBack(){
    const domain=this.current();
    if(!this.root.open||this.active){this.show({domain});return;}
    if(this.stage)this.stage.dataset.instant='true';
    const moved=this.transition(this.document,'leaving',()=>this.show({domain},{quiet:true}));
    Promise.resolve(moved.finished).then(()=>{if(this.stage)delete this.stage.dataset.instant;});
  }
  show({domain}={},{quiet=false}={}){
    this.mount();
    if(this.root.dataset.catalogError){this.hide();return;}
    const fresh=!this.active;
    // AAM itself and 연구실, which has no card, lead to the three cards as well.
    const branch=!this.subcards.length?null:this.subcards.some(c=>c.id===domain)?domain:
      domain==='aam'||isAam(domain)?this.subcards[0].id:null;
    this.setAamTask(branch);
    const index=this.cards.findIndex(card=>card.id===(branch?'aam':domain));
    if(index>=0)this.turnTo(index);
    this.root.dataset.picking='domain';
    this.root.setAttribute('aria-labelledby',this.title.id);
    this.render();this.onShow(branch?'aam':undefined);
    if(this.root.open)this.focusFront();
    // Shown afresh, not carried back by a card: the cards gather into their ring.
    if(fresh&&!quiet){
      if(this.arrivalTimer!==null)this.clearTimer(this.arrivalTimer);
      this.root.dataset.ringArrival='true';
      this.arrivalTimer=this.setTimer(()=>{delete this.root.dataset.ringArrival;this.arrivalTimer=null;},RING_ARRIVAL_MS);
    }
  }
  hide(){delete this.root.dataset.picking;this.root.setAttribute('aria-labelledby','home-title');}
  get atModes(){return this.root.dataset.level==='modes';}
  // The pill names where it goes: the three cards of AAM from a list of one of them, the solutions from the cards and
  // from another field's list, the list from a solution's modes.
  paintBack(){
    if(!this.back)return;
    const words=this.words,list=!this.active&&this.subcards.length&&isAam(this.current());
    const [name,label]=this.atModes&&!this.active?[words.backSolutions,words.backSolutionsLabel]:
      list?[words.backAam,words.backAamLabel]:[words.back,words.backLabel];
    if(this.backLabel.textContent!==name)this.backLabel.textContent=name;
    this.back.setAttribute('aria-label',label);this.back.title=label;
  }
  destroy(){
    this.dismiss();this.hide();
    if(this.arrivalTimer!==null)this.clearTimer(this.arrivalTimer);
    this.root.removeEventListener?.('cancel',this.cancel,true);
    this.root.removeEventListener?.('close',this.closed);
    this.root.querySelector('[data-home-languages]')?.removeEventListener?.('click',this.relabel);
    this.levelWatch?.disconnect();this.levelWatch=null;
    this.stage?.remove();this.back?.remove();this.hero?.remove();this.stage=null;this.back=null;this.hero=null;this.nodes=new Map();
    if(this.previewKeys)this.root.removeEventListener?.('keydown',this.previewKeys,true);
    this.row=null;this.lab=null;this.labName=null;this.choices.clear();
  }
}
