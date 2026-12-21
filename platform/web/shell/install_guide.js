// 홈 화면에 추가, shown so it can be followed (2026-12-16 user request: "아이폰이면 그 안내 화면이 뜨게 ... 안드로이드도,
// 따라할 수 있게끔"). Only a browser's own controls can add a page to a home screen, and each browser keeps them in a
// different place, so the presses are drawn as that browser shows them: its bar with the control to press ringed, its
// list with the line to choose marked, its last sheet with the button to press filled. Small line pictures of the
// part of the screen that matters, not captures of anyone's screen: they read the same in both themes and on any phone.
//
// The guide is a sheet with a title (2026-12-17, the user's own sketch: AerODT 설치 안내, 삼성 갤럭시, each step a
// picture with its sentence beside it, the icon's arrival at the foot), and it starts from the browser that is sure
// to do it: on a Galaxy phone the one it comes with, 브라우저 (Samsung Internet; the user: "크롬이 아니라 브라우저로
// 열어야"), on an iPhone Safari (the user: "애플은 사파리로 열고, 공유, 홈 화면에 추가").
//
// Where each browser keeps it (checked 2026-12-16):
//   Safari 26 and later   the bar's ⋯, then 공유, then 홈 화면에 추가, then 추가. (With the bar set to show 공유 itself,
//                         the first press is not needed: the second picture is that control.)
//   Safari before 26      공유 in the bar, 홈 화면에 추가, 추가.
//   Chrome on Android     ⋮ by the address, 홈 화면에 추가 (named 설치 on some versions), then 추가 or 설치.
//                         From a plain http address it installs nothing and says so (2026-12-16 user report): the
//                         last press is 바로가기 만들기 where it asks which, then 추가 (chrome_http).
//   Samsung Internet      ≡ at the foot, 현재 페이지 추가, 홈 화면, 추가 (where it has offered no window of its own).
//   a page opened inside another app (KakaoTalk, Naver, Instagram, Facebook, Line): such a window cannot add
//                         anything; the page is opened in the phone's browser first.
//
// Samsung Internet with the browser's own install window (a secure address), as a visitor met it on 2026-12-17:
// the press opens a sheet, 앱스 화면에 이 웹페이지를 추가할까요, with 취소 and 추가; then Google Play Protect
// stops it with 안전하지 않은 앱 차단됨 (the package Samsung Internet makes is flagged as built for an older
// Android), where the wide 확인 cancels and the small line 무시하고 설치하기 is the way on. Those two windows
// are the phone's own and no page can press them, so they are drawn before the visitor meets them, the line
// to press marked (galaxy).
export const GUIDE_WORDS=Object.freeze({
  ko:Object.freeze({add:'홈 화면에 추가',confirm:'추가',
    menu:'메뉴',addOrInstall:'홈 화면에 추가 또는 설치',confirmAndroid:'추가 또는 설치',addPage:'현재 페이지 추가',homeScreen:'홈 화면',
    openBrowser:'다른 브라우저로 열기',confirmShortcut:'바로가기 만들기 또는 추가',
    ignoreInstall:'무시하고 설치하기',protectNote:'확인은 설치 취소',
    sheetQuestion:'앱스 화면에 웹페이지 추가',cancel:'취소',blocked:'안전하지 않은 앱 차단됨',ok:'확인',
    title:'AerODT 설치 안내',deviceGalaxy:'삼성 갤럭시',deviceIphone:'아이폰',deviceIpad:'아이패드',deviceAndroid:'안드로이드',
    useSamsung:'삼성 인터넷 (브라우저) 어플을 활용하여 접속',pressAdd:'하단 홈 화면에 추가 선택',pressConfirm:'확인 창에서 추가를 선택',
    pressIgnore:'차단 창에서 무시하고 설치하기 선택',doneApps:'앱스 화면에 AerODT 아이콘 추가 완료',doneHome:'홈 화면에 AerODT 아이콘 추가 완료',
    useSafari:'Safari 어플을 활용하여 접속',pressShare:'하단 공유 선택',pressMore:'하단 더 보기 선택',pressShareRow:'공유 선택',
    pressAddRow:'홈 화면에 추가 선택',pressAddTop:'오른쪽 위 추가 선택',browserName:'브라우저',loginWord:'로그인',
    insideSafari:'안 열리면 더 보기에서 Safari로 열기',insideBrowser:'안 열리면 메뉴에서 다른 브라우저로 열기'}),
  en:Object.freeze({add:'Add to Home Screen',confirm:'Add',
    menu:'Menu',addOrInstall:'Add to Home screen or Install',confirmAndroid:'Add or Install',addPage:'Add page to',homeScreen:'Home screen',
    openBrowser:'Open in another browser',confirmShortcut:'Create shortcut or Add',
    ignoreInstall:'Install anyway',protectNote:'OK cancels the install',
    sheetQuestion:'Add this page to Apps',cancel:'Cancel',blocked:'Unsafe app blocked',ok:'OK',
    title:'Installing AerODT',deviceGalaxy:'Samsung Galaxy',deviceIphone:'iPhone',deviceIpad:'iPad',deviceAndroid:'Android',
    useSamsung:'Open this page in Samsung Internet',pressAdd:'Add to Home Screen, at the foot of the page',pressConfirm:'Add, in the window that asks',
    pressIgnore:'Install anyway, in the window that blocks',doneApps:'The AerODT icon is on the Apps screen',doneHome:'The AerODT icon is on the Home Screen',
    useSafari:'Open this page in Safari',pressShare:'Share, at the foot of Safari',pressMore:'More, at the foot of Safari',pressShareRow:'Share',
    pressAddRow:'Add to Home Screen',pressAddTop:'Add, at the top right',browserName:'Internet',loginWord:'Sign in',
    insideSafari:'If nothing opens: More, then Open in Safari',insideBrowser:'If nothing opens: the menu, then Open in another browser'}),
});
// Each press: the picture that shows it, the sentence for it, and where the window has a wrong button beside the
// right one, a word about that.
export const GUIDE_STEPS=Object.freeze({
  // The whole way, from the right browser to the icon.
  galaxy:[['icon_browser','useSamsung'],['login_add','pressAdd'],['sheet_add','pressConfirm'],['protect_ignore','pressIgnore','protectNote']],
  iphone:[['icon_safari','useSafari'],['bottom_share','pressShare'],['row_add','pressAddRow'],['confirm_top','pressAddTop']],
  iphone26:[['icon_safari','useSafari'],['bottom_more','pressMore'],['row_share','pressShareRow'],['row_add','pressAddRow'],['confirm_top','pressAddTop']],
  // A browser's own menu, where it has offered no window and the phone is not known to be a Galaxy.
  chrome:[['top_more','menu'],['row_add','addOrInstall'],['confirm_bottom','confirmAndroid']],
  chrome_http:[['top_more','menu'],['row_add','add'],['confirm_bottom','confirmShortcut']],
  samsung:[['bottom_menu','menu'],['row_page','addPage'],['row_home','homeScreen'],['confirm_bottom','confirm']],
  android_inapp:[['top_more','menu'],['row_open','openBrowser']],
});
const INSIDE_APP=/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|\bLine\//i;

