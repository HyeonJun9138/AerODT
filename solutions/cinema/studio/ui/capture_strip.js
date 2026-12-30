// The strip at the foot of the scene: what is made, the shutter, and what it is made as. The shutter is the one button
// that stores anything; while something is made it is the button that ends it, and its ring says how far it is.
import {buildElement,buildSvg,updateAttribute,updateReadout} from '../../../../platform/web/dom_builder.js';
import {bottomStrip,button,enable,segmented} from '../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';

export const CAPTURE_MODES=Object.freeze([{id:'photo',label:'사진',icon:'camera'},{id:'record',label:'화면 녹화',icon:'record'},
  {id:'turn',label:'회전 영상',icon:'start'},{id:'flight',label:'비행 영상',icon:'start'}]);
const RING=2*Math.PI*25;

export class CaptureStrip{
  constructor({document,host,mode,onMode,onShutter,onSize}){
    this.document=document;
    const strip=bottomStrip(document,host,{label:'촬영'});this.root=strip.root;this.root.classList.add('mg-strip');
    this.modes=segmented(document,{items:CAPTURE_MODES.map(({id,label})=>({id,label})),value:mode,label:'촬영 방식',onChange:onMode});
    this.ring=buildSvg(document,'circle',{class:'mg-shutter__ring',cx:28,cy:28,r:25,'stroke-dasharray':RING,'stroke-dashoffset':RING});
    this.face=buildElement(document,'span',{class:'mg-shutter__face'});
    this.shutter=buildElement(document,'button',{type:'button',class:'mg-shutter',onclick:()=>{if(this.shutter.getAttribute('aria-disabled')!=='true')onShutter();}},
      buildSvg(document,'svg',{viewBox:'0 0 56 56','aria-hidden':'true'},buildSvg(document,'circle',{class:'mg-shutter__rim',cx:28,cy:28,r:25}),this.ring),this.face);
    this.size=button(document,{label:'',press:()=>onSize(this.size)});this.size.setAttribute('aria-haspopup','menu');
    this.sizeText=this.size.querySelector('.adt-btn__label');this.size.append(iconNode(document,'down',{size:14,className:'adt-icon adt-btn__down'}));
    this.said=buildElement(document,'span',{class:'mg-strip__said',role:'status',hidden:''});
    strip.add(this.modes.root,this.shutter,buildElement(document,'div',{class:'mg-strip__end'},this.size,this.said));
  }
  // state: idle | recording | working. label: what the shutter does now. said: the clock or the step, in the size's place.
  paint({mode,state='idle',label,ready=true,reason=null,size='',sizeReason=null,said='',share=null,sound=null}){
    this.modes.set(mode);this.modes.root.inert=state!=='idle';
    updateAttribute(this.root,'data-state',state);
    const icon=state==='idle'?CAPTURE_MODES.find(item=>item.id===mode).icon:'stop';
    if(this.icon!==icon){this.icon=icon;this.face.replaceChildren(iconNode(this.document,icon,{size:22,className:'adt-icon'}));}
    updateAttribute(this.shutter,'aria-label',label);
    if(sound)updateAttribute(this.shutter,'data-sound',sound);
    enable(this.shutter,ready,ready?null:reason);
    if(ready)this.shutter.title=label;
    updateReadout(this.sizeText,size);enable(this.size,!sizeReason,sizeReason);
    this.size.hidden=state!=='idle';this.said.hidden=state==='idle';
    this.say(said,share);
  }
  say(text,share=null){
    updateReadout(this.said,text);
    updateAttribute(this.ring,'stroke-dashoffset',(RING*(1-(share??0))).toFixed(1));
  }
}
