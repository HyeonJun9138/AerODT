// What a workspace shows inside, in the home's language (2026-11-28, user request: English for the studio interiors).
//
// The studios write their screens in Korean. This layer does not rewrite them: when the home's language is English it
// reads what reaches the screen and shows its English from a phrasebook (`/static/language/en/*.json`), and puts the
// Korean back when the language returns. A phrase the book does not hold stays Korean, so nothing is ever invented.
// In Korean nothing here runs: no observer, no request.
//
// A phrasebook key is the Korean as the code writes it, with `{}` where a value goes ("버티포트 {}곳 선택").
// Its English fills the holes in order with `{}`, or by number (`{1}`, `{2}`) when English needs another order.
import {LANGUAGE_EVENT,readHomeLanguage} from './home_language.js';

const HANGUL=/[가-힣]/;
const HANGUL_ALL=/[가-힣]/g;
const NUMBER=/\d+(?:,\d{3})*(?:\.\d+)?/g;
const EDGE=/^[,:;]\s*|\s*[,:;]$/g;
const NUMBER_SPLIT=/(\d+(?:,\d{3})*(?:\.\d+)?)/;
const BREAKS=/(, |: | \/ | → | — | · | \(|\) |\)$)/;
const CACHE_LIMIT=4000,MISS_LIMIT=3000;
const escape=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

// A short single word: a place, a vertiport, a person. Kept as written when the book does not know it.
const nameLike=text=>{const core=String(text).trim();return core.length>0&&core.length<=10&&!/\s/.test(core);};

function fill(english,values){
  let next=0;
  return english.replace(/\{(\d*)\}/g,(_,index)=>String(values[index===''?next++:Number(index)-1]??''));
}

