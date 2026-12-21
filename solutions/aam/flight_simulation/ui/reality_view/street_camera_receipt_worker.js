import {readInertialWindow} from '/communication/drone_inertial_frame.js';
import {CameraNavigation} from '/visualization/drone_inertial_navigation.js';

export function positionCameraFrame(frame,navigation,recordedPose){
  if(frame.observation?.version!==2)return frame;
  const {version,model_id,rig,scene,captured_at_ms,sensors}=frame.observation;
  const pose=navigation?navigation.estimate(sensors,readInertialWindow(sensors,frame.time),frame.time):recordedPose;
  frame.observation={version,model_id,rig,scene,captured_at_ms,time_s:frame.time,reference:sensors.reference,...pose};
  return frame;
}

function transferFrame(port,frame){
  port.postMessage(frame,frame.pixels?[frame.pixels.buffer]:[frame.bitmap]);
}

export class StreetCameraReceipt {
  constructor(camera,view){
    this.camera=camera;
    this.view=view;
    this.navigation=new CameraNavigation();
    this.active=true;
    this.demand=0;
    this.inFlight=0;
    this.receivedCount=0;
    this.superseded=0;
    this.reportAt=performance.now();
    this.waiting=[];
    camera.onmessage=({data})=>this.received(data);
    view.onmessage=({data})=>this.command(data);
  }

  release(frame){
    frame.bitmap?.close();
    if(frame.pixels?.byteLength){
      const buffer=frame.pixels.buffer;
      this.camera.postMessage({type:'recycle-street-rgba',buffer},[buffer]);
    }
  }

  stopPrefetch(){
    this.request=null;
    this.demand=0;
    for(const frame of this.waiting)this.release(frame);
    this.waiting.length=0;
  }

  pump(){
    if(!this.active||!this.request)return;
    while(this.demand&&this.waiting.length){
      const frame=this.waiting.shift();
      this.camera.postMessage({type:'retain-exposure',sequence:frame.sequence});
      transferFrame(this.view,frame);
      this.demand--;
    }
    // Producer readbacks span GPU submissions and two MessagePort hops. Keep
    // the rig supplied until a real photo waits for inference; then two
    // overlapping captures keep that waiting picture fresh during the stall.
    const target=this.waiting.length?2:5;
    while(this.inFlight<target){
      this.inFlight++;
      this.camera.postMessage(this.request);
    }
  }

  command(data){
    if(this.closed)return;
    if(data==='close'){
      this.stopPrefetch();
      this.closed=true;
      this.camera.postMessage('close');
      this.camera.close();
      this.view.close();
    }else if(data?.type==='camera-active'){
      this.active=Boolean(data.active);
      if(!this.active)this.stopPrefetch();
    }else if(data==='next-street-rgb'||data==='next-street-rgba'){
      if(!this.active)return;
      this.request=data;
      this.demand=Math.min(5,this.demand+1);
      this.pump();
    }else if(data?.type==='recycle-street-rgba'){
      this.camera.postMessage(data,[data.buffer]);
    }else{
      this.stopPrefetch();
      this.camera.postMessage(data);
    }
  }

  received(frame){
    if(typeof frame==='string'){
      if(frame==='fallback'){this.stopPrefetch();this.active=false;}
      this.view.postMessage(frame);
      return;
    }
    try{
      positionCameraFrame(frame,this.navigation);
      frame.positioned=true;
      this.receivedCount++;
      const now=performance.now();
      if(now-this.reportAt>=500){
        this.view.postMessage({type:'camera-receipt-stats',received:this.receivedCount,sequence:frame.sequence,
          superseded:this.superseded,waiting:this.waiting.length});
        this.reportAt=now;
      }
      if(!frame.pass||!this.inFlight){
        transferFrame(this.view,frame);
        return;
      }
      this.inFlight--;
      if(!this.active||!this.request){this.release(frame);return;}
      // Integrate every arrival above. Only the newest unsent survey and traffic
      // photograph are useful after an inference stall. They remain in time order.
      const previous=this.waiting.findIndex(item=>item.pass===frame.pass);
      if(previous>=0){
        this.superseded++;
        this.release(this.waiting.splice(previous,1)[0]);
      }
      this.waiting.push(frame);
      this.pump();
    }catch{
      this.release(frame);
      this.stopPrefetch();
      this.active=false;
      this.view.postMessage('fallback');
    }
  }
}

if(typeof DedicatedWorkerGlobalScope!=='undefined'&&self instanceof DedicatedWorkerGlobalScope){
  self.onmessage=({ports})=>{new StreetCameraReceipt(ports[0],ports[1]);};
}
