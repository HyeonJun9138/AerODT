// The colour of the open sky, worked out from what the air is made of: small molecules that scatter
// blue first, ozone that takes the yellow out of a low sun's light, and an aerosol whose amount comes
// from how far one can see. Once per look, on the processor, into a table a few thousand texels small:
// azimuth from the sun by height above the horizon, for four heights of the eye.
//
// Light scattered once is followed along the ray; light scattered more often is added the way
// Hillaire (2020) does it, from one small estimate a height. Presentation only.
const R=6371000,TOP=R+80000;
export const RAYLEIGH=Object.freeze([5.802e-6,13.558e-6,33.1e-6]);
const OZONE=[.65e-6,1.881e-6,.085e-6],RAYLEIGH_H=8000;
// Haze droplets are about as large as the wavelength: they take a little more blue than red.
const TINT=[.90,1,1.13];
export const LUMA=Object.freeze([.2126,.7152,.0722]);
const lum=c=>c[0]*LUMA[0]+c[1]*LUMA[1]+c[2]*LUMA[2];
export const RAYLEIGH_LUMINANCE=lum(RAYLEIGH);
const clamp=(x,a,b)=>x<a?a:x>b?b:x,mix=(a,b,t)=>a+(b-a)*t;
const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};

const horizonOf=h=>-Math.sqrt(Math.max(0,1-(R/(R+h))**2));
const ozoneAt=h=>Math.max(0,1-Math.abs(h-25000)/15000);
// Distance from height h along cosine mu to the sphere of radius r1 from inside it.
const outward=(r,mu,r1)=>{const b=r*mu;return -b+Math.sqrt(Math.max(0,b*b-r*r+r1*r1));};
const groundward=(r,mu)=>{const b=r*mu,d=b*b-r*r+R*R;return mu<0&&d>0?-b-Math.sqrt(d):-1;};

class Air{
  constructor(aerosol,scaleHeight){
    this.aerosol=aerosol;this.scaleHeight=scaleHeight;
    // Columns of the three between a place and space, over height and slope of the ray.
    const N=28,M=56,lut=this.lut=new Float32Array(N*M*3);this.N=N;this.M=M;
    for(let i=0;i<N;i++){
      const h=80000*(i/(N-1))**2,r=R+h,low=horizonOf(h);
      for(let j=0;j<M;j++){
        const mu=low+(1-low)*(j/(M-1))**2,far=outward(r,mu,TOP);
        let a=0,b=0,c=0,before=0;
        for(let k=1;k<=26;k++){
          const t=far*(k/26)**2,m=(t+before)*.5,d=t-before;before=t;
          const at=Math.max(0,Math.sqrt(r*r+m*m+2*r*m*mu)-R);
          a+=Math.exp(-at/RAYLEIGH_H)*d;b+=Math.exp(-at/scaleHeight)*d;c+=ozoneAt(at)*d;
        }
        const o=(i*M+j)*3;lut[o]=a;lut[o+1]=b;lut[o+2]=c;
      }
    }
    this.columns=[0,0,0];
  }
  // Share of a colour that comes through from space to height h under cosine mu, 0 behind the earth.
  sun(h,mu,out){
    const low=horizonOf(h),{N,M,lut}=this;
    // The sun is half a degree wide: it does not go out at once.
    const seen=clamp((mu-low)/.0093+.5,0,1);
    if(seen<=0){out[0]=out[1]=out[2]=0;return out;}
    const x=Math.sqrt(clamp(h/80000,0,1))*(N-1),y=Math.sqrt(clamp((mu-low)/(1-low),0,1))*(M-1);
    const i=Math.min(N-2,Math.floor(x)),j=Math.min(M-2,Math.floor(y)),u=x-i,v=y-j;
    const o=(i*M+j)*3,p=o+M*3;
    const at=k=>(lut[o+k]*(1-v)+lut[o+3+k]*v)*(1-u)+(lut[p+k]*(1-v)+lut[p+3+k]*v)*u;
    const a=at(0),b=at(1),c=at(2);
    for(let k=0;k<3;k++)out[k]=seen*Math.exp(-RAYLEIGH[k]*a-this.aerosol*TINT[k]*b-OZONE[k]*c);
    return out;
  }
}
const ALBEDO=.93,GROUND=.17;   // of the aerosol, and of a city with its woods and river
const phaseRayleigh=c=>3/(16*Math.PI)*(1+c*c);
function phaseHaze(c,g){const g2=g*g;return 3/(8*Math.PI)*(1-g2)*(1+c*c)/((2+g2)*(1+g2-2*g*c)**1.5);}

