// 홈 화면에 추가 (2026-12-16 user request): the app kept on a phone's home screen or a Windows desktop and opened
// from its icon without the browser around it. No page may add itself, so shell/home_install.js asks for what the
// browser at hand offers; the sidebar's foot and the sign-in page show it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {HomeInstall,INSTALL_WORDS,SHORTCUT_NAME,installPlatform,openedAsApp,shortcutPage} from '../../../../user_application/web/shell/home_install.js';
import {GUIDE_PICTURES,GUIDE_STEPS,GUIDE_WORDS,guideFrame,guideNodes,guidePicture,guideSteps,guideVariant} from '../../../../user_application/web/shell/install_guide.js';
import {ICON_NAMES} from '../../../../user_application/web/shell/icons.js';

const root=new URL('../../../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const AGENTS={
  iphone:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  android:'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  windows:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  mac:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
};
function fakeWindow({agent='',platform='',touch=0,standalone=false,display=null,origin='http://127.0.0.1:8766',secure=false}={}){
  const listeners=new Map(),saved=[];
  const window={navigator:{userAgent:agent,platform,maxTouchPoints:touch,standalone},location:{origin},isSecureContext:secure,
    matchMedia:query=>({matches:Boolean(display)&&query===`(display-mode: ${display})`}),
    addEventListener:(type,handler)=>listeners.set(type,handler),removeEventListener:(type,handler)=>{if(listeners.get(type)===handler)listeners.delete(type);},
    Blob:class{constructor(parts,options){this.parts=parts;this.type=options?.type;}},
    URL:{createObjectURL:blob=>{saved.push(blob);return 'blob:shortcut';},revokeObjectURL(){}},setTimeout(){}};
  const clicks=[];
  const document={createElement:()=>({click(){clicks.push({href:this.href,download:this.download});},remove(){}}),body:{append(){}}};
  return {window,document,listeners,saved,clicks};
}

test('the device is read from what the browser says of itself; an iPad asking for the desktop site is still an iPad',()=>{
  assert.equal(installPlatform({navigator:{userAgent:AGENTS.iphone,platform:'iPhone'}}),'ios');
  assert.equal(installPlatform({navigator:{userAgent:AGENTS.mac,platform:'MacIntel',maxTouchPoints:5}}),'ios');
  assert.equal(installPlatform({navigator:{userAgent:AGENTS.mac,platform:'MacIntel',maxTouchPoints:0}}),'other');
  assert.equal(installPlatform({navigator:{userAgent:AGENTS.android,platform:'Linux armv81'}}),'android');
  assert.equal(installPlatform({navigator:{userAgent:AGENTS.windows,platform:'Win32'}}),'windows');
  assert.equal(installPlatform({}),'other');assert.equal(installPlatform(null),'other');
});

test('opened from its icon already, there is nothing to offer',()=>{
  assert.equal(openedAsApp(fakeWindow({display:'standalone'}).window),true);
  assert.equal(openedAsApp(fakeWindow({display:'fullscreen'}).window),true);
  assert.equal(openedAsApp(fakeWindow({standalone:true}).window),true,'an iPhone says so on navigator');
  assert.equal(openedAsApp(fakeWindow().window),false);assert.equal(openedAsApp({}),false);
  const {window,document}=fakeWindow({agent:AGENTS.iphone,platform:'iPhone',standalone:true});
  assert.equal(new HomeInstall({window,document}).kind,null);
});

test("an iPhone is shown the way through Safari's share sheet, an Android browser without an offer the presses of its menu, each with its picture",async()=>{
  const phone=fakeWindow({agent:AGENTS.iphone,platform:'iPhone'}),ios=new HomeInstall(phone);
  assert.equal(ios.kind,'ios');assert.equal(ios.label('ko'),'홈 화면에 추가');assert.equal(ios.label('en'),'Add to Home Screen');
  assert.equal(ios.variant,'safari');assert.equal(ios.guide,'iphone');
  assert.deepEqual(ios.steps('ko').map(step=>[step.name,step.label]),[['icon_safari','Safari 어플을 활용하여 접속'],['bottom_share','하단 공유 선택'],
    ['row_add','홈 화면에 추가 선택'],['confirm_top','오른쪽 위 추가 선택']]);
  assert.ok(ios.steps('ko').every(step=>step.picture.startsWith('<svg class="install-pic"')));
  assert.equal(await ios.run(),'steps','the presses are the visitor\'s own to make');
  const droid=new HomeInstall(fakeWindow({agent:AGENTS.android,platform:'Linux armv81',secure:true}));
  assert.equal(droid.kind,'android');assert.equal(droid.variant,'chrome');assert.equal(droid.guide,'chrome');
  assert.deepEqual(droid.steps('ko').map(step=>step.label),['메뉴','홈 화면에 추가 또는 설치','추가 또는 설치']);
  // The row's own marks are in the shell's icon set, and every word is a noun phrase without a middle dot.
  for(const name of ['add_home','external'])assert.ok(ICON_NAMES.includes(name),name);
  for(const words of [...Object.values(INSTALL_WORDS),...Object.values(GUIDE_WORDS)])
    for(const word of Object.values(words))assert.ok(!word.includes('·')&&!/[.?!]$/.test(word),word);
});

