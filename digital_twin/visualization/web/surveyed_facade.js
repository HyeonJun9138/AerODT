// Project the two actual survey triangles of one elevation onto its recessed
// window, stone and glazing geometry. Each side can have its own atlas packing.
export function facadeUv(point, triangles) {
  let best = null, margin = -Infinity;
  for (const {xy, uv} of triangles) {
    const [a,b,c] = xy;
    const bx = b[0]-a[0], by = b[1]-a[1], cx = c[0]-a[0], cy = c[1]-a[1];
    const det = bx*cy-by*cx;
    if (Math.abs(det) < .0001) continue;
    const dx = point[0]-a[0], dy = point[1]-a[1];
    const u = (dx*cy-dy*cx)/det, v = (bx*dy-by*dx)/det, w = 1-u-v;
    const score = Math.min(u,v,w);
    if (score < margin) continue;
    margin = score;
    const weights = [w,u,v].map(value => Math.max(0,value));
    const sum = weights[0]+weights[1]+weights[2];
    best = [0,1].map(k => weights.reduce((n,weight,i) => n + weight*uv[i][k],0)/sum);
  }
  return best;
}

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const surfaces=new Set(['window bank','granite','clerestory','lobby glazing']);

// Each bank in the registered GLB has two parallel planes. The stone is flush
// and the 39 by 3 panes sit 28 cm inside it. The jambs have their own material.
export function recessedPaneMask(position, normal) {
  const depth=new Float32Array(position.count);
  let near=Infinity,far=-Infinity;
  for(let i=0;i<position.count;i++){
    const d=position.getX(i)*normal.getX(i)+position.getY(i)*normal.getY(i)+position.getZ(i)*normal.getZ(i);
    depth[i]=d;near=Math.min(near,d);far=Math.max(far,d);
  }
  if(far-near<.26||far-near>.30)return null;
  return depth.map(d=>d<near+.02?1:0);
}

export function reflectSkyInPanes(shader,sky) {
  shader.uniforms.paneSky={value:sky};
  shader.vertexShader='attribute float photographedPane; varying float paneMask; varying vec3 paneWorld,paneNormal;\n'+
    shader.vertexShader.replace('#include <worldpos_vertex>',`#include <worldpos_vertex>
      paneMask=photographedPane; paneWorld=(modelMatrix*vec4(transformed,1.)).xyz;
      paneNormal=normalize(mat3(modelMatrix)*normal);`);
  shader.fragmentShader='uniform sampler2D paneSky; varying float paneMask; varying vec3 paneWorld,paneNormal;\n'+
    shader.fragmentShader.replace('#include <opaque_fragment>',`
      vec3 sight=normalize(cameraPosition-paneWorld),normalPane=normalize(paneNormal);
      vec3 ray=reflect(-sight,normalPane);
      // The source photograph already contains the normal-incidence reflection.
      // Add the angular increase of dielectric Fresnel only for upper-sky rays.
      float angular=.96*pow(1.-clamp(abs(dot(sight,normalPane)),0.,1.),5.);
      float trim=1.-smoothstep(.11,.28,dot(diffuseColor.rgb,vec3(.2126,.7152,.0722)));
      float fraction=paneMask*trim*smoothstep(.12,.36,ray.y)*min(angular,.63);
      vec2 uvSky=vec2(atan(ray.z,ray.x)*.159154943+.5,asin(clamp(ray.y,-1.,1.))*.318309886+.5);
      outgoingLight=mix(outgoingLight,texture2D(paneSky,uvSky).rgb,fraction);
      #include <opaque_fragment>`);
}

