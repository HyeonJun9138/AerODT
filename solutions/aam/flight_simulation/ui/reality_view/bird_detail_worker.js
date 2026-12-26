import {BirdDetailSampler,inferBirdDetail} from '/visualization/bird_detail.js';
import {joinWorkspace} from '../../../../../platform/web/shell/simulation_workspace.js';
// The requests below are answered for the window that opened them.
joinWorkspace();
const sampler=new BirdDetailSampler();
let selected,model,atlas,context;
onmessage=async({data:{bitmap,run}})=>{
  try{
    if(selected!==run){
      const response=await fetch('/api/v1/drone/urban/detail/'+encodeURIComponent(run));
      if(!response.ok)throw Error('HTTP '+response.status);
      model=await response.json();selected=run;
    }
    // Read back the exposure once. Cropping a GPU bitmap for every candidate can
    // otherwise transfer the entire 4096-square texture hundreds of times.
    if(!atlas||atlas.width!==bitmap.width||atlas.height!==bitmap.height){
      atlas=new OffscreenCanvas(bitmap.width,bitmap.height);
      context=atlas.getContext('2d',{alpha:false,willReadFrequently:true});
    }
    context.drawImage(bitmap,0,0);
    const size=bitmap.width/2,birds=[];
    for(let cam=0;cam<4;cam++){
      for(const candidate of sampler.candidates(atlas,(cam%2)*size,Math.floor(cam/2)*size,size,model.sampling??1)){
        const observation=inferBirdDetail(model,candidate);
        if(observation)birds.push({...observation,cam});
      }
    }
    postMessage({birds});
  }catch(e){postMessage({error:e.message});}finally{bitmap.close();}
};
