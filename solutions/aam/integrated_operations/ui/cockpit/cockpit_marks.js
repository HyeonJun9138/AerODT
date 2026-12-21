import {buildSvg,updateReadout,updateAttribute} from '../../../../../platform/web/dom_builder.js';

// Reuse bounded instrument glyph pools instead of destroying/recreating SVG
// text and paths every 100 ms. No cached flight data, only presentation nodes.
export function paintCockpitMarks(document,parent,marks){
 const pools=parent.cockpitMarkPools??=new Map(),counts=new Map(),nodes=[];
 for(const [tag,attributes] of marks){
  const index=counts.get(tag)??0;counts.set(tag,index+1);
  let pool=pools.get(tag);if(!pool){pool=[];pools.set(tag,pool);}
  const node=pool[index]??(pool[index]=buildSvg(document,tag,{}));
  // A circle for an occupied stand may be reused for an ordinary gate.
  // Remove any metadata that belonged only to its previous role.
  for(const key of node.cockpitKeys??[]){
   if(Object.hasOwn(attributes,key))continue;
   if(key==='text')updateReadout(node,'');
   else node.removeAttribute(key);
  }
  node.cockpitKeys=Object.keys(attributes);
  for(const [key,value] of Object.entries(attributes)){
   if(key==='text')updateReadout(node,value);
   else updateAttribute(node,key,value);
  }
  nodes.push(node);
 }
 if(parent.children.length!==nodes.length||nodes.some((node,i)=>parent.children[i]!==node))parent.replaceChildren(...nodes);
 // Retain only a small spare allowance after a large route/traffic change.
 for(const [tag,pool] of pools)pool.length=Math.min(pool.length,(counts.get(tag)??0)+8);
}
