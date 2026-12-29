import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readLightPaths} from '../../../visualization/web/road_light_paths.js';
import {PavementSource} from '../../../visualization/web/road_pavement_worker.js';
import {roadOffset} from '../../../visualization/web/road_pavement.js';
import {siteFrame} from '../../../visualization/web/skyline_mesh.js';
import {INK_HEIGHT,INK_WIDTH,markingAtlas} from '../../../visualization/web/road_marking_atlas.js';
import {markingBlocks,RoadMarkings} from '../../../visualization/web/road_markings.js';

const patch={west:0,south:0};
function map(...rows){
  return {cols:2,rows:2,offsets:[0,0,0,0,rows.length],
    segments:new Int16Array(rows.flatMap(([x,y,ex,ey,code,flags])=>[4*x,4*y,4*ex,4*ey,code,flags]))};
}
const cell=(x,y)=>4*(512*(y>>1)+(x>>1));
const record=id=>512*512*4+16*(id&4095);
const word=(page,i)=>page[i]+256*page[i+1];

test('lane direction, bus bits, dash phase and bend tangents survive the unsigned atlas',()=>{
  const flags=(48<<8)|0x24,code=0xe0c8;
  const lanes=map([10,20,50,20,code,flags],[50,20,90,40,0xe0c8,flags]);
  const a=markingAtlas(lanes,null,patch);
  assert.equal(a.length,INK_HEIGHT*INK_WIDTH*4);
  assert.equal(word(a,cell(4,20)),0);
  const i=record(word(a,cell(30,20))),j=record(word(a,cell(70,30)));
  assert.notEqual(i,j);
  assert.equal(word(a,i),4*(512+10));
  assert.equal(word(a,i+8),flags);
  assert.equal(word(a,i+10),code);
  assert.equal(a[i+12],0);
  assert.equal(a[i+13],a[j+12]);
  assert.ok(a[i+13]>128);
  assert.equal(a[j+13],0);
  const fork=markingAtlas(map([10,20,50,20,0,flags],[50,20,90,40,0,flags],[50,20,50,60,0,flags]),null,patch);
  assert.equal(fork[record(word(fork,cell(30,20)))+13],0);
});

test('opposite turn pockets converge on one median at a 3+4 to 4+3 handoff',()=>{
  const widths=95<<8;
  for(const reversed of [true,false]){
    const b=reversed?[90,25,50,25,0,widths|0x37]:[50,25,90,25,0,widths|0x47];
    const a=markingAtlas(map([10,25,50,25,0,widths|0x37],b),null,patch);
    const i=record(word(a,cell(25,25))),j=record(word(a,cell(70,25)));
    const centre=(23.75*.5-.29)/7;
    assert.ok(Math.abs(centre+(a[i+15]-128)/32)<.016);
    assert.ok(Math.abs((reversed?centre:-centre)+(a[j+(reversed?15:14)]-128)/32)<.016);
  }
});

test('two diagonal crossings coexist in one 2 m bin and leave the lane channel intact',()=>{
  const walks=map([24,24,46,46,59000,0x10d8],[24,46,46,24,4000,0x1008]);
  const a=markingAtlas(map([8,35,70,35,0,0x2012]),walks,patch);
  const k=cell(35,35),pair=word(a,k+2);
  assert.ok(word(a,k)>0);
  assert.equal(pair>>14,1);
  const m=record(pair);
  const ids=[word(a,m),word(a,m+2)];
  assert.deepEqual(ids.map(i=>word(a,record(i)+10)).sort((a,b)=>a-b),[4000,59000]);
  assert.equal(word(a,cell(110,38)+2),0);
});

test('turn vectors retain left, through, right and U-turn combinations across a page boundary',()=>{
  const arrows=map([1014,15,1019,15,0,0x609],[1014,18,1019,18,0,0x606]);
  const a=markingAtlas(null,null,patch,arrows);
  const b=markingAtlas(null,null,{west:1016,south:0},arrows);
  for(const [page,x] of [[a,1017],[b,1]]){
    const i=record(word(page,cell(x,17)+2));
    for(const [offset,code] of [[0,6],[2,9]]){
      const id=word(page,i+offset);
      assert.ok(id&0x8000);
      assert.equal(page[record(id)+8],code);
      assert.equal(word(page,record(id))/4-512,x-3);
    }
  }
});

