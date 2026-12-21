// The frame comes from the renderer. DOM overlays and the operator's desktop never enter a recording.
export const DIRECTIONS=Object.freeze([
  ['front','정면'],['back','후면'],['left','좌측'],['right','우측'],['top','상면'],['bottom','하면'],
]);
export const CAPTURES=Object.freeze([['current','현재 시점'],['six','6면 일괄 촬영'],...DIRECTIONS,['three_quarter','사선']]);

// Large mobile captures cannot rely on the browser keeping another 33 MP
// canvas beside the WebGL targets. Write one row of tiles at a time to the
// same zlib stream. Each compressed block becomes a self-contained IDAT chunk.
const crcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
function pngChunk(name,data){
  const chunk=new Uint8Array(data.length+12),view=new DataView(chunk.buffer);
  view.setUint32(0,data.length);
  for(let i=0;i<4;i++)chunk[4+i]=name.charCodeAt(i);
  chunk.set(data,8);
  let crc=0xffffffff;
  for(let i=4;i<chunk.length-4;i++)crc=(crc>>>8)^crcTable[(crc^chunk[i])&255];
  view.setUint32(chunk.length-4,~crc);
  return chunk;
}

export class PngStrips{
  constructor(width,height,stripHeight,Zlib){
    this.stride=1+4*width;
    this.rows=new Uint8Array(this.stride*stripHeight);
    const header=new Uint8Array(13),view=new DataView(header.buffer);
    view.setUint32(0,width);view.setUint32(4,height);
    header.set([8,6],8); // RGBA, eight bits per channel
    this.parts=[new Uint8Array([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header)];
    this.stream=new Zlib({level:3},block=>this.parts.push(pngChunk('IDAT',block)));
  }
  tile(x,width,height,pixels){
    const {rows,stride}=this,bytes=4*width;
    for(let y=0;y<height;y++)rows.set(pixels.subarray(y*bytes,(y+1)*bytes),y*stride+1+x*4);
    if(1+x*4+bytes!==stride)return;
    // Apply PNG's Sub filter across the joins too. Work backwards to keep
    // the preceding pixel intact until all four channels have been read.
    for(let start=0;start<height*stride;start+=stride){
      rows[start]=1;
      for(let i=start+stride-1;i>=start+5;i--)rows[i]-=rows[i-4];
    }
    this.stream.push(rows.subarray(0,height*stride));
  }
  finish(){
    this.stream.push(new Uint8Array(),true);
    this.parts.push(pngChunk('IEND',new Uint8Array()));
    return new Blob(this.parts,{type:'image/png'});
  }
}

// three.js ships fflate for its loaders. PNG and MP4 data is already compressed.
// Store the individual buffers directly, so large packages need no second contiguous copy.
export async function archive(){
  const {Zip,ZipPassThrough}=await import('three/addons/libs/fflate.module.js');
  const chunks=[];
  let failure;
  const zip=new Zip((error,data)=>{
    if(error)failure=error;
    else chunks.push(data);
  });
  return {
    add(name,buffer){
      const entry=new ZipPassThrough(name);
      zip.add(entry);
      entry.push(new Uint8Array(buffer),true);
      if(failure)throw failure;
    },
    finish(){
      zip.end();
      if(failure)throw failure;
      return new Blob(chunks,{type:'application/zip'});
    },
  };
}

export async function captureViews(stage,{view,clear,...options}){
  const views=view==='six'?DIRECTIONS.map(([id])=>id):[view];
  const zip=views.length>1?await archive():null;
  for(const [index,angle] of views.entries()){
    options.signal?.throwIfAborted();
    const image=await stage.capture({...options,view:angle,clear,
      onProgress:(value,step)=>options.onProgress((index+value)/views.length,step??angle)});
    if(!zip)return image;
    zip.add(angle+'.png',await image.arrayBuffer());
  }
  return zip.finish();
}

export function recordCanvas(canvas,window,onEnd){
  const Recorder=window.MediaRecorder;
  if(!Recorder||!canvas.captureStream)throw new Error('화면 녹화 미지원');
  const mimeType=['video/mp4;codecs=avc1.42002a','video/mp4','video/webm;codecs=vp9','video/webm']
    .find(type=>Recorder.isTypeSupported(type));
  if(!mimeType)throw new Error('화면 녹화 미지원');
  const stream=canvas.captureStream(30);
  const release=()=>stream.getTracks().forEach(track=>track.stop());
  let recorder,cancelled=false,failure;
  const chunks=[];
  try{
    recorder=new Recorder(stream,{mimeType,videoBitsPerSecond:Math.max(6e6,canvas.width*canvas.height*6)});
    recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
    recorder.onerror=event=>{failure=event.error??new Error('녹화 실패');};
    recorder.onstop=()=>{
      release();
      if(cancelled)return;
      const blob=chunks.length&&!failure?new Blob(chunks,{type:mimeType}):null;
      onEnd(blob,mimeType.startsWith('video/mp4')?'mp4':'webm');
    };
    recorder.start(1000);
  }catch(error){release();throw error;}
  return {
    stop(discard=false){
      cancelled=discard;
      if(recorder.state!=='inactive')recorder.stop();
      if(discard)release();
    },
  };
}

// Dissolves are only in the complete film. A standalone shot always starts
// with its own first frame. Takeoff runs directly into the matching tilt shot.
export async function encodeJourney(stage,{shots,width,height,fps,signal,onProgress,loadMuxer,choice,draw}){
  const {Muxer,ArrayBufferTarget}=await loadMuxer();
  const zip=await archive();
  const newMovie=()=>new Muxer({target:new ArrayBufferTarget(),video:{codec:choice.container,width,height,frameRate:fps},
    fastStart:'in-memory',firstTimestampBehavior:'offset'});
  const whole=newMovie();
  let clip,failure;
  function encodeTo(destination){
    let configuration;
    return new stage.window.VideoEncoder({
      output(chunk,metadata){
        try{
          if(metadata?.decoderConfig)configuration=metadata.decoderConfig;
          const info=chunk.type==='key'&&configuration?{...metadata,decoderConfig:configuration}:metadata;
          destination().addVideoChunk(chunk,info);
        }catch(error){failure=error;}
      },
      error:error=>{failure=error;},
    });
  }
  const surface=()=>Object.assign(stage.document.createElement('canvas'),{width,height}).getContext('2d',{alpha:false});
  const last=surface(),mix=surface(),duration=Math.round(fps*.42);
  const encoder=encodeTo(()=>whole);
  let clean;
  const length=shots.reduce((sum,shot)=>sum+shot.seconds*fps,0);
  let frame=0;
  try{
    encoder.configure(choice.config);
    clean=encodeTo(()=>clip);clean.configure(choice.config);
    for(const [index,shot] of shots.entries()){
      const count=shot.seconds*fps;
      const dissolve=index>0&&shot.id!=='tilt';
      clip=newMovie();
      for(let i=0;i<count;i++,frame++){
        signal.throwIfAborted();
        const canvas=draw(shot,i/(count-1),i,frame);
        const timestamp=Math.round(frame*1e6/fps);
        const timing={timestamp,duration:Math.round((frame+1)*1e6/fps)-timestamp};
        const keyFrame=i%(2*fps)===0;
        const image=new stage.window.VideoFrame(canvas,timing);
        try{
          clean.encode(image,{keyFrame});
          if(dissolve&&i<duration){
            const t=(i+1)/(duration+1);
            mix.globalAlpha=1;mix.drawImage(last.canvas,0,0);
            mix.globalAlpha=t*t*(3-2*t);mix.drawImage(canvas,0,0);
            const fade=new stage.window.VideoFrame(mix.canvas,timing);
            try{encoder.encode(fade,{keyFrame});}finally{fade.close();}
          }else encoder.encode(image,{keyFrame});
          if(i===count-1)last.drawImage(canvas,0,0);
        }finally{image.close();}
        if(i%3===0||i===count-1){
          onProgress((frame+1)/length,shot.label);
          await stage.nextFrame();
        }
        while(!failure&&Math.max(encoder.encodeQueueSize,clean.encodeQueueSize)>5){
          signal.throwIfAborted();
          await stage.nextFrame();
        }
        if(failure)throw failure;
      }
      await Promise.all([encoder.flush(),clean.flush()]);
      if(failure)throw failure;
      clip.finalize();
      zip.add('clips/'+String(index+1).padStart(2,'0')+'_'+shot.id+'.mp4',clip.target.buffer);
    }
    whole.finalize();
    zip.add('AeroDT.mp4',whole.target.buffer);
    return zip.finish();
  }finally{
    if(encoder.state!=='closed')encoder.close();
    if(clean&&clean.state!=='closed')clean.close();
    last.canvas.width=mix.canvas.width=1;
  }
}

