// Elements lent to another place and given back where they stood, focus included.
export class NodeLoans{
  constructor(document=globalThis.document){this.document=document;this.homes=new Map();}
  get size(){return this.homes.size;}
  has(node){return this.homes.has(node);}
  // What is on loan, in the order it was first kept.
  nodes(){return [...this.homes.keys()];}
  // Remember where a node stands without moving it (someone else will move it).
  keep(node){
    if(node&&!this.homes.has(node))this.homes.set(node,{parent:node.parentNode??null,next:node.nextSibling??null});
    return Boolean(node);
  }
  lend(node,place,before=null){
    if(!node||!place||!this.keep(node))return false;
    if(node.parentNode!==place||(before&&node.nextSibling!==before))this.move(node,place,before);
    return true;
  }
  back(node){
    const home=this.homes.get(node);if(!home)return;
    this.homes.delete(node);
    if(!home.parent)return;
    const next=home.next&&home.next.parentNode===home.parent?home.next:null;
    if(node.parentNode!==home.parent||node.nextSibling!==next)this.move(node,home.parent,next);
  }
  // One that is taken off the page meanwhile has no way home any more.
  forget(node){this.homes.delete(node);}
  // The last lent goes back first, so neighbours that were lent together land in their old order.
  backAll(){for(const node of [...this.homes.keys()].reverse())this.back(node);}
  move(node,place,before){
    const focused=this.document?.activeElement,had=Boolean(focused&&focused!==node.ownerDocument?.body&&node.contains?.(focused));
    place.insertBefore(node,before);
    if(had&&focused.isConnected!==false&&this.document?.activeElement!==focused)focused.focus?.({preventScroll:true});
  }
}
