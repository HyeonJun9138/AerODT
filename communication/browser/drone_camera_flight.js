// The rendering window consumes the newest pose. Its camera still needs the
// inertial samples between that pose and the preceding delivered report.
const imuWindow=520;

export function bindCameraFlight(scope,Socket){
  let socket,closed=false,outstanding=null,pending=null,received=0;
  const send=report=>{
    outstanding=report.data.frame;
    scope.postMessage(report);
  };
  const finish=()=>{
    if(closed)return;
    closed=true;pending=null;
    scope.postMessage({type:'close'});
    scope.close();
  };
  scope.onmessage=({data:command})=>{
    if(closed)return;
    if(command.type==='connect'&&!socket){
      socket=new Socket(command.url);
      socket.onopen=()=>scope.postMessage({type:'open'});
      socket.onclose=finish;
      socket.onerror=()=>{scope.postMessage({type:'error'});socket.close();};
      socket.onmessage=({data})=>{
        if(closed)return;
        let packet;
        try{packet=JSON.parse(data);}
        catch{scope.postMessage({type:'error'});socket.close();return;}
        if(packet.type!=='state'&&packet.type!=='ready'){
          scope.postMessage({type:'message',data:packet});return;
        }
        const arrival=performance.timeOrigin+performance.now();
        const report={type:'message',data:packet,received:++received,arrivals:[arrival]};
        if(outstanding===null){send(report);return;}
        if(pending){
          const imu=pending.data.state.camera_imu;
          if(imu?.length)packet.state.camera_imu=[...imu,...(packet.state.camera_imu??[])].slice(-imuWindow);
          // Preserve actual socket timestamps for short UI stalls as well.
          report.arrivals=pending.arrivals.slice(-63);report.arrivals.push(arrival);
        }
        pending=report;
      };
    }else if(command.type==='ack'&&command.frame===outstanding){
      outstanding=null;
      if(pending){const report=pending;pending=null;send(report);}
    }else if(command.type==='send'){
      socket?.send(command.data);
    }else if(command.type==='close'){
      socket?.close();
      finish();
    }
  };
}

export function openCameraFlight(win,endpoint){
  let worker;
  try{worker=new win.Worker(new URL('./drone_camera_flight.js',import.meta.url),{type:'module',name:'campus-flight-receive'});}
  catch{return new win.WebSocket(endpoint);}
  const {WebSocket:Socket}=win;
  let native,timer;
  const connection={
    readyState:Socket.CONNECTING,transport:'worker',
    send(data){
      if(this.readyState!==Socket.OPEN)return;
      if(native)native.send(data);else worker.postMessage({type:'send',data});
    },
    close(){
      if(this.readyState>=Socket.CLOSING)return;
      this.readyState=Socket.CLOSING;
      if(native){native.close();return;}
      worker.postMessage({type:'close'});
      timer=win.setTimeout(finish,1000);
    },
  };
  function finish(){
    if(connection.readyState===Socket.CLOSED)return;
    connection.readyState=Socket.CLOSED;
    win.clearTimeout(timer);worker.terminate();
    connection.onclose?.();
  }
  const open=()=>{
    if(connection.readyState!==Socket.CONNECTING)return;
    connection.readyState=Socket.OPEN;connection.onopen?.();
  };
  worker.onmessage=({data:event})=>{
    if(native)return;
    if(event.type==='close'){finish();return;}
    if(connection.readyState>=Socket.CLOSING)return;
    if(event.type==='open'){open();return;}
    if(event.type!=='message'){connection.onerror?.(event);return;}
    if(event.received){
      connection.received=event.received;
      connection.arrivals=event.arrivals;
      // The UI owns this state now. Queue the next pose while its six camera
      // submissions are running, rather than waiting a second event-loop turn.
      worker.postMessage({type:'ack',frame:event.data.frame});
    }
    connection.onmessage?.(event);
  };
  worker.onerror=event=>{
    if(connection.readyState!==Socket.CONNECTING||native){connection.onerror?.(event);finish();return;}
    // A blocked module cannot have started a flight before the open callback.
    worker.terminate();
    connection.transport='websocket';
    native=new Socket(endpoint);
    native.onopen=open;native.onclose=finish;
    native.onmessage=event=>connection.onmessage?.(event);
    native.onerror=event=>connection.onerror?.(event);
  };
  worker.postMessage({type:'connect',url:endpoint.href});
  return connection;
}

if(typeof DedicatedWorkerGlobalScope!=='undefined'&&self instanceof DedicatedWorkerGlobalScope){
  bindCameraFlight(self,WebSocket);
}
