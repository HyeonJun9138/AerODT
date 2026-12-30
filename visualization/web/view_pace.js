import {FrameTiming} from './frame_timing.js';
import {GraphicsTime} from './graphics_time.js';
import {CameraRenderBudget,cockpitBudgetPose} from './render_budget.js';
import {FRAME_RATE} from './frame_pace.js';
// How a page finds out that its pictures come late, and what it gives up then. The operations map does it in its own
// frame (globe.js); the flight room, which draws its views itself, does it through this, with the same three judges and
// the same readings: the time between pictures and the last picture alone (frame_timing.js), the card's own clock
// (graphics_time.js, not on a phone), the main thread, and the budget of a view that is being turned (render_budget.js),
// which gives up pixels only while it turns and never in the seat. The display takes its grade from them
// (display_resolution.js), and the row of detail_grades.js follows the grade.
const RESTED_MS=1000;
export class ViewPace {
  constructor(viewer,display,{handheld=false}={}) {
    this.viewer=viewer;this.display=display;
    this.timing=new FrameTiming();this.budget=new CameraRenderBudget();
    this.card=handheld?null:new GraphicsTime(viewer.scene);
  }
  configure({minimumScale}) {this.budget.configure({minimumScale,targetFps:FRAME_RATE});}
  // A picture that is left out on purpose, or a page that was away, is not a late one.
  skip(now) {this.timing.record(now);}
  // Once a picture, before it is drawn. `cpuMs`: the main thread's time for the last one; `paceMs`: how far apart this
  // display is given them; `arrivals`: counts that change when something of the city or the ground has come in, and
  // `loading`: how many of its tiles are on their way; `pose`:
  // nine numbers that change only when the view is moved by hand, for a view that goes with an aircraft; `seat`: a view
  // that turns with every breath of the aircraft and keeps its pixels; `scripted`: a move of its own, or a recording.
  frame(now,{cpuMs,paceMs,arrivals=null,loading=0,pose=null,seat=false,changingSeat=false,scripted=false}={}) {
    const {viewer,display,timing,budget,card}=this,{camera,scene}=viewer;
    if(!(now-timing.previous<RESTED_MS))timing.previous=null;
    timing.record(now);
    const graphics=card?.take()??null,timed=card?.answered===true;
    const scale=budget.update(camera,{now,frameMs:timing.recentMs??timing.summary().p50Ms,displayMs:1000/FRAME_RATE,cpuMs,
      graphics,timed,samples:scene.msaaSamples,paceMs,spare:display.spare===true,lastMs:timing.lastMs,
      pixels:display.motionPixels,arrivals,viewPose:seat?cockpitBudgetPose(camera):pose,holdResolution:seat,changingSeat,
      enabled:!scripted});
    display.observe({...timing.summary(),recentMs:timing.recentMs,now,graphics,timed,paceMs,cpuMs:budget.recentCpuMs,
      wholeMs:budget.wholeMs,lastMs:timing.lastMs,arrived:budget.arrived,loading,moving:budget.moving&&!seat,scripted});
    display.applyMotion(scale??1);
    if(card)card.mark={budget:budget.mark,display:display.mark};
  }
  destroy() {this.card?.destroy();}
}