// Light that has been scattered twice and more, as an even glow at a height, for suns about `elevation`.
function glow(air,sin){
  const HEIGHTS=8,SUNS=5,table=new Float32Array(HEIGHTS*SUNS*3),light=[0,0,0];
  const suns=Array.from({length:SUNS},(_,i)=>clamp(sin+(i-2)*.05,-1,1));
  const G=Math.PI*(3-Math.sqrt(5)),DIRECTIONS=36,STEPS=10;
  for(let i=0;i<HEIGHTS;i++){
    const h=60000*(i/(HEIGHTS-1))**2.2+30,r=R+h;
    for(let j=0;j<SUNS;j++){
      const s=suns[j],sx=Math.sqrt(1-s*s),sum=[0,0,0],again=[0,0,0];
      for(let d=0;d<DIRECTIONS;d++){
        const z=1-(2*d+1)/DIRECTIONS,q=Math.sqrt(1-z*z),x=q*Math.cos(G*d);
        const hit=groundward(r,z),far=hit>0?hit:outward(r,z,TOP),through=[1,1,1];
        let before=0;
        for(let k=1;k<=STEPS;k++){
          const t=far*(k/STEPS)**1.8,m=(t+before)*.5,dt=t-before;before=t;
          const px=x*m,pz=r+z*m,length=Math.sqrt(px*px+pz*pz+(q*q-x*x)*m*m),at=Math.max(0,length-R);
          const a=Math.exp(-at/RAYLEIGH_H),b=Math.exp(-at/air.scaleHeight)*air.aerosol,c=ozoneAt(at);
          air.sun(at,(px*sx+pz*s)/length,light);
          for(let n=0;n<3;n++){
            const scatter=RAYLEIGH[n]*a+b*TINT[n]*ALBEDO,extinct=RAYLEIGH[n]*a+b*TINT[n]+OZONE[n]*c;
            const step=Math.exp(-extinct*dt),part=extinct>0?through[n]*(1-step)*scatter/extinct:0;
            sum[n]+=part*light[n]/(4*Math.PI);again[n]+=part;through[n]*=step;
          }
        }
        if(hit>0){
          const px=x*hit,pz=r+z*hit,length=Math.sqrt(px*px+pz*pz+(q*q-x*x)*hit*hit),mu=(px*sx+pz*s)/length;
          air.sun(0,mu,light);
          for(let n=0;n<3;n++)sum[n]+=through[n]*light[n]*Math.max(0,mu)*GROUND/Math.PI;
        }
      }
      for(let n=0;n<3;n++)table[(i*SUNS+j)*3+n]=sum[n]/DIRECTIONS/(1-Math.min(.92,again[n]/DIRECTIONS));
    }
  }
  return (h,mu,n)=>{
    const x=clamp((clamp(h-30,0,60000)/60000)**(1/2.2)*(HEIGHTS-1),0,HEIGHTS-1.001),y=clamp((mu-sin)/.05+2,0,SUNS-1.001);
    const i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j,o=(i*SUNS+j)*3+n,p=o+SUNS*3;
    return (table[o]*(1-v)+table[o+3]*v)*(1-u)+(table[p]*(1-v)+table[p+3]*v)*u;
  };
}
// Radiance of the open sky per unit of sunlight. `visit(column,row,slice,rgb)` gets each texel.
// Worker and fallback traverse exactly the same samples in the same order.
// Only the fallback suspends between rows.
function finish(rows){
  let part;
  do{part=rows.next();}while(!part.done);
  return part.value;
}
export function skyRadiance(options,visit){return finish(radianceRows(options,visit));}
function* radianceRows({elevation,aerosol,scaleHeight=1400,sharpness=.76,columns,rows,heights},visit){
  const s=Math.sin(elevation*Math.PI/180),sx=Math.sqrt(1-s*s),air=new Air(aerosol,scaleHeight),more=glow(air,s);
  const light=[0,0,0],rgb=[0,0,0],through=[1,1,1],STEPS=22;
  for(let slice=0;slice<heights.length;slice++){
    const h=heights[slice],r=R+h,low=horizonOf(h);
    for(let row=0;row<rows;row++){
      const mu=low+(1-low)*Math.max(.0006,((row)/(rows-1))**2),q=Math.sqrt(Math.max(0,1-mu*mu)),b=r*mu;
      // From outside the air it begins some way off, or is missed.
      const outside=r>TOP,span=b*b-r*r+TOP*TOP,far=outside&&(mu>0||span<=0)?0:outward(r,mu,TOP),from=outside&&far?-b-Math.sqrt(span):0;
      for(let column=0;column<columns;column++){
        const u=column/(columns-1),cosine=1-2*u*u,x=q*cosine,c=clamp(x*sx+mu*s,-1,1);
        const small=phaseRayleigh(c),large=phaseHaze(c,sharpness);
        rgb[0]=rgb[1]=rgb[2]=0;through[0]=through[1]=through[2]=1;
        let before=from;
        for(let k=1;far&&k<=STEPS;k++){
          const t=outside?from+(far-from)*k/STEPS:far*(k/STEPS)**2,m=(t+before)*.5,dt=t-before;before=t;
          const length=Math.sqrt(r*r+m*m+2*r*m*mu),at=Math.max(0,length-R);
          const a=Math.exp(-at/RAYLEIGH_H),b=Math.exp(-at/scaleHeight)*aerosol,o=ozoneAt(at),ms=(x*m*sx+(r+mu*m)*s)/length;
          air.sun(at,ms,light);
          for(let n=0;n<3;n++){
            const sr=RAYLEIGH[n]*a,sm=b*TINT[n]*ALBEDO,extinct=sr+b*TINT[n]+OZONE[n]*o;
            const step=Math.exp(-extinct*dt),part=extinct>1e-12?through[n]*(1-step)/extinct:through[n]*dt;
            rgb[n]+=part*(light[n]*(sr*small+sm*large)+more(at,ms,n)*(sr+sm));
            through[n]*=step;
          }
        }
        visit(column,row,slice,rgb);
      }
      yield;
    }
  }
  return air;
}