// Which browser the page is in, from the platform (home_install.js installPlatform), what the browser calls itself,
// and whether it can install from this address (home_install.js opensAlone): Chrome names a bookmark otherwise.
export function guideVariant(platform,agent='',installs=true){
  agent=String(agent??'');
  if(platform==='ios'){
    if(INSIDE_APP.test(agent))return 'ios_inapp';
    if(/CriOS|FxiOS|EdgiOS|OPiOS|Whale/.test(agent))return 'ios_other';
    // Safari freezes the system version it reports; its own version says which bar it has.
    return Number(agent.match(/Version\/(\d+)/)?.[1])>=26?'safari26':'safari';
  }
  if(platform==='android'){
    if(INSIDE_APP.test(agent))return 'android_inapp';
    if(/SamsungBrowser/.test(agent))return 'samsung';
    return installs?'chrome':'chrome_http';
  }
  return null;
}
// The sheet around the steps: its title, whose phone it is for, and what is there when the last press is made
// (nothing, where the steps only lead to another browser). `tablet`: the Apple device is an iPad.
export function guideFrame(guide,language='ko',tablet=false){
  const words=GUIDE_WORDS[language]??GUIDE_WORDS.ko;
  if(!GUIDE_STEPS[guide])return null;
  if(guide==='galaxy')return {title:words.title,device:words.deviceGalaxy,done:words.doneApps};
  if(guide==='iphone'||guide==='iphone26')return {title:words.title,device:tablet?words.deviceIpad:words.deviceIphone,done:words.doneHome};
  if(guide==='samsung')return {title:words.title,device:words.deviceGalaxy,done:words.doneHome};
  return {title:words.title,device:words.deviceAndroid,done:guide==='android_inapp'?'':words.doneHome};
}
export function guideSteps(guide,language='ko'){
  const words=GUIDE_WORDS[language]??GUIDE_WORDS.ko;
  return (GUIDE_STEPS[guide]??[]).map(([picture,word,note])=>({picture:guidePicture(picture,language),name:picture,label:words[word],
    note:note?words[note]:''}));
}

