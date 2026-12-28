import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const module=await import('../../../solutions/aam/integrated_operations/ui/planning/city_boundaries.js').catch(()=>({}));
const square=(x,y,size)=>[[x,y],[x+size,y],[x+size,y+size],[x,y+size],[x,y]];
const feature=(id,name,rings)=>({type:'Feature',properties:{id,name},geometry:{type:'Polygon',coordinates:rings}});
function index(features){assert.equal(typeof module.CityBoundaryIndex,'function');return new module.CityBoundaryIndex({type:'FeatureCollection',features});}
test('city lookup uses the containing polygon, honours holes and includes edges',()=>{
  const map=index([feature('a','첫시',[square(126,37,1),square(126.2,37.2,.1)]),feature('b','둘째시',[square(127,37,1)])]);
  assert.equal(map.lookup({longitude:126.1,latitude:37.1})?.name,'첫시');
  assert.equal(map.lookup({longitude:127.1,latitude:37.1})?.name,'둘째시');
  assert.equal(map.lookup({longitude:126.25,latitude:37.25}),null);
  assert.equal(map.lookup({longitude:126,latitude:37.5})?.id,'a');
  assert.equal(map.lookup({longitude:125,latitude:37.5}),null);
  assert.equal(map.lookup({longitude:NaN,latitude:37.5}),null);
});
test('islands are indexed separately without labelling the ocean between them',()=>{
  const f=feature('a','섬시',[]);f.geometry={type:'MultiPolygon',coordinates:[[square(126,37,.1)],[square(128,38,.1)]]};
  const map=index([f]);assert.equal(map.lookup({longitude:128.05,latitude:38.05})?.id,'a');
  assert.equal(map.lookup({longitude:127,latitude:37.5}),null);
});
test('the server-bundled national data identifies major operating regions offline',()=>{
  const data=JSON.parse(readFileSync(new URL('../../../solutions/aam/integrated_operations/ui/planning/geography/korea_cities_20260701.json',import.meta.url),'utf8'));
  const map=index(data.features);
  for(const [longitude,latitude,name] of [[126.978,37.5665,'서울특별시'],[129.3114,35.5399,'울산광역시'],[126.7052,37.4563,'인천광역시'],[127.0286,37.2636,'수원시'],[126.5312,33.4996,'제주시'],[128.8761,37.7519,'강릉시']]){
    assert.equal(map.lookup({longitude,latitude})?.name,name);
  }
  assert.equal(map.lookup({longitude:125,latitude:35}),null);
  assert.ok(data.features.length>150);assert.ok(data.source.url.startsWith('https://'));
});

test('the national file is read in two tasks, by the editors only, and not by an entry to the map',async()=>{
  const steps=[],asked=[];
  const answer={ok:true,json:async()=>{steps.push('read');return {type:'FeatureCollection',features:[feature('a','첫시',[square(126,37,1)])]};}};
  const map=await module.loadCityBoundaries({fetch:async url=>{asked.push(url);return answer;},pause:async()=>steps.push('pause')});
  assert.deepEqual(steps,['read','pause']);
  assert.match(asked[0],/\/planning\/geography\/korea_cities_\d{8}\.json$/);
  assert.equal(map.lookup({longitude:126.5,latitude:37.5})?.name,'첫시');
  await assert.rejects(module.loadCityBoundaries({fetch:async()=>({ok:false,status:404}),pause:async()=>{}}),/404/);
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  assert.equal(app.match(/loadCityBoundaries\(/g).length,1);
  assert.match(app,/new EditorLocationHint\(\{[^}]*\}\)\)\.name,\s*loadCities:\(\)=>loadCityBoundaries\(/);
});
