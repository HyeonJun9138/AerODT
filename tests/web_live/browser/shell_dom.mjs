// A small DOM for the shell's sidebar and bar tests (app_sidebar.test.mjs, app_topbar.test.mjs): enough of Node and
// Element to move elements about and give them back, attributes and data-*, focus, events with capture and bubbling,
// and querySelector with compound selectors and the descendant and child combinators. Not a test file itself.
const attrName=key=>'data-'+key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
const dataKey=name=>name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase());

class MiniNode{
  constructor(document){this.ownerDocument=document;this.parentNode=null;this.childNodes=[];}
  get nextSibling(){const list=this.parentNode?.childNodes;return list?list[list.indexOf(this)+1]??null:null;}
  get previousSibling(){const list=this.parentNode?.childNodes;return list?list[list.indexOf(this)-1]??null:null;}
  get parentElement(){return this.parentNode?.nodeType===1?this.parentNode:null;}
  get isConnected(){let node=this;while(node.parentNode)node=node.parentNode;return node===this.ownerDocument?.documentElement;}
  remove(){if(this.parentNode){const list=this.parentNode.childNodes;list.splice(list.indexOf(this),1);this.parentNode=null;}}
  contains(node){for(let at=node;at;at=at.parentNode)if(at===this)return true;return false;}
}
export class MiniText extends MiniNode{
  constructor(document,text){super(document);this.nodeType=3;this.data=String(text);}
  get textContent(){return this.data;}
  set textContent(value){this.data=String(value);}
  cloneNode(){return new MiniText(this.ownerDocument,this.data);}
}
export class MiniElement extends MiniNode{
  constructor(document,tag){
    super(document);this.nodeType=1;this.tagName=String(tag).toUpperCase();this.attrs=new Map();this.listeners=[];this.style={setProperty(){},removeProperty(){}};
    const self=this;
    this.dataset=new Proxy({},{
      get:(_,key)=>typeof key==='string'?self.getAttribute(attrName(key))??undefined:undefined,
      set:(_,key,value)=>{self.setAttribute(attrName(key),String(value));return true;},
      deleteProperty:(_,key)=>{self.removeAttribute(attrName(key));return true;},
      has:(_,key)=>self.hasAttribute(attrName(key)),
      ownKeys:()=>[...self.attrs.keys()].filter(name=>name.startsWith('data-')).map(dataKey),
      getOwnPropertyDescriptor:(_,key)=>self.hasAttribute(attrName(key))?{enumerable:true,configurable:true,value:self.getAttribute(attrName(key))}:undefined,
    });
    this.classList={
      add:(...names)=>{const set=new Set(this.className.split(/\s+/).filter(Boolean));for(const name of names)set.add(name);this.className=[...set].join(' ');},
      remove:(...names)=>{this.className=this.className.split(/\s+/).filter(name=>name&&!names.includes(name)).join(' ');},
      contains:name=>this.className.split(/\s+/).includes(name),
      toggle:(name,force)=>{const on=force??!this.classList.contains(name);if(on)this.classList.add(name);else this.classList.remove(name);return on;},
    };
  }
  get children(){return this.childNodes.filter(node=>node.nodeType===1);}
  get firstElementChild(){return this.children[0]??null;}
  get nextElementSibling(){let node=this.nextSibling;while(node&&node.nodeType!==1)node=node.nextSibling;return node;}
  get childElementCount(){return this.children.length;}
  setAttribute(name,value){this.attrs.set(String(name),String(value));}
  getAttribute(name){return this.attrs.has(name)?this.attrs.get(name):null;}
  hasAttribute(name){return this.attrs.has(name);}
  removeAttribute(name){this.attrs.delete(name);}
  get id(){return this.getAttribute('id')??'';}set id(value){this.setAttribute('id',value);}
  get className(){return this.getAttribute('class')??'';}set className(value){this.setAttribute('class',value);}
  get title(){return this.getAttribute('title')??'';}set title(value){this.setAttribute('title',value);}
  get hidden(){return this.hasAttribute('hidden');}set hidden(value){if(value)this.setAttribute('hidden','');else this.removeAttribute('hidden');}
  get disabled(){return this.hasAttribute('disabled');}set disabled(value){if(value)this.setAttribute('disabled','');else this.removeAttribute('disabled');}
  get type(){return this.getAttribute('type')??'';}set type(value){this.setAttribute('type',value);}
  get textContent(){return this.childNodes.map(node=>node.textContent).join('');}
  set textContent(value){this.replaceChildren(String(value));}
  // Shell icons are written as markup: the first tag stands for the parsed element.
  set innerHTML(html){const tag=/^\s*<([a-zA-Z0-9-]+)/.exec(String(html))?.[1];this.replaceChildren();if(tag){const node=this.ownerDocument.createElement(tag);const named=/^\s*<[^>]*\sclass="([^"]*)"/.exec(String(html))?.[1];if(named)node.setAttribute('class',named);node.setAttribute('data-markup','');this.append(node);}}
  adopt(node){
    if(typeof node==='string'||typeof node==='number')node=this.ownerDocument.createTextNode(node);
    for(let at=this;at;at=at.parentNode)if(at===node)throw new Error('HierarchyRequestError');
    node.remove();node.parentNode=this;return node;
  }
  append(...nodes){for(const node of nodes){if(node===null||node===undefined)continue;this.childNodes.push(this.adopt(node));}}
  prepend(...nodes){this.childNodes.unshift(...nodes.filter(node=>node!==null&&node!==undefined).map(node=>this.adopt(node)));}
  insertBefore(node,reference){
    if(reference&&reference.parentNode!==this)throw new Error('NotFoundError');
    if(node===reference)return node;
    this.adopt(node);
    const at=reference?this.childNodes.indexOf(reference):this.childNodes.length;
    this.childNodes.splice(at,0,node);return node;
  }
  replaceChildren(...nodes){for(const node of [...this.childNodes])node.remove();this.append(...nodes);}
  toggleAttribute(name,force=!this.hasAttribute(name)){if(force)this.setAttribute(name,'');else this.removeAttribute(name);return force;}
  replaceWith(...nodes){this.before(...nodes);this.remove();}
  before(...nodes){if(!this.parentNode)return;for(const node of nodes)this.parentNode.insertBefore(typeof node==='string'?this.ownerDocument.createTextNode(node):node,this);}
  after(...nodes){if(!this.parentNode)return;const next=this.nextSibling;for(const node of nodes)this.parentNode.insertBefore(typeof node==='string'?this.ownerDocument.createTextNode(node):node,next);}
  cloneNode(deep=false){
    const copy=this.ownerDocument.createElement(this.tagName.toLowerCase());
    for(const [name,value] of this.attrs)copy.setAttribute(name,value);
    if(deep)for(const node of this.childNodes)copy.append(node.cloneNode(true));
    return copy;
  }
  *walk(){for(const node of this.children){yield node;yield* node.walk();}}
  matches(selector){return parseSelector(selector).some(chain=>matchChain(this,chain));}
  closest(selector){for(let node=this;node&&node.nodeType===1;node=node.parentNode)if(node.matches(selector))return node;return null;}
  querySelector(selector){for(const node of this.walk())if(node.matches(selector))return node;return null;}
  querySelectorAll(selector){return [...this.walk()].filter(node=>node.matches(selector));}
  getBoundingClientRect(){return this.rect??{left:0,right:0,top:0,bottom:0,width:0,height:0,x:0,y:0};}
  getClientRects(){for(let node=this;node&&node.nodeType===1;node=node.parentNode)if(node.hidden)return [];return [this.getBoundingClientRect()];}
  addEventListener(type,listener,options){this.listeners.push({type,listener,capture:options===true||Boolean(options?.capture)});}
  removeEventListener(type,listener,options){const capture=options===true||Boolean(options?.capture);
    this.listeners=this.listeners.filter(entry=>!(entry.type===type&&entry.listener===listener&&entry.capture===capture));}
  dispatchEvent(event){return dispatch(this,event);}
  click(){if(this.disabled)return;this.dispatchEvent(miniEvent('click'));}
  focus(){if(this.isConnected&&!this.disabled)this.ownerDocument.activeElement=this;}
  blur(){if(this.ownerDocument.activeElement===this)this.ownerDocument.activeElement=this.ownerDocument.body;}
}

