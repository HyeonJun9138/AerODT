import test from 'node:test';
import assert from 'node:assert/strict';
import {overviewView,flatView,projectFrom,coveredSides,followCover,horizonDip,REGION_EDGES} from '../../../visualization/web/overview_view.js';

test('the aircraft is framed between a side panel or phone sheet and the instruments still across its path',()=>{
  const box={left:0,right:852,top:52,bottom:393},panel={left:480,right:840,top:64,bottom:381},
    weather={left:12,right:265,top:122,bottom:185},strip={left:14,right:466,top:313,bottom:379};
  assert.deepEqual(followCover(box,[panel],[weather,strip]),{top:133,bottom:80,across:-372/341});
  assert.deepEqual(followCover(box,[],[weather,strip]),{top:0,bottom:80,across:0});
  assert.deepEqual(followCover({left:0,right:390,top:52,bottom:814},[{left:8,right:382,top:468,bottom:806}],[weather]),{top:133,bottom:346,across:0});
});

const shapes={wide:[1352,848],laptop:[1288,678],small:[1032,588],upright:[390,792],side:[844,342]};
const seen=(view,[width,height],region)=>REGION_EDGES[region].map(place=>projectFrom(view,{width,height},place));

test('every vertiport of a region stands inside the free part of any screen, under a strip of sky',()=>{
  const insets={left:0,right:58,top:0,bottom:84};
  for(const [name,size] of Object.entries(shapes))for(const region of ['seoul','ulsan','all']){
    const [width,height]=size,view=overviewView(region,{width,height},insets);
    for(const at of seen(view,size,region)){
      assert.ok(at,`${name} ${region}: in front of the camera`);
      assert.ok(at.x>-1&&(at.x+1)/2*width<width-insets.right,`${name} ${region}: across ${at.x}`);
      assert.ok(at.y<1&&(1-at.y)/2*height<height-insets.bottom+1,`${name} ${region}: down ${at.y}`);
    }
    // The horizon: its own dip under the level, seen by a camera that looks down by the pitch.
    const half=Math.atan(Math.tan(Math.PI/6)*(height>width?1:height/width));
    const horizon=Math.tan((-view.pitch-horizonDip(view.height))*Math.PI/180)/Math.tan(half),sky=(1-horizon)/2;
    assert.ok(sky>.1&&sky<.16,`${name} ${region}: ${(sky*100).toFixed(1)} % sky`);
    for(const at of seen(view,size,region))assert.ok(at.y<horizon,`${name} ${region}: below the horizon`);
  }
});

test('a window over one side moves the region into what is left, and the map is never a cut-out of another screen',()=>{
  const free=overviewView('seoul',{width:1352,height:848},{right:58,bottom:84});
  const beside=overviewView('seoul',{width:1352,height:848},{left:420,right:58,bottom:84});
  assert.ok(Math.min(...seen(beside,[1352,848],'seoul').map(at=>at.x))>420/1352*2-1);
  assert.ok(beside.height>free.height,'less room: further away');
  const upright=overviewView('seoul',{width:390,height:792},{right:58,bottom:84});
  assert.notEqual(upright.heading,free.heading,'a phone held upright looks along the network, not across it');
});

test('the vertiports of the day take the place of the outline, in any of the forms they come in',()=>{
  const canvas={width:1352,height:848},ports=REGION_EDGES.ulsan.map(([lon,lat])=>({lon,lat}));
  assert.deepEqual(overviewView(ports,canvas),overviewView('ulsan',canvas));
  assert.deepEqual(overviewView(REGION_EDGES.seoul.map(([longitude,latitude])=>({longitude,latitude})),canvas),overviewView('seoul',canvas));
  for(const nothing of [[],[{lon:NaN,lat:37}],undefined])assert.deepEqual(overviewView(nothing,canvas),overviewView('seoul',canvas));
  const one=overviewView([[127.02,37.49]],canvas);
  assert.ok(one.height>=9000,'a region of one vertiport is still a region');
});

test('a bar takes the side it stands along and a window over most of the map leaves half of it',()=>{
  const canvas={left:248,top:52,right:1600,bottom:900};
  assert.deepEqual(coveredSides(canvas,[]),{left:0,right:0,top:0,bottom:0});
  const tools={left:1540,right:1578,top:622,bottom:878},strip={left:262,right:1500,top:820,bottom:888},list={left:262,right:700,top:110,bottom:890};
  assert.deepEqual(coveredSides(canvas,[tools,strip]),{left:0,right:60,top:0,bottom:80});
  assert.equal(coveredSides(canvas,[list]).left,452);
  assert.equal(coveredSides(canvas,[{left:248,right:1600,top:80,bottom:900}]).bottom,424);
  assert.deepEqual(coveredSides(canvas,[{left:0,right:240,top:0,bottom:900}]),{left:0,right:0,top:0,bottom:0},'beside the map');
});

test('the flat map keeps its sheet of the capital region, and gives each other region one that holds all of it',()=>{
  assert.deepEqual(flatView('seoul',{width:1352,height:848}),{longitude:126.978,latitude:37.5665,height:120000,heading:0,pitch:-90});
  for(const [width,height] of Object.values(shapes))for(const region of ['ulsan','all']){
    const at=flatView(region,{width,height}),degree=Math.PI/180*6371000;
    for(const [lon,lat] of REGION_EDGES[region]){
      assert.ok(Math.abs(lon-at.longitude)*degree<at.height/2,`${region} across`);
      assert.ok(Math.abs(lat-at.latitude)*degree/Math.cos(at.latitude*Math.PI/180)<at.height/2*height/width,`${region} up`);
    }
  }
  assert.deepEqual(flatView(REGION_EDGES.ulsan.map(([lon,lat])=>({lon,lat})),{width:1352,height:848}),flatView('ulsan',{width:1352,height:848}));
});
