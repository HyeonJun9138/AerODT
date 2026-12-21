// Putting AerODT on the device, so it opens from an icon without the browser around it (2026-12-16 user request:
// "홈 화면에 추가 ... 윈도우에서는 바로가기 만드는 걸로"). No page may add itself to a home screen or a desktop: the browser's
// own window does it, after a press. So this asks for what the browser at hand offers, in this order:
//
//   prompt    the browser has said it can install the page (Chrome, Edge, Samsung Internet on a secure address:
//             https, or this computer's own 127.0.0.1). Its install window is opened; on Windows that makes the
//             shortcut and the app's own window.
//   ios       an iPhone or iPad. Only Safari's share sheet is sure to add to the home screen: the presses are
//             shown as Safari shows them (install_guide.js), from opening the page in Safari.
//   android   an Android browser that has offered nothing (a plain http address): the presses of its menu, likewise.
//             What they make there is a bookmark on the home screen that opens in a tab, address bar and all: an
//             Android browser installs a page, to open without the browser around it, only from a secure address
//             (2026-12-16 user report: "추가해도 주소창이 뜨는 곳으로 연결", "설치도 안된다고 뜨고"). So the phrase beside
//             the control promises no whole screen there (`whyHome`), the presses name the bookmark (install_guide.js
//             chrome_http), and the whole screen is the sidebar's 전체 화면 (shell/full_screen.js).
//   shortcut  a Windows browser that has offered nothing (a plain http address on another computer): a small page
//             that opens this address is handed over, to keep on the desktop. Not an Internet shortcut (.url):
//             Chrome and Edge rename one they download to `.download`, which opens nothing (checked 2026-12-16).
//   null      already opened from its icon, or nothing this browser can do.
//
// Samsung Internet's install window is one of three the phone shows, the last a stop by Google Play Protect: there
// the presses are shown first and the window opened from under them (`guided`). What is shown is one sheet
// (`sheet`): AerODT 설치 안내, whose phone it is for, the presses, and the icon's arrival; its first step is the
// browser to be in, with the link that opens this page there for a visitor who is in another (`openers`).
//
// The page is described for all of them by /static/manifest.json and the head of index.html (name, icons, standalone).
// `why`, `whyHome` and `whyShortcut` stand beside the control on the login screen (hosting/install.js): what it is
// for, in a phrase, and only what this device will in fact get (HomeInstall.why).
import {GUIDE_WORDS,guideVariant,guideSteps,guideFrame} from './install_guide.js';

export const INSTALL_WORDS=Object.freeze({
  ko:Object.freeze({home:'홈 화면에 추가',shortcut:'바로가기 만들기',close:'닫기',
    why:'전체 화면으로 더 쾌적한 사용',whyHome:'홈 화면에서 바로 실행',whyShortcut:'바탕 화면에서 바로 실행',
    openSamsung:'브라우저로 열기',openSafari:'Safari로 열기'}),
  en:Object.freeze({home:'Add to Home Screen',shortcut:'Create shortcut',close:'Close',
    why:'Full screen, without the browser around it',whyHome:'One press from the home screen',whyShortcut:'One press from the desktop',
    openSamsung:'Open in Samsung Internet',openSafari:'Open in Safari'}),
});
export const SHORTCUT_NAME='AerODT.html';