// Selectors: comma lists of chains of compounds (tag, #id, .class, [name], [name="value"]) joined by ' ' or '>'.
function parseSelector(text){
  return String(text).split(',').map(part=>{
    const tokens=part.trim().replace(/\s*>\s*/g,' > ').split(/\s+/).filter(Boolean);
    const chain=[];let combinator=' ';
    for(const token of tokens){if(token==='>'){combinator='>';continue;}chain.push({combinator,compound:parseCompound(token)});combinator=' ';}
    return chain;
  });
}
function parseCompound(token){
  const compound={tag:null,ids:[],classes:[],attrs:[],pseudo:[]};
  const pattern=/([a-zA-Z][a-zA-Z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]|:([\w-]+)/g;
  for(const match of token.matchAll(pattern)){
    if(match[1])compound.tag=match[1].toUpperCase();else if(match[2])compound.ids.push(match[2]);else if(match[3])compound.classes.push(match[3]);
    else if(match[4])compound.attrs.push([match[4],match[5]??match[6]??match[7]??null]);else if(match[8])compound.pseudo.push(match[8]);
  }
  return compound;
}
function matchCompound(node,{tag,ids,classes,attrs,pseudo}){
  if(node?.nodeType!==1)return false;
  if(tag&&node.tagName!==tag)return false;
  if(ids.some(id=>node.id!==id))return false;
  const own=node.className.split(/\s+/);if(classes.some(name=>!own.includes(name)))return false;
  if(attrs.some(([name,value])=>value===null?!node.hasAttribute(name):node.getAttribute(name)!==value))return false;
  // ':modal' is a dialog opened as one; this DOM marks that with data-modal.
  if(pseudo.some(name=>name==='modal'?!node.hasAttribute('data-modal'):true))return false;
  return true;
}
// The last compound is the node itself; each one before it is a parent ('>') or any ancestor (' ').
function matchChain(node,chain,index=chain.length-1){
  if(!matchCompound(node,chain[index].compound))return false;
  if(index===0)return true;
  if(chain[index].combinator==='>')return matchChain(node.parentNode,chain,index-1);
  for(let up=node.parentNode;up&&up.nodeType===1;up=up.parentNode)if(matchChain(up,chain,index-1))return true;
  return false;
}

export function miniEvent(type,props={}){
  return {type,bubbles:true,defaultPrevented:false,stopped:false,target:null,currentTarget:null,
    preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;},...props};
}
function dispatch(target,event){
  event.target=target;
  const path=[];for(let node=target;node;node=node.parentNode)path.push(node);
  if(path.at(-1)!==target.ownerDocument&&target.ownerDocument)path.push(target.ownerDocument);
  const run=(node,capture)=>{
    if(event.stopped)return;
    event.currentTarget=node;
    for(const entry of [...(node.listeners??[])])if(entry.type===event.type&&entry.capture===capture)entry.listener(event);
    if(!capture&&typeof node[`on${event.type}`]==='function')node[`on${event.type}`](event);
  };
  for(const node of [...path].reverse())if(node!==target)run(node,true);
  run(target,true);run(target,false);
  for(const node of path.slice(1))run(node,false);
  return !event.defaultPrevented;
}

