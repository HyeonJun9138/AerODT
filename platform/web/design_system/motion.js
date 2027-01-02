// Screen motion: a browser-local presentation preference, like the theme. It never
// reaches the server and never changes what the twin shows, only whether the screen moves.
//
// Styles and scripts ask the browser one question, `prefers-reduced-motion`, and the
// browser answers for the operating system. That answer is not always the person's:
// a remote desktop session switches the system's animations off to save bandwidth,
// and every transition and loading mark on the page went with them. So the answer is
// the person's to give here: `full` plays everything whatever the system says, `system`
// leaves the browser's answer alone, and `reduced` stills the screen. A browser that
// has never been asked plays (`full`); `reduced` and `system` are one press away in
// the settings.
//
// Nothing else has to know. Styles keep writing `@media (prefers-reduced-motion: …)`
// and scripts keep calling `matchMedia`. While a choice other than `system` is in force
// the motion clause of every media rule the page has loaded is replaced by one that is
// always true or always false, and `matchMedia` is asked the same rewritten question.
export const MOTION_KEY='aerodt.motion.v1';
export const MOTION_CHOICES=Object.freeze({
  full:Object.freeze({label:'항상 재생'}),
  system:Object.freeze({label:'시스템 설정'}),
  reduced:Object.freeze({label:'줄이기'}),
});
export const DEFAULT_MOTION='full';
// The one choice under which nothing on the page is rewritten.
const SYSTEM='system';
const INSTALLED=Symbol.for('aerodt.screenMotion');
const CLAUSE=/\(\s*prefers-reduced-motion\s*(?::\s*([a-z-]+)\s*)?\)/gi;
const MENTIONS=/prefers-reduced-motion/i;
// Clauses any media query can carry in place of the motion one.
const ALWAYS='(min-width:0px)',NEVER='(not (min-width:0px))';

export function resolveMotion(stored){
  return Object.hasOwn(MOTION_CHOICES,stored)?stored:DEFAULT_MOTION;
}
export function readStoredMotion(storage){
  try{return (storage??globalThis.localStorage)?.getItem(MOTION_KEY)??null;}catch{return null;}
}
// A media query as it reads once the motion question is settled by `motion`.
export function followMotion(query,motion){
  const text=String(query??'');
  if(motion!=='full'&&motion!=='reduced')return text;
  return text.replace(CLAUSE,(clause,value)=>{
    // `(prefers-reduced-motion)` on its own asks whether anything but no-preference is set.
    const asks=value===undefined?'reduce':value.toLowerCase();
    if(asks!=='reduce'&&asks!=='no-preference')return clause;
    return (asks==='reduce')===(motion==='reduced')?ALWAYS:NEVER;
  });
}

