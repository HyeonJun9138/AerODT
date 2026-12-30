// Two independent pointer captures. Coordinates are local to the discs,
// positive right and up. Flight rooms decide what each axis commands.
import {buildElement, buildSvg, updateAttribute, updateReadout} from '../dom_builder.js';

// What a push does to the aircraft, drawn on the disc at the side the push goes to, so the two discs read apart
// without their names and a change of flight (hovering, wingborne) shows on them (2026-12-16 user: both were circles
// with a ring of ticks, alike and more a compass than a stick; "고정익 모드랑 멀티로터 모드가 같나"). One rule for
// every mark: it shows what the aircraft does.
//   'up' 'down' 'left' 'right'   it goes or tips that way: a chevron pointing there. Wingborne, pushing the right
//                                disc up puts the nose down, so the chevron at the top points down.
//   'turn-left' 'turn-right'     it turns about itself (yaw): an arc with a tip, at that side of the disc.
//   'more' 'less'                more or less power or speed: a plus, a minus.
// Rooms say which with mark(), in the order up, down, left, right. Until they do the discs carry a hovering drone's
// (HOVER_MARKS: the left one climbs, descends and turns; the right one goes four ways), the way a drone's controller
// has the hands. Drawn on a field of 100 by 100; the thumb rests on its middle.
const TOWARD = ['up','down','left','right'];
const PLACE = {up:[50,15], down:[50,85], left:[15,50], right:[85,50]};
const HEADING = {up:0, right:90, down:180, left:270};
const SHAPE = {chevron:'M-8 4 0 -4 8 4', more:'M-6 0H6M0 -6V6', less:'M-6 0H6'};
const TURN = {'turn-left':'M15.2 37.4A37 37 0 0 0 15.2 62.6M17.3 54.9 15.2 62.6 8.6 58',
  'turn-right':'M84.8 37.4A37 37 0 0 1 84.8 62.6M82.7 54.9 84.8 62.6 91.4 58'};
export const HOVER_MARKS = Object.freeze([Object.freeze(['up','down','turn-left','turn-right']),
  Object.freeze(['up','down','left','right'])]);
export const WING_MARKS = Object.freeze([Object.freeze(['more','less','turn-left','turn-right']),
  Object.freeze(['down','up','left','right'])]);

// The drawing for one side of a disc: {d, transform}, or null where there is nothing to draw (a turn is drawn only
// at the side it turns to).
export function stickMark(toward, does) {
  const place = PLACE[toward];
  if (!place) return null;
  if (Object.hasOwn(TURN, does)) return does === 'turn-' + toward ? {d:TURN[does], transform:''} : null;
  if (Object.hasOwn(HEADING, does)) return {d:SHAPE.chevron, transform:`translate(${place[0]} ${place[1]}) rotate(${HEADING[does]})`};
  if (does === 'more' || does === 'less') return {d:SHAPE[does], transform:`translate(${place[0]} ${place[1]})`};
  return null;
}

export function prefersTouch(view) {
  const matches = query => Boolean(view?.matchMedia?.(query)?.matches);
  if (matches('(pointer: coarse)')) return true;
  if (matches('(pointer: fine)')) return false;
  return (view?.navigator?.maxTouchPoints ?? 0) > 0 && !matches('(hover: hover)');
}

// Only the vertical axis has a guide. Rotate the command without changing
// thumb travel, so entering the guide cannot cause a jump in thrust.
const STRAIGHT = 9 * Math.PI / 180;
const FREE = 24 * Math.PI / 180;
export function stickPosition(x, y, radius) {
  const distance = Math.hypot(x,y);
  if (!(radius > 0) || !Number.isFinite(distance) || distance <= radius * .065) return {x:0,y:0};
  const travel = Math.min(1, (distance / radius - .065) / .935);
  const magnitude = travel * (.58 + .42 * travel);
  const angle = Math.atan2(Math.abs(x),Math.abs(y));
  if (angle <= STRAIGHT) return {x:0, y:Math.sign(y)*magnitude};
  if (angle < FREE) {
    const t = (angle-STRAIGHT)/(FREE-STRAIGHT);
    const guided = angle * t*t*(3-2*t);
    return {x:Math.sign(x)*magnitude*Math.sin(guided), y:Math.sign(y)*magnitude*Math.cos(guided)};
  }
  const gain = magnitude / distance;
  return {x:x*gain, y:y*gain};
}

