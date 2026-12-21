import * as T from 'three';

// Near detail for the campus ground. The z19 aerial photograph samples the ground every 24 cm and no
// finer photograph is open, so from a camera a few metres up every edge on it is a metre of blur. The
// photograph's colours are kept and three things are added while it is drawn:
//   - blurred edges are closed up: each point reads the photograph a little further from the nearest
//     edge, on its own side of it (`closeEdges`, worked out from the tile itself as it loads);
//   - the surface gets the grain of what it is: asphalt, block paving, lawn or tree crowns, told apart
//     by the photograph's colour, block paving by the street survey;
//   - surveyed paint and curbs are drawn at their own edge. The photograph already shows that paint
//     spread out by its blur, so the brightness is moved back inside the edge instead of added twice.
// The survey's positions come as one small image a tile (build_campus_ground_detail.py).

const side=256;
// The furthest a point reads away from its own place, in photograph pixels.
const reach=2;
const depth=1.3;

let scratch;
function pixelsOf(image){
  scratch??=Object.assign(document.createElement('canvas'),{width:side,height:side});
  const ctx=scratch.getContext('2d',{willReadFrequently:true});
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(image,0,0,side,side);
  return ctx.getImageData(0,0,side,side).data;
}

// Where each pixel of a tile is read instead, as bytes about 128: x in the first channel, y in the second.
// The strength of the edges around a pixel, blurred, rises towards the nearest edge; reading down that
// slope narrows the edge without moving it and without a bright rim.
export function closeEdges(pixels,n=side){
  const count=n*n,grey=new Float32Array(count),edge=new Float32Array(count),pass=new Float32Array(count),out=new Uint8Array(4*count);
  for(let i=0,j=0;i<count;i++,j+=4)grey[i]=(.299*pixels[j]+.587*pixels[j+1]+.114*pixels[j+2])/255;
  // Edge strength. A faint edge and a strong one close up alike.
  for(let y=0;y<n;y++){
    const u=(y>0?y-1:0)*n,m=y*n,d=(y<n-1?y+1:y)*n;
    for(let x=0;x<n;x++){
      const l=x>0?x-1:0,r=x<n-1?x+1:x;
      const gx=grey[u+r]+2*grey[m+r]+grey[d+r]-grey[u+l]-2*grey[m+l]-grey[d+l];
      const gy=grey[d+l]+2*grey[d+x]+grey[d+r]-grey[u+l]-2*grey[u+x]-grey[u+r];
      const strength=Math.sqrt(gx*gx+gy*gy)/8;
      edge[m+x]=strength<.06?strength/.06:1;
    }
  }
  // Blurred over about a pixel each way, along the rows and then down the columns.
  for(let y=0;y<n;y++){
    const m=y*n;
    for(let x=0;x<n;x++){
      const a=x>1?x-2:0,b=x>0?x-1:0,c=x<n-1?x+1:x,e=x<n-2?x+2:n-1;
      pass[m+x]=(edge[m+a]+4*edge[m+b]+6*edge[m+x]+4*edge[m+c]+edge[m+e])/16;
    }
  }
  for(let y=0;y<n;y++){
    const a=(y>1?y-2:0)*n,b=(y>0?y-1:0)*n,m=y*n,c=(y<n-1?y+1:y)*n,e=(y<n-2?y+2:n-1)*n;
    for(let x=0;x<n;x++)edge[m+x]=(pass[a+x]+4*pass[b+x]+6*pass[m+x]+4*pass[c+x]+pass[e+x])/16;
  }
  // Read down the slope of that strength, away from the edge.
  const gain=depth/.12/8,scale=127/reach;
  for(let y=0,i=0;y<n;y++){
    const u=(y>0?y-1:0)*n,m=y*n,d=(y<n-1?y+1:y)*n;
    for(let x=0;x<n;x++,i+=4){
      const l=x>0?x-1:0,r=x<n-1?x+1:x;
      const dx=-gain*(edge[u+r]+2*edge[m+r]+edge[d+r]-edge[u+l]-2*edge[m+l]-edge[d+l]);
      const dy=-gain*(edge[d+l]+2*edge[d+x]+edge[d+r]-edge[u+l]-2*edge[u+x]-edge[u+r]);
      out[i]=Math.round(128+scale*(dx<-depth?-depth:dx>depth?depth:dx));
      out[i+1]=Math.round(128+scale*(dy<-depth?-depth:dy>depth?depth:dy));
      out[i+2]=128;out[i+3]=255;
    }
  }
  return out;
}