export class Phrasebook{
  constructor(entries={}){this.exact=new Map();this.templates=[];this.cache=new Map();this.misses=new Set();this.add(entries);}
  get size(){return this.exact.size;}
  add(entries){
    for(const [korean,english] of Object.entries(entries??{})){
      if(typeof english!=='string'||!english.trim())continue;
      const key=korean.trim();
      this.put(key,english);
      // A fragment the code joins after a comma (", 잡음 {}%") is met on the screen without it.
      const bare=key.replace(EDGE,'').trim();
      if(bare!==key&&HANGUL.test(bare))this.put(bare,english.trim().replace(EDGE,'').trim());
    }
    this.templates.sort((a,b)=>b.weight-a.weight);
    this.cache.clear();
    return this;
  }
  put(key,english){
    if(!key||!english||this.exact.has(key))return;
    this.exact.set(key,english);
    if(!key.includes('{}'))return;
    const parts=key.split('{}'),literal=parts.join('');
    const hangul=(literal.match(HANGUL_ALL)??[]).length;
    if(!hangul)return;
    // A hole at either end of a long phrase may be empty (an optional ending the code leaves out); others hold something.
    const last=parts.length-2;
    const hole=index=>hangul>=4&&((index===0&&parts[0]==='')||(index===last&&parts[last+1]===''))?'(.*?)':'(.+?)';
    let source='^';
    parts.forEach((part,index)=>{source+=escape(part);if(index<=last)source+=hole(index);});
    this.templates.push({english,hangul,weight:literal.length,anchor:parts.reduce((a,b)=>b.length>a.length?b:a,''),
      pattern:new RegExp(source+'$','s')});
  }
  // One phrase, whole: as written, with its numbers put back, or through a template with its values.
  phrase(text,depth=0){
    const exact=this.exact.get(text);
    if(exact!==undefined&&!text.includes('{}'))return exact;
    const numbers=[];
    const shape=text.replace(NUMBER,number=>{numbers.push(number);return '{}';});
    if(numbers.length){
      const counted=this.exact.get(shape);
      if(counted!==undefined)return fill(counted,numbers);
    }
    if(depth>2)return null;
    for(const template of this.templates){
      if(!text.includes(template.anchor))continue;
      const found=template.pattern.exec(text);
      if(!found)continue;
      const values=[];let fits=true;
      for(const value of found.slice(1)){
        if(!HANGUL.test(value)){values.push(value);continue;}
        // A counter ("{}개", "{}시") takes a number or a code, never a word: "고양시" is a city, not "고양:00".
        if(template.hangul<2){fits=false;break;}
        const said=this.phrase(value.trim(),depth+1)??this.pieces(value,depth+1);
        // A value the book does not know is kept only when it reads as a name ("여의도"): a template must not swallow
        // a whole other phrase and leave it half in Korean.
        if(said===null&&!nameLike(value)){fits=false;break;}
        values.push(said??value);
      }
      if(fits)return fill(template.english,values);
    }
    return this.joined(text);
  }
  // Text the code joins around its numbers ("4" + "석", "기지국 " + 3 + "곳"): said when the book knows every part.
  joined(text){
    const parts=text.split(NUMBER_SPLIT);
    if(parts.length<3)return null;
    let out='';
    for(let index=0;index<parts.length;index+=1){
      const part=parts[index];
      if(index%2||!HANGUL.test(part)){out+=part;continue;}
      const core=part.trim(),english=this.exact.get(core);
      if(english===undefined||core.includes('{}'))return null;
      const said=part.replace(core,()=>english);
      // English keeps a space between a number and a word: "4 seats", "5 min".
      out+=(/\d$/.test(out)&&/^[A-Za-z]/.test(said)?' ':'')+said;
      if(index+1<parts.length&&/[A-Za-z]$/.test(said))out+=' ';
    }
    return out.replace(/ {2,}/g,' ');
  }
  // Several phrases joined by a comma, a colon, a slash or brackets ("선택 (V): 끌어서 옮기기, 빈 곳을 끌면 화면 이동").
  // The longest run of pieces the book knows is said as one; the result is all English, or nothing, apart from names.
  pieces(text,depth=0){
    const parts=text.split(BREAKS);
    if(parts.length<2)return null;
    let out='',said=0,index=0;
    while(index<parts.length){
      const part=parts[index];
      if(!HANGUL.test(part)){out+=part;index+=1;continue;}
      let found=null,end=index;
      for(let stop=parts.length-1;stop>=index&&found===null;stop-=2){
        const run=parts.slice(index,stop+1).join(''),core=run.trim();
        if(!core||(stop>index&&!HANGUL.test(core)))continue;
        const english=stop===index?this.phrase(core,depth):this.exact.get(core)??null;
        if(english!==null){found=run.replace(core,()=>english);end=stop;}
      }
      if(found===null){
        if(!nameLike(part)){this.miss(part.trim());return null;}
        found=part;
      }else said+=1;
      out+=found;index=end+1;
    }
    return said?out:null;
  }
  // A tooltip of several lines: each line is its own phrase.
  lines(text){
    let said=0,whole=true;
    const out=text.split('\n').map(line=>{
      const core=line.trim();
      if(!HANGUL.test(core))return line;
      const english=this.phrase(core)??this.pieces(core);
      if(english===null){this.miss(core);if(!nameLike(core))whole=false;return line;}
      said+=1;return line.replace(core,()=>english);
    });
    return said&&whole?out.join('\n'):null;
  }
  miss(text){if(this.misses.size<MISS_LIMIT)this.misses.add(text);}
  translate(text){
    const source=String(text??'');
    if(!HANGUL.test(source))return source;
    const core=source.trim();
    let english=this.cache.get(core);
    if(english===undefined){
      english=core.includes('\n')?this.lines(core):this.phrase(core)??this.pieces(core);
      if(english===null)this.miss(core);
      if(this.cache.size>=CACHE_LIMIT)this.cache.clear();
      this.cache.set(core,english);
    }
    // The code joins some phrases with a middle dot; English reads them with a comma.
    return english===null?source:source.replace(core,()=>english.replace(/ · /g,', '));
  }
}

