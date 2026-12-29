import {buildElement} from '../../../../../platform/web/dom_builder.js';
import {MAP_MARKS,MARK_START} from '../../../../../platform/web/map_marks.js';
import {viewSettingsOf} from '../../../../../platform/web/view_settings.js';

// The satellite and air-traffic lists keep their own choices. What a UAM map marks is the one record of every page that
// flies there (platform/web/view_settings.js): a mark switched off here is off in a flight room, and the other way round.
export function readMapDisplay(storage,defaults,storageKey) {
  let saved;try{saved=JSON.parse(storage?.getItem(storageKey) ?? '{}');}catch{}
  return Object.fromEntries(Object.entries(defaults).map(([key,value])=>[key,typeof saved?.[key]==='boolean'?saved[key]:value]));
}

export class UamDisplayMenu {
  constructor({button,mount,document=globalThis.document,storage,onChange=()=>{},onOpen=()=>{},
    id='uam',title='UAM',defaults=MARK_START,items=MAP_MARKS,
    note=''}) {
    const storageKey=`aerodt.${id}-display.v1`;
    Object.assign(this,{button,mount,document,storage,onChange,onOpen,defaults,storageKey});
    this.view=id==='uam'?viewSettingsOf(document,storage):null;
    const marks=()=>Object.fromEntries(Object.keys(defaults).map(key=>[key,this.view.value.marks[key]]));
    this.state=this.view?marks():readMapDisplay(storage,defaults,storageKey);
    this.unwatch=this.view?.watch((_value,changed)=>{if(changed.includes('marks')){this.state=marks();this.render();this.onChange({...this.state});}});
    const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
    this.root=el('section',{id:`${id}-display-menu`,class:'uam-display-menu',role:'region','aria-label':`${title} 시각화 설정`,hidden:''});
    this.layers=el('div',{class:'display-layer-list',id:`${id}-display-layers`});
    this.master=el('button',{type:'button',class:'uam-master',onclick:()=>this.set('all',!this.state.all)});
    this.layers.append(el('header',{},el('div',{},el('strong',{text:title}),el('span',{text:'시각화 레이어'})),this.master));
    this.count=el('div',{class:'display-menu-count',text:'수신 대기'});this.layers.append(this.count);
    this.rows=new Map();
    for(const [key,label] of items) {
      const input=el('button',{type:'button',role:'switch','aria-label':label,class:'uam-display-row',onclick:()=>this.set(key,!this.state[key])},
        el('span',{text:label}),el('i',{'aria-hidden':'true'}));
      this.rows.set(key,input);this.layers.append(input);
    }
    // A menu that only shows or hides says nothing more; a menu given a note keeps it.
    if(note)this.layers.append(el('p',{text:note}));this.root.append(this.layers);mount.append(this.root);
    button.removeAttribute('aria-pressed');button.setAttribute('aria-expanded','false');button.setAttribute('aria-controls',`${id}-display-menu`);
    button.setAttribute('aria-label',`${title} 시각화 설정`);button.removeAttribute('title');
    button.onclick=()=>this.open(!this.isOpen);
    this.outside=e=>{if(this.isOpen&&!this.root.contains(e.target)&&!button.contains(e.target))this.open(false);};
    this.escape=e=>{if(this.isOpen&&e.key==='Escape'){e.stopPropagation();this.open(false);button.focus();}};
    document.addEventListener('pointerdown',this.outside);document.addEventListener('keydown',this.escape,true);
    this.render();
  }
  open(value){this.isOpen=value;this.root.hidden=!value;this.button.setAttribute('aria-expanded',String(value));if(value)this.onOpen(this);}
  setCount(text){if(this.count.textContent!==text)this.count.textContent=text;}
  set(key,value){
    if(!Object.hasOwn(this.defaults,key))return;
    if(this.view){this.view.set({marks:{[key]:Boolean(value)}});return;}
    this.state={...this.state,[key]:Boolean(value)};
    try{this.storage?.setItem(this.storageKey,JSON.stringify(this.state));}catch{}
    this.render();this.onChange({...this.state});
  }
  render(){
    this.master.textContent=this.state.all?'전체 끄기':'전체 켜기';
    this.button.dataset.off=String(!this.state.all);
    for(const [key,row] of this.rows){row.setAttribute('aria-checked',String(this.state[key]));row.disabled=!this.state.all;}
  }
  destroy(){this.unwatch?.();this.document.removeEventListener('pointerdown',this.outside);this.document.removeEventListener('keydown',this.escape,true);this.button.onclick=null;this.root.remove();}
}
