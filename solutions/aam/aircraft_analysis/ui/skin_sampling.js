// Sparse exterior LODs can have a whole window or control surface in one
// triangle. Add sampling points on long edges, without changing the skin,
// the original flight asset or any vertices used by the section solver.
// Coordinates are in fractions of one aircraft envelope.
export function refineSkin(position,normal,idx,limit,budget=48000){
  const n=position.length/3,count=idx?.length??n;
  if(n===0||limit<=0)return null;
  const pos=Array.from(position),norm=Array.from(normal);
  const cache=new Map(),faces=[];
  const squared=limit*limit;
  const length2=(i,j)=>(pos[3*i]-pos[3*j])**2+(pos[3*i+1]-pos[3*j+1])**2+(pos[3*i+2]-pos[3*j+2])**2;
  function middle(i,j){
    const key=Math.min(i,j)*(n+budget)+Math.max(i,j);
    let v=cache.get(key);
    if(v!==undefined)return v;
    if(cache.size>=budget)return -1;
    v=pos.length/3;
    cache.set(key,v);
    const x=norm[i*3]+norm[j*3],y=norm[i*3+1]+norm[j*3+1],z=norm[i*3+2]+norm[j*3+2];
    const length=Math.hypot(x,y,z);
    if(length>1e-7)norm.push(x/length,y/length,z/length);
    else norm.push(norm[3*i],norm[3*i+1],norm[3*i+2]);
    for(let k=0;k<3;k++)pos.push((pos[i*3+k]+pos[j*3+k])*.5);
    return v;
  }
  function split(i,j,k,depth){
    const a=length2(i,j),b=length2(j,k),c=length2(k,i);
    if(depth<14&&Math.max(a,b,c)>squared){
      if(b>a&&b>=c){const swap=i;i=j;j=k;k=swap;}
      else if(c>a&&c>b){const swap=k;k=j;j=i;i=swap;}
      const m=middle(i,j);
      if(m>=0){
        split(i,m,k,depth+1);split(m,j,k,depth+1);return;
      }
    }
    faces.push(i,j,k);
  }
  for(let t=0;t<count;t+=3)split(idx?idx[t]:t,idx?idx[t+1]:t+1,idx?idx[t+2]:t+2,0);
  return cache.size?{pos:new Float32Array(pos),norm:new Float32Array(norm),
    idx:pos.length/3>65535?new Uint32Array(faces):new Uint16Array(faces)}:null;
}
