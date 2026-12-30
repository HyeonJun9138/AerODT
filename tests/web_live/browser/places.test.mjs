import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,stat} from 'node:fs/promises';
import {SHAPE,THING,bleed,coverAt,decodePlaces,ink,makeStamps,metresAt,offsetLine,squareBounds,unveiled} from '../../../visualization/web/places_paint.js';
import {GROUPS,MATERIAL,PHONE_GROUPS,REACH,SHAPE_OF,STRIDE,fixed,gather,unitShape} from '../../../visualization/web/places_parts.js';
import {PLACES_FRAGMENT,PLACES_VERTEX} from '../../../visualization/web/places_shader.js';
import {followPath,matchPhotograph,photographOf} from '../../../visualization/web/places_photo.js';
import {photoTone,plantShare} from '../../../visualization/web/photo_tone.js';
import {Places,PlacesIndex,PlacesSquares} from '../../../visualization/web/places.js';

const data=new URL('../../../models/visual_assets/environment/places/',import.meta.url);
const tools=new URL('../../../tools/visual_assets/',import.meta.url);
const index=JSON.parse(await readFile(new URL('index.json',data),'utf8'));
const open=async name=>{const raw=await readFile(new URL(name+'.bin',data));return decodePlaces(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength));};
const sites=JSON.parse(await readFile(new URL('places_sites.json',tools),'utf8'));
const squareOf=(longitude,latitude,zoom)=>[Math.floor((longitude+180)/360*2**zoom),
  Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*2**zoom)];

test('repeat patterns for the readback canvas use the same CPU-friendly backing at full size',()=>{
  const stamps=makeStamps((width,height)=>({
    width,height,
    getContext(kind,options){
      assert.equal(kind,'2d');
      assert.equal(options?.willReadFrequently,true);
      return {createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(){},fillRect(){}};
    },
  }));
  assert.deepEqual(Object.fromEntries(Object.entries(stamps).map(([key,p])=>[key,p.width])),
    {stain:256,grain:256,grass:256,straw:256,slabs:160,joints:256,blocks:160});
  assert.ok(Object.values(stamps).every(p=>p.height===p.width));
});

test('the page and the tool that cuts the tiles number shapes and things alike',async()=>{
  const source=await readFile(new URL('build_places.py',tools),'utf8');
  const listed=name=>[...source.split(name+' = {name: i + 1 for i, name in enumerate(')[1].split('.split())')[0].matchAll(/[a-z]+/g)].map(m=>m[0]);
  assert.deepEqual(listed('SHAPE'),Object.keys(SHAPE));
  assert.deepEqual(listed('THING'),Object.keys(THING));
});

test('the tiles are the ones listed, small enough, and round every vertiport',async()=>{
  const files=(await readdir(data)).filter(name=>name.endsWith('.bin')).map(name=>name.slice(0,-4)).sort();
  assert.deepEqual(files,Object.keys(index.tiles).sort());
  let total=0;
  for(const name of files){const {size}=await stat(new URL(name+'.bin',data));assert.equal(size,index.tiles[name]);total+=size;}
  assert.ok(total<20e6,'on disk '+total);
  for(const [id,{at:[longitude,latitude]}] of Object.entries(sites)){
    const [x,y]=squareOf(longitude,latitude,15);
    let near=0;
    for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++)near+=index.tiles[(x+i)+'_'+(y+j)]??0;
    assert.ok(near>1000,id+' has something round it');
    assert.ok(near<1.6e6,id+' loads '+near);
  }
});

test('the ground under every way has its places, and a flight loads little of them',async()=>{
  const ways=JSON.parse(await readFile(new URL('places_ways.json',tools),'utf8')),lookup=new PlacesIndex(index);
  let asked=0,there=0;
  for(const [west,south,east,north] of ways){
    const length=Math.hypot((east-west)*88000,(north-south)*110940),steps=Math.max(1,Math.round(length/900)),loaded=new Set();
    for(let k=0;k<=steps;k++){
      const longitude=west+(east-west)*k/steps,latitude=south+(north-south)*k/steps;
      asked++;if(index.tiles[squareOf(longitude,latitude,15).join('_')])there++;
      for(const name of lookup.near(longitude,latitude))loaded.add(name);
    }
    const bytes=[...loaded].reduce((sum,name)=>sum+index.tiles[name],0);
    assert.ok(bytes<1.6e6+110*length,'a way of '+Math.round(length)+' m loads '+bytes);
  }
  // The rest is open sea and wooded hills without anything mapped.
  assert.ok(there/asked>.93,there+' of '+asked);
});

