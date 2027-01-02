// How much of its cell in the sheet each kind fills at each elevation, whatever its look and the side it is seen from:
// [share from side to side, lower end, upper end], the ends from -1 to 1. Most trees are narrower than they are high,
// from above they are low, and every pixel of an empty margin would be asked for its colour.
// picture: {data,width} of the sheet, made smaller by whole cells.
export function cellBounds({data,width},kit,limit){
  const cell=kit.cell_px*width/kit.size[0],rows=Math.floor(kit.size[1]/kit.cell_px),around=kit.azimuths*cell;
  return kit.plants.slice(0,limit).flatMap(plant=>kit.elevations.map((_,level)=>{
    let most=0,first=cell,last=-1;
    for(const look of Object.values(plant.looks)){
      const row=look.row+level,left=Math.floor(row/rows)*around,top=row%rows*cell;
      for(let y=0;y<cell;y++)for(let x=0;x<around;x++)
        if(data[4*((top+y)*width+left+x)+3]>2){most=Math.max(most,Math.abs(x%cell+.5-cell/2)+.5);first=Math.min(first,y);last=Math.max(last,y);}
    }
    // The smaller levels of the sheet spread it a little.
    return most?[Math.min(1,(2*most+1)/cell),Math.max(-1,1-2*(last+2)/cell),Math.min(1,1-2*(first-1)/cell)]:[1,-1,1];
  }));
}

export async function readPlantCells(kit,blob,limit,owner){
  const [width,height]=kit.size.map(v=>v*32/kit.cell_px);
  const small=await createImageBitmap(blob,{resizeWidth:width,resizeHeight:height,resizeQuality:'medium',colorSpaceConversion:'none'});
  try{
    if(owner?.closed)return;
    const pen=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true});
    pen.drawImage(small,0,0);
    return cellBounds(pen.getImageData(0,0,width,height),kit,limit);
  }finally{small.close();}
}
