import test from 'node:test';
import assert from 'node:assert/strict';
import {MOTION_CHOICES,MOTION_KEY,followMotion,installMotion,resolveMotion} from '../../../../user_application/web/design_system/motion.js';
import {installScreenMotion,motionSetting} from '../../../../user_application/web/design_system/motion_setting.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

const ALWAYS='(min-width:0px)',NEVER='(not (min-width:0px))';
const REDUCE='(prefers-reduced-motion: reduce)',PLAY='(prefers-reduced-motion:no-preference)';
const store=(initial={})=>{const saved=new Map(Object.entries(initial));
  return {saved,getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)};};
const media=text=>({mediaText:text});
const rule=(text,...inner)=>({media:media(text),cssRules:inner});
const plain=()=>({selectorText:'.a',cssRules:[]});
const sheet=(...rules)=>({media:media(''),cssRules:rules});
// A window and a document with just what the installer touches. `system` is what the
// operating system says; the fake browser answers the two clauses the installer writes.
function page({system='reduce',sheets=[]}={}){
  const listeners={document:[],window:[]};
  class Element{attachShadow(){
    const root={styleSheets:[],adoptedStyleSheets:[],listeners:[],addEventListener(type,fn,capture){root.listeners.push({type,fn,capture});},
      removeEventListener(type,fn){root.listeners=root.listeners.filter(item=>item.fn!==fn);}};
    return root;}}
  const answer=query=>{
    let text=String(query).replaceAll(NEVER,'false').replaceAll(ALWAYS,'true')
      .replace(/\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g,String(system==='reduce'))
      .replace(/\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/g,String(system!=='reduce'));
    return text.split(' and ').every(part=>part.trim()==='true');
  };
  const events=[];
  const document={styleSheets:sheets,adoptedStyleSheets:[],documentElement:{dataset:{}},
    addEventListener(type,fn,capture){listeners.document.push({type,fn,capture});},
    removeEventListener(type,fn){listeners.document=listeners.document.filter(item=>item.fn!==fn);},
    dispatchEvent(event){events.push(event);return true;}};
  const window={Element,CustomEvent:class{constructor(type,init){this.type=type;this.detail=init?.detail;}},
    matchMedia:query=>({media:String(query),matches:answer(query)}),
    addEventListener(type,fn){listeners.window.push({type,fn});},removeEventListener(type,fn){listeners.window=listeners.window.filter(item=>item.fn!==fn);}};
  document.defaultView=window;
  const fire=(target,type,event)=>{for(const item of [...listeners[target]])if(item.type===type)item.fn(event);};
  return {window,document,listeners,events,fire,Element};
}

test('a media query reads as the chosen motion, and as written when the system decides',()=>{
  assert.equal(followMotion(REDUCE,'system'),REDUCE);
  assert.equal(followMotion(REDUCE,'full'),NEVER);
  assert.equal(followMotion(PLAY,'full'),ALWAYS);
  assert.equal(followMotion(REDUCE,'reduced'),ALWAYS);
  assert.equal(followMotion(PLAY,'reduced'),NEVER);
  assert.equal(followMotion('(prefers-reduced-motion)','full'),NEVER,'the bare question asks for reduce');
  assert.equal(followMotion('(max-width:600px) and (Prefers-Reduced-Motion : Reduce)','full'),`(max-width:600px) and ${NEVER}`,'only the motion clause changes');
  assert.equal(followMotion(`screen and ${PLAY}, print`,'reduced'),`screen and ${NEVER}, print`);
  assert.equal(followMotion('(prefers-reduced-motion: something-new)','full'),'(prefers-reduced-motion: something-new)','an answer it does not know is left alone');
  assert.equal(followMotion('(min-width:700px)','full'),'(min-width:700px)');
  assert.equal(followMotion(REDUCE,'nonsense'),REDUCE);
  assert.deepEqual(Object.keys(MOTION_CHOICES),['full','system','reduced']);
  assert.equal(resolveMotion('system'),'system');assert.equal(resolveMotion('reduced'),'reduced');
  assert.equal(resolveMotion('loud'),'full');assert.equal(resolveMotion(null),'full','a browser that was never asked plays');
});