// The dictionaries a page needs first: the shared ones and its own domain's. `#/uam/design_analysis` → "uam".
// The other domains' follow (`laterFiles`), since a phrase may reach a screen of another domain; the first English
// a phrase was given wins, so a page's own domain always speaks its own words.
export const languageDomain=hash=>String(hash??'').replace(/^#\/?/,'').split('/')[0]||'';
export function dictionaryFiles(index,language,domain){
  const groups=index?.[language]??{};
  return [...(groups.common??[]),...(domain&&domain!=='common'?groups[domain]??[]:[])];
}
export function laterFiles(index,language,domain){
  const first=new Set(dictionaryFiles(index,language,domain));
  return Object.values(index?.[language]??{}).flat().filter(file=>!first.has(file));
}

const SKIP='script,style,textarea,[contenteditable],[translate="no"],[data-language="keep"]';
// What a person sees or hears.
const ATTRIBUTES=['title','placeholder','alt','label','aria-label'];
// Names by which window chrome and styles find their buttons (window_workspace.js, window_workspace.css,
// street_view.css): these stay as the code wrote them, and the visible `title` beside them is said in English.
const CODE_NAMES=new Set(['정보 창 숨기기','레이더 접기','의사결정 로직 닫기','버티포트 상세 닫기','버티포트 정보 닫기','설정 닫기','지도 시점',
  ...['조종사 컨트롤','PSU 컨트롤'].flatMap(name=>['닫기','접기','펼치기'].map(end=>name+' '+end))]);

let current=null;
// For text that never becomes a DOM node (a canvas label): the English when the page is in English, else as given.
export function interiorText(text){return current?.active?current.book.translate(text):text;}
// The name the code gave an element, also while the page says it in English: how a redrawn panel finds the control that
// had the keyboard.
export const codeName=element=>current?.codeName(element)??element?.getAttribute?.('aria-label')??null;
// The page's layer, for a check that asks what it could not say (`misses()`).
export function interiorLanguageState(){return current;}

export function installInteriorLanguage({document=globalThis.document,window=globalThis.window,storage,
  fetch=globalThis.fetch?.bind(globalThis),index='/static/language/index.json'}={}){
  if(!document?.documentElement||current)return current;
  const book=new Phrasebook();
  const texts=new WeakMap(),attributes=new WeakMap();
  const roots=new Set([document]);
  const loaded=new Set();
  const state={book,active:false,ready:Promise.resolve(),language:'ko'};
  let observer=null,indexPromise=null;

  const skipped=node=>{
    const element=node.nodeType===1?node:node.parentElement;
    return Boolean(element?.closest?.(SKIP));
  };
  const turnText=node=>{
    const now=node.data,kept=texts.get(node);
    if(kept&&kept.english===now)return;
    if(!HANGUL.test(now)){if(kept)texts.delete(node);return;}
    if(skipped(node))return;
    const english=book.translate(now);
    if(english===now)return;
    texts.set(node,{korean:now,english});node.data=english;
  };
  const turnAttribute=(element,name)=>{
    const now=element.getAttribute(name);
    const kept=attributes.get(element)?.[name];
    if(now===null||(kept&&kept.english===now))return;
    if(!HANGUL.test(now)||(name==='aria-label'&&CODE_NAMES.has(now))||skipped(element))return;
    const english=book.translate(now);
    if(english===now)return;
    if(!attributes.has(element))attributes.set(element,{});
    attributes.get(element)[name]={korean:now,english};
    element.setAttribute(name,english);
  };
  const turnElement=element=>{
    for(const name of ATTRIBUTES)if(element.hasAttribute?.(name))turnAttribute(element,name);
    if(element.shadowRoot)adopt(element.shadowRoot);
  };
  const walk=(root,text,element)=>{
    if(root.nodeType===3){text(root);return;}
    if(root.nodeType===1)element(root);
    const walker=document.createTreeWalker(root,5);
    for(let node=walker.nextNode();node;node=walker.nextNode())node.nodeType===3?text(node):element(node);
  };
  const sweep=root=>walk(root,turnText,turnElement);
  const restore=root=>walk(root,node=>{
    const kept=texts.get(node);
    if(kept){if(node.data===kept.english)node.data=kept.korean;texts.delete(node);}
  },element=>{
    const kept=attributes.get(element);
    if(!kept)return;
    for(const [name,value] of Object.entries(kept))if(element.getAttribute(name)===value.english)element.setAttribute(name,value.korean);
    attributes.delete(element);
  });
  const watch=root=>observer?.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:ATTRIBUTES});
  function adopt(root){
    if(roots.has(root))return;
    roots.add(root);
    if(state.active){watch(root);sweep(root);}
  }
  const changed=records=>{
    for(const record of records){
      if(record.type==='characterData')turnText(record.target);
      else if(record.type==='attributes')turnAttribute(record.target,record.attributeName);
      else for(const node of record.addedNodes)if(node.nodeType===3)turnText(node);else if(node.nodeType===1)walk(node,turnText,turnElement);
    }
  };
  const liveRoots=()=>{for(const root of roots)if(root!==document&&!root.host?.isConnected)roots.delete(root);return roots;};

  const loadFiles=async list=>{
    const files=list.filter(file=>!loaded.has(file));
    if(!files.length)return;
    for(const file of files)loaded.add(file);
    const books=await Promise.all(files.map(file=>fetch(file).then(response=>response.ok?response.json():{}).catch(()=>{loaded.delete(file);return {};})));
    for(const entries of books)book.add(entries);
    if(state.active)for(const root of liveRoots())sweep(root);
  };
  const load=async domain=>{
    if(!fetch)return;
    indexPromise??=fetch(index).then(response=>response.ok?response.json():{}).catch(()=>({}));
    const known=await indexPromise;
    await loadFiles(dictionaryFiles(known,'en',domain));
    // The rest after the page has its own words, without holding the first sweep back.
    loadFiles(laterFiles(known,'en',domain)).catch(()=>{});
  };
  const start=()=>{
    if(state.active)return;
    state.active=true;
    document.documentElement.lang='en';
    observer=new window.MutationObserver(changed);
    for(const root of liveRoots())watch(root);
    state.ready=load(languageDomain(window.location?.hash)).then(()=>{if(state.active)for(const root of liveRoots())sweep(root);});
  };
  const stop=()=>{
    if(!state.active)return;
    state.active=false;
    observer?.disconnect();observer=null;
    document.documentElement.lang='ko';
    for(const root of liveRoots())restore(root);
  };
  const follow=()=>{
    state.language=readHomeLanguage(storage??window.localStorage);
    state.language==='en'?start():stop();
  };

  // A work window's shadow tree is its own document for an observer: each one is adopted as it is made.
  const native=window.Element?.prototype?.attachShadow;
  if(native&&!native.adtLanguage){
    const attach=function attachShadow(init){const root=native.call(this,init);try{adopt(root);}catch{/* the window still opens */}return root;};
    attach.adtLanguage=true;
    window.Element.prototype.attachShadow=attach;
  }
  document.addEventListener(LANGUAGE_EVENT,follow);
  window.addEventListener?.('hashchange',()=>{if(state.active)state.ready=load(languageDomain(window.location?.hash));});
  // A part of the page said in English at once: whoever measures its words cannot wait for the observer.
  state.turn=root=>{if(state.active&&root)sweep(root);};
  state.follow=follow;state.misses=()=>[...book.misses];
  state.codeName=element=>{const kept=element&&attributes.get(element)?.['aria-label'];return kept&&kept.english===element.getAttribute('aria-label')?kept.korean:null;};
  current=state;
  follow();
  return state;
}