// ---- the pictures: 120 x 76, drawn with classes only (a page with a strict content policy can show them) ----
const W=120,H=76;
// The size of the words inside a picture, in the picture's own units: beside its sentence a picture is 148 px wide
// or more (the pages' own step grid), where this comes to 11 px or more.
const TYPE=9;
// The controls' marks on the shell's 24 grid (shell/icons.js), and the few a browser has of its own.
const GLYPH={
  share:'<path d="M12 14.5V3.5M8.2 7 12 3.5 15.8 7"/><path d="M8.5 10.5h-2A1.5 1.5 0 0 0 5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5h-2"/>',
  add_home:'<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>',
  dots:'<path d="M5.5 12h.01M12 12h.01M18.5 12h.01"/>',
  kebab:'<path d="M12 5.5v.01M12 12v.01M12 18.5v.01"/>',
  menu:'<path d="M5 7h14M5 12h14M5 17h14"/>',
  back:'<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  forward:'<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
  book:'<path d="M12 7C9.7 5.7 7.2 5.6 4.5 6.5v11c2.7-.9 5.2-.8 7.5.5 2.3-1.3 4.8-1.4 7.5-.5v-11C16.800 5.600 14.300 5.700 12 7zm0 0v11"/>',
  tabs:'<rect x="4.5" y="8" width="11.5" height="11.5" rx="2.5"/><path d="M8.5 5H17a2.5 2.5 0 0 1 2.5 2.5V16"/>',
  home:'<path d="M4 11.2 12 4.5l8 6.7V20h-5v-5.5H9V20H4z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  compass:'<circle cx="12" cy="12" r="8.5"/><path d="M15.6 8.4l-2 5.200-5.200 2 2-5.200z"/>',
  shield:'<path d="M12 3.5 5 6.5v5c0 4.200 2.900 7.300 7 9 4.100-1.700 7-4.800 7-9v-5z"/>',
  planet:'<circle cx="12" cy="12" r="6"/><path d="M6.800 15.200C4.300 17.200 3 18.900 3.600 19.800c1 1.500 6.200-.5 11.400-4.300s8.400-8 7.400-9.500c-.6-.9-2.500-.6-5.200.7"/>',
  person:'<circle cx="12" cy="8.500" r="3.500"/><path d="M5 19.500c.7-3.500 3.500-5.500 7-5.500s6.300 2 7 5.500"/>',
  lock:'<rect x="6" y="11" width="12" height="9" rx="2"/><path d="M8.500 11V8.500a3.500 3.500 0 0 1 7 0V11"/>',
};
const glyph=(name,x,y,size,kind)=>`<g class="${kind}" transform="translate(${x-size/2} ${y-size/2}) scale(${size/24})">${GLYPH[name]}</g>`;
const frame=body=>`<svg class="install-pic" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false"><rect class="pic-screen" x="1" y="1" width="${W-2}" height="${H-2}" rx="9"/>${body}</svg>`;
const words=(from,to,y,on=false)=>`<path class="pic-text${on?' pic-text--on':''}" d="M${from} ${y}H${to}"/>`;