// The survey contains baked trees and a different window alignment. Recover
// slowly varying colour and exposure over metric wall regions. Fine structure
// stays registered to its own stone, window reveals and photographed glass.
export function wallLighting(pair, pixels, width, height) {
  const points=pair.flatMap(t=>t.xy);
  const x0=Math.min(...points.map(v=>v[0])), x1=Math.max(...points.map(v=>v[0]));
  const y0=Math.min(...points.map(v=>v[1])), y1=Math.max(...points.map(v=>v[1]));
  const cols=6, rows=5, grid=[];
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
    const samples=[];
    for(let sy=-6;sy<=6;sy++)for(let sx=-6;sx<=6;sx++){
      const x=x0+(x1-x0)*clamp((i+sx/7)/(cols-1),.012,.988);
      const y=y0+(y1-y0)*clamp((j+sy/8)/(rows-1),.015,.985);
      const [u,v]=facadeUv([x,y],pair);
      const idx=4*(Math.min(width-1,Math.floor(clamp(u,0,1)*width))+
        width*Math.min(height-1,Math.floor(clamp(v,0,1)*height)));
      const r=pixels[idx],g=pixels[idx+1],b=pixels[idx+2],l=.2126*r+.7152*g+.0722*b;
      if(l<15||l>245||Math.max(r,g,b)-Math.min(r,g,b)>Math.max(30,.28*l)||g-Math.max(r,b)>10)continue;
      samples.push({l,r,g,b});
    }
    if(samples.length<5){grid.push(null);continue;}
    samples.sort((a,b)=>a.l-b.l);
    const stone=samples.slice(Math.floor(samples.length*.57),Math.ceil(samples.length*.84));
    grid.push(['r','g','b'].map(key=>stone.reduce((n,s)=>n+s[key],0)/stone.length));
  }
  const good=grid.flatMap((c,i)=>c?[i]:[]);
  if(!good.length)return null;
  const gains=grid.map((c,index)=>{
    if(!c){
      const dist=k=>Math.hypot(index%cols-k%cols,Math.floor(index/cols)-Math.floor(k/cols));
      const nearest=good.reduce((a,b)=>dist(a)<dist(b)?a:b);
      c=grid[nearest];
    }
    const l=.2126*c[0]+.7152*c[1]+.0722*c[2];
    const exposure=clamp(.57+.54*l/220,.62,1.10);
    return c.map(channel=>exposure**2*clamp((channel+8)/(l+8),.88,1.12)**.7);
  });
  return (x,y)=>{
    const u=clamp((x-x0)/(x1-x0),0,1)*(cols-1),v=clamp((y-y0)/(y1-y0),0,1)*(rows-1);
    const left=Math.min(cols-2,Math.floor(u)),bottom=Math.min(rows-2,Math.floor(v)),dx=u-left,dy=v-bottom;
    const p=bottom*cols+left;
    return [0,1,2].map(k=>(1-dy)*((1-dx)*gains[p][k]+dx*gains[p+1][k])+
      dy*((1-dx)*gains[p+cols][k]+dx*gains[p+cols+1][k]));
  };
}

export function applySurveyedElevations(model, elevations, BufferAttribute) {
  const images=new Map(), materials=new Map(), vector=model.position.clone(), applied=[];
  model.updateMatrixWorld(true);
  for(const root of model.children.flatMap(node=>[node,...node.children])){
    const side=root.userData.surveyElevation, pair=elevations[side];
    if(!pair||pair.length!==2||pair[0].map!==pair[1].map||!pair.every(t=>facadeUv(t.xy[0],[t])))continue;
    const source=pair[0].map?.image;
    if(!source)continue;
    if(!images.has(source)){
      const canvas=document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(source,0,0);
      images.set(source,ctx.getImageData(0,0,canvas.width,canvas.height).data);
    }
    const gain=wallLighting(pair,images.get(source),source.width,source.height);
    if(!gain)continue;
    let vertices=0;
    root.traverse(mesh=>{
      if(!mesh.isMesh||!surfaces.has(mesh.material.name))return;
      const pos=mesh.geometry.getAttribute('position'),colors=new Float32Array(3*pos.count);
      for(let i=0;i<pos.count;i++){
        vector.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
        colors.set(gain(side==='north'?vector.x:vector.z,vector.y),3*i);
      }
      mesh.geometry.setAttribute('color',new BufferAttribute(colors,3));
      if(!materials.has(mesh.material)){
        const material=mesh.material.clone();material.vertexColors=true;materials.set(mesh.material,material);
      }
      mesh.material=materials.get(mesh.material);
      vertices+=pos.count;
    });
    if(vertices)applied.push({side,vertices});
  }
  return applied;
}