const MAX_SAMPLE_AGE_MS=180;

export class TouchSticks {
  constructor({document, target=document.defaultView, onChange, canMove=()=>true, label}) {
    this.target=target;
    this.document=document;
    this.onChange=onChange;
    this.canMove=canMove;
    const el=(tag,attrs,...nodes)=>buildElement(document,tag,attrs,...nodes);
    this.root=el('div',{class:'touch-sticks',role:'group','aria-label':label,'data-sound':'none'});
    this.enabled=false;
    this.pads=['left','right'].map(side=>{
      const thumb=el('span',{class:'touch-stick__thumb','aria-hidden':'true'});
      const name=el('span',{class:'touch-stick__name'});
      // One mark for each side of the disc, under the thumb; what they show is the room's to say (mark).
      const sides=TOWARD.map(toward=>buildSvg(document,'path',{'data-toward':toward}));
      const marks=buildSvg(document,'svg',{class:'touch-stick__marks',viewBox:'0 0 100 100','aria-hidden':'true',focusable:'false'},...sides);
      const disc=el('div',{class:'touch-stick__disc',role:'group','data-hand':side,
        'aria-disabled':'true',oncontextmenu:e=>e.preventDefault()},marks,thumb);
      const pad={disc,thumb,name,marks:sides,id:null,x:0,y:0};
      disc.onpointerdown=e=>{
        if (e.button!==0 || pad.id!==null || !this.enabled || !this.canMove()) return;
        const box=disc.getBoundingClientRect();
        if (!box.width || !box.height) return;
        e.preventDefault();
        e.stopPropagation();
        try {disc.setPointerCapture(e.pointerId);} catch {return;}
        pad.id=e.pointerId;
        pad.cx=box.left+box.width/2;
        pad.cy=box.top+box.height/2;
        pad.radius=Math.min(box.width,box.height)*.36;
        disc.setAttribute('data-held','true');
        this.move(pad,e,true);
      };
      disc.onpointermove=e=>{
        if (pad.id!==e.pointerId) return;
        if (!this.canMove() || e.buttons===0) {this.release(pad);return;}
        this.move(pad,e);
      };
      disc.onpointerup=disc.onpointercancel=disc.onlostpointercapture=e=>{
        if (pad.id===e.pointerId) this.release(pad);
      };
      this.root.append(el('div',{class:'touch-stick'},name,disc));
      return pad;
    });
    this.reset=()=>this.cancel();
    this.finish=e=>{
      const pad=this.pads.find(item=>item.id!==null && item.id===e.pointerId);
      if (pad) this.release(pad);
    };
    this.visibility=()=>{if (document.hidden) this.cancel();};
    this.events=['blur','pagehide','resize','orientationchange'];
    this.mark(...HOVER_MARKS);
  }

  // What each push of the two discs does to the aircraft, in the order up, down, left, right (see above): drawn on
  // the discs. Said again when the aircraft changes how it answers the hands (hovering, wingborne).
  mark(left,right) {
    for (const [i,does] of [left,right].entries()) {
      const pad=this.pads[i];
      for (const [index,toward] of TOWARD.entries()) {
        const drawing=stickMark(toward,does?.[index]);
        updateAttribute(pad.marks[index],'d',drawing?.d ?? '');
        updateAttribute(pad.marks[index],'transform',drawing?.transform ?? '');
      }
    }
  }

  describe(left,right) {
    for (const [i,labels] of [left,right].entries()) {
      const pad=this.pads[i];
      pad.labels=labels;
      pad.disc.setAttribute('aria-label',labels.join(', '));
      this.caption(pad);
    }
  }

  caption({x,y,labels,name,disc}) {
    const toward = !x && !y ? null : Math.abs(y)>=Math.abs(x) ? (y>0?'up':'down') : (x<0?'left':'right');
    // The mark the thumb is pushed towards lights; the name above says the same in a word.
    if (toward) updateAttribute(disc,'data-toward',toward);
    else if (disc.getAttribute('data-toward')!==null) disc.removeAttribute('data-toward');
    if (!labels) return;
    updateReadout(name,toward ? labels[TOWARD.indexOf(toward)] : labels[4]);
  }

