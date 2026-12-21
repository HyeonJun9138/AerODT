// 홈 화면에 추가 on the login screen (2026-12-16 user request: "시작 화면에 로그인 하는 화면에 넣으면 좋을 듯"): the first
// screen every visitor meets, and on the hosted server the only one that runs in the visitor's own browser (the
// workspace itself is drawn on the server). What can be done on this device is the shell's own module
// (shell/home_install.js, served to this public page as /account/home_install.js); this is its face here: one
// control under the form, what it is for in a phrase, and under it, where the phone's own windows do the adding
// (an iPhone's share sheet, Samsung Internet's install window and the stop Google Play Protect puts after it), the
// guide: AerODT 설치 안내, whose phone it is for, each press numbered with its picture and its sentence, and the
// icon's arrival at the foot (shell/install_guide.js guideNodes, the same nodes the sidebar's card shows). Its first
// step carries the link that hands the page to the phone's own browser (브라우저로 열기, Safari로 열기) where the
// visitor is in another; where the browser's window is opened from here, the guide ends in the button that opens it.
// Opened from its icon already, or where nothing can be done, nothing shows.
import {HomeInstall} from './home_install.js';
import {guideNodes} from './install_guide.js';

// The control's own mark, as the shell draws it (shell/icons.js): the page is public and brings its own.
const MARKS={
  add_home:'<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>',
  external:'<path d="M14 4.5h5.5V10M19.5 4.5 11 13"/><path d="M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4"/>',
};
const mark=name=>`<svg class="install__mark" viewBox="0 0 24 24" aria-hidden="true">${MARKS[name]??''}</svg>`;
const make=(tag,name,text)=>{const node=document.createElement(tag);node.className=name;if(text!=null)node.textContent=text;return node;};

const host=document.getElementById('install');
// Only where the visitor signs in: the other account pages are a step on the way to it.
if(host&&document.querySelector('input[name="username"]')){
  const button=make('button','install__add');button.type='button';
  const why=make('p','install__why');
  const guide=make('div','install__guide');guide.hidden=true;
  host.append(button,why,guide);
  const paint=()=>{
    const kind=install.kind;
    host.hidden=!kind;
    if(!kind)return;
    const handheld=['ios','android'].includes(install.platform),sheet=install.sheet('ko');
    button.innerHTML=mark(handheld?'add_home':'external');button.append(install.label('ko'));
    // Only what this device will get: an Android browser on a plain http address makes a bookmark, not a whole screen.
    why.textContent=install.why('ko');
    if(sheet)button.setAttribute('aria-expanded',String(!guide.hidden));
    else{button.removeAttribute('aria-expanded');guide.hidden=true;}
    guide.replaceChildren(...(sheet?guideNodes(document,sheet,{prefix:'install',icon:'/account/app-icon-192.png',onStart:()=>void install.start()}):[]));
  };
  const install=new HomeInstall({window,document,onChange:()=>paint()});
  button.addEventListener('click',async()=>{
    if(install.guide){
      guide.hidden=!guide.hidden;button.setAttribute('aria-expanded',String(!guide.hidden));
      // The guide opens below the fold of a phone: it is brought into sight.
      if(!guide.hidden)guide.scrollIntoView({block:'start',behavior:'smooth'});
      return;
    }
    await install.run();
  });
  paint();
}