// 2026-12-16 user report, from an Android phone on the server's http address: "추가해도 주소창이 뜨는 곳으로 연결",
// "설치도 안된다고 뜨고". An Android browser installs a page only from a secure address; from any other its 홈 화면에
// 추가 makes a bookmark that opens in a tab. Nothing a page says changes that, so the page promises only what comes.
test('from a plain http address an Android phone is promised a bookmark, not a whole screen, and shown the presses that make one',()=>{
  const phone={agent:AGENTS.android,platform:'Linux armv81',origin:'http://203.0.113.38:8766'};
  const plain=new HomeInstall(fakeWindow(phone)),secure=new HomeInstall(fakeWindow({...phone,origin:'https://aerodt.example',secure:true}));
  assert.equal(plain.opensAlone,false);assert.equal(secure.opensAlone,true);
  assert.equal(plain.why('ko'),'홈 화면에서 바로 실행');assert.equal(secure.why('ko'),'전체 화면으로 더 쾌적한 사용');
  assert.equal(plain.why('en'),'One press from the home screen');
  assert.equal(plain.label('ko'),'홈 화면에 추가','it is still added to the home screen');
  // Chrome asks which there, and says it cannot install: the last press names the bookmark.
  assert.equal(plain.variant,'chrome_http');
  assert.deepEqual(plain.steps('ko').map(step=>[step.name,step.label]),
    [['top_more','메뉴'],['row_add','홈 화면에 추가'],['confirm_bottom','바로가기 만들기 또는 추가']]);
  // Samsung Internet's own presses make a bookmark either way.
  const samsung='Mozilla/5.0 (Linux; Android 15; SAMSUNG SM-S938N) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36';
  assert.equal(new HomeInstall(fakeWindow({...phone,agent:samsung})).variant,'samsung');
  // An iPhone opens a page from its icon without the browser, whatever the address.
  const iphone=new HomeInstall(fakeWindow({agent:AGENTS.iphone,platform:'iPhone',origin:'http://203.0.113.38:8766'}));
  assert.equal(iphone.opensAlone,true);assert.equal(iphone.why('ko'),'전체 화면으로 더 쾌적한 사용');
  // A computer is told of its shortcut, secure address or not.
  assert.equal(new HomeInstall(fakeWindow({agent:AGENTS.windows,platform:'Win32'})).why('ko'),'바탕 화면에서 바로 실행');
  assert.equal(new HomeInstall(fakeWindow({agent:AGENTS.windows,platform:'Win32',secure:true})).why('ko'),'바탕 화면에서 바로 실행');
});

test('the browser the page is in is told apart: Safari old and new, another iPhone browser, Chrome, Samsung Internet, a page inside an app',()=>{
  const iphone='Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ';
  // Safari freezes the system version it reports: its own version says which bar it has (공유 behind ⋯ from 26).
  assert.equal(guideVariant('ios',iphone+'Version/26.1 Mobile/15E148 Safari/604.1'),'safari26');
  assert.equal(guideVariant('ios',iphone+'Version/27.0 Mobile/15E148 Safari/604.1'),'safari26');
  assert.equal(guideVariant('ios',iphone+'Version/18.6 Mobile/15E148 Safari/604.1'),'safari');
  assert.equal(guideVariant('ios',iphone+'CriOS/140.0.0.0 Mobile/15E148 Safari/604.1'),'ios_other');
  assert.equal(guideVariant('ios',iphone+'Mobile/15E148 KAKAOTALK 25.9.0'),'ios_inapp');
  assert.equal(guideVariant('android','Mozilla/5.0 (Linux; Android 15; SAMSUNG SM-S938N) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36'),'samsung');
  assert.equal(guideVariant('android',AGENTS.android),'chrome');
  assert.equal(guideVariant('android',AGENTS.android,false),'chrome_http','an address Chrome cannot install from');
  assert.equal(guideVariant('android',AGENTS.android+' NAVER(inapp; search; 2000; 12.1.0)',false),'android_inapp');
  assert.equal(guideVariant('android',AGENTS.android+' NAVER(inapp; search; 2000; 12.1.0)'),'android_inapp');
  assert.equal(guideVariant('windows',AGENTS.windows),null);assert.equal(guideVariant('ios'),'safari');
  const labels=variant=>guideSteps(variant,'ko').map(step=>step.label);
  // An iPhone is led through Safari, by the bar Safari has (공유 behind ⋯ from 26).
  assert.deepEqual(labels('iphone26'),['Safari 어플을 활용하여 접속','하단 더 보기 선택','공유 선택','홈 화면에 추가 선택','오른쪽 위 추가 선택']);
  assert.deepEqual(labels('samsung'),['메뉴','현재 페이지 추가','홈 화면','추가']);
  // A window inside another app cannot add anything: the page is opened in the phone's browser first.
  assert.deepEqual(labels('android_inapp'),['메뉴','다른 브라우저로 열기']);
  assert.deepEqual(guideSteps('nothing'),[]);assert.deepEqual(guideSteps('safari'),[],'a browser is not a guide');
  assert.deepEqual(guideSteps('iphone','en').map(step=>step.label),['Open this page in Safari','Share, at the foot of Safari','Add to Home Screen','Add, at the top right']);
  // The sheet around them: its title, whose phone it is for, what is there at the end (nothing where the steps only lead away).
  assert.deepEqual(guideFrame('galaxy'),{title:'AerODT 설치 안내',device:'삼성 갤럭시',done:'앱스 화면에 AerODT 아이콘 추가 완료'});
  assert.deepEqual(guideFrame('iphone26'),{title:'AerODT 설치 안내',device:'아이폰',done:'홈 화면에 AerODT 아이콘 추가 완료'});
  assert.equal(guideFrame('samsung').device,'삼성 갤럭시');assert.equal(guideFrame('chrome_http').device,'안드로이드');
  assert.equal(guideFrame('android_inapp').done,'');assert.equal(guideFrame('nothing'),null);assert.equal(guideFrame('galaxy','en').device,'Samsung Galaxy');
});