// Which kind of device the browser says it is: 'ios' | 'android' | 'windows' | 'other'.
export function installPlatform(window=globalThis){
  const nav=window?.navigator,agent=String(nav?.userAgent??''),platform=String(nav?.platform??'');
  // An iPad asking for the desktop site calls itself a Mac; no Mac has a touch screen.
  if(/iPhone|iPad|iPod/.test(agent)||(/^Mac/.test(platform)&&(nav?.maxTouchPoints??0)>1))return 'ios';
  if(/Android/.test(agent))return 'android';
  if(/Windows/.test(agent)||/^Win/.test(platform))return 'windows';
  return 'other';
}
// Opened from its icon already: nothing to add.
export function openedAsApp(window=globalThis){
  const matches=query=>{try{return Boolean(window?.matchMedia?.(query)?.matches);}catch{return false;}};
  return window?.navigator?.standalone===true||matches('(display-mode: standalone)')||matches('(display-mode: fullscreen)');
}
// A page that goes straight to an address: opened from the desktop, it opens the app in the browser.
export function shortcutPage(address){
  const safe=String(address).replace(/[&<>"']/g,mark=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[mark]);
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>AerODT</title>`+
    `<meta http-equiv="refresh" content="0;url=${safe}"></head><body><a href="${safe}">AerODT</a></body></html>\n`;
}

export class HomeInstall{
  // onChange(): what can be offered has changed (the browser's offer arrived, the app was installed).
  constructor({window=globalThis.window,document=globalThis.document,onChange=()=>{}}={}){
    Object.assign(this,{window,document,onChange});
    this.platform=installPlatform(window);this.offer=null;this.done=openedAsApp(window);
    // Whose controls the presses are drawn as: Safari old or new, another iPhone browser, Chrome, Samsung Internet,
    // or a page opened inside another app (install_guide.js); in Chrome, whether it can install from this address.
    this.variant=guideVariant(this.platform,window?.navigator?.userAgent,this.opensAlone);
    // Whose phone it is, where the browser keeps the model out of its name (Chrome): asked for, it comes a moment later.
    this.model='';
    try{window?.navigator?.userAgentData?.getHighEntropyValues?.(['model'])?.then?.(values=>{
      this.model=String(values?.model??'');if(this.model)this.onChange();},()=>{});}catch{}
    // The browser's offer comes once, soon after the page has loaded: it is kept until it is asked for.
    this.offered=event=>{event.preventDefault?.();this.offer=event;this.onChange();};
    this.installed=()=>{this.done=true;this.offer=null;this.onChange();};
    window?.addEventListener?.('beforeinstallprompt',this.offered);
    window?.addEventListener?.('appinstalled',this.installed);
  }
  get kind(){
    if(this.done)return null;
    if(this.offer)return 'prompt';
    if(this.platform==='ios')return 'ios';
    if(this.platform==='android')return 'android';
    if(this.platform==='windows')return 'shortcut';
    return null;
  }
  // Whether the icon opens the page without the browser around it. An iPhone or iPad does that from any address; any
  // other browser only for a page it can install, which takes a secure address (https, or this computer's own).
  get opensAlone(){return this.platform==='ios'||this.window?.isSecureContext===true;}
  // The row's name: a home screen on a phone or tablet, a shortcut on a computer.
  label(language='ko'){
    const words=INSTALL_WORDS[language]??INSTALL_WORDS.ko;
    return this.platform==='ios'||this.platform==='android'?words.home:words.shortcut;
  }
  // What it is for, in a phrase, beside the control: never a whole screen the device will not give.
  why(language='ko'){
    const words=INSTALL_WORDS[language]??INSTALL_WORDS.ko;
    if(this.platform!=='ios'&&this.platform!=='android')return words.whyShortcut;
    return this.opensAlone?words.why:words.whyHome;
  }
  // A Galaxy phone, as far as the browser tells: its own browser, or a model name of Samsung's.
  get galaxy(){return /SamsungBrowser|\bSAMSUNG\b|\bSM-[A-Z0-9]/i.test(`${this.window?.navigator?.userAgent??''} ${this.model}`);}
  // Which presses are shown (install_guide.js GUIDE_STEPS), or null where one press on the browser's own window is all.
  //   an iPhone or iPad   Safari's, by the bar that Safari has (공유 behind ⋯ from 26), whatever browser the
  //                       visitor is in: the first step is to be in Safari.
  //   Samsung Internet    its install window and the two windows after it, where it has offered one (`guided`);
  //                       its menu otherwise.
  //   another Android browser that has offered nothing: on a Galaxy phone the same guide, starting from 브라우저;
  //                       on a phone not known to be one, that browser's own menu.
  get guide(){
    if(this.done)return null;
    if(this.platform==='ios'){
      const agent=String(this.window?.navigator?.userAgent??'');
      // Safari freezes the system version it reports and gives its own; a browser that is not Safari gives the system's.
      const version=Number(agent.match(/Version\/(\d+)/)?.[1]??agent.match(/ OS (\d+)_/)?.[1]);
      return version>=26?'iphone26':'iphone';
    }
    if(this.platform!=='android')return null;
    if(this.variant==='samsung')return this.offer?'galaxy':'samsung';
    if(this.offer)return null;
    return this.galaxy?'galaxy':this.variant;
  }
  // The presses, in order: [{picture, name, label, note, opener?}], the picture an SVG of the phone's own screen
  // (install_guide.js). Where the guide starts from another browser than this one, its first step carries the link
  // that opens the page there, and for a page inside another app's window, what to do if that app keeps it shut in.
  steps(language='ko'){
    const guide=this.guide,steps=guide?guideSteps(guide,language):[];
    if(!this.leads||!steps.length)return steps;
    const [opener]=this.openers(language);
    if(opener){
      steps[0].opener=opener;
      const inside={ios_inapp:'insideSafari',android_inapp:'insideBrowser'}[this.variant];
      if(inside)steps[0].note=(GUIDE_WORDS[language]??GUIDE_WORDS.ko)[inside];
    }
    return steps;
  }
  // An iPad, which says so or calls itself a Mac (installPlatform).
  get tablet(){return this.platform==='ios'&&!/iPhone|iPod/.test(String(this.window?.navigator?.userAgent??''));}
  // The guide starts from the browser to be in (its first step), not from this browser's own controls.
  get leads(){return ['galaxy','iphone','iphone26'].includes(this.guide);}
  // Samsung Internet's install window is followed by two more of the phone's own, the second of which stops a
  // visitor who has not been told which line to press: its windows are shown first, and the browser's window is
  // opened from the button at the guide's foot, named as the control the second step shows (`start`).
  get guided(){return this.kind==='prompt'&&this.variant==='samsung';}
  // The guide as a page shows it (install_guide.js guideNodes): {title, device, done, steps, openers, start}, or
  // null where there are no presses to show. `openers` are the links that stand apart from the steps.
  sheet(language='ko'){
    const guide=this.guide,frame=guide?guideFrame(guide,language,this.tablet):null;
    if(!frame)return null;
    const words=INSTALL_WORDS[language]??INSTALL_WORDS.ko;
    return {...frame,guide,steps:this.steps(language),openers:this.leads?[]:this.openers(language),start:this.guided?words.home:null};
  }
  // The browser of the phone that is sure to do it, one link away: on a Galaxy phone the one it comes with, 브라우저
  // (Samsung Internet), whose 홈 화면에 추가 the guide follows (2026-12-17, the user: "크롬이 아니라 브라우저로
  // 열어야"), offered to a visitor who arrived in another browser or inside another app's window; on an iPhone
  // Safari, whose share sheet is the one sure to carry 홈 화면에 추가. A press on a link is all a page may do: the
  // address is handed to that browser (an Android intent, which stays on this page where that browser is not
  // installed; Safari's own scheme), and it opens this same page.
  // [{id, label, href}]
  openers(language='ko'){
    const words=INSTALL_WORDS[language]??INSTALL_WORDS.ko,location=this.window?.location;
    const address=String(location?.href??`${location?.origin??''}/`).replace(/#.*$/,''),parts=address.match(/^(https?):\/\/(.+)$/);
    if(this.done||!parts)return [];
    if(this.platform==='android'&&this.variant!=='samsung'&&!this.offer)
      return [{id:'samsung',label:words.openSamsung,href:`intent://${parts[2]}#Intent;scheme=${parts[1]};`+
        `package=com.sec.android.app.sbrowser;S.browser_fallback_url=${encodeURIComponent(address)};end`}];
    if(this.platform==='ios'&&(this.variant==='ios_inapp'||this.variant==='ios_other'))
      return [{id:'safari',label:words.openSafari,href:`x-safari-${address}`}];
    return [];
  }
  // Does what the kind can do. Answers 'steps' when the presses are the visitor's own to make, 'installed',
  // 'dismissed', 'shortcut', or null when there was nothing to do.
  async run(){
    const kind=this.kind;
    if(this.guide)return 'steps';
    return this.start();
  }
  // Opens the browser's own install window, or hands over the shortcut: what `run` does where nothing is shown first.
  async start(){
    const kind=this.kind;
    if(kind==='prompt'){
      const offer=this.offer;
      // A browser's offer can be asked for once.
      this.offer=null;
      try{
        await offer.prompt();
        const choice=await offer.userChoice;
        if(choice?.outcome==='accepted')this.done=true;
      }catch{}
      this.onChange();
      return this.done?'installed':'dismissed';
    }
    if(kind==='shortcut'){this.saveShortcut();return 'shortcut';}
    return null;
  }
  // Hands the visitor a page that opens this address; where it is kept is the browser's and theirs to say.
  saveShortcut(){
    const {window,document}=this,address=`${window?.location?.origin??''}/`;
    const blob=new window.Blob([shortcutPage(address)],{type:'text/html'});
    const url=window.URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download=SHORTCUT_NAME;link.hidden=true;
    document.body.append(link);link.click();link.remove();
    window.setTimeout?.(()=>window.URL.revokeObjectURL(url),4000);
  }
  destroy(){
    this.window?.removeEventListener?.('beforeinstallprompt',this.offered);
    this.window?.removeEventListener?.('appinstalled',this.installed);
  }
}
