import {buildElement} from '../../../../../platform/web/dom_builder.js';

// The page's element builder: `dataset` is written as data-* attributes, the rest as in dom_builder.js.
export function element(document,tag,{dataset,...props}={},...children){
  for(const [key,value] of Object.entries(dataset??{}))if(value!==undefined)props['data-'+key.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())]=value;
  return buildElement(document,tag,props,...children);
}