test('a missing extract or malformed segment cannot paint false geometry',()=>{
  const roads=map([40,40,40,40,0,0x2012],[1,0,300,0,0,0x2012],[22,24,70,24,0,0x2022]);
  assert.ok(!markingAtlas(roads,null,patch).some(Boolean));
});

test('phone and desktop bound atlas memory, ignore stale responses and release on climb',()=>{
  for(const small of [false,true]){
    const messages=[],uploads=[];
    let free=0;
    const worker={postMessage:p=>messages.push(p)};
    const marks=new RoadMarkings({},{scene:{requestRender(){}}},{small,
      texture:()=>({copyFrom:r=>uploads.push(r),destroy(){free++;}})});
    const at=(x=-100,y=10,z=200,allow=true)=>marks.update(worker,{x,y},z,allow);
    const pixels=new Uint8Array(INK_WIDTH*INK_HEIGHT*4);
    const n=small?2:3;
    assert.ok(pixels.length*n*n<=(small?4.25:9.5625)*2**20);
    at();const old=messages.shift();
    at(0,0,1400);at();
    marks.receive({...old,pixels});
    assert.equal(marks.ready,null);
    for(let i=0;i<n*n;i++){
      assert.equal(messages.length,1);
      marks.receive({...messages.shift(),pixels});
      at(-100,10,200,false);assert.equal(uploads.length,i);
      at();
    }
    assert.equal(marks.grid.z,(1<<(n*n))-1);
    assert.equal(new Set(uploads.map(p=>[p.xOffset,p.yOffset].join())).size,n*n);
    at(916);
    assert.equal(marks.grid.z.toString(2).replaceAll('0','').length,n*(n-1));
    marks.receive({...messages.shift(),pixels});
    at(15100);assert.equal(uploads.length,n*n);
    at(0,0,1400);assert.equal(free,1);
    assert.equal(marks.grid.z,0);
    marks.update({postMessage(){throw Error('offline');}},{x:0,y:0},100,true);
    assert.ok(marks.failed);
  }
});

test('all 18 capital sites produce identical vector pages from cacheable ranges and full extracts',async()=>{
  const {vertiports}=JSON.parse(await readFile(new URL('../../../data/simulation/examples/seoul_uam/vertiports.json',import.meta.url)));
  const sites=vertiports.filter(v=>v.group==='수도권');
  const files=await Promise.all(['lanes','crossings','arrows'].map(s=>readFile(new URL(
    '../../../models/visual_assets/environment/street_lights/capital_'+s+'.bin',import.meta.url))));
  const complete=files.map(file=>readLightPaths(file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength)));
  assert.equal(sites.length,18);
  for(const site of sites){
    let bytes=0;
    const sources=files.map(file=>new PavementSource(async(url,{headers})=>{
      const [lo,hi]=headers.Range.slice(6).split('-').map(Number);
      bytes+=hi+1-lo;
      return new Response(file.subarray(lo,hi+1),{status:206,headers:{ETag:'"v"','Content-Range':'bytes '+lo+'-'+hi+'/'+file.length}});
    }));
    const p={},[x,y,z]=siteFrame(site.longitude,site.latitude).point;
    roadOffset({x,y,z},p);
    const blocks=markingBlocks(p.x,p.y,3);
    let marks=0;
    for(const block of blocks){
      const [lanes,walks,arrows]=await Promise.all(sources.map(s=>s.around(block)));
      const page=markingAtlas(lanes,walks,block,arrows);
      assert.deepEqual(page,markingAtlas(complete[0],complete[1],block,complete[2]),site.id+' '+block.id);
      if(page[record(1)+9])marks++;
    }
    assert.ok(marks>0,site.id);
    assert.ok(bytes<files[0].length*.25,site.id);
    const first=bytes;
    for(const b of blocks)await Promise.all(sources.map(s=>s.around(b)));
    assert.equal(bytes,first);
  }
});