// Everything of one kind in the tiles of a level, in metres round a place.
async function thingsOf(kind,[longitude,latitude],reach){
  const wide=[...(await Promise.all(Object.keys(index.tiles).filter(name=>{
    const zoom=name[0]==='w'?13:15,[x,y]=name.replace('w','').split('_').map(Number),b=squareBounds(x,y,zoom),[mx,my]=metresAt(latitude);
    return (b.west-longitude)*mx<reach&&(longitude-b.east)*mx<reach&&(b.south-latitude)*my<reach&&(latitude-b.north)*my<reach;
  }).map(open)))],out=[],[mx,my]=metresAt(latitude);
  for(const tile of wide)for(let k=0;k<tile.things.count;k++){
    const at=tile.things.at+k*16,v=tile.view;
    if(v.getUint8(at)!==kind)continue;
    const x=(tile.longitude-longitude)*mx+v.getInt16(at+2,true)*tile.unit*mx/tile.metres[0],y=(tile.latitude-latitude)*my+v.getInt16(at+4,true)*tile.unit;
    if(Math.hypot(x,y)>reach)continue;
    out.push({x,y,z:tile.level+v.getInt16(at+6,true)/16,turn:v.getUint16(at+8,true)/65536*Math.PI*2,a:v.getUint16(at+10,true)/32,
      b:v.getUint16(at+12,true)/32,rise:v.getInt16(at+14,true)/16,variant:v.getUint8(at+1),longitude:longitude+x/mx,latitude:latitude+y/my});
  }
  return out;
}

test('a road over a harbour hangs from two towers, and long viaducts join piece to piece',async()=>{
  const middle=[129.3855,35.5102],towers=await thingsOf(THING.tower,middle,2500),decks=(await thingsOf(THING.deck,middle,2500)).filter(deck=>(deck.variant&3)===2),
    cables=await thingsOf(THING.cable,middle,2500);
  assert.equal(towers.length,2);
  const across=Math.hypot(towers[0].x-towers[1].x,towers[0].y-towers[1].y);
  assert.ok(across>900&&across<1300,'between the towers '+across);
  for(const tower of towers)assert.ok(tower.a>120&&tower.a<220,'a tower of '+tower.a);
  assert.ok(cables.some(cable=>cable.variant===0&&Math.abs(cable.a-across)<4));
  // The end of a piece is the start of the next, at the same height.
  let open=0;
  for(const deck of decks){
    const x=deck.x+Math.cos(deck.turn)*deck.a,y=deck.y+Math.sin(deck.turn)*deck.a,z=deck.z+deck.rise;
    if(!decks.some(other=>other!==deck&&Math.abs(other.z-z)<.7&&Math.hypot(other.x-x,other.y-y)<2.5
      ||other!==deck&&Math.abs(other.z+other.rise-z)<.7&&Math.hypot(other.x+Math.cos(other.turn)*other.a-x,other.y+Math.sin(other.turn)*other.a-y)<2.5))open++;
  }
  assert.ok(decks.length>60);
  assert.ok(open<decks.length*.12,open+' loose ends of '+decks.length);
});

test('what furnishes a hidden works stands inside its outline alone',async()=>{
  const {areas}=JSON.parse(await readFile(new URL('places_masked.json',tools),'utf8'));
  // The page has the same outlines, a little plainer, for the roofs that cannot be read off the photograph there.
  const {veiled:told}=JSON.parse(await readFile(new URL('hidden.json',data),'utf8'));
  assert.equal(told.length,areas.length);
  told.forEach((ring,k)=>ring.forEach(([lon,lat])=>assert.ok(areas[k][0].some(([x,y])=>Math.abs(x-lon)<2e-5&&Math.abs(y-lat)<2e-5))));
  const within=(ring,x,y,mx,my,slack)=>{
    let odd=false,near=Infinity;
    for(let i=0,k=ring.length-1;i<ring.length;k=i++){
      const ax=(ring[k][0]-x)*mx,ay=(ring[k][1]-y)*my,bx=(ring[i][0]-x)*mx,by=(ring[i][1]-y)*my,dx=bx-ax,dy=by-ay;
      if(ay>0!==by>0&&ax+dx*(-ay)/dy>0)odd=!odd;
      const t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy||1)));near=Math.min(near,Math.hypot(ax+t*dx,ay+t*dy));
    }
    return odd||near<slack;
  };
  let seen=0;
  for(const middle of [[129.35,35.50],[129.44,35.52],[126.62,37.48]]){
    const [mx,my]=metresAt(middle[1]);
    for(const kind of [THING.hall,THING.stack])for(const thing of await thingsOf(kind,middle,6000)){
      if(kind===THING.stack&&thing.variant===4)continue;   // the open substations of the map
      seen++;
      assert.ok(areas.some(([rim])=>within(rim,thing.longitude,thing.latitude,mx,my,45)),kind+' at '+thing.longitude.toFixed(5)+','+thing.latitude.toFixed(5));
    }
  }
  assert.ok(seen>1500,seen+' things');
});