export class CampusGroundDetail {
  // `assets`: the folder of the campus photography. Rejects when the grain or the survey images are missing.
  static async open(assets,loader){
    const [grain,index]=await Promise.all([loader.loadAsync(assets+'ground_grain.webp'),
      fetch(assets+'ground_detail/index.json').then(r=>{if(!r.ok)throw Error('Ground detail unavailable');return r.json();})]);
    grain.wrapS=grain.wrapT=T.RepeatWrapping;grain.anisotropy=8;
    return new CampusGroundDetail(assets+'ground_detail/',grain,index);
  }
  constructor(folder,grain,index){
    this.folder=folder;this.grain=grain;this.tiles=index.tiles;this.paintRange=index.paint_range_m;
    // Brightness of each paint kind against the asphalt beside it; kind 0 is no paint.
    this.ratios=[new T.Vector3(1,1,1)];
    for(const {code,ratio} of index.paint)this.ratios[code]=new T.Vector3(...ratio);
  }
  // The survey image of a z19 tile, or null where the tile holds neither paint nor block paving.
  async kinds(row,signal){
    if(!this.tiles[row.x+'/'+row.y])return null;
    const response=await fetch(this.folder+row.x+'_'+row.y+'.png',{signal});
    if(!response.ok)return null;
    // The fourth channel is a code, not a transparency: the colours must come through as stored.
    const bitmap=await createImageBitmap(await response.blob(),{imageOrientation:'none',colorSpaceConversion:'none',premultiplyAlpha:'none'});
    const map=new T.Texture(bitmap);
    map.colorSpace=T.NoColorSpace;map.flipY=false;map.premultiplyAlpha=false;map.anisotropy=8;map.needsUpdate=true;
    return map;
  }
  // Where the tile's photograph is read, from the photograph as it will be drawn (repaired by the survey).
  warp(image){
    const map=new T.DataTexture(closeEdges(pixelsOf(image)),side,side,T.RGBAFormat,T.UnsignedByteType);
    map.magFilter=map.minFilter=T.LinearFilter;map.flipY=false;map.needsUpdate=true;
    return map;
  }
  key(kinds){return kinds?'-near-detail-surveyed':'-near-detail';}
  uniforms(shader,warp,kinds){
    shader.uniforms.groundGrain={value:this.grain};shader.uniforms.groundWarp={value:warp};
    if(kinds){shader.uniforms.groundKinds={value:kinds};shader.uniforms.paintRatio={value:this.ratios};}
  }
  declarations(kinds){
    return 'uniform sampler2D groundGrain,groundWarp;\n'+(kinds?'uniform sampler2D groundKinds; uniform vec3 paintRatio[5];\n':'');
  }
  // In place of the photograph's plain lookup. Leaves `photo`, the photograph's colour, for what follows.
  surface(kinds){
    return `
      vec2 groundRead=(texture2D(groundWarp,vMapUv).xy*255.-128.)/127.*${(reach/side).toFixed(8)};
      ${kinds?`vec4 groundKind=texture2D(groundKinds,vMapUv);
      float paintInside=(groundKind.g-.5)*${this.paintRange.toFixed(3)};
      // Surveyed paint is put back by its own measure below, from the photograph as it was taken.
      groundRead*=1.-smoothstep(-.55,-.2,paintInside);`:''}
      vec4 sampledDiffuseColor=texture2D(map,vMapUv+groundRead);
      diffuseColor*=sampledDiffuseColor;
      vec3 photo=diffuseColor.rgb;
      vec3 tone=pow(max(photo,vec3(0.)),vec3(.4545));
      // Leaves are green against blue in sun and in the photograph's teal shade alike; ochre paths and
      // bare soil are red against green and stay open ground.
      float planted=smoothstep(.10,.13,(tone.g-tone.b)/(tone.g+tone.b+.001))*smoothstep(0.,.012,tone.g-1.02*tone.r-.004);
      float crown=1.-smoothstep(.22,.32,dot(tone,vec3(.299,.587,.114)));
      vec3 grain=texture2D(groundGrain,streetPosition.xz/1.92).rgb;
      float asphalt=texture2D(roadDetail,streetPosition.xz/2.15).r;
      float litter=texture2D(soilDetail,streetPosition.xz/3.20).r;
      float clumps=texture2D(groundGrain,streetPosition.xz/7.3).b;
      float openGrain=${kinds?'mix(asphalt,grain.r,smoothstep(.45,.55,groundKind.r))':'asphalt'};
      float plantedGrain=mix(grain.g,.5+(litter-.5)*.55+(clumps-.5)*1.1,crown);
      float fine=mix(openGrain,plantedGrain,planted);
      float groundDistance=distance(cameraPosition,streetPosition);
      // The same asphalt enlarged twice over: the pebbled look and the patches a road shows from a few metres up,
      // where its own grain is already finer than a pixel.
      float worn=mix((texture2D(roadDetail,streetPosition.xz/14.3+.37).r-.5)*1.+(texture2D(roadDetail,streetPosition.xz/5.3+.71).r-.5)*.9,
        (clumps-.5)*.5,planted);
      diffuseColor.rgb*=1.+(fine-.5)*1.35*(1.-smoothstep(14.,50.,groundDistance))+worn*(1.-smoothstep(40.,110.,groundDistance));
      ${kinds?`ivec2 kindCell=min(ivec2(vMapUv*vec2(textureSize(groundKinds,0))),textureSize(groundKinds,0)-1);
      float paintCode=floor((1.-texelFetch(groundKinds,kindCell,0).a)*63.75+.5);
      float centreLine=step(8.,paintCode);
      float paintEdge=max(fwidth(paintInside)*.7,.002);
      // Worn where the asphalt's grain is dark.
      float paintSharp=smoothstep(-paintEdge,paintEdge,paintInside)*clamp(.9+(asphalt-.5)*1.6,.5,1.);
      diffuseColor.rgb*=(1.+paintSharp*(paintRatio[int(paintCode-8.*centreLine)]-1.))/
        (1.+groundKind.b*(mix(paintRatio[1],paintRatio[2],centreLine)-1.));`:''}`;
  }
  dispose(){this.grain.dispose();}
}
