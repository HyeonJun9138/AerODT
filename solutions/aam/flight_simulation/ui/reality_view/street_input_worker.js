// Both model inputs come directly from the same full-resolution four-lens photograph.
let canvas,colour;
self.onmessage=async({data:{id,bitmap,width,smallWidth,fallbackWidth=smallWidth}})=>{
  try{
    const side=smallWidth/2;
    if(colour?.width!==side)colour=new OffscreenCanvas(side,side);
    const ctx=colour.getContext('2d',{alpha:false,willReadFrequently:true});
    ctx.drawImage(bitmap,0,0,bitmap.width,bitmap.width,0,0,side,side);
    const rgb=ctx.getImageData(0,0,side,side).data;
    let input=colour;
    const height=bitmap.height;
    if(width!==side||height!==width){
      if(canvas?.width!==width||canvas?.height!==height)canvas=new OffscreenCanvas(width,height);
      canvas.getContext('2d',{alpha:false}).drawImage(bitmap,0,0,width,height);
      input=canvas;
    }
    let blob=await input.convertToBlob({type:'image/jpeg',quality:width===side?.97:.91});
    if(blob.size>2*1024*1024){
      const small=new OffscreenCanvas(fallbackWidth,Math.round(fallbackWidth*height/width));
      small.getContext('2d',{alpha:false}).drawImage(bitmap,0,0,small.width,small.height);
      blob=await small.convertToBlob({type:'image/jpeg',quality:.86});
    }
    self.postMessage({id,blob,rgb},[rgb.buffer]);
  }catch(error){self.postMessage({id,error:error.message});}
  finally{bitmap.close();}
};
