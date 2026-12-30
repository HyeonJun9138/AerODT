// `vw` and `vh` that fell behind the window.
//
// An iPhone Duo running the app from its home-screen icon can leave these units at the size of the folded
// screen (466 x 678) after it is opened or turned, while the layout and the media queries already have the
// window's own size (867 x 669). Everything written in `vw` comes out at about half: home's cards stood small
// in the middle of an empty screen (the operator's phone, 2026-12-17). A page can neither set the units nor
// ask for them, only see how wide a box written in them turns out.
//
// So such boxes are measured beside one that fills the window. While they agree no style is read or changed,
// which is every other device. Once one does not, each declaration written in its units is written again as
// the same share of the window, from two variables that follow the window from then on. Style sheets go on
// writing `vw` and `vh`.
const WIDTH='--adt-window-vw',HEIGHT='--adt-window-vh';
// `vw` and `dvw` are measured apart: one can be right while the other is not.
const FAMILIES=Object.freeze(['','d','s','l']);
const across=`var(${WIDTH})`,down=`var(${HEIGHT})`;
const SHARES=Object.freeze({w:across,h:down,i:across,b:down,min:`min(${across},${down})`,max:`max(${across},${down})`});
// An address or a quoted text is passed over whole; what it holds is not a length.
const LENGTH=/url\([^)]*\)|"[^"]*"|'[^']*'|(^|[^\w#.-])([+-]?(?:\d+\.?\d*|\.\d+))([dsl]?)v(w|h|i|b|min|max)(?![\w-])/gi;
const USED=/\d[dsl]?v(?:w|h|i|b|min|max)\b/i;
// A page's own scroll bar is in `vw` and not in the window; that much apart is how the unit is meant.
const SCROLL_BAR=24;

// `value` with every length in the units of `families` as a share of the window.
export function inWindowUnits(value,families){
  return value.replace(LENGTH,(written,before,count,family,side)=>
    side&&families.has(family.toLowerCase())?`${before}calc(${count}*${SHARES[side.toLowerCase()]})`:written);
}

// The declarations of a rule as it writes them. A shorthand stays whole: one that holds a variable
// answers nothing for its longhands.
function declarations(text){
  const found=[];
  let depth=0,quote='',start=0;
  const take=end=>{
    const part=/^\s*([\w-]+)\s*:\s*([\s\S]*?)\s*(!\s*important)?\s*$/i.exec(text.slice(start,end));
    if(part)found.push({name:part[1],value:part[2],priority:part[3]?'important':''});
    start=end+1;
  };
  for(let at=0;at<text.length;at++){
    const mark=text[at];
    if(quote){if(mark==='\\')at++;else if(mark===quote)quote='';}
    else if(mark==='"'||mark==="'")quote=mark;
    else if(mark==='(')depth++;
    else if(mark===')')depth--;
    else if(mark===';'&&depth===0)take(at);
  }
  take(text.length);
  return found;
}

export function installViewportUnits({window=globalThis.window}={}){
  const document=window.document,root=document.documentElement;
  if(typeof window.ResizeObserver!=='function')return;
  const behind=new Set(),sizes=new Map();

  const writeRule=style=>{
    const text=style.cssText;
    if(!USED.test(text))return;
    for(const {name,value,priority} of declarations(text)){
      const next=inWindowUnits(value,behind);
      if(next!==value)style.setProperty(name,next,priority);
    }
  };
  const writeSheet=sheet=>{
    let rules;
    try{rules=sheet?.cssRules;}catch{return;}              // another origin's sheet is not ours to read
    writeRules(rules);
  };
  function writeRules(rules){
    for(const rule of rules??[]){
      if(rule.style)writeRule(rule.style);
      if(rule.styleSheet)writeSheet(rule.styleSheet);      // @import
      else if(rule.cssRules?.length)writeRules(rule.cssRules);   // @media, @supports, @keyframes, nesting
    }
  }
  const writeTree=tree=>{for(const sheet of [...tree.styleSheets,...tree.adoptedStyleSheets??[]])writeSheet(sheet);};
  // The document, and the shadow tree of each work window that is open.
  const trees=()=>[document,...Array.from(document.querySelectorAll('*'),node=>node.shadowRoot).filter(Boolean)];
  // A sheet that arrives later is written as its load passes, before the page shows what it styles.
  const watch=tree=>tree.addEventListener('load',event=>{if(event.target?.sheet)writeSheet(event.target.sheet);},true);
  // A work window opened later may be given copies made before any of this (work_windows.js keeps them).
  const watchWindows=()=>{
    const attach=window.Element.prototype.attachShadow;
    window.Element.prototype.attachShadow=function attachShadow(...args){
      const tree=attach.apply(this,args);
      watch(tree);queueMicrotask(()=>writeTree(tree));
      return tree;
    };
  };

  const frame=document.createElement('div');
  frame.setAttribute('aria-hidden','true');
  frame.style.cssText='position:fixed;inset:0 var(--adt-edge-right,0px) 0 0;z-index:-1;visibility:hidden;pointer-events:none;contain:strict';
  const boxes=FAMILIES.map(family=>{
    const box=document.createElement('div');box.style.width=`100${family}vw`;
    return [family,box];
  });
  frame.append(...boxes.map(([,box])=>box));

  const follow=()=>{
    const page=sizes.get(frame);
    if(!page?.width||!page.height)return;
    const before=behind.size;
    for(const [family,box] of boxes){
      const width=sizes.get(box)?.width;
      if(width&&Math.abs(width-page.width)>Math.max(SCROLL_BAR,page.width*.04))behind.add(family);
    }
    if(!behind.size)return;
    root.style.setProperty(WIDTH,`${page.width/100}px`);root.style.setProperty(HEIGHT,`${page.height/100}px`);
    if(behind.size===before)return;
    for(const tree of trees()){
      writeTree(tree);
      if(!before)watch(tree);
    }
    if(!before)watchWindows();
  };
  const observer=new window.ResizeObserver(entries=>{
    for(const {target,contentRect} of entries)sizes.set(target,contentRect);
    follow();
  });
  root.append(frame);
  for(const node of [frame,...boxes.map(([,box])=>box)])observer.observe(node);
}