// A browser's bar along one edge of the page: its controls in their places, the one to press ringed.
function bar(edge,controls,pressed){
  const y=edge==='top'?13:H-13,rule=edge==='top'?26:H-26,page=edge==='top'?[40,51,62]:[14,25,36];
  let body=`<path class="pic-line" d="M1 ${rule}H${W-1}"/>`+words(12,88,page[0])+words(12,64,page[1])+words(12,78,page[2]);
  controls.forEach((control,index)=>{
    if(control.address){body+=`<rect class="pic-line" x="${control.x-control.address/2}" y="${y-6}" width="${control.address}" height="12" rx="6"/>`;return;}
    const on=index===pressed;
    if(on)body+=`<circle class="pic-ring" cx="${control.x}" cy="${y}" r="10"/>`;
    body+=glyph(control.glyph,control.x,y,13,on?'pic-on':'pic-line');
  });
  return frame(body);
}
// A list the browser opens: three of its lines, the one to choose marked and carrying its mark.
function rows(mark,at=1){
  let body='';
  for(let index=0;index<3;index++){
    const y=16+index*22,on=index===at;
    if(on)body+=`<rect class="pic-chosen" x="6" y="${y-9}" width="${W-12}" height="18" rx="6"/>`;
    body+=on?glyph(mark,18,y,13,'pic-on'):`<rect class="pic-line" x="12.5" y="${y-5.5}" width="11" height="11" rx="3"/>`;
    body+=words(32,on?94:80-index*7,y,on);
  }
  return frame(body);
}
// The last sheet: the app's icon and name, and the button that adds it filled, where that browser puts it.
function confirm(edge){
  const top=edge==='top',icon=top?38:12;
  const body=(top?`<path class="pic-line" d="M1 28H${W-1}"/>`+words(10,26,14):words(62,76,58))+
    `<rect class="pic-press" x="84" y="${top?7:51}" width="28" height="14" rx="7"/>`+
    `<rect class="pic-line" x="12" y="${icon}" width="22" height="22" rx="6"/>`+words(42,98,icon+6,true)+words(42,80,icon+17);
  return frame(body);
}
// Words written as the phone writes them, where the visitor has to find one line among several or one app among
// many. Their size is the picture's own (TYPE), so both pages that show the pictures draw them alike.
const word=(text,x,y,kind='')=>`<text class="pic-word${kind?' '+kind.split(' ').map(k=>'pic-word--'+k).join(' '):''}" x="${x}" y="${y}" font-size="${TYPE}">${text}</text>`;
// Samsung Internet's sheet at the foot of the page: 취소 and 추가, the second to press.
function sheetAdd(w){
  return frame(words(12,74,11)+words(12,56,21)+`<rect class="pic-sheet" x="3" y="29" width="${W-6}" height="44" rx="8"/>`+
    word(w.sheetQuestion,60,44.500,'mid')+word(w.cancel,34,64.700,'mid quiet')+
    `<rect class="pic-press" x="62" y="54" width="46" height="15" rx="7.500"/>`+word(w.confirm,85,64.700,'mid press'));
}
// Google Play Protect's window: its small line is the way on, its wide button is not.
function protectIgnore(w){
  return frame(`<rect class="pic-sheet" x="5" y="2" width="${W-10}" height="72" rx="8"/>`+glyph('shield',60,10,10,'pic-line')+
    word(w.blocked,60,26,'mid strong')+words(26,94,32.500)+
    `<rect class="pic-chosen" x="10" y="38" width="88" height="15" rx="4"/>`+word(w.ignoreInstall,15,48.700,'on')+
    `<rect class="pic-line" x="20" y="57" width="80" height="13" rx="6.500"/>`+word(w.ok,60,66.700,'mid quiet'));
}
// The phone's apps with the browser to use among them: its mark as the phone draws it, and its name under it.
function iconApp(mark,name){
  let body='';
  for(const x of [14,86])body+=`<rect class="pic-line" x="${x}" y="14" width="20" height="20" rx="6"/>`+words(x+3,x+17,44);
  return frame(body+`<rect class="pic-chosen" x="46" y="10" width="28" height="28" rx="8"/>`+glyph(mark,60,24,20,'pic-on')+
    word(name,60,51,'mid on')+`<path class="pic-text" d="M55 65h.01M60 65h.01M65 65h.01"/>`);
}
// The sign-in page itself, its 홈 화면에 추가 under the form: the control this guide was opened from.
function loginAdd(w){
  // The control's mark stands before its name where the name leaves it room.
  const marked=w.add.length<=10;
  return frame(word(w.loginWord,12,13.500,'quiet')+
    `<rect class="pic-line" x="12" y="18" width="96" height="9" rx="3"/>`+glyph('person',18.500,22.500,6,'pic-line')+words(26,60,22.500)+
    `<rect class="pic-line" x="12" y="30" width="96" height="9" rx="3"/>`+glyph('lock',18.500,34.500,6,'pic-line')+words(26,48,34.500)+
    `<rect class="pic-fill" x="12" y="42" width="96" height="8" rx="3"/>`+
    `<rect class="pic-ring" x="8" y="53" width="104" height="17" rx="8.500"/>`+(marked?glyph('add_home',20,61.500,9,'pic-on'):'')+
    word(w.add,marked?66:60,64.700,'mid on'));
}
const PICTURES={
  bottom_more:()=>bar('bottom',[{glyph:'back',x:16},{address:58,x:58},{glyph:'dots',x:104}],2),
  bottom_share:()=>bar('bottom',[{glyph:'back',x:14},{glyph:'forward',x:37},{glyph:'share',x:60},{glyph:'book',x:83},{glyph:'tabs',x:106}],2),
  bottom_menu:()=>bar('bottom',[{glyph:'back',x:14},{glyph:'forward',x:37},{glyph:'home',x:60},{glyph:'tabs',x:83},{glyph:'menu',x:106}],4),
  top_more:()=>bar('top',[{address:70,x:44},{glyph:'tabs',x:92},{glyph:'kebab',x:108}],2),
  row_share:()=>rows('share'),
  row_add:()=>rows('add_home'),
  row_page:()=>rows('plus'),
  row_home:()=>rows('home',0),
  row_open:()=>rows('compass'),
  confirm_top:()=>confirm('top'),
  confirm_bottom:()=>confirm('bottom'),
  icon_browser:w=>iconApp('planet',w.browserName),
  icon_safari:()=>iconApp('compass','Safari'),
  login_add:w=>loginAdd(w),
  sheet_add:w=>sheetAdd(w),
  protect_ignore:w=>protectIgnore(w),
};
export const GUIDE_PICTURES=Object.freeze(Object.keys(PICTURES));
export function guidePicture(name,language='ko'){return PICTURES[name]?.(GUIDE_WORDS[language]??GUIDE_WORDS.ko)??'';}

