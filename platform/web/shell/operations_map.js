// The map in the head of 운용: the land around Seoul with the routes and the vertiports of the example network. The list
// fetches it when it is drawn, so the start of the page does not carry it. Drawn by
// tools/visual_assets/render_operations_map.py.
import {buildElement} from '../dom_builder.js';
import {PORTS} from './operations_ports.js';

const STYLE='/static/shell/operations_map.css';

// Once for a page, behind the title in `heading`; a later call only puts the names into the language of the moment.
export function showOperationsMap(document,heading,language){
  const el=(tag,props,...children)=>buildElement(document,tag,props,...children);
  let map=heading.querySelector('.operations-map');
  if(!map){
    // Shown once the style sheet is there, so that no names stand bare in the head before it.
    document.head.append(el('link',{rel:'stylesheet',href:STYLE,onload:()=>map.removeAttribute('hidden')}));
    map=el('div',{class:'operations-map','aria-hidden':'true',hidden:''},el('div',{class:'operations-map__sheet'},
      el('span',{class:'operations-map__routes'}),
      ...PORTS.map(port=>{
        const mark=el('span',{class:'operations-map__port','data-side':port.side,'data-step':String(port.step)},
          el('span',{class:'operations-map__name'}));
        mark.style.left=port.x+'%';mark.style.top=port.y+'%';
        return mark;
      })));
    heading.prepend(map);
  }
  map.querySelectorAll('.operations-map__name').forEach((name,index)=>{name.textContent=PORTS[index][language]??PORTS[index].ko;});
}