test('nothing stands and nothing is painted on closed ground',async()=>{
  const file=new URL('hidden.json',data),{closed,bare}=JSON.parse(await readFile(file,'utf8'));
  assert.ok(closed.length>80&&bare.length>50&&(await stat(file)).size<120000,closed.length+' and '+bare.length+' outlines');
  const rings=closed.map(ring=>({ring,w:Math.min(...ring.map(p=>p[0])),e:Math.max(...ring.map(p=>p[0])),s:Math.min(...ring.map(p=>p[1])),n:Math.max(...ring.map(p=>p[1]))}));
  // More than four metres inside: the outlines are written to a metre.
  const deep=(ring,lon,lat,mx,my)=>{
    let odd=false,near=Infinity;
    for(let i=0,k=ring.length-1;i<ring.length;k=i++){
      const ax=(ring[k][0]-lon)*mx,ay=(ring[k][1]-lat)*my,bx=(ring[i][0]-lon)*mx,by=(ring[i][1]-lat)*my,dx=bx-ax,dy=by-ay;
      if(ay>0!==by>0&&ax+dx*(-ay)/dy>0)odd=!odd;
      const t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy||1)));near=Math.min(near,Math.hypot(ax+t*dx,ay+t*dy));
    }
    return odd&&near>4;
  };
  let looked=0;
  for(const name of Object.keys(index.tiles)){
    const zoom=name[0]==='w'?13:15,[x,y]=name.replace('w','').split('_').map(Number),b=squareBounds(x,y,zoom),here=rings.filter(r=>r.w<b.east&&r.e>b.west&&r.s<b.north&&r.n>b.south);
    if(!here.length)continue;
    const tile=await open(name),[mx,my]=tile.metres,v=tile.view;looked++;
    const free=(e,n,what)=>{const lon=tile.longitude+e/mx,lat=tile.latitude+n/my;assert.ok(!here.some(({ring})=>deep(ring,lon,lat,mx,my)),what+' at '+lon.toFixed(5)+','+lat.toFixed(5)+' in '+name);};
    for(let k=0;k<tile.cars.count;k++){const at=tile.cars.at+k*8;free(v.getInt16(at,true)/32,v.getInt16(at+2,true)/32,'car');}
    for(let k=0;k<tile.things.count;k++){const at=tile.things.at+k*16;free(v.getInt16(at+2,true)*tile.unit,v.getInt16(at+4,true)*tile.unit,'thing '+v.getUint8(at));}
  }
  assert.ok(looked>60,looked+' tiles');
});

test('works, cranes and the hung bridge carry lamps by night, and none by day',async()=>{
  const names=Object.keys(index.tiles).filter(name=>name[0]!=='w').filter(name=>{const [x,y]=name.split('_').map(Number),b=squareBounds(x,y,15);return b.west<129.39&&b.east>129.35&&b.south<35.515&&b.north>35.495;});
  const tiles=await Promise.all(names.map(async name=>Object.assign(await open(name),{zoom:15}))),eye={longitude:129.37,latitude:35.505,height:200};
  const beacons=group=>{const words=new Uint32Array(group.data.buffer),stride=group.data.length/group.count;let n=0;for(let k=0;k<group.count;k++)if(words[k*stride+12]>>>24===MATERIAL.beacon)n++;return n;};
  const day=gather(tiles,eye).groups,night=gather(tiles,eye,{night:true}).groups;
  assert.equal(beacons(day.box),0);
  assert.ok(beacons(night.box)>1500&&beacons(night.box)<20000,beacons(night.box)+' lamps');
  assert.equal(night.box.count-beacons(night.box),day.box.count);
  for(const name of Object.keys(day))if(name!=='box')assert.equal(night[name].count,day[name].count,name);
});

test('no car and no fence stands on a vertiport',async()=>{
  for(const [id,{at:[longitude,latitude],reach_m:reach}] of Object.entries(sites)){
    const [x,y]=squareOf(longitude,latitude,15);
    for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
      const name=(x+i)+'_'+(y+j);
      if(!index.tiles[name])continue;
      const tile=await open(name),[mx,my]=tile.metres,cx=(longitude-tile.longitude)*mx,cy=(latitude-tile.latitude)*my;
      for(let k=0;k<tile.cars.count;k++){
        const at=tile.cars.at+k*8,d=Math.hypot(tile.view.getInt16(at,true)/32-cx,tile.view.getInt16(at+2,true)/32-cy);
        assert.ok(d>reach-3,id+' car '+d);
      }
      for(let k=0;k<tile.things.count;k++){
        const at=tile.things.at+k*16,d=Math.hypot(tile.view.getInt16(at+2,true)*tile.unit-cx,tile.view.getInt16(at+4,true)*tile.unit-cy);
        assert.ok(d>reach-3,id+' thing '+tile.view.getUint8(at)+' '+d);
      }
    }
  }
});

