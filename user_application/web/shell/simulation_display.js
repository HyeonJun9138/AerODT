// The flight button and the sidebar operate the same browser fullscreen.
// Keep the normal workspace layout and its existing canvas in both states.
import {iconSvg} from './icons.js';
import {LANGUAGE_EVENT,readHomeLanguage} from './home_language.js';

export const DISPLAY_ACTIONS = Object.freeze({
  enter:{icon:'expand', ko:['전체 화면','전체 화면으로 보기'], en:['Full screen','Enter full screen']},
  native:{icon:'contract', ko:['전체 화면 종료','전체 화면 종료 (Esc)'], en:['Exit full screen','Exit full screen (Esc)']},
  unavailable:{icon:'expand', ko:['전체 화면 사용 불가','이 브라우저에서는 전체 화면을 사용할 수 없습니다.'],
    en:['Full screen unavailable','This browser does not allow full screen.']},
  retry:{icon:'expand', ko:['전체 화면 다시 시도','전체 화면을 열 수 없습니다. 다시 시도하세요.'],
    en:['Retry full screen','Could not enter full screen. Try again.']},
});

export class SimulationDisplay {
  constructor(document,host) {
    this.document=document;
    this.language=readHomeLanguage();
    const button=this.button=document.createElement('button');
    button.type='button';
    button.className='adt-btn adt-btn--quiet adt-icon-btn sim-screen';
    button.onclick=()=>this.active?this.exit():this.enter();
    this.languageChanged=event=>{this.language=event.detail?.language==='en'?'en':'ko';this.paint();};
    this.changed=()=>{
      const restore=this.ownsScreen&&!this.active;
      if(!this.active)this.ownsScreen=false;
      this.retry=false;
      this.paint();
      if(restore)this.button.focus({preventScroll:true});
    };
    this.escape=event=>{
      if(event.key!=='Escape'||event.defaultPrevented||!this.active)return;
      if(event.target?.closest?.('details[data-escape-local][open]'))return;
      if(document.querySelector?.('dialog[open], [role="dialog"][aria-modal="true"]:not([hidden])'))return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void this.exit();
    };
    document.addEventListener?.('fullscreenchange',this.changed);
    document.addEventListener?.(LANGUAGE_EVENT,this.languageChanged);
    this.paint();
    host.append(button);
  }

  get active(){
    const d=this.document;
    return Boolean(d.fullscreenElement)&&d.fullscreenElement===d.documentElement;
  }

  paint(){
    const d=this.document,active=this.active;
    const available=d.fullscreenEnabled!==false&&typeof d.documentElement?.requestFullscreen==='function';
    const cmd=active?DISPLAY_ACTIONS.native:!available?DISPLAY_ACTIONS.unavailable:
      this.retry?DISPLAY_ACTIONS.retry:DISPLAY_ACTIONS.enter;
    const [label,title]=cmd[this.language];
    this.button.disabled=!active&&!available;
    this.button.setAttribute('aria-pressed',String(active));
    this.button.setAttribute('aria-label',label);
    this.button.title=title;
    this.button.innerHTML=iconSvg(cmd.icon,{size:18});
    if(active)d.addEventListener('keydown',this.escape,true);
    else d.removeEventListener?.('keydown',this.escape,true);
  }

  async enter(){
    const d=this.document;
    if(this.pending||this.disposed||d.fullscreenElement||this.button.disabled)return;
    this.pending=true;
    let granted=false;
    try{
      // The request must be issued during the original click or tap.
      await d.documentElement.requestFullscreen({navigationUI:'hide'});
      granted=this.active;
    }catch{/* A refusal leaves the normal workspace and the retry button in place. */}
    this.pending=false;
    if(this.disposed){
      if(granted)await d.exitFullscreen().catch(()=>{});
      return;
    }
    this.ownsScreen=granted;
    this.retry=!d.fullscreenElement;
    this.paint();
  }

  async exit(){
    if(!this.active||this.disposed)return;
    try{await this.document.exitFullscreen();}catch{/* The browser still owns the actual state. */}
    if(!this.disposed)this.changed();
  }

  destroy(){
    this.disposed=true;
    const d=this.document;
    d.removeEventListener?.('fullscreenchange',this.changed);
    d.removeEventListener?.(LANGUAGE_EVENT,this.languageChanged);
    d.removeEventListener?.('keydown',this.escape,true);
    if(this.ownsScreen&&this.active)void d.exitFullscreen().catch(()=>{});
    this.button.remove();
  }
}
