// 전체 화면 in a phone browser's tab (2026-12-16 user report: on an Android phone the icon added to the home screen
// "opens where the address bar shows", and the browser says the page cannot be installed). An Android browser opens a
// page from its icon without the browser around it only when it could install the page, and that takes a secure
// address (https): from the plain http address the server is reached at, 홈 화면에 추가 makes a bookmark that opens in
// a tab, and nothing a page says of itself changes that (shell/home_install.js). What a page can do there is ask the
// browser for the whole screen (the Fullscreen API, which needs no secure address): the address bar and the system's
// bars leave until the visitor swipes them back.
//
//   the row   the sidebar's foot carries 전체 화면 in an Android browser's tab (shell/app_sidebar.js). An iPhone gives
//             a page no such thing and gets the whole screen from its home screen icon; a computer has F11.
//   kept      the choice is the visitor's and is remembered in the browser. A browser gives the whole screen only in
//             answer to a press, never while a page loads, so the next time the page is opened the first press
//             anywhere takes it again: one press from the icon, as an app.
//   left      leaving it by the phone's own gesture is respected for as long as the page stays open. Only the row
//             changes what is remembered.
//
// The whole screen is the document's own (document.documentElement), the one the scenes' 전체 화면 button asks for
// (shell/simulation_display.js). Both buttons follow the browser's state.
import {installPlatform,openedAsApp} from './home_install.js';

export const FULL_SCREEN_KEY='aerodt.shell.fullScreen';
export const FULL_SCREEN_WORDS=Object.freeze({
  ko:Object.freeze({enter:'전체 화면',exit:'전체 화면 종료'}),
  en:Object.freeze({enter:'Full screen',exit:'Exit full screen'}),
});
// A press that is not answered with the whole screen: one that writes (the keyboard is on its way up), and one on a
// control that asks for the screen itself (the scenes' 전체 화면, a display's 화면 가득 보기).
const WRITES='input,textarea,select,[contenteditable]:not([contenteditable="false"])';
const ASKS_ITSELF='.sim-screen,[data-own-screen]';
// How many refusals end the asking: a window that never gives the screen (a page inside another app) is left alone.
const REFUSALS=3;

function read(storage){try{return storage?.getItem?.(FULL_SCREEN_KEY)==='on';}catch{return false;}}
function write(storage,on){
  try{if(on)storage?.setItem?.(FULL_SCREEN_KEY,'on');else storage?.removeItem?.(FULL_SCREEN_KEY);}catch{}
}

// The one of the page: made with the menu (account_menu.js), so that the first press can take the screen again.
const pages=new WeakMap();
export function fullScreenOf(document=globalThis.document){
  const window=document?.defaultView;
  if(!window)return null;
  if(!pages.has(document)){let storage=null;try{storage=window.localStorage;}catch{}pages.set(document,new FullScreen({window,document,storage}));}
  return pages.get(document);
}

export class FullScreen{
  // onChange(): the page took the whole screen or gave it back, by the row or by the phone's own gesture.
  constructor({window=globalThis.window,document=globalThis.document,storage=null,onChange=()=>{}}={}){
    Object.assign(this,{window,document,storage,onChange});
    this.platform=installPlatform(window);this.asking=false;this.armed=false;this.refused=0;
    // Asked once, as the page opens: a browser also calls a tab that was given the whole screen "fullscreen".
    this.app=openedAsApp(window);
    this.changed=()=>{
      // The flight button can answer the first press itself. A later exit
      // must not be undone by the next tap in the scene.
      if(this.active)this.disarm();
      this.onChange();
    };
    this.pressed=event=>this.answer(event);
    document?.addEventListener?.('fullscreenchange',this.changed);
    if(this.available&&this.kept)this.arm();
  }
  // An Android browser's tab that can be given the whole screen. Opened from its icon as an app, it has it already.
  get available(){
    const d=this.document;
    return this.platform==='android'&&!this.app&&d?.fullscreenEnabled===true&&
      typeof d.documentElement?.requestFullscreen==='function';
  }
  get active(){const d=this.document;return Boolean(d?.fullscreenElement)&&d.fullscreenElement===d.documentElement;}
  get kept(){return read(this.storage);}
  // The row says which way its press goes.
  label(language='ko'){return (FULL_SCREEN_WORDS[language]??FULL_SCREEN_WORDS.ko)[this.active?'exit':'enter'];}
  // The row's press: takes the whole screen or gives it back, and remembers which. Answers whether the page has it.
  async toggle(){
    if(!this.available||this.asking)return this.active;
    if(this.active){
      write(this.storage,false);this.disarm();
      try{await this.document.exitFullscreen();}catch{}
    }else{
      await this.ask();
      // Remembered only once the browser has given it: a refusal is not a choice.
      if(this.active){write(this.storage,true);this.disarm();}
    }
    this.onChange();
    return this.active;
  }
  // Asked in answer to a press; the system's navigation bar leaves with the address bar.
  async ask(){
    const d=this.document;
    if(this.asking||d.fullscreenElement)return;
    this.asking=true;
    try{await d.documentElement.requestFullscreen({navigationUI:'hide'});}catch{this.refused++;}
    this.asking=false;
  }
  // Kept from an earlier visit: the first press takes the whole screen again.
  arm(){
    if(this.armed)return;
    this.armed=true;this.refused=0;
    this.window?.addEventListener?.('pointerup',this.pressed,true);
    this.window?.addEventListener?.('click',this.pressed,true);
  }
  disarm(){
    if(!this.armed)return;
    this.armed=false;
    this.window?.removeEventListener?.('pointerup',this.pressed,true);
    this.window?.removeEventListener?.('click',this.pressed,true);
  }
  answer(event){
    if(!this.armed)return;
    if(!this.kept||this.refused>=REFUSALS){this.disarm();return;}
    const target=event?.target;
    if(target?.closest?.(WRITES)||target?.closest?.(ASKS_ITSELF))return;
    // A control's press is followed by its click: the control does its own work with the press first, and the whole
    // screen is asked for after it. The browser's leave to ask lasts some seconds after a press, not its instant.
    if(event?.type==='pointerup'&&target?.closest?.('button,a,summary,label,[role="button"],[role="tab"],[role="menuitem"]'))return;
    const after=()=>{
      const d=this.document;
      // The press opened another window, or something has the screen already (a scene, a display): not now.
      if(!this.armed||d.visibilityState==='hidden'||d.fullscreenElement)return;
      void this.ask().then(()=>{if(this.active){this.disarm();this.onChange();}});
    };
    if(typeof this.window?.setTimeout==='function')this.window.setTimeout(after,0);else after();
  }
  destroy(){
    this.disarm();
    this.document?.removeEventListener?.('fullscreenchange',this.changed);
  }
}
