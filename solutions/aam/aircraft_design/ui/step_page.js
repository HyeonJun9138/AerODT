// What every step of 기체 설계 gives the room (designer.js): its picture on the stage, and what stands in the one panel, the
// one strip and the one floating choice while it is in sight. The room asks with every paint and exchanges only what changed.
import {buildElement} from '../../../../platform/web/dom_builder.js';

export class StepPage{
  constructor(host,desk){
    this.host=host;this.desk=desk;this.visible=false;
    this.body=this.el('div',{class:'fd-body'});
  }
  el(tag,props,...children){return buildElement(this.desk.document,tag,props,...children);}
  get t(){return this.desk.t;}
  // The panel: its name, its tabs [{id,label}] and the one that is open, the tools in its head, the buttons at its foot.
  get title(){return '';}
  get tabs(){return null;}
  get tab(){return null;}
  turn(){}
  get tools(){return [];}
  get foot(){return [];}
  // The strip at the bottom of the stage, and the choice over it: {items,value,label,onChange}.
  get strip(){return [];}
  get choice(){return null;}
  // The blue button of the bar: the step's own calculation, or nothing (the room then offers to fly the aircraft).
  get primary(){return null;}
  show(){this.visible=true;this.paint();}
  hide(){this.visible=false;}
  paint(){this.desk.paint();}
  destroy(){}
}