export function miniDocument(){
  const document={nodeType:9,listeners:[],activeElement:null,defaultView:null,
    createElement:tag=>new MiniElement(document,tag),createElementNS:(_ns,tag)=>new MiniElement(document,tag),
    createTextNode:text=>new MiniText(document,text),
    getElementById:id=>document.documentElement.id===id?document.documentElement:document.documentElement.querySelector(`#${id}`),
    querySelector:selector=>document.documentElement.matches(selector)?document.documentElement:document.documentElement.querySelector(selector),
    querySelectorAll:selector=>document.documentElement.querySelectorAll(selector),
    addEventListener(type,listener,options){this.listeners.push({type,listener,capture:options===true||Boolean(options?.capture)});},
    removeEventListener(type,listener,options){const capture=options===true||Boolean(options?.capture);
      this.listeners=this.listeners.filter(entry=>!(entry.type===type&&entry.listener===listener&&entry.capture===capture));},
    dispatchEvent(event){event.target??=document;for(const entry of [...this.listeners])if(entry.type===event.type)entry.listener(event);return true;},
  };
  document.documentElement=new MiniElement(document,'html');document.documentElement.parentNode=null;
  document.body=new MiniElement(document,'body');document.documentElement.append(document.body);
  document.activeElement=document.body;
  return document;
}
// Elements from a small tree description: ['tag#id.class', {attributes}, ...children] or text.
export function build(document,spec){
  if(typeof spec==='string')return document.createTextNode(spec);
  const [head,props={},...children]=spec;
  const [, tag='div', id, classes]=/^([a-z0-9]+)?(?:#([\w-]+))?((?:\.[\w-]+)*)$/.exec(head);
  const node=document.createElement(tag);
  if(id)node.id=id;if(classes)node.className=classes.slice(1).split('.').join(' ');
  for(const [name,value] of Object.entries(props))if(value!==null&&value!==undefined&&value!==false)node.setAttribute(name,value===true?'':String(value));
  node.append(...children.map(child=>build(document,child)));
  return node;
}
// A MutationObserver that is told by the test when something changed.
export class FakeObserver{
  static all=[];
  constructor(callback){this.callback=callback;this.targets=[];FakeObserver.all.push(this);}
  observe(target,options){this.targets.push({target,options});}
  disconnect(){this.targets=[];}
  fire(){this.callback([],this);}
}