// One per window. The second caller gets the first one's controller, whatever URL it
// imported this module by.
export function installMotion({window=globalThis.window,document=window?.document,storage}={}){
  if(window?.[INSTALLED])return window[INSTALLED];
  // What the rules said before they were rewritten, by the list that holds the words.
  const seen=new WeakMap(),roots=new Set();
  const original=window?.matchMedia,ownQuestion=Boolean(window)&&Object.hasOwn(window,'matchMedia');
  const ask=typeof original==='function'?original.bind(window):null;
  const ElementType=window?.Element??null,attach=ElementType?.prototype?.attachShadow??null;
  let motion=resolveMotion(readStoredMotion(storage)),destroyed=false,rewritten=false;

  // What the first script of the page settled before the first paint (shell/scenes/first_scene.js), with the words it
  // found: another choice later on goes back to those.
  for(const [list,original] of window?.[Symbol.for('aerodt.screenMotion.first')]??[])seen.set(list,{original,motion});

  const follow=list=>{
    if(!list||typeof list.mediaText!=='string')return;
    let entry=seen.get(list);
    if(!entry){
      if(!MENTIONS.test(list.mediaText))return;
      entry={original:list.mediaText,motion:SYSTEM};seen.set(list,entry);
    }
    if(entry.motion===motion)return;
    try{list.mediaText=followMotion(entry.original,motion);entry.motion=motion;}catch{ /* a list the page may not write */ }
  };
  const walkRules=rules=>{
    for(const rule of rules??[]){
      if(rule.media)follow(rule.media);
      if(rule.styleSheet)walk(rule.styleSheet);          // @import
      else if(rule.cssRules?.length)walkRules(rule.cssRules);   // @media, @supports, @layer, nesting
    }
  };
  function walk(sheet){
    if(!sheet)return;
    follow(sheet.media);
    let rules;
    try{rules=sheet.cssRules;}catch{return;}             // another origin's sheet is not ours to read
    walkRules(rules);
  }
  const sheetsOf=owner=>[...(owner?.styleSheets??[]),...(owner?.adoptedStyleSheets??[])];
  // Every sheet the page has now: the document's and each shadow tree's.
  const scan=()=>{
    for(const sheet of sheetsOf(document))walk(sheet);
    for(const reference of roots){
      const root=reference.deref?.();
      if(!root){roots.delete(reference);continue;}
      for(const sheet of sheetsOf(root))walk(sheet);
    }
  };
  // Sheets arrive late: a studio's own, a work window's copies inside its shadow tree.
  // Their load is seen on the way down, before the page's own handler shows what they style.
  const onLoad=event=>{
    const target=event?.target;
    if(motion!==SYSTEM&&(target?.sheet||String(target?.tagName).toUpperCase()==='LINK'))scan();
  };
  const onReady=()=>{if(motion!==SYSTEM)scan();};
  const watch=root=>{
    roots.add(typeof globalThis.WeakRef==='function'?new globalThis.WeakRef(root):{deref:()=>root});
    root.addEventListener?.('load',onLoad,true);
  };
  if(attach){
    ElementType.prototype.attachShadow=function attachShadow(...args){
      const root=attach.apply(this,args);
      if(!destroyed&&root)watch(root);
      return root;
    };
  }
  if(ask)window.matchMedia=query=>ask(followMotion(query,motion));
  document?.addEventListener?.('load',onLoad,true);
  document?.addEventListener?.('DOMContentLoaded',onReady);
  window?.addEventListener?.('load',onReady);

  // While the system decides and nothing was ever rewritten, no sheet is read at all.
  const paint=()=>{
    if(document?.documentElement?.dataset)document.documentElement.dataset.motion=motion;
    if(motion!==SYSTEM)rewritten=true;
    if(rewritten)scan();
  };
  const controller={
    get value(){return motion;},
    // What the operating system says, whatever was chosen here.
    get systemReduced(){try{return Boolean(ask?.('(prefers-reduced-motion: reduce)').matches);}catch{return false;}},
    // What styles and scripts are told now.
    get reduced(){return motion===SYSTEM?controller.systemReduced:motion==='reduced';},
    set(next,{remember=true}={}){
      const value=resolveMotion(next);
      if(remember){
        try{
          const store=storage??globalThis.localStorage;
          // The default is not something to remember: a browser that was never asked gets it anyway.
          if(value===DEFAULT_MOTION)store?.removeItem?.(MOTION_KEY);else store?.setItem(MOTION_KEY,value);
        }catch{ /* still applied to this tab */ }
      }
      if(value===motion)return false;
      motion=value;paint();
      document?.dispatchEvent?.(new (window?.CustomEvent??globalThis.CustomEvent)('aerodt-motion',{detail:{motion:value}}));
      return true;
    },
    scan,
    destroy(){
      if(destroyed)return;
      motion=SYSTEM;paint();destroyed=true;
      // In a browser the question is the window type's own; only the wrapper was ever put on the window.
      if(ask){if(ownQuestion)window.matchMedia=original;else delete window.matchMedia;}
      if(attach)ElementType.prototype.attachShadow=attach;
      document?.removeEventListener?.('load',onLoad,true);
      document?.removeEventListener?.('DOMContentLoaded',onReady);
      window?.removeEventListener?.('load',onReady);
      for(const reference of roots)reference.deref?.()?.removeEventListener?.('load',onLoad,true);
      roots.clear();
      if(window?.[INSTALLED]===controller)delete window[INSTALLED];
    },
  };
  if(window)window[INSTALLED]=controller;
  paint();
  return controller;
}
