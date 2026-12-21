// Display-only budget: never cut viewing distance or alter source geometry.
// DOM text is independent of this buffer (map labels are briefly resampled).
// Prepare a smaller buffer for target approaches, adapt to sustained navigation
// load, and restore native resolution at rest. Ignore long scheduling gaps.
//
// A still view is deliberately never softened here, however slow it is: that is
// what `display_resolution` grades the display for. If a held view cannot carry
// its resolution, the base resolution is what is wrong, not this buffer.
//
// But coming back up is a step, not a snap. Handing the full buffer back the
// instant the camera settled, whatever the frames were doing, put the whole cost
// straight back on; the next touch of the camera took it off again 180 ms later,
// and with a nudge every couple of seconds the buffer swung 1.00 - 0.85 - 1.00
// without ever reaching the floor it was heading for. Simulated against this
// class: ten direction changes in twelve seconds, and a mean of 12.5 fps against
// the 15.9 fps the same scene held when the camera never stopped and the buffer
// simply stayed down. The operator sees that as the image surging and stalling.
const RESTORE_STEP_MS=400,RESTORE_STEP=.05;
// Wall-clock intervals for secondary animation during a scheduled UAM day.
const ordinary=Object.freeze({passengerMs:0,lampMs:45,actuatorMs:0});
const fast=Object.freeze({passengerMs:90,lampMs:100,actuatorMs:80});
const faster=Object.freeze({passengerMs:175,lampMs:160,actuatorMs:140});
const fastest=Object.freeze({passengerMs:250,lampMs:200,actuatorMs:180});
export function scenarioAnimationBudget(samples,streamingSlowly=false){
  if(!samples?.scenarioStream)return ordinary;
  const speed=samples.clockRate;
  return speed>=8?fastest:speed>=6?faster:speed>=4||(speed>0&&streamingSlowly)?fast:ordinary;
}
// When the caller knows the display's refresh period (`displayMs`), "slow" is
// measured against what the display can show, not a fixed 26 ms. On a 32 Hz
// remote display every frame took 31 ms, every moving frame counted as slow,
// and the buffer went to 70% on the first touch and never came back (baseline
// 2026-11-23: resolutionScale 0.7 for the whole play). On a 60 Hz display the
// ladder spent eight reallocations per touch of the camera: two cuts and six
// +0.05 steps back, each one rebuilding every framebuffer. With the period
// known there is one cut, straight to the floor, and one restore, straight to
// full, once the view has rested. A frame whose main-thread work (`cpuMs`)
// fills most of its interval is not cut at all: fewer pixels do not make the
// CPU faster, and the resize itself is a hitch.
const PACED_SLOW=1.35,PACED_AFFORD=1.12,PACED_REST_MS=1200,PACED_CPU_SHARE=.6;
// Ignore translation of the aircraft, not its rotation: a yaw exposes new
// city geometry even when the pilot never moves their head. Use the rendered
// camera basis so body attitude and head movement share the same budget.
export function cockpitBudgetPose(camera){
  const d=camera.directionWC,u=camera.upWC;
  return d&&u?[0,0,camera.frustum?.fov??0,d.x,d.y,d.z,u.x,u.y,u.z]:null;
}
export class CameraRenderBudget {
  constructor(){this.pose=new Float64Array(9);this.snap();}
  // A programmatic cut is not input motion. Forget the old camera, but
  // keep the display cap and minimum resolution the operator selected.
  snap(){
    this.scale=1;this.initial=false;this.moving=false;
    this.lastMove=this.lastGlide=this.lastChange=-Infinity;
    this.slowSince=this.heldSince=null;
    this.recentCpuMs=undefined;
  }
  configure({minimumScale=.7,targetFps=60}={}) {
    this.minimumScale=Math.min(1,Math.max(.6,Number(minimumScale)||.7));
    this.slowFrameMs=Math.max(26,1000/(Number(targetFps)||60)*1.4);
    this.targetFrameMs=1000/(Number(targetFps)||60);
    this.scale=Math.max(this.minimumScale,this.scale);this.slowSince=null;
  }
  // The interval a frame is judged against: the display's refresh period, or
  // the operator's frame cap when that is the longer of the two. Null when the
  // caller did not say, and the fixed ladder below applies unchanged.
  pacedInterval(displayMs){
    return Number.isFinite(displayMs)&&displayMs>0?Math.max(displayMs,this.targetFrameMs??1000/60):null;
  }
  update(camera,{now,frameMs,enabled=true,relative=false,approaching=false,gliding=false,viewPose=null,holdResolution=false,changingSeat=false,displayMs,cpuMs}={}){
    // An anchored camera follows a moving vehicle even when nobody is orbiting.
    // Its local pose is what determines interaction load, not world translation.
    const p=relative?(camera.position??camera.positionWC):camera.positionWC;
    const d=relative?(camera.direction??camera.directionWC):camera.directionWC;
    const u=relative?(camera.up??camera.upWC):camera.upWC;
    if(!p||!d||!u)return this.scale;
    const values=viewPose??[p.x,p.y,p.z,d.x,d.y,d.z,u.x,u.y,u.z];
    // Lens zoom (cockpit) and orthographic zoom (map) need not translate the
    // camera at all. Track projection separately at angular precision.
    const f=camera.frustum??{},projection=[f.fov,f.width,f.left,f.right,f.top,f.bottom];
    const zoomed=this.projection&&projection.some((value,i)=>Number.isFinite(value)&&Number.isFinite(this.projection[i])&&Math.abs(value-this.projection[i])>1e-6);
    const moved=this.initial&&this.relative===relative&&(zoomed||values.some((value,i)=>Math.abs(value-this.pose[i])>(i<3?.05:1e-6)));
    this.projection=projection;
    this.relative=relative;
    this.pose.set(values);this.initial=true;
    // Scripted entry/morph frames establish the pose but are not user motion.
    // Keeping their lastMove makes the first resting frames shrink the buffer
    // after the arrival, then enlarge it again 700 ms later.
    if(!enabled){this.lastMove=-Infinity;this.lastGlide=-Infinity;}
    else{
      if(moved||approaching)this.lastMove=now;
      if(gliding)this.lastGlide=now;
    }
    this.moving=enabled&&(gliding||now-this.lastMove<300);
    // The input target can be still while the displayed camera catches up.
    // Hold buffer recovery without extending the terrain's motion cooldown.
    const lastBufferMotion=Math.max(this.lastMove,this.lastGlide);
    // Display-relative thresholds when the period is known (PACED_SLOW above).
    const interval=this.pacedInterval(displayMs);
    if(interval!==null&&Number.isFinite(cpuMs)&&cpuMs>=0&&cpuMs<1000)
      this.recentCpuMs=this.recentCpuMs===undefined?cpuMs:this.recentCpuMs*.75+cpuMs*.25;
    // A view that holds its resolution -- the cockpit -- still reports its
    // motion, for the streaming budgets that do help while the view changes,
    // but the buffer is never stepped. That display is main-thread bound
    // (measured 2026-09-19 on a 3080: nearly every frame a long task), so the
    // cut returned nothing, and every step of the ladder reallocated every
    // framebuffer: a hitch on the way down and six on the way back up, after
    // each turn. Keep the inherited buffer through the seat change: expanding
    // it on the first cabin frame rebuilds the transparency framebuffers.
    if(holdResolution){
      this.slowSince=null;
      if(changingSeat||this.heldSince==null)this.heldSince=now;
      if(this.scale<1&&now-Math.max(this.heldSince,lastBufferMotion)>=2000&&
        Number.isFinite(frameMs)&&frameMs<=(interval!==null?interval*PACED_AFFORD:(this.slowFrameMs??26))){this.scale=1;this.lastChange=now;}
      return this.scale;
    }
    this.heldSince=null;
    // A scripted entry or morph owns the frame and is given the whole buffer at
    // once; nobody is interacting and the shot is short.
    if(!enabled){
      this.slowSince=null;
      if(this.scale!==1){this.scale=1;this.lastChange=now;}
      return this.scale;
    }
    if(interval!==null)return this.pacedUpdate(now,frameMs,interval,lastBufferMotion,approaching);
    if(now-lastBufferMotion>700){
      this.slowSince=null;
      // Climb back only while the frames can pay for it. A display that could
      // not hold the full buffer a moment ago cannot hold it because the camera
      // stopped, and giving it back anyway is what made the buffer oscillate.
      if(this.scale<1&&now-this.lastChange>=RESTORE_STEP_MS
        &&(!Number.isFinite(frameMs)||frameMs<=(this.slowFrameMs??26))){
        this.scale=Math.min(1,this.scale+RESTORE_STEP);this.lastChange=now;
      }
      return this.scale;
    }
    if(approaching&&this.scale===1){this.scale=Math.max(this.minimumScale??.7,.85);this.lastChange=now;}
    // The upper bound is a scheduling gap, not a slow frame. It used to be
    // 200 ms, inside the range a struggling display delivers, so the very frames
    // that most needed the buffer cut were the ones excluded from cutting it.
    if(now-lastBufferMotion<250&&frameMs>(this.slowFrameMs??26)&&frameMs<1000){
      this.slowSince??=now;
      if(now-this.slowSince>=180&&now-this.lastChange>=650){
        this.scale=Math.max(this.minimumScale??.7,this.scale===1?.85:this.scale-.15);this.lastChange=now;this.slowSince=now;
      }
    }else this.slowSince=null;
    return this.scale;
  }
  // The same budget with the display period known: one cut to the floor while
  // the camera moves and frames are slow for that display, one restore to full
  // after the view has rested and the frames can pay for it. The approach is
  // prepared with the same single cut.
  pacedUpdate(now,frameMs,interval,lastBufferMotion,approaching){
    if(now-lastBufferMotion>=PACED_REST_MS){
      this.slowSince=null;
      if(this.scale<1&&(!Number.isFinite(frameMs)||frameMs<=interval*PACED_AFFORD)){this.scale=1;this.lastChange=now;}
      return this.scale;
    }
    const floor=this.minimumScale??.7;
    const cpuBound=Number.isFinite(this.recentCpuMs)&&
      this.recentCpuMs>=PACED_CPU_SHARE*Math.max(Number.isFinite(frameMs)?frameMs:0,interval);
    if(approaching&&this.scale===1&&floor<1&&!cpuBound){this.scale=floor;this.lastChange=now;}
    if(now-lastBufferMotion<250&&frameMs>interval*PACED_SLOW&&frameMs<1000&&!cpuBound){
      this.slowSince??=now;
      if(now-this.slowSince>=180&&now-this.lastChange>=650&&this.scale>floor){this.scale=floor;this.lastChange=now;this.slowSince=now;}
    }else this.slowSince=null;
    return this.scale;
  }
}