test('runways lie at the three civil airports alone, and no high line passes a vertiport',async()=>{
  const airports={Incheon:[126.44,37.46,0],Gimpo:[126.79,37.56,0],Ulsan:[129.352,35.594,0]},ports=Object.values(sites).map(site=>site.at);
  const away=([a,b],[c,d])=>Math.hypot((a-c)*89000,(b-d)*111000);
  for(const name of Object.keys(index.tiles)){
    const tile=await open(name),[mx,my]=tile.metres;
    for(const shape of tile.shapes){
      if(shape.kind!==SHAPE.runway)continue;
      const at=[tile.longitude+(shape.x0+shape.x1)/2/mx,tile.latitude+(shape.y0+shape.y1)/2/my],airport=Object.values(airports).find(place=>away(place,at)<6000);
      assert.ok(airport,name+' has a runway at '+at);
      airport[2]++;
    }
    for(let k=0;k<tile.things.count;k++){
      const at=tile.things.at+k*16;
      if(tile.view.getUint8(at)!==THING.pylon)continue;
      const place=[tile.longitude+tile.view.getInt16(at+2,true)*tile.unit/mx,tile.latitude+tile.view.getInt16(at+4,true)*tile.unit/my];
      assert.ok(Math.min(...ports.map(port=>away(port,place)))>400,name+' pylon at '+place);
    }
  }
  for(const [name,place] of Object.entries(airports))assert.ok(place[2]>0,name+' has its runway');
});

test('paint is chosen as it should look and comes back so from the photograph\'s balance',()=>{
  const read=text=>text.match(/[\d.]+/g).slice(0,3).map(Number);
  for(const colour of [[112,111,110],[184,181,173],[62,110,77],[164,88,70],[214,170,58]]){
    const seen=photoTone(read(ink(...colour)).map(v=>v/255)).map(v=>v*255);
    seen.forEach((v,k)=>assert.ok(Math.abs(v-colour[k])<3,colour+' became '+seen));
  }
  // Artificial turf stays green in winter: the seasons must not take it for grass.
  for(const turf of [[60,110,77],[71,122,86],[64,112,74],[74,121,82],[56,104,76],[65,114,84],[70,114,78],[80,124,87]])
    assert.ok(plantShare(turf.map(v=>v/255))<.35,turf+' '+plantShare(turf.map(v=>v/255)));
});

test('empty texels take the colour of the paint beside them and stay empty',()=>{
  const size=8,pixels=new Uint8ClampedArray(size*size*4);
  for(let y=2;y<6;y++)for(let x=2;x<6;x++)pixels.set([200,120,60,255],(y*size+x)*4);
  assert.equal(bleed(pixels,size),true);
  for(let i=0;i<size*size;i++){
    const inside=i%size>=2&&i%size<6&&(i/size|0)>=2&&(i/size|0)<6;
    assert.equal(pixels[i*4+3],inside?255:0);
    assert.ok(pixels[i*4]>150&&pixels[i*4+2]<90,'no dark rim');
  }
  assert.equal(bleed(new Uint8ClampedArray(size*size*4),size),false);
});

test('a line beside a line keeps its distance round a corner',()=>{
  const beside=offsetLine([0,0,10,0,10,10],2);
  assert.deepEqual([...beside].map(v=>Math.round(v*100)/100),[0,2,8,2,8,10]);
});

test('seen from high above only what the photograph cannot show is drawn',()=>{
  for(const kind of [SHAPE.runway,SHAPE.taxi,SHAPE.apron,SHAPE.grass])assert.equal(coverAt(kind,13),1);
  for(const kind of [SHAPE.pitch,SHAPE.path,SHAPE.track,SHAPE.paving]){
    assert.equal(coverAt(kind,14),0);
    for(let level=15;level<19;level++)assert.ok(coverAt(kind,level)<coverAt(kind,level+1),kind+' '+level);
  }
  assert.ok(coverAt(SHAPE.asphalt,15)>coverAt(SHAPE.pitch,15));
});