// ---- from radiance to the picture -------------------------------------------------------------
export const SKY_COLUMNS=48,SKY_ROWS=32;
// Heights of the eye the table is worked out for (m). Between two of them the shader mixes.
export const SKY_HEIGHTS=Object.freeze([0,2500,11000,40000,120000,320000]);
const ramp=(stops,x)=>{
  if(x<=stops[0][0])return stops[0][1];
  for(let i=1;i<stops.length;i++)if(x<=stops[i][0]){const [a,p]=stops[i-1],[b,q]=stops[i];return mix(p,q,(x-a)/(b-a));}
  return stops.at(-1)[1];
};
// A camera opens up as the light goes. What it does not do is turn dusk into day.
const EXPOSURE=[[-4,120],[0,45],[6,23.8],[18,16.8],[24,15],[40,12.8],[55,12.2]];
const root=x=>x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055;
// Film: brightness runs into a soft shoulder, colour is kept by its proportions. What is too bright
// for the picture turns pale and is never cut off. A sky is never green: that is an error of working
// with three wavelengths in place of all of them.
export function skyFilm(rgb,exposure,vivid,out=[0,0,0]){
  const y=Math.max(1e-9,lum(rgb)),lit=1-Math.exp(-exposure*y);
  const s=vivid*mix(1.20,.88,smooth(.10,.62,lit));
  let top=0;
  for(let n=0;n<3;n++){out[n]=lit*(Math.max(1e-9,rgb[n])/y)**s;top=Math.max(top,out[n]);}
  const pale=smooth(.86,2.3,top)*.62,middle=(out[0]+out[2])*.5;
  if(out[1]>middle*1.02)out[1]=mix(out[1],middle*1.02,.72);
  for(let n=0;n<3;n++){
    let c=mix(out[n],mix(lit,1,.3),pale);
    c=c<.78?c:1-.22*Math.exp(-(c-.78)/.22);
    out[n]=root(c);
  }
  // Nor does a picture hold as pure a blue as the numbers do.
  const over=out[2]-out[0]-.36;
  if(over>0)out[2]-=over*.42;
  return out;
}
export const aerosolOf=visibility=>Math.max(1.5e-6,3.912/visibility-RAYLEIGH_LUMINANCE);