test('a browser that was never asked plays, even where the system asks for less',()=>{
  const still=rule(REDUCE,plain()),moving=rule(PLAY,plain());
  const {window,document}=page({system:'reduce',sheets:[sheet(still,moving)]});
  const storage=store();
  const motion=installMotion({window,document,storage});
  assert.equal(motion.value,'full');assert.equal(document.documentElement.dataset.motion,'full');
  assert.equal(still.media.mediaText,NEVER);assert.equal(moving.media.mediaText,ALWAYS);
  assert.equal(window.matchMedia(REDUCE).matches,false,'a remote session says reduce; the page plays');
  assert.equal(motion.reduced,false);assert.equal(motion.systemReduced,true);
  assert.equal(storage.saved.size,0,'nothing is written until something is chosen');
  motion.destroy();
});

test('left to the system, the page is exactly as the browser has it',()=>{
  const still=rule(REDUCE,plain()),moving=rule(PLAY,plain());
  const {window,document}=page({sheets:[sheet(still,moving)]});
  const motion=installMotion({window,document,storage:store({[MOTION_KEY]:'system'})});
  assert.equal(motion.value,'system');assert.equal(document.documentElement.dataset.motion,'system');
  assert.equal(still.media.mediaText,REDUCE);assert.equal(moving.media.mediaText,PLAY);
  let read=0;
  document.styleSheets.push({media:media(''),get cssRules(){read++;return [];}});
  motion.scan();assert.equal(read,1);read=0;
  const fresh=page({sheets:[{media:media(''),get cssRules(){read++;return [];}}]});
  installMotion({window:fresh.window,document:fresh.document,storage:store({[MOTION_KEY]:'system'})}).destroy();
  assert.equal(read,0,'and no sheet is even read while the system decides');
  assert.equal(window.matchMedia(REDUCE).matches,true,'a remote session still says reduce');
  assert.equal(motion.reduced,true);assert.equal(motion.systemReduced,true);
  motion.destroy();
});

test('a choice to play everything turns every motion rule the page has, however deep',()=>{
  const still=rule(REDUCE,plain()),moving=rule(PLAY,plain());
  const nested={cssRules:[plain(),rule(`(max-width:600px) and ${REDUCE}`)]};        // inside @supports or @layer
  const imported={media:media(PLAY),styleSheet:sheet(rule(REDUCE))};                  // @import … (prefers-reduced-motion…)
  const foreign={media:media(''),get cssRules(){throw new Error('SecurityError');}};
  const linked={media:media(REDUCE),cssRules:[]};                                     // <link media="…">
  const other=rule('(max-width:700px)',plain());
  const {window,document,events}=page({sheets:[sheet(still,moving,nested,imported,other),foreign,linked]});
  const storage=store({[MOTION_KEY]:'full'});
  const motion=installMotion({window,document,storage});
  assert.equal(motion.value,'full','found again from the browser');
  assert.equal(document.documentElement.dataset.motion,'full');
  assert.equal(still.media.mediaText,NEVER);assert.equal(moving.media.mediaText,ALWAYS);
  assert.equal(nested.cssRules[1].media.mediaText,`(max-width:600px) and ${NEVER}`);
  assert.equal(imported.media.mediaText,ALWAYS);assert.equal(imported.styleSheet.cssRules[0].media.mediaText,NEVER);
  assert.equal(linked.media.mediaText,NEVER);
  assert.equal(other.media.mediaText,'(max-width:700px)','a rule that never asked about motion is not touched');
  assert.equal(window.matchMedia(REDUCE).matches,false,'scripts are told the same');
  assert.equal(window.matchMedia(PLAY).matches,true);
  assert.equal(motion.reduced,false);assert.equal(motion.systemReduced,true,'what the system says is still known');

  assert.equal(motion.set('reduced'),true);
  assert.equal(still.media.mediaText,ALWAYS,'rewritten from what the rule first said, not from the last rewrite');
  assert.equal(moving.media.mediaText,NEVER);assert.equal(storage.saved.get(MOTION_KEY),'reduced');
  assert.deepEqual(events.map(event=>[event.type,event.detail.motion]),[['aerodt-motion','reduced']]);
  assert.equal(motion.set('reduced'),false,'choosing what is chosen does nothing');assert.equal(events.length,1);

  assert.equal(motion.set('system'),true);
  assert.equal(still.media.mediaText,REDUCE,'and the rules read as they were written again');
  assert.equal(moving.media.mediaText,PLAY);assert.equal(nested.cssRules[1].media.mediaText,`(max-width:600px) and ${REDUCE}`);
  assert.equal(storage.saved.get(MOTION_KEY),'system','leaving it to the system is a choice, and is remembered');
  assert.equal(window.matchMedia(REDUCE).matches,true);
  assert.equal(motion.set('full'),true);assert.equal(still.media.mediaText,NEVER);
  assert.equal(storage.saved.has(MOTION_KEY),false,'the default is not something to remember');
  motion.destroy();
});