// ---- the guide as a page shows it ----
// One set of nodes for every page that shows the guide (the sign-in page, the sidebar's card), so it is one guide:
// the sheet's title and whose phone it is for, each press as a numbered line with its picture on the left and its
// sentence on the right (under the sentence the link that hands the page to the right browser, and a word about a
// wrong button or a link that does not open), then what is there at the end beside the app's own icon, and the button that opens the browser's
// window where this page may open it. `sheet` is HomeInstall.sheet(); the classes are `${prefix}__name`, with the
// page's own button classes added where it has them (`classes`).
export function guideNodes(document,sheet,{prefix='install',title=true,icon='',classes={},onStart=()=>{}}={}){
  const make=(tag,name,text)=>{
    const node=document.createElement(tag);
    node.className=`${prefix}__${name}`+(classes[name]?' '+classes[name]:'');
    if(text!==undefined&&text!==null)node.textContent=text;
    return node;
  };
  const link=opener=>{const node=make('a','link',opener.label);node.setAttribute('href',opener.href);node.setAttribute('data-opener',opener.id);return node;};
  const head=make('header','head');
  if(title)head.append(make('strong','title',sheet.title));
  head.append(make('span','device',sheet.device));
  const list=make('ol','steps');
  list.append(...sheet.steps.map(step=>{
    const item=make('li','step'),picture=make('span','picture'),words=make('div','words');
    picture.innerHTML=step.picture;
    words.append(make('strong','name',step.label));
    if(step.opener)words.append(link(step.opener));
    if(step.note)words.append(make('span','note',step.note));
    item.append(picture,words);
    return item;
  }));
  const nodes=[head];
  // A browser of the phone that is surer than this one, where the steps are this browser's own.
  for(const opener of sheet.openers??[]){const row=make('p','opener');row.append(link(opener));nodes.push(row);}
  nodes.push(list);
  if(sheet.done){
    const done=make('p','done');
    if(icon){const app=make('img','app');app.setAttribute('src',icon);app.setAttribute('alt','');done.append(app);}
    done.append(make('span','done-words',sheet.done));
    nodes.push(done);
  }
  if(sheet.start){
    const start=make('button','start',sheet.start);
    start.setAttribute('type','button');start.addEventListener('click',onStart);
    nodes.push(start);
  }
  return nodes;
}
