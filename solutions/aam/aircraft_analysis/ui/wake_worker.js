import {sectionWake} from './section_wake.js';

// No autonomous timer. The renderer requests one frame at a time and
// returns the previous pixel storage once the GPU has consumed it.
let field,revision;
self.onmessage=({data})=>{
  try{
    if(data.loop){
      if(field&&revision===data.revision)field.retarget(data.loop,data.speed);
      else field=sectionWake(data.loop,data.speed);
      revision=data.revision;
    }
    if(!field||revision!==data.revision)return;
    const {grid}=field;
    const pixels=data.pixels??new Uint8ClampedArray(grid.width*grid.height*4);
    for(let i=0;i<data.count;i++)field.step();
    const steps=field.sample(pixels);
    self.postMessage({revision,pixels,steps},[pixels.buffer]);
  }catch{
    field=null;self.postMessage({revision,failed:true});
  }
};