test('sheets that arrive later are turned as they load, in the page and inside a work window',()=>{
  const {window,document,fire,Element}=page();
  const motion=installMotion({window,document,storage:store({[MOTION_KEY]:'full'})});
  const late=rule(REDUCE,plain());
  document.styleSheets.push(sheet(late));
  fire('document','load',{target:{tagName:'IMG'}});
  assert.equal(late.media.mediaText,REDUCE,'a picture finishing is not a reason to read every sheet');
  fire('document','load',{target:{tagName:'LINK'}});
  assert.equal(late.media.mediaText,NEVER);
  // A work window keeps its own copies of the page's sheets inside a shadow tree.
  const root=new Element().attachShadow({mode:'open'});
  const inside=rule(PLAY,plain());
  root.styleSheets.push(sheet(inside));
  assert.equal(root.listeners.length,1);assert.equal(root.listeners[0].type,'load');assert.equal(root.listeners[0].capture,true,'seen before the page\'s own handler shows the window');
  root.listeners[0].fn({target:{tagName:'LINK'}});
  assert.equal(inside.media.mediaText,ALWAYS);
  // A sheet handed over without a load: the next time anything is read, or when asked.
  const adopted=rule(REDUCE);root.adoptedStyleSheets.push(sheet(adopted));
  motion.scan();assert.equal(adopted.media.mediaText,NEVER);
  motion.set('system');
  assert.equal(inside.media.mediaText,PLAY);assert.equal(adopted.media.mediaText,REDUCE);
  const quiet=rule(REDUCE);document.styleSheets.push(sheet(quiet));
  fire('document','load',{target:{tagName:'LINK'}});
  assert.equal(quiet.media.mediaText,REDUCE,'nothing is rewritten while the system decides');
  motion.destroy();
});

test('one per window, and taking it away leaves the page as it was found',()=>{
  const still=rule(REDUCE);
  const {window,document,listeners,Element}=page({system:'no-preference',sheets:[sheet(still)]});
  const ask=window.matchMedia,attach=Element.prototype.attachShadow;
  const motion=installMotion({window,document,storage:store({[MOTION_KEY]:'reduced'})});
  assert.equal(installMotion({window,document,storage:store()}),motion,'a second import gets the first one\'s');
  assert.equal(still.media.mediaText,ALWAYS);assert.equal(window.matchMedia(REDUCE).matches,true,'stilled on a machine that would play');
  assert.equal(motion.systemReduced,false);
  assert.notEqual(Element.prototype.attachShadow,attach);
  motion.destroy();motion.destroy();
  assert.equal(still.media.mediaText,REDUCE);assert.equal(window.matchMedia,ask);assert.equal(Element.prototype.attachShadow,attach);
  assert.deepEqual([listeners.document.length,listeners.window.length],[0,0]);
  assert.notEqual(installMotion({window,document,storage:store()}),motion);
});