// The even light under a closed deck: what is left of the day's colour, by how low the sun stands.
// Horizon, overhead, and the light on the underside of the cloud, all in the picture's own colour.
const DECK_LIGHT=[
  [-18,[.105,.125,.160],[.070,.085,.115]],
  [-4,[.205,.235,.290],[.150,.175,.225]],
  [2,[.455,.455,.480],[.350,.360,.400]],
  [6,[.610,.595,.590],[.480,.480,.500]],
  [18,[.715,.730,.745],[.600,.620,.645]],
  [35,[.760,.780,.796],[.660,.682,.706]],
  [60,[.780,.800,.815],[.690,.710,.732]],
];
const ladder=(rows,x,k)=>[0,1,2].map(n=>ramp(rows.map(r=>[r[0],r[k][n]]),x));
// The night is not reckoned: what lights it is the moon, the city and the camera's patience.
// From high above there is no city under the eye that lights the air: the moon does, in blue, and thinner the higher one is.
const NIGHT={overhead:[.030,.036,.058],rim:[.078,.078,.090],air:[.062,.062,.070],space:[.012,.021,.050],moonlit:[.175,.285,.450],thin:[8,15,40,72],lit:[.034,.042,.058],shade:[.018,.021,.029]};
const ROSE=[1.11,.945,1.04],COPPER=[1.09,.985,.93];
// The sky of the golden hour as cameras hold it, by degrees above the horizon: towards the sun, across from it, and opposite,
// where the violet dusk of the ground lies under a belt of rose and that runs out into blue. Three wavelengths and light
// scattered twice make one flat pink of all of it: the numbers keep a part, the rest is this.
const GOLDEN=[
  [[0,[.985,.790,.560]],[1.5,[.990,.825,.625]],[5,[.985,.860,.715]],[12,[.945,.830,.745]],[25,[.775,.735,.735]],[50,[.465,.540,.670]],[90,[.250,.340,.530]]],
  [[0,[.840,.705,.660]],[2,[.885,.765,.705]],[5,[.865,.800,.770]],[9,[.750,.785,.830]],[14,[.655,.730,.835]],[25,[.515,.640,.800]],[50,[.335,.465,.670]],[90,[.245,.340,.535]]],
  [[0,[.610,.620,.705]],[1,[.660,.640,.705]],[2.4,[.835,.720,.715]],[4,[.850,.765,.750]],[6,[.755,.755,.800]],[8.5,[.655,.715,.815]],[13,[.590,.680,.810]],[20,[.520,.635,.795]],[35,[.400,.535,.735]],[90,[.240,.335,.530]]],
];
// How much of that is left at the heights of the table: above the dust the numbers are right.
const GOLD_LEFT=[1,1,.5,.18,0,0];
// `sine` of the height above the horizon, `away` 0 towards the sun, 1 opposite, as the cosine of the bearing has it.
export function goldenSky(sine,away,out=[0,0,0]){
  const up=Math.asin(clamp(sine,0,1))*180/Math.PI,side=smooth(0,.52,away),back=smooth(.42,.94,away);
  for(let n=0;n<3;n++){
    const [a,b,c]=GOLDEN.map(stops=>ramp(stops.map(([d,rgb])=>[d,rgb[n]]),up));
    out[n]=mix(mix(a,b,side),c,back);
  }
  return out;
}
const linear=c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4;
function nightTable(overcast,depth){
  const slices=SKY_HEIGHTS.length,pixels=new Uint8Array(SKY_COLUMNS*(SKY_ROWS*slices+1)*4),closed=smooth(.35,1,overcast),dim=1-.25*depth;
  const rim=DECK_LIGHT[0][1],crown=DECK_LIGHT[0][2];
  for(let i=0;i<pixels.length/4;i++){
    const row=Math.floor(i/SKY_COLUMNS),up=((row%SKY_ROWS)/(SKY_ROWS-1))**2,air=row===SKY_ROWS*slices,slice=Math.floor(row/SKY_ROWS);
    for(let n=0;n<3;n++){
      const open=air?NIGHT.air[n]:slice<2?mix(NIGHT.overhead[n],NIGHT.rim[n],Math.exp(-up*4.65)):mix(NIGHT.space[n],NIGHT.moonlit[n],Math.exp(-up*NIGHT.thin[slice-2]));
      const deck=(air?rim[n]:mix(rim[n],crown[n],smooth(0,.5,up)))*dim;
      pixels[i*4+n]=Math.round(clamp(mix(open,deck,closed*(row<SKY_ROWS||air?1:0)),0,1)*255);
    }
    pixels[i*4+3]=255;
  }
  const under=crown.map(v=>-Math.log(1-linear(v))*dim);
  return {pixels,exposure:1,lit:NIGHT.lit.map((v,n)=>mix(v,under[n]*4.6,closed)),shade:NIGHT.shade.map((v,n)=>mix(v,under[n]*.98,closed))};
}
// What stands in for the first tenth of a second, until the real one has been worked out.
export function plainTable({horizon,cloudLit,cloudShade,daylight}){
  const pixels=new Uint8Array(SKY_COLUMNS*(SKY_ROWS*SKY_HEIGHTS.length+1)*4),high=[.20,.40,.70].map((v,n)=>mix(NIGHT.overhead[n],v,daylight));
  for(let i=0;i<pixels.length/4;i++){
    const row=Math.floor(i/SKY_COLUMNS),up=row<SKY_ROWS*SKY_HEIGHTS.length?((row%SKY_ROWS)/(SKY_ROWS-1))**.8:0;
    for(let n=0;n<3;n++)pixels[i*4+n]=Math.round(mix(horizon[n],high[n],up)*255);
    pixels[i*4+3]=255;
  }
  return {pixels,lit:cloudLit.map(v=>v*2),shade:cloudShade.map(v=>v*.5),tint:[1,1,1]};
}
// Everything the sky pass needs to colour one look: the table, and the light on the clouds.
// `sunElevation` is where the sun is drawn; a low one is coloured as if it stood lower still.
// `overcast` is how closed the deck is, `depth` how much darker than a dry one it hangs (0..1).
export function skyTable(look){return finish(tableRows(look));}
export async function skyTableInTurns(look,pause,now=()=>performance.now()){
  const rows=tableRows(look);
  for(;;){
    await pause();
    const until=now()+2;
    do{
      const part=rows.next();
      if(part.done)return part.value;
    }while(now()<until);
  }
}
function* tableRows({sunElevation,visibility,overcast=0,depth=0}){
  const low=1-smooth(5,20,sunElevation),aerosol=aerosolOf(visibility),k=ramp(EXPOSURE,sunElevation);
  const extinct=RAYLEIGH.map((v,n)=>v+aerosol*TINT[n]),clear=1-smooth(2.2e-5,1.6e-4,aerosol),
    tint=extinct.map((v,n)=>v/lum(extinct)*mix(1,[.90,1.03,.95][n],clear));   // on brown winter hills the exact blue turns violet
  if(sunElevation<-8)return {...nightTable(overcast,depth),aerosol,tint};
  const thick=smooth(2.2e-5,1.6e-4,aerosol),closed=smooth(.35,1,overcast);
  // Light finds its way through mist by more turns the lower the sun: the camera opens for it.
  const exposure=k*mix(1,1+.5*(1-smooth(10,50,sunElevation))+1.7*low,thick),vivid=mix(1.04,1.32,low)*mix(1,.62,thick);
  const slices=SKY_HEIGHTS.length,pixels=new Uint8Array(SKY_COLUMNS*(SKY_ROWS*slices+1)*4);
  const mean=[0,0,0],colour=[0,0,0],golden=[0,0,0];let weight=0;
  const dim=1-.30*depth;
  const rim=ladder(DECK_LIGHT,sunElevation,1).map(v=>v*dim),crown=ladder(DECK_LIGHT,sunElevation,2).map(v=>v*dim);
  const air=yield* radianceRows({elevation:sunElevation-2.6*low,aerosol:mix(aerosol,Math.min(aerosol,9e-5),closed),columns:SKY_COLUMNS,rows:SKY_ROWS,heights:SKY_HEIGHTS},(column,row,slice,rgb)=>{
    const up=(row/(SKY_ROWS-1))**2;
    if(slice===0){
      const w=(row+.4)*up;
      for(let n=0;n<3;n++)mean[n]+=rgb[n]*w;weight+=w;
    }
    skyFilm(rgb,exposure,vivid,colour);
    // Seen from above, the bright band on the horizon of a high sun is white and never rose.
    if(slice>1){
      const level=lum(colour),warm=(1-low)*smooth(.86,1.0,colour[0]/Math.max(1e-3,colour[2]));
      for(let n=0;n<3;n++)colour[n]=mix(colour[n],Math.min(1,level*[.955,1.0,1.04][n]),warm);
      // Three wavelengths make the edge of the air violet. It is blue.
      if(slice>2)colour[1]=Math.max(colour[1],mix(colour[1],mix(colour[0],colour[2],.52),1-.7*low));
    }
    // Away from a low sun the dust of the city and the light it sends back make the last of the
    // day rose, not the yellow three wavelengths alone would give; in a thick haze it is a dull copper.
    if(low>0){
      const away=low*mix(.12,1,column/(SKY_COLUMNS-1))*(1-.8*smooth(.02,.5,up)),level=lum(colour);
      for(let n=0;n<3;n++)colour[n]=mix(colour[n],level*mix(ROSE[n],COPPER[n],thick),mix(.68,.62,thick)*away);
    }
    const film=.90*low*mix(.22,1,smooth(.01,.34,(column/(SKY_COLUMNS-1))**2))*(1-.75*thick)*smooth(-2,3,sunElevation)*GOLD_LEFT[slice];
    if(film>0){
      goldenSky(up,(column/(SKY_COLUMNS-1))**2,golden);
      for(let n=0;n<3;n++)colour[n]=mix(colour[n],golden[n],film);
    }
    // Mist is grey: the warm cast the numbers give a thick haze reads as dust.
    const mist=thick*(1-low),pale=1+.085*mist*(1-smooth(.02,.45,up));
    colour[0]*=(1-.045*mist)*pale;colour[1]*=pale;colour[2]*=(1+.030*mist)*pale;
    // Under a closed deck the air is lit from all sides alike; above it the sky is as ever.
    const grey=closed*(slice===0?1:slice===1?.35:0),side=1+.05*(1-2*(column/(SKY_COLUMNS-1))**2)*(1-depth);
    if(grey>0)for(let n=0;n<3;n++)colour[n]=mix(colour[n],mix(rim[n],crown[n],smooth(0,.5,up))*side,grey);
    const o=((slice*SKY_ROWS+row)*SKY_COLUMNS+column)*4;
    for(let n=0;n<3;n++)pixels[o+n]=Math.round(clamp(colour[n],0,1)*255);
    pixels[o+3]=255;
  });
  // Thick haze in the last sun glows down to the ground: it does not stand before the sky as a dark wall.
  const line=SKY_COLUMNS*4,from=12,glowing=.66*low*thick*(1-closed);
  if(glowing>.004)for(let slice=0;slice<slices;slice++)for(let row=0;row<from;row++)for(let i=0;i<line;i++){
    const o=(slice*SKY_ROWS+row)*line+i;
    pixels[o]=Math.round(mix(pixels[o],pixels[o+(from-row)*line],glowing*(1-(row/from)**2)));
  }
  pixels.copyWithin(SKY_ROWS*slices*line,line,2*line);
  const sun=air.sun(1700,Math.sin((sunElevation-2.6*low)*Math.PI/180),[0,0,0]);
  const gain=mix(1,.60,low),open=[0,1,2].map(n=>mean[n]/weight*exposure*mix(1.25,.62,thick)*mix(1,.8,low)),level=lum(open);
  // Under a heap most of the light has been through cloud or comes up from the ground: less blue
  // than the sky it stands in. Under a deck, light and shade are both the deck's own grey.
  const shade=open.map((v,n)=>mix(v,level,.42)*mix(1,[1.08,1.26,1.72][n],low)),under=crown.map(v=>-Math.log(1-linear(Math.min(.97,v))));
  return {pixels,aerosol,exposure,tint,
    lit:sun.map((v,n)=>mix(mix(v,lum(sun)*mix([1.10,.95,1.02][n],[1.17,.985,.86][n],low),Math.max(.50*low,.7*thick*(1-low)))*exposure*.30*gain,under[n]*4.6,closed)),
    shade:shade.map((v,n)=>mix(v,under[n]*.98,closed))};
}