// A photograph made here: grey ground, a green pitch, and a pale path that runs beside its mapped line.
const made=(()=>{
  const longitude=127.0,latitude=37.5,metres=metresAt(latitude),size=1024,[x,y]=squareOf(longitude,latitude,15),bounds=squareBounds(x,y,15);
  const tile={longitude:(bounds.west+bounds.east)/2,latitude:(bounds.south+bounds.north)/2,zoom:15,metres,unit:1/16,shapes:[]},data=new Uint8ClampedArray(size*size*4);
  const east=(bounds.east-bounds.west)*metres[0],north=(bounds.north-bounds.south)*metres[1];
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const u=(i+.5)/size*east-east/2,v=north/2-(j+.5)/size*north,k=(j*size+i)*4;
    data.set(Math.abs(u+200)<52&&Math.abs(v)<34?[52,120,70,255]:Math.abs(v-100-2.6)<1.7?[190,182,170,255]:[70,96,72,255],k);
  }
  return {tile,photo:photographOf(tile,bounds,data,size)};
})();
test('a path is found where the photograph shows it, and left out where it shows none',()=>{
  const line=new Float32Array([-60,100,0,100,80,100]),found=followPath(made.photo,line,3);
  assert.ok(found.whole>.6);
  for(let i=1;i<found.xy.length;i+=2)assert.ok(Math.abs(found.xy[i]-102.6)<1.1,'north '+found.xy[i]);
  assert.ok(found.rgb[0]>150);
  assert.ok(followPath(made.photo,new Float32Array([-60,-200,80,-200]),3).whole<.12);
});
test('walks to the new terminal remain visible even where the aerial photo predates them',()=>{
  for(const fine of [false,true]){
    const path=style=>({kind:SHAPE.path,style,rings:[new Float32Array([-60,-200,80,-200])],p:[166]});
    const walk=path(8),old=path(2);
    made.tile.shapes=[walk,old];
    matchPhotograph(made.tile,made.photo,{fine});
    assert.ok(!walk.unseen&&!walk.follow);
    assert.ok(old.unseen||old.follow.whole<.12);
  }
});
test('a pitch takes the colour it has in the photograph, but its plastic grass does not follow the seasons',()=>{
  const pitch={kind:SHAPE.pitch,style:0,rings:[],p:[-200*16,0,0,100*16,64*16,1|1<<4],x0:-250,x1:-150,y0:-32,y1:32};
  made.tile.shapes=[pitch];matchPhotograph(made.tile,made.photo);
  assert.ok(made.tile.matched);
  const shown=photoTone(pitch.tone.map(v=>v/255));
  assert.ok(shown[1]>shown[0]&&shown[1]>shown[2],'still green');
  assert.ok(plantShare(shown)<.35,'plant share '+plantShare(shown));
});

