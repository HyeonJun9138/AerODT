// Unpacks a field of cumulus beside the page (cloud_field.js). A file is: 'CFLD', the length of its head, the head
// (JSON), and deflated bytes: how far inside the skin, cell by cell, then how fresh, a coarser grid. Both are written as
// the difference to what the neighbours to the west, south and south-west foretell.
export function unfold(bytes,at,n,layers){
  for(let k=0;k<layers;k++){
    const plane=at+k*n*n;
    for(let i=1;i<n;i++)bytes[plane+i]=bytes[plane+i]+bytes[plane+i-1]&255;
    for(let j=1;j<n;j++){
      const row=plane+j*n,south=row-n;
      bytes[row]=bytes[row]+bytes[south]&255;
      for(let i=1;i<n;i++){
        const guess=bytes[row+i-1]+bytes[south+i]-bytes[south+i-1];
        bytes[row+i]=bytes[row+i]+(guess<0?0:guess>255?255:guess)&255;
      }
    }
  }
}
// Both kinds of numbers side by side, the coarse one drawn out softly. The field goes on round its edge.
export function lace(skin,fresh,n,layers,step,up){
  const out=new Uint8Array(n*n*layers*2),m=n/step,rows=layers/up,low=[],high=[],part=[];
  for(let i=0;i<n;i++){const x=(i+.5)/step-.5,f=Math.floor(x);low.push((f+m)%m);high.push((f+1)%m);part.push(x-f);}
  for(let k=0;k<layers;k++){
    const z=Math.max(0,Math.min(rows-1,(k+.5)/up-.5)),k0=Math.floor(z),k1=Math.min(rows-1,k0+1),fz=z-k0,a=k0*m*m,b=k1*m*m;
    const flat=new Float32Array(m*m);for(let i=0;i<m*m;i++)flat[i]=fresh[a+i]*(1-fz)+fresh[b+i]*fz;
    for(let j=0;j<n;j++){
      const south=low[j]*m,north=high[j]*m,fy=part[j];
      let o=(k*n+j)*n;
      for(let i=0;i<n;i++,o++){
        const w=low[i],e=high[i],fx=part[i];
        out[o*2]=skin[o];
        out[o*2+1]=(flat[south+w]*(1-fx)+flat[south+e]*fx)*(1-fy)+(flat[north+w]*(1-fx)+flat[north+e]*fx)*fy+.5;
      }
    }
  }
  return out;
}
export function readHead(buffer){
  const view=new DataView(buffer);
  if(String.fromCharCode(...new Uint8Array(buffer,0,4))!=='CFLD')throw new Error('not a field of clouds');
  const length=view.getUint32(4,true);
  return {head:JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,8,length))),from:8+length};
}
export async function readField(buffer){
  const {head,from}=readHead(buffer),{n,layers,step,up}=head;
  const stream=new Blob([new Uint8Array(buffer,from)]).stream().pipeThrough(new DecompressionStream('deflate'));
  const all=new Uint8Array(await new Response(stream).arrayBuffer()),cells=n*n*layers,m=n/step;
  unfold(all,0,n,layers);unfold(all,cells,m,layers/up);
  return {...head,bytes:lace(all.subarray(0,cells),all.subarray(cells),n,layers,step,up)};
}
if(typeof self!=='undefined'&&typeof self.postMessage==='function'&&typeof window==='undefined')self.onmessage=async({data:{id,url}})=>{
  try{
    const answer=await fetch(url);
    if(!answer.ok)throw new Error('field '+answer.status);
    const made=await readField(await answer.arrayBuffer());
    self.postMessage({id,...made},[made.bytes.buffer]);
  }catch(error){self.postMessage({id,error:String(error?.message??error)});}
};