test('an unreadable or unknown stored choice is the default, and a choice still holds without storage',()=>{
  const broken={getItem(){throw new Error('denied');},setItem(){throw new Error('denied');},removeItem(){throw new Error('denied');}};
  const first=page();
  const motion=installMotion({window:first.window,document:first.document,storage:broken});
  assert.equal(motion.value,'full');assert.equal(motion.set('reduced'),true);assert.equal(motion.value,'reduced');
  motion.destroy();
  const second=page();
  const odd=installMotion({window:second.window,document:second.document,storage:store({[MOTION_KEY]:'loud'})});
  assert.equal(odd.value,'full');odd.destroy();
});

test('the settings row is three choices, and says why nothing moves when it is left to a system that asked for that',()=>{
  const {window,document}=page();
  const motion=installMotion({window,document,storage:store()});
  const ui=motionSetting({document:fakeDocument,motion});
  // What the choice does is the row's title (said on hover), not a line under it.
  const buttons=ui.row.querySelectorAll('button'),note=()=>ui.row.querySelector('div.scene-row').getAttribute('title');
  assert.equal(ui.row.querySelector('p.scene-note'),null);
  assert.deepEqual(buttons.map(button=>button.textContent),['항상 재생','시스템 설정','줄이기']);
  assert.equal(ui.row.querySelector('div.scene-choices').getAttribute('role'),'radiogroup');
  for(const button of buttons){assert.equal(button.getAttribute('role'),'radio');assert.equal(button.getAttribute('type'),'button');}
  const chosen=()=>buttons.filter(button=>button.getAttribute('aria-checked')==='true').map(button=>button.textContent);
  assert.deepEqual(chosen(),['항상 재생']);
  assert.equal(buttons.filter(button=>button.getAttribute('tabindex')==='0').length,1,'one stop for the keyboard');
  assert.match(note(),/화면 전환과 로딩 표시 항상 재생/);assert.doesNotMatch(note(),/새로고침/);
  buttons[1].click();
  assert.equal(motion.value,'system');assert.deepEqual(chosen(),['시스템 설정']);
  assert.match(note(),/움직임 줄이기를 알리는 중/);assert.match(note(),/새로고침 뒤 적용/,'a few screens read the answer once at start');
  let prevented=false;
  buttons[1].onkeydown({key:'ArrowRight',preventDefault(){prevented=true;}});
  assert.equal(motion.value,'reduced');assert.equal(prevented,true);assert.deepEqual(chosen(),['줄이기']);
  buttons[2].onkeydown({key:'ArrowRight',preventDefault(){}});assert.equal(motion.value,'full','and round again');
  buttons[0].onkeydown({key:'Enter'});assert.equal(motion.value,'full');
  motion.destroy();
  const calm=page({system:'no-preference'});
  const playing=installMotion({window:calm.window,document:calm.document,storage:store({[MOTION_KEY]:'system'})});
  assert.match(motionSetting({document:fakeDocument,motion:playing}).row.querySelector('div.scene-row').getAttribute('title'),/설정대로 재생/);
  playing.destroy();
});

test('the page mounts the row once, where the settings panel keeps a place for it',()=>{
  const {window,document}=page();
  const section=new FakeElement('section');section.setAttribute('id','motion-settings');
  Object.assign(document,{createElement:fakeDocument.createElement,getElementById:id=>id==='motion-settings'?section:null});
  const motion=installScreenMotion(document,{storage:store({[MOTION_KEY]:'full'})});
  assert.equal(motion.value,'full');
  assert.equal(section.querySelectorAll('div.motion-setting').length,1);
  assert.equal(installScreenMotion(document),motion);
  assert.equal(section.querySelectorAll('div.motion-setting').length,1,'a second call adds nothing');
  motion.destroy();
  const bare=page();
  Object.assign(bare.document,{getElementById:()=>null});
  installScreenMotion(bare.document,{storage:store()}).destroy();
});