test('the pictures are small line drawings with exactly one thing to press, drawn with classes only',()=>{
  const drawn=new Set();
  for(const [variant,steps] of Object.entries(GUIDE_STEPS))for(const [picture,word,note] of steps){
    assert.ok(GUIDE_PICTURES.includes(picture),`${variant}: ${picture}`);drawn.add(picture);
    assert.ok(GUIDE_WORDS.ko[word]&&GUIDE_WORDS.en[word],`${variant}: ${word}`);
    if(note)assert.ok(GUIDE_WORDS.ko[note]&&GUIDE_WORDS.en[note],`${variant}: ${note}`);
  }
  assert.deepEqual(GUIDE_PICTURES.filter(name=>!drawn.has(name)),[],'no picture that no guide shows');
  for(const name of GUIDE_PICTURES){
    const svg=guidePicture(name);
    assert.match(svg,/^<svg class="install-pic" viewBox="0 0 120 76" aria-hidden="true" focusable="false">/,name);
    // One control ringed, one line marked, or one button filled: never two things to press in a picture.
    assert.equal((svg.match(/class="pic-(ring|chosen|press)"/g)??[]).length,1,name);
    // Nothing a strict content policy refuses (the sign-in page shows them), and no colour of its own.
    assert.ok(!/style=|<script|href=|url\(|#[0-9a-f]{3,8}\b|fill="|stroke="/i.test(svg),name);
    assert.ok(!/NaN|undefined/.test(svg),name);
    // Words in a picture carry the picture's own size: 9 of its 120, 11 px where the picture is 148 px wide (the pages' step grid).
    for(const [,size] of svg.matchAll(/<text [^>]*font-size="([\d.]+)"/g))assert.equal(Number(size),9,name);
    assert.equal((svg.match(/<text /g)??[]).length,(svg.match(/<text [^>]*font-size="/g)??[]).length,name);
  }
  assert.equal(guidePicture('nothing'),'');
});

test("the browser's own offer is kept until it is asked for, asked for once, and an installed app drops the row",async()=>{
  const fake=fakeWindow({agent:AGENTS.android,platform:'Linux armv81'});let changes=0;
  const install=new HomeInstall({...fake,onChange:()=>changes++});
  let prevented=0,prompted=0;
  const offer={preventDefault:()=>prevented++,prompt:async()=>{prompted++;},userChoice:Promise.resolve({outcome:'dismissed'})};
  fake.listeners.get('beforeinstallprompt')(offer);
  assert.equal(prevented,1,'the browser does not show its own banner over the page');
  assert.equal(install.kind,'prompt');assert.equal(changes,1);assert.deepEqual(install.steps('ko'),[],'its window does the work: no presses to show');
  assert.equal(await install.run(),'dismissed');assert.equal(prompted,1);
  assert.equal(install.kind,'android','an offer turned down is spent: the presses are shown instead');
  const again={preventDefault(){},prompt:async()=>{},userChoice:Promise.resolve({outcome:'accepted'})};
  fake.listeners.get('beforeinstallprompt')(again);
  assert.equal(await install.run(),'installed');assert.equal(install.kind,null);
  // Installed some other way (the browser's own menu): the browser says so.
  const other=fakeWindow({agent:AGENTS.windows,platform:'Win32'}),desk=new HomeInstall(other);
  assert.equal(desk.kind,'shortcut');other.listeners.get('appinstalled')();assert.equal(desk.kind,null);
  desk.destroy();assert.equal(other.listeners.size,0);
});

test('a Windows browser that offers nothing is handed a page that opens the address, not an Internet shortcut',async()=>{
  const fake=fakeWindow({agent:AGENTS.windows,platform:'Win32',origin:'http://203.0.113.38:8766'}),install=new HomeInstall(fake);
  assert.equal(install.kind,'shortcut');assert.equal(install.label('ko'),'바로가기 만들기');assert.deepEqual(install.steps('ko'),[]);
  assert.equal(await install.run(),'shortcut');
  assert.deepEqual(fake.clicks,[{href:'blob:shortcut',download:'AerODT.html'}]);
  assert.equal(fake.saved[0].type,'text/html');
  assert.equal(fake.saved[0].parts[0],shortcutPage('http://203.0.113.38:8766/'));
  // Chrome and Edge rename a downloaded .url to .download, which opens nothing (checked 2026-12-16).
  assert.equal(SHORTCUT_NAME,'AerODT.html');
  const page=shortcutPage('http://host/?a=1&b="2"');
  assert.match(page,/<meta http-equiv="refresh" content="0;url=http:\/\/host\/\?a=1&amp;b=&quot;2&quot;">/);
  assert.ok(!page.includes('<script'),'opens under any content policy');
  // A Mac or Linux browser without an offer: nothing is shown.
  assert.equal(new HomeInstall(fakeWindow({agent:AGENTS.mac,platform:'MacIntel'})).kind,null);
});

test('the sidebar carries it as one row at its foot, with a card for the presses that shuts with the others',()=>{
  const sidebar=read('user_application/web/shell/app_sidebar.js');
  assert.match(sidebar,/import \{HomeInstall\} from '\.\/home_install\.js';\s+import \{guideNodes\} from '\.\/install_guide\.js';/);
  // Made with the sidebar, not when it is first shown: a browser's offer comes once, soon after the page loads.
  assert.match(sidebar,/this\.install=install\?\?new HomeInstall\(\{window,document,onChange:\(\)=>this\.paintFoot\(\)\}\);/);
  assert.match(sidebar,/const rows=\[this\.accountButton,this\.fullScreen\.available\?this\.fullButton:null,this\.install\.kind\?this\.installButton:null,\s+this\.soundButton,this\.themeButton\]\.filter\(Boolean\);/);
  assert.match(sidebar,/class:'app-sidebar__row app-sidebar__row--quiet app-sidebar__install'/);
  assert.match(sidebar,/id:'app-install',class:'app-credits app-install',role:'dialog',hidden:true/);
  assert.match(sidebar,/if\(this\.install\.guide\)\{this\.openInstall\(this\.installPanel\.hidden\);return;\}\s+await this\.install\.run\(\);/);
  // One card at a time, and a press inside it does not shut a phone's drawer.
  assert.match(sidebar,/if\(open\)\{this\.openCredits\(false,false\);this\.openSound\(false,false\);\}/);
  assert.match(sidebar,/if\(open\)\{this\.openCredits\(false,false\);this\.openInstall\(false,false\);\}/);
  assert.match(sidebar,/if\(open\)\{this\.openSound\(false,false\);this\.openInstall\(false,false\);\}/);
  assert.match(sidebar,/\[this\.root,this\.creditPanel,this\.soundPanel,this\.installPanel\]\.some\(node=>node\?\.contains\(event\.target\)\)/);
  // The card shows the one guide (install_guide.js guideNodes), its title in the card's own head; a repaint follows the guide, not only the kind.
  assert.match(sidebar,/const kind=this\.install\.kind,key=`\$\{this\.language\}\/\$\{kind\}\/\$\{this\.install\.guide\}`;/);
  assert.match(sidebar,/this\.installBody\.replaceChildren\(\.\.\.\(sheet\?guideNodes\(this\.document,sheet,\{prefix:'app-install',title:false,/);
  assert.match(sidebar,/const title=sheet\?\.title\?\?label;/);
  assert.match(sidebar,/onStart:\(\)=>\{this\.openInstall\(false,false\);void this\.install\.start\(\);\}/,'the browser\'s window is opened from the guide\'s foot');
  const css=read('user_application/web/shell/app_sidebar.css');
  assert.match(css,/\.app-install__step::before\{content:counter\(install\);/);
  assert.match(css,/\.app-install__step\{position:relative;display:grid;grid-template-columns:minmax\(148px,11fr\) minmax\(0,10fr\);/,'a picture wide enough for its words');
  for(const part of ['app-install__device','app-install__name','app-install__note','app-install__done','app-install__app'])assert.ok(css.includes(`.${part}{`),part);
  for(const part of ['pic-screen','pic-on','pic-ring','pic-chosen','pic-press','pic-fill','pic-text','pic-sheet','pic-word'])assert.ok(css.includes(`.install-pic .${part}`)||css.includes(`.${part})`),part);
});

const pngSize=path=>{const bytes=readFileSync(new URL(path,root));return [bytes.readUInt32BE(16),bytes.readUInt32BE(20)];};

test('the page says what it is to a home screen: a name, square icons that exist, and its own window',()=>{
  const html=read('user_application/web/index.html');
  assert.match(html,/<link rel="manifest" href="\/static\/manifest\.json\?v=\d+" crossorigin="use-credentials">/);
  assert.match(html,/<link rel="apple-touch-icon" href="\/static\/branding\/app-icon-180\.png\?v=\d+">/);
  assert.match(html,/<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">/);
  assert.match(html,/<meta name="apple-mobile-web-app-title" content="AerODT">/);
  // The phone keeps the page inside the screen's safe area itself; the page does not ask to draw under the notch.
  assert.match(html,/<meta name="apple-mobile-web-app-status-bar-style" content="default">/);
  assert.match(html,/<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.match(read('user_application/web/design_system/base.css'),/@media \(display-mode:standalone\),\(display-mode:fullscreen\)\{\s+html\{background:var\(--adt-color-frame\)\}/);
  for(const [file,prefix] of [['user_application/web/manifest.json','/static/branding/'],['user_application/web/hosting/manifest.json','/account/']]){
    const manifest=JSON.parse(read(file));
    assert.equal(manifest.name,'AerODT');assert.equal(manifest.display,'standalone');assert.equal(manifest.start_url,'/');assert.equal(manifest.scope,'/');
    assert.equal(manifest.id,'/','one app, whichever page it was added from');
    const sizes=manifest.icons.map(icon=>[icon.sizes,icon.purpose]);
    assert.deepEqual(sizes,[['192x192','any'],['512x512','any'],['512x512','maskable']]);
    for(const icon of manifest.icons){
      assert.ok(icon.src.startsWith(prefix),icon.src);
      const name=icon.src.split('/').pop().split('?')[0],[width,height]=pngSize(`user_application/web/branding/${name}`);
      assert.equal(`${width}x${height}`,icon.sizes,name);
    }
  }
  assert.deepEqual(pngSize('user_application/web/branding/app-icon-180.png'),[180,180]);
});

test('the sign-in page offers it under the form, from public addresses only, with nothing written into the page itself',()=>{
  const shell=read('user_application/web/hosting/login.html');
  assert.match(shell,/<link rel="manifest" href="\/account\/manifest\.json">/);
  assert.match(shell,/<link rel="apple-touch-icon" href="\/account\/app-icon-180\.png">/);
  assert.match(shell,/<script type="module" src="\/account\/install\.js"><\/script>/);
  assert.match(shell,/<!--body-->\s+<aside class="install" id="install" hidden><\/aside>\s+<\/main>/);
  const forms=read('user_application/apps/simulation_host/access_forms.py');
  for(const [address,file] of [['/account/install.js','PAGES / "install.js"'],['/account/home_install.js','WEB / "shell/home_install.js"'],
    ['/account/install_guide.js','WEB / "shell/install_guide.js"'],
    ['/account/manifest.json','PAGES / "manifest.json"'],['/account/app-icon-180.png','WEB / "branding/app-icon-180.png"'],
    ['/account/app-icon-192.png','WEB / "branding/app-icon-192.png"'],['/account/app-icon-512.png','WEB / "branding/app-icon-512.png"'],
    ['/account/app-icon-maskable-512.png','WEB / "branding/app-icon-maskable-512.png"']])
    assert.ok(forms.includes(`"${address}": ${file}`),address);
  const script=read('user_application/web/hosting/install.js');
  assert.match(script,/import \{HomeInstall\} from '\.\/home_install\.js';\s+import \{guideNodes\} from '\.\/install_guide\.js';/);
  assert.match(script,/guide\.replaceChildren\(\.\.\.\(sheet\?guideNodes\(document,sheet,\{prefix:'install',icon:'\/account\/app-icon-192\.png',onStart:\(\)=>void install\.start\(\)\}\):\[\]\)\);/);
  // The phrase beside the control is the device's own: no whole screen promised where a bookmark is what comes.
  assert.match(script,/why\.textContent=install\.why\('ko'\);/);
  // Only where the visitor signs in, and only what the policy of the page allows: no inline style, no outside address.
  assert.match(script,/if\(host&&document\.querySelector\('input\[name="username"\]'\)\)\{/);
  assert.ok(!/\.style\b|style=|https?:\/\//.test(script.replace(/\/\/.*$/gm,'')),'classes only, same origin only');
  assert.match(script,/host\.hidden=!kind;/);
  assert.match(read('user_application/web/hosting/account.css'),/\.access \.install__add \{/);
  assert.equal(INSTALL_WORDS.ko.why,'전체 화면으로 더 쾌적한 사용');assert.equal(INSTALL_WORDS.ko.whyShortcut,'바탕 화면에서 바로 실행');
  assert.equal(INSTALL_WORDS.ko.whyHome,'홈 화면에서 바로 실행');
});

// 2026-12-17, from a visitor's Galaxy phone: the press opened Samsung Internet's sheet (앱스 화면에 이 웹페이지를
// 추가할까요, 취소 / 추가), then Google Play Protect stopped it with 안전하지 않은 앱 차단됨, where the wide 확인 cancels
// and the small line 무시하고 설치하기 is the way on. No page can press either window: they are shown beforehand, in
// the sheet the user sketched the same day (AerODT 설치 안내, 삼성 갤럭시, each step a picture and its sentence, the
// icon's arrival at the foot).
const SAMSUNG='Mozilla/5.0 (Linux; Android 15; SAMSUNG SM-S938N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36';
const GALAXY_CHROME='Mozilla/5.0 (Linux; Android 15; SM-S938N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const IPHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ';
const GALAXY_STEPS=[['icon_browser','삼성 인터넷 (브라우저) 어플을 활용하여 접속',''],['login_add','하단 홈 화면에 추가 선택',''],
  ['sheet_add','확인 창에서 추가를 선택',''],['protect_ignore','차단 창에서 무시하고 설치하기 선택','확인은 설치 취소']];
test("Samsung Internet's install is shown before it is started: the sheet from its browser to the icon, Play Protect's stop with the line to press",async()=>{
  const fake=fakeWindow({agent:SAMSUNG,platform:'Linux armv81',origin:'https://aerodt.example',secure:true}),install=new HomeInstall(fake);
  // Before its offer has come, its own menu; a Galaxy phone all the same.
  assert.equal(install.kind,'android');assert.equal(install.guide,'samsung');assert.equal(install.guided,false);assert.equal(install.sheet('ko').device,'삼성 갤럭시');
  let asked=0;
  fake.listeners.get('beforeinstallprompt')({preventDefault(){},prompt:async()=>{asked++;},userChoice:Promise.resolve({outcome:'accepted'})});
  assert.equal(install.kind,'prompt');assert.equal(install.guide,'galaxy');assert.equal(install.guided,true);
  const sheet=install.sheet('ko');
  assert.deepEqual([sheet.title,sheet.device,sheet.done],['AerODT 설치 안내','삼성 갤럭시','앱스 화면에 AerODT 아이콘 추가 완료']);
  assert.deepEqual(sheet.steps.map(step=>[step.name,step.label,step.note]),GALAXY_STEPS);
  // In that browser already: no link to it, and the button at the foot is named as the control the second step shows.
  assert.ok(sheet.steps.every(step=>!step.opener));assert.deepEqual(sheet.openers,[]);assert.equal(sheet.start,'홈 화면에 추가');
  assert.equal(await install.run(),'steps','nothing opens until the presses have been seen');assert.equal(asked,0);
  assert.equal(await install.start(),'installed');assert.equal(asked,1);assert.equal(install.sheet('ko'),null);
  // The windows are drawn with their own words, the right line marked and the wrong button left plain.
  const stop=guidePicture('protect_ignore');
  assert.match(stop,/<rect class="pic-chosen"[^>]*\/><text class="pic-word pic-word--on"[^>]*>무시하고 설치하기<\/text>/);
  assert.match(stop,/<text class="pic-word pic-word--mid pic-word--quiet"[^>]*>확인<\/text>/);
  assert.match(guidePicture('sheet_add'),/<rect class="pic-press"[^>]*\/><text class="pic-word pic-word--mid pic-word--press"[^>]*>추가<\/text>/);
  assert.match(guidePicture('icon_browser'),/<rect class="pic-chosen"[^>]*\/><g class="pic-on"[^>]*>.*<text class="pic-word pic-word--mid pic-word--on"[^>]*>브라우저<\/text>/);
  assert.match(guidePicture('login_add'),/<rect class="pic-ring"[^>]*\/><g class="pic-on"[^>]*>.*<text class="pic-word pic-word--mid pic-word--on"[^>]*>홈 화면에 추가<\/text>/);
  assert.match(guidePicture('protect_ignore','en'),/>Install anyway</);
  // Chrome's own window is not guided: one press, as before.
  const chrome=fakeWindow({agent:AGENTS.android,platform:'Linux armv81',secure:true}),plain=new HomeInstall(chrome);
  chrome.listeners.get('beforeinstallprompt')({preventDefault(){},prompt:async()=>{},userChoice:Promise.resolve({outcome:'accepted'})});
  assert.equal(plain.guided,false);assert.equal(plain.guide,null);assert.equal(plain.sheet('ko'),null);assert.deepEqual(plain.steps('ko'),[]);
  assert.deepEqual(plain.openers('ko'),[],'its own window is one press away');assert.equal(await plain.run(),'installed');
});

// 2026-12-17, the user: "크롬이 아니라 브라우저로 열어야하는듯, 삼성에서 기본 제공하는", then "실제 삼성앱에서 저거 열게
// 해주고, 애플은 사파리로 열기". A press on a link is all a page may do: the address is handed to that browser.
test("the guide's first step opens the page in the phone's own browser: Samsung's 브라우저 on a Galaxy phone, Safari on an iPhone",async()=>{
  const at=(agent,platform,origin='https://aerodt.example',secure=true)=>new HomeInstall(fakeWindow({agent,platform,origin,secure}));
  const samsung={id:'samsung',label:'브라우저로 열기',
    href:'intent://aerodt.example/#Intent;scheme=https;package=com.sec.android.app.sbrowser;S.browser_fallback_url=https%3A%2F%2Faerodt.example%2F;end'};
  // Chrome on a Galaxy phone that has offered nothing: the Galaxy guide, its first step carrying the link.
  const galaxy=at(GALAXY_CHROME,'Linux armv81');
  assert.equal(galaxy.galaxy,true);assert.equal(galaxy.guide,'galaxy');
  const sheet=galaxy.sheet('ko');
  assert.deepEqual(sheet.steps.map(step=>[step.name,step.label,step.note]),GALAXY_STEPS);
  assert.deepEqual(sheet.steps[0].opener,samsung);assert.ok(sheet.steps.slice(1).every(step=>!step.opener));
  assert.deepEqual(sheet.openers,[],'the link stands in its step, not apart');assert.equal(sheet.start,null,'that browser opens its own window');
  // A window inside another app on that phone: the same, and what to do if the app keeps the page in.
  const inside=at(GALAXY_CHROME+' KAKAOTALK 25.9.0','Linux armv81').sheet('ko');
  assert.equal(inside.steps[0].opener.id,'samsung');assert.equal(inside.steps[0].note,'안 열리면 메뉴에서 다른 브라우저로 열기');
  // Chrome keeps the model out of its name: asked for, it comes a moment later, and the guide follows.
  const quiet=fakeWindow({agent:'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
    platform:'Linux armv81',origin:'https://aerodt.example',secure:true});
  quiet.window.navigator.userAgentData={getHighEntropyValues:async hints=>{assert.deepEqual(hints,['model']);return {model:'SM-S938N'};}};
  let changes=0;const later=new HomeInstall({...quiet,onChange:()=>changes++});
  assert.equal(later.guide,'chrome');await Promise.resolve();await Promise.resolve();
  assert.equal(later.guide,'galaxy');assert.equal(changes,1);
  // A phone not known to be a Galaxy: that browser's own menu, the link standing apart for the one that is.
  const pixel=at(AGENTS.android,'Linux armv81').sheet('ko');
  assert.equal(pixel.device,'안드로이드');assert.ok(pixel.steps.every(step=>!step.opener));assert.deepEqual(pixel.openers,[samsung]);
  assert.equal(at(AGENTS.android,'Linux armv81','http://203.0.113.5:8766',false).openers('ko')[0].href.startsWith('intent://203.0.113.5:8766/#Intent;scheme=http;package=com.sec.android.app.sbrowser;'),true);
  assert.deepEqual(at(SAMSUNG,'Linux armv81').openers('ko'),[],'in that browser already');
  // An iPhone: Safari's steps whatever browser the visitor is in; the link where it is not Safari.
  const safari={id:'safari',label:'Safari로 열기',href:'x-safari-https://aerodt.example/'};
  const chrome=at(IPHONE+'CriOS/140.0.0.0 Mobile/15E148 Safari/604.1','iPhone').sheet('ko');
  assert.deepEqual([chrome.device,chrome.done,chrome.start],['아이폰','홈 화면에 AerODT 아이콘 추가 완료',null]);
  assert.deepEqual(chrome.steps[0].opener,safari);assert.equal(chrome.steps[0].note,'');
  const kakao=at(IPHONE+'Mobile/15E148 KAKAOTALK 25.9.0','iPhone').sheet('ko');
  assert.deepEqual(kakao.steps[0].opener,safari);assert.equal(kakao.steps[0].note,'안 열리면 더 보기에서 Safari로 열기');
  const own=at(AGENTS.iphone,'iPhone');
  assert.deepEqual(own.openers('ko'),[],'Safari itself needs no way out');assert.ok(own.sheet('ko').steps.every(step=>!step.opener));
  // Which bar Safari has: its own version in Safari, the system's in a browser that is not Safari.
  assert.equal(at(IPHONE+'Version/26.1 Mobile/15E148 Safari/604.1','iPhone').guide,'iphone26');
  assert.equal(at(IPHONE.replace('OS 18_6','OS 26_1')+'CriOS/140.0.0.0 Mobile/15E148 Safari/604.1','iPhone').guide,'iphone26');
  assert.equal(at(IPHONE+'CriOS/140.0.0.0 Mobile/15E148 Safari/604.1','iPhone').guide,'iphone');
  assert.equal(new HomeInstall(fakeWindow({agent:GALAXY_CHROME,platform:'Linux armv81',origin:'https://aerodt.example',secure:true,display:'standalone'})).sheet('ko'),null);
});

// One set of nodes for the sign-in page and the sidebar's card, so it is one guide.
function fakeDocument(){
  const node=tag=>({tag,className:'',textContent:'',innerHTML:'',attributes:{},children:[],handlers:{},
    setAttribute(name,value){this.attributes[name]=value;},append(...nodes){this.children.push(...nodes);},
    addEventListener(type,handler){this.handlers[type]=handler;}});
  return {createElement:node};
}
test('the guide is one set of nodes: head, steps with the picture before its sentence, the icon and what is there at the end, the button',()=>{
  const sheet={title:'AerODT 설치 안내',device:'삼성 갤럭시',done:'앱스 화면에 AerODT 아이콘 추가 완료',start:'홈 화면에 추가',openers:[],
    steps:[{picture:'<svg one/>',label:'하나',note:'',opener:{id:'samsung',label:'브라우저로 열기',href:'intent://x'}},{picture:'<svg two/>',label:'둘',note:'조심'}]};
  let started=0;
  const nodes=guideNodes(fakeDocument(),sheet,{prefix:'install',icon:'/account/app-icon-192.png',onStart:()=>started++});
  assert.deepEqual(nodes.map(node=>[node.tag,node.className]),[['header','install__head'],['ol','install__steps'],['p','install__done'],['button','install__start']]);
  assert.deepEqual(nodes[0].children.map(node=>[node.className,node.textContent]),[['install__title','AerODT 설치 안내'],['install__device','삼성 갤럭시']]);
  const [first,second]=nodes[1].children;
  assert.deepEqual(first.children.map(node=>node.className),['install__picture','install__words'],'the picture on the left, its sentence on the right');
  assert.equal(first.children[0].innerHTML,'<svg one/>');
  assert.deepEqual(first.children[1].children.map(node=>[node.tag,node.className,node.textContent]),[['strong','install__name','하나'],['a','install__link','브라우저로 열기']]);
  assert.deepEqual(first.children[1].children[1].attributes,{href:'intent://x','data-opener':'samsung'});
  assert.deepEqual(second.children[1].children.map(node=>[node.className,node.textContent]),[['install__name','둘'],['install__note','조심']]);
  assert.deepEqual(nodes[2].children.map(node=>[node.tag,node.attributes.src??node.textContent]),[['img','/account/app-icon-192.png'],['span','앱스 화면에 AerODT 아이콘 추가 완료']]);
  assert.equal(nodes[3].textContent,'홈 화면에 추가');assert.equal(nodes[3].attributes.type,'button');nodes[3].handlers.click();assert.equal(started,1);
  // The sidebar's card: its own head carries the title, its own button classes are added, a link that stands apart comes before the steps.
  const card=guideNodes(fakeDocument(),{...sheet,start:null,done:'',openers:[{id:'samsung',label:'브라우저로 열기',href:'intent://x'}]},
    {prefix:'app-install',title:false,classes:{link:'adt-btn adt-btn--s'}});
  assert.deepEqual(card.map(node=>node.className),['app-install__head','app-install__opener','app-install__steps']);
  assert.deepEqual(card[0].children.map(node=>node.className),['app-install__device']);
  assert.equal(card[1].children[0].className,'app-install__link adt-btn adt-btn--s');
  // The sign-in page lays it out as the sketch does, the picture never too narrow for its words.
  const css=read('user_application/web/hosting/account.css');
  assert.match(css,/\.install__step \{ position:relative; display:grid; grid-template-columns:minmax\(148px,11fr\) minmax\(0,10fr\);/);
  for(const part of ['install__title','install__device','install__name','install__note','install__link','install__done','install__app','install__start',
    'pic-sheet','pic-fill','pic-word--on'])assert.ok(css.includes(part),part);
  assert.ok(!/\.pic-word[^{]*\{[^}]*font-size/.test(css+read('user_application/web/shell/app_sidebar.css')),'the size of the words is the picture\'s own');
});