test('a mapped field that is not one field in the photograph keeps the photograph',()=>{
  const pitch=(half,ground)=>({kind:SHAPE.pitch,style:0,rings:[],p:[-200*16,0,0,2*half*16,64*16,1|ground<<4],x0:-200-half,x1:-200+half,y0:-32,y1:32});
  const whole=pitch(50,1),wide=pitch(90,1);
  made.tile.shapes=[whole,wide];matchPhotograph(made.tile,made.photo);
  assert.equal(whole.loose,false);
  // Its rim lies on other ground than its middle.
  const yard={...made.photo,at:(x,y,out)=>{const inner=Math.hypot((x+200)/80,y/27)<1;out[0]=inner?70:190;out[1]=inner?120:176;out[2]=inner?70:140;return true;},canopy:()=>null};
  made.tile.shapes=[wide];matchPhotograph(made.tile,yard);
  assert.equal(wide.loose,true);
});
test('what the photograph hides of a yard becomes concrete, never green',()=>{
  const shape={kind:SHAPE.concrete,style:3,rings:[new Float32Array([-9,-9,9,-9,9,9,-9,9])],p:[0,0,0,0,0,0],x0:-9,x1:9,y0:-9,y1:9};
  made.tile.shapes=[shape];matchPhotograph(made.tile,made.photo);
  assert.equal(made.tile.yard.length,256*256*4);
  for(let k=0;k<made.tile.yard.length;k+=4000){
    const seen=unveiled([...made.tile.yard.subarray(k,k+3)]);
    assert.ok(Math.max(...seen)-Math.min(...seen)<.09&&seen[0]>=seen[2]-.01,'grey '+seen);
    assert.equal(made.tile.yard[k+3],255);
  }
  for(const level of [13,15,19])for(const kind of [SHAPE.concrete,SHAPE.basin])assert.equal(coverAt(kind,level,3),1);
  made.tile.shapes=[];matchPhotograph(made.tile,made.photo);
  assert.equal(made.tile.yard,null);
});
test('the greens and tones of a painted-over yard are no trees and no asphalt',()=>{
  const reach=made.tile.metres[0]*.002,yard={kind:SHAPE.concrete,style:3,rings:[new Float32Array([-reach,-reach,0,-reach,0,reach,-reach,reach])],p:[0,0,0,0,0,0]};
  const road=x=>({kind:SHAPE.road,style:16,rings:[new Float32Array([x,-60,x,60])],p:[64*6,1,0,0,0,0]}),hidden=road(-60),open_=road(60);
  made.tile.shapes=[yard,hidden,open_];
  matchPhotograph(made.tile,{...made.photo,at:(x,y,out)=>{out.fill(x<0?205:96);return true;},canopy:()=>new Uint8Array(256*256).fill(255)});
  const n=256,at=(u,v)=>made.tile.canopy[Math.floor(v*n)*n+Math.floor(u*n)];
  assert.equal(at(.45,.5),0);assert.equal(at(.60,.5),255);
  // The hidden road takes the tone of the others, not of the paint over it.
  assert.ok(Math.abs(hidden.tone[0]-open_.tone[0])<3,hidden.tone+' '+open_.tone);
  made.tile.shapes=[];matchPhotograph(made.tile,made.photo);
});
test('a line hung high shows itself once before the sky and once before the ground',()=>{
  const view=new DataView(new ArrayBuffer(16)),tile={longitude:127,latitude:37.5,level:20,unit:1/4,zoom:13,metres:[88000,111000],view,cars:{count:0},things:{count:1,at:0}};
  view.setUint8(0,THING.span);view.setUint16(10,300*32,true);view.setUint16(12,42*32,true);
  const eye={longitude:127,latitude:37.5,height:80},{groups}=gather([tile],eye);
  assert.equal(groups.line.count,groups.wire.count);
  assert.ok(groups.line.count>=7);
  const flag=({data},i)=>new Uint32Array(data.buffer,data.byteOffset)[i*STRIDE+13]&255;
  assert.deepEqual([flag(groups.line,0),flag(groups.wire,0)],[1,2]);
  // Without the engine's compositor (phones) the opacity tells what stands before the sky: once is enough.
  const phone=gather([tile],eye,{handheld:true}).groups;
  assert.equal(phone.wire.count,groups.wire.count);assert.equal(flag(phone.wire,0),0);assert.equal(phone.line,undefined);
  for(const [name,like] of Object.entries(SHAPE_OF))assert.ok(GROUPS.includes(name)&&GROUPS.includes(like)&&!PHONE_GROUPS.includes(name));
});

test('things are gathered round the eye alone, each within its own range, in the groups a device draws',async()=>{
  const name=Object.keys(index.tiles).filter(n=>n[0]!=='w').sort((a,b)=>index.tiles[b]-index.tiles[a])[0],tile=await open(name);
  const eye={longitude:tile.longitude,latitude:tile.latitude,height:tile.level+60};
  const near=gather([tile],eye);
  assert.ok(Object.keys(near.groups).every(group=>GROUPS.includes(group)));
  assert.ok(near.groups.box.count>10);
  for(const {count,data} of Object.values(near.groups)){
    assert.equal(data.length,count*STRIDE);
    for(let k=0;k<count;k++){
      const at=k*STRIDE,d=Math.hypot(data[at],data[at+1],data[at+2]);
      assert.ok(d<data[at+3]+60+120,'a part '+d+' m away with a range of '+data[at+3]);
      assert.ok(Math.abs(Math.hypot(data[at+4],data[at+5])-1)<1e-5);
      for(let j=8;j<11;j++)assert.ok(Number.isFinite(data[at+j]));
    }
  }
  const phone=gather([tile],eye,{handheld:true});
  assert.ok(Object.keys(phone.groups).every(group=>PHONE_GROUPS.includes(group)));
  const bytes=groups=>Object.values(groups).reduce((sum,{data})=>sum+data.byteLength,0);
  assert.ok(bytes(phone.groups)<bytes(near.groups)*.8);
  assert.deepEqual(gather([tile],{...eye,longitude:eye.longitude+1}).groups,{});
  // The place on the Earth is the ellipsoid's, not a sphere's.
  const [x,y,z]=fixed(127,37.5,100);
  assert.ok(Math.abs(Math.hypot(x,y)-Math.abs(6378137/Math.sqrt(1-6.69437999014e-3*Math.sin(37.5*Math.PI/180)**2)+100)*Math.cos(37.5*Math.PI/180))<1e-6&&z>3.8e6);
  assert.ok(REACH.handheld.cars<REACH.desktop.cars);
});

