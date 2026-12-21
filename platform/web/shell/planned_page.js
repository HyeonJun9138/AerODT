import {iconNode} from './icons.js';

// The page a not-yet-built stage item opens: what it will do, which module it
// needs, and what to use today. It never forwards to another feature.
export class PlannedPages{
  constructor({document=globalThis.document,workspace,moduleLabel=id=>id}){
    Object.assign(this,{document,workspace,moduleLabel});this.pages=new Map();
  }
  open(item,stage,solution){
    const key=`${solution.id}/${item.id}`;
    const known=this.pages.get(key);
    if(known&&known.node.isConnected!==false){this.workspace.reveal(known.node);return known.node;}
    const {node}=this.workspace.create({kind:`planned-${item.id}`,label:`${solution.label} / ${item.label}`,minWidth:420,
      onClose:()=>this.pages.delete(key)});
    node.append(this.page(item,stage,solution));
    this.pages.set(key,{node});return node;
  }
  page(item,stage,solution){
    const d=this.document,el=(tag,className,text)=>{const n=d.createElement(tag);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;};
    const page=el('section','planned-page');page.setAttribute('aria-label',`${item.label} 준비 중`);
    const head=el('div','planned-page__head');
    head.append(iconNode(d,item.icon||'dot',{size:28,className:'planned-page__icon'}),el('h2','planned-page__title',item.label));
    const state=el('span','adt-state','준비 중');state.dataset.state='planned';
    page.append(head,state);
    if(item.line)page.append(el('p','planned-page__line',item.line));
    const facts=el('dl','planned-page__facts');
    const fact=(name,value)=>{facts.append(el('dt','',name),el('dd','',value));};
    fact('솔루션',`${solution.label}, ${stage.label}`);
    if(item.module)fact('필요한 모듈',this.moduleLabel(item.module));
    if(item.use_now)fact('지금은',item.use_now);
    page.append(facts);
    return page;
  }
  destroy(){for(const {node} of this.pages.values())this.workspace.release?.(node);this.pages.clear();}
}
