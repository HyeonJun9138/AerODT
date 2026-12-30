// A page whose windows can be opened: the mini document with what a browser does with a dialog, and nothing more.
import {miniDocument,miniEvent} from './shell_dom.mjs';
export const memory=(start={})=>{const map=new Map(Object.entries(start));return {getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,String(value)),removeItem:key=>map.delete(key)};};
export function pageDocument(){
  const document=miniDocument(),make=document.createElement;
  document.createElement=tag=>{
    const node=make(tag);
    if(tag==='dialog'){
      node.open=false;
      node.showModal=node.show=()=>{node.open=true;};
      node.close=()=>{if(node.open){node.open=false;node.dispatchEvent(miniEvent('close',{bubbles:false}));}};
    }
    return node;
  };
  if(!document.head){document.head=make('head');document.documentElement.prepend(document.head);}
  return document;
}
export const press=(node,key,props={})=>node.dispatchEvent(miniEvent('keydown',{key,...props}));
export const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