test('an airfield is lit by night and by night only',async()=>{
  const [longitude,latitude]=[126.79,37.56],[x,y]=squareOf(longitude,latitude,13),tile=await open('w'+x+'_'+y),eye={longitude,latitude,height:tile.level+400};
  const lights=night=>{
    const {groups}=gather([tile],eye,{night}),box=groups.box;
    let n=0;
    if(box){const words=new Uint32Array(box.data.buffer,box.data.byteOffset,box.data.length);for(let k=0;k<box.count;k++)if(words[k*STRIDE+12]>>>24===MATERIAL.beacon)n++;}
    return n;
  };
  assert.equal(lights(false),0);
  assert.ok(lights(true)>150&&lights(true)<4000,'lights '+lights(true));
});

test('unit shapes are closed lists of triangles and the program names every input',()=>{
  for(const name of ['box','net','tube','vault','wire','farCar']){
    const {vertices,indices}=unitShape(name);
    assert.equal(vertices.length%8,0);
    assert.equal(indices.length%3,0);
    assert.ok(Math.max(...indices)<vertices.length/8);
  }
  for(const word of ['corner','finish','place','turn','size','look','more'])assert.match(PLACES_VERTEX,new RegExp('in vec4 '+word+';'));
  assert.doesNotMatch(PLACES_FRAGMENT+PLACES_VERTEX,/sampler2D|undefined|NaN/);
});

// The page's side, with a map of nothing but what it touches.
class Event_{constructor(){this.heard=new Set();}addEventListener(f){this.heard.add(f);return ()=>this.heard.delete(f);}raise(){for(const f of this.heard)f();}}
function page({photo=1}={}){
  const primitives=new Set(),list=[],events={layerAdded:new Event_(),layerMoved:new Event_(),layerRemoved:new Event_()};
  const layers={...events,get length(){return list.length;},get:i=>list[i],indexOf:l=>list.indexOf(l),
    add(l,at=list.length){list.splice(at,0,l);events.layerAdded.raise();},remove(l){const at=list.indexOf(l);if(at>=0)list.splice(at,1);events.layerRemoved.raise();return at>=0;},
    lower(l){const at=list.indexOf(l);list.splice(at,1);list.splice(at-1,0,l);events.layerMoved.raise();},raise(l){const at=list.indexOf(l);list.splice(at,1);list.splice(at+1,0,l);events.layerMoved.raise();}};
  list.push({aerodtRole:'world_imagery',show:true});
  for(let k=0;k<photo;k++)list.push({aerodtRole:'vworld',aerodtPhoto:true,show:true});
  class Cartesian3{constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}static clone(a,b){b.x=a.x;b.y=a.y;b.z=a.z;return b;}static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}}
  class ImageryLayer{constructor(provider,options){this.imageryProvider=provider;Object.assign(this,options);this.show=true;}}
  ImageryLayer.prototype._createTileImagerySkeletons=function(){this.laid=(this.laid??0)+1;return true;};
  const C={Cartesian3,Cartesian4:class{},BoundingSphere:class{constructor(c,r){this.center=c;this.radius=r;}},Event:Event_,WebMercatorTilingScheme:class{},
    Rectangle:{fromDegrees:(...v)=>v},ImageryLayer,SceneMode:{SCENE3D:3},CreditDisplay:class{},Credit:class{}};
  const camera={positionWC:new Cartesian3(),positionCartographic:{longitude:126.8808*Math.PI/180,latitude:37.51937*Math.PI/180,height:300}};
  const viewer={imageryLayers:layers,camera,scene:{primitives:{add:p=>{primitives.add(p);return p;},remove:p=>{primitives.delete(p);p.destroy();}},requestRender(){},
    frameState:{creditDisplay:{addStaticCredit(){},removeStaticCredit(){}}}}};
  return {C,viewer,layers,list,primitives,camera};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
async function placesOf(options={},setup={}){
  const world=page(setup),sent=[],worker={postMessage:m=>sent.push(m),terminate(){this.ended=true;}};
  const places=new Places(world.C,world.viewer,{createWorker:()=>worker,loadIndex:async()=>index,base:'/visual-assets/environment/places/',...options});
  places.update(0,{height:300});await settle();places.update(20,{height:300});
  return {...world,places,sent,worker};
}

test('the drawing lies right above the photograph, whatever is laid beside it later',async()=>{
  const {places,list,layers}=await placesOf();
  assert.deepEqual(list.map(l=>l.aerodtRole),['world_imagery','vworld','surroundings']);
  assert.equal(places.layer.aerodtPhoto,true);
  layers.add({aerodtRole:'clouds',show:true});layers.add({aerodtRole:'vworld',aerodtPhoto:true,show:true},2);
  places.update(40,{height:300});
  assert.deepEqual(list.map(l=>l.aerodtRole),['world_imagery','vworld','vworld','surroundings','clouds']);
  places.destroy();places.destroy();
  assert.deepEqual(list.map(l=>l.aerodtRole),['world_imagery','vworld','vworld','clouds']);
});

