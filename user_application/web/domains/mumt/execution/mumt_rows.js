// MUMT pages' lists kept row by row (임무 수행 and FighterSim): a list is not rebuilt as the run
// goes, so a row that is new comes in, a row whose state changed lights up once, and the rest stay
// as they are (2026-11-20 user request: scene changes that move smoothly). The animations are
// classes the stylesheets hold still under reduced motion (mumt_execution.css: mx-enter, mx-flash).

// Plays the one-off animation class `name` on `node` again.
export function replay(node,name){
  if(!node?.classList)return;
  node.classList.remove(name);void node.offsetWidth;node.classList.add(name);
}
// Puts `rows` into `list`, keeping each row's node in `nodes` (a Map by `key(row)`): `make(row)`
// builds a new one, `fill(node, row, fresh)` brings one up to date. A new row comes in unless this
// is the list's first filling (`seeded`, a WeakSet of lists filled before: the page appearing is
// not rows arriving). Nodes are moved only when the order changed.
export function keyedRows(list,nodes,rows,{key,make,fill,seeded}){
  const wanted=new Set(),order=[];
  for(const row of rows){
    const id=key(row);wanted.add(id);
    let node=nodes.get(id),fresh=false;
    if(!node){
      node=make(row);fresh=true;nodes.set(id,node);
      // One-off animations come off when they end, so moving the row later does not play them again.
      node.addEventListener?.('animationend',()=>node.classList.remove('mx-enter','mx-flash'));
      if(seeded?.has(list))node.classList?.add('mx-enter');
    }
    fill(node,row,fresh);
    order.push(node);
  }
  for(const [id,node] of nodes)if(!wanted.has(id)){node.remove();nodes.delete(id);}
  if(order.length!==list.children.length||order.some((node,i)=>list.children[i]!==node))list.replaceChildren(...order);
  if(rows.length)seeded?.add(list);
}
// Drops every kept row (another plan or scenario: its rows come in as new ones).
export function clearRows(...maps){
  for(const nodes of maps){for(const node of nodes.values())node.remove();nodes.clear();}
}