  enable(value) {
    if (this.enabled===value) return;
    this.enabled=value;
    if (!value) this.cancel();
    const listen=value?'addEventListener':'removeEventListener';
    for (const event of this.events) this.target?.[listen]?.(event,this.reset);
    for (const event of ['pointerup','pointercancel']) this.target?.[listen]?.(event,this.finish,true);
    this.document[listen]?.('visibilitychange',this.visibility);
    for (const {disc} of this.pads) disc.setAttribute('aria-disabled',String(!value));
  }

  move(pad,e,start=false) {
    // Do not replay a drag queued behind a slow frame. Releases are always
    // accepted, including a capture lost outside the disc or behind a menu.
    const clock=this.target?.performance;
    const at=e.timeStamp>1e12 ? e.timeStamp-clock?.timeOrigin : e.timeStamp;
    if (clock && Number.isFinite(at) && clock.now()-at>MAX_SAMPLE_AGE_MS) {
      // A late first press may still be held without another move. Keep
      // only its latest position, never a replay of the drag.
      if (start) {
        const pending=pad.pending={clientX:e.clientX,clientY:e.clientY};
        this.whenResponsive(()=>pad.pending===pending,()=>{
          if (pad.disc.hasPointerCapture?.(pad.id)) this.move(pad,pending);
          else this.release(pad);
        });
      } else if (pad.pending) {
        pad.pending.clientX=e.clientX;pad.pending.clientY=e.clientY;
      }
      return;
    }
    pad.pending=null;
    const {x,y}=stickPosition(e.clientX-pad.cx,pad.cy-e.clientY,pad.radius);
    if (pad.x===x && pad.y===y) return;
    pad.x=x;pad.y=y;
    this.caption(pad);
    pad.thumb.style.transform=`translate(-50%, -50%) translate(${x*pad.radius}px,${-y*pad.radius}px)`;
    this.emit();
  }

  release(pad,notify=true) {
    if (pad.id===null) return;
    const id=pad.id;
    pad.id=null;
    pad.pending=null;
    pad.x=pad.y=0;
    this.caption(pad);
    pad.disc.removeAttribute('data-held');
    pad.thumb.style.transform='';
    if (pad.disc.hasPointerCapture?.(id)) pad.disc.releasePointerCapture(id);
    if (!notify) return;
    if (this.pads.some(item=>item.id!==null) && !this.confirm()) this.onChange(null);
    else this.emit();
  }

  emit() {
    this.resumeCheck=null;
    this.confirmedAt=this.target?.performance?.now();
    const [left,right]=this.pads;
    this.onChange(left.id===null && right.id===null ? null :
      {lx:left.x,ly:left.y,rx:right.x,ry:right.y});
  }

  // A delayed timer and several animation frames can precede pointerup.
  // Keep a timed-out stick neutral for a full interval of responsive frames.
  // Fresh physical movement and releases still take effect immediately.
  confirm() {
    if (this.resumeCheck) return false;
    if (!this.pads.some(pad=>pad.id!==null)) return true;
    const now=this.target?.performance?.now();
    if (now-this.confirmedAt>=MAX_SAMPLE_AGE_MS) {
      const check=this.resumeCheck={};
      this.whenResponsive(()=>this.resumeCheck===check,()=>{
        for (const pad of this.pads) {
          if (pad.id!==null && !pad.disc.hasPointerCapture?.(pad.id)) this.release(pad,false);
        }
        this.emit();
      });
      return false;
    }
    this.confirmedAt=now;
    return true;
  }

  whenResponsive(current,resume) {
    let since=this.target.performance.now(),last=since;
    const check=()=>{
      if (!current()) return;
      if (!this.enabled || !this.canMove() || this.document.hidden) {this.cancel();return;}
      const frame=this.target.performance.now();
      if (frame-last>=MAX_SAMPLE_AGE_MS) since=frame;
      last=frame;
      if (frame-since<MAX_SAMPLE_AGE_MS) this.target.requestAnimationFrame(check);
      else resume();
    };
    this.target.requestAnimationFrame?.(check);
  }

  cancel() {
    if (!this.pads.some(pad=>pad.id!==null)) return;
    for (const pad of this.pads) this.release(pad,false);
    this.emit();
  }

  destroy() {
    this.enable(false);
    this.root.remove();
  }
}