test('ground without anything mapped is never asked for, and a busy worker puts the globe off',async()=>{
  const {places,sent}=await placesOf(),rad=Math.PI/180,[x,y]=squareOf(...sites.VP005.at,15),b=squareBounds(x,y,15);
  const tile=(west,south,east,north,level)=>({level,rectangle:{west:west*rad,south:south*rad,east:east*rad,north:north*rad}});
  assert.equal(places.layer._createTileImagerySkeletons(tile(b.west,b.south,b.east,b.north,15)),true);
  assert.equal(places.layer._createTileImagerySkeletons(tile(128.2,36.5,128.21,36.51,15)),false);
  assert.equal(places.layer._createTileImagerySkeletons(tile(b.west,b.south,b.east,b.north,9)),false);
  const provider=new PlacesSquares({WebMercatorTilingScheme:class{},Rectangle:{fromDegrees:(...v)=>v},Event:Event_},{size:256,maximumLevel:19,busy:2},m=>sent.push(m));
  const first=provider.requestImage(x*4,y*4,17),second=provider.requestImage(x*4+1,y*4,17);
  assert.equal(provider.requestImage(x*4+2,y*4,17),undefined);
  const ids=sent.filter(m=>m.type==='paint').slice(-2).map(m=>m.id);
  provider.answer({id:ids[0],data:null});provider.answer({id:ids[1],size:256,levels:[new Uint8Array(256*256*4)]});
  assert.equal((await first).width,1);
  assert.equal((await second).width,256);
  places.destroy();
});

test('in rain, snow and fog a hung line keeps its lower half',async()=>{
  const {places,viewer}=await placesOf();
  assert.equal(places.parts.thick,0);
  for(const [visibility,thick] of [[160000,false],[32000,false],[7600,true],[4000,true],[2000,true]]){
    viewer.scene.aerodtAtmosphere={active:true,parameters:{haze:{visibility}}};places.update(60,{height:300});
    assert.equal(places.parts.thick>0,thick,visibility+' m');
  }
  // What the air takes in a metre: two hundredths are left at the distance one can see.
  assert.ok(Math.abs(Math.exp(-places.parts.thick*2000)-.02)<.001);
  assert.match(PLACES_FRAGMENT,/high=down<\.010\|\|u_frame\.w>0\./);
});

test('things stand only on the ground they were cut for, and are asked for again as the eye moves',async()=>{
  let ground=false;
  const {places,sent,camera}=await placesOf({standing:()=>ground});
  const asked=()=>sent.filter(m=>m.type==='gather').length;
  assert.equal(asked(),0);
  assert.equal(places.parts.show,false);
  ground=true;places.update(60,{height:300});
  assert.equal(asked(),1);
  assert.ok(sent.at(-1).near.length>5);
  places.receive({type:'parts',anchor:[1,2,3],groups:{}});
  places.update(80,{height:300});
  assert.equal(asked(),1);
  camera.positionWC.x+=90;places.update(100,{height:300});
  assert.equal(asked(),2);
  places.destroy();
});

test('a season repaints the ground under the old picture first, and a missing file leaves the map as it was',async()=>{
  let season='summer';
  const {places,list,sent}=await placesOf({season:()=>season});
  season='winter';places.update(100,{height:300});
  assert.equal(list.filter(l=>l.aerodtRole==='surroundings').length,2);
  assert.deepEqual(sent.filter(m=>m.type==='season').map(m=>m.season),['winter']);
  places.update(4000,{height:300});
  assert.equal(list.filter(l=>l.aerodtRole==='surroundings').length,1);
  places.update(4100,{height:90000});
  assert.equal(places.layer.show,false);
  places.destroy();
  const missing=await placesOf({loadIndex:async()=>{throw new Error('no file');}});
  missing.places.update(50,{height:300});
  assert.deepEqual(missing.list.map(l=>l.aerodtRole),['world_imagery','vworld']);
  missing.places.destroy();
  assert.equal(missing.primitives.size,0);
});

test('the index answers for the coarse ground and the fine',()=>{
  const small=new PlacesIndex({tiles:{'100_200':9,w25_50:9},masks:{'100_200':'1'}});
  const all=squareBounds(100,200,15),corner=squareBounds(400,800,17),far=squareBounds(403,803,17);
  assert.equal(small.covers(all.west,all.south,all.east,all.north,14),true);
  assert.equal(small.covers(corner.west,corner.south,corner.east,corner.north,16),true);
  assert.equal(small.covers(far.west,far.south,far.east,far.north,16),false);
  assert.equal(small.covers(all.west,all.south,all.east,all.north,12),true);
  assert.ok(metresAt(37.5)[0]>88000&&metresAt(37.5)[1]>110900);
});
