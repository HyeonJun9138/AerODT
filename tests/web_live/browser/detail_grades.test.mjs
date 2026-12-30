// One table for the degree of detail (visualization/web/detail_grades.js), read by the operations map and the flight room.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DETAIL,DETAIL_COLUMNS,GRADES,HAND_DETAIL,SKY_GRADES,detailFor,settleGrade} from '../../../visualization/web/detail_grades.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const display=(tier,{mode='auto',lean=tier==='constrained'||mode==='efficient'}={})=>({mode,tier,lean});
const leaves=(value,path='')=>Object.entries(value).flatMap(([key,part])=>part&&typeof part==='object'&&!Array.isArray(part)?
  leaves(part,path+key+'.'):[[path+key,part]]);

test('자동 is settled by how the display was measured, anything else is what was chosen',()=>{
  assert.equal(settleGrade('auto',display('fast')),'high');
  assert.equal(settleGrade('auto',display('balanced')),'medium');
  assert.equal(settleGrade('auto',display('constrained')),'low');
  assert.equal(settleGrade('auto',display('balanced',{mode:'sharp'})),'high');
  assert.equal(settleGrade('auto',display('fast',{mode:'efficient'})),'low');
  assert.equal(settleGrade(),'medium');assert.equal(settleGrade('nonsense',null),'medium');
  for(const grade of GRADES)assert.equal(settleGrade(grade,display('constrained')),grade,'a chosen grade is not overruled');
});

test('every choice has a whole, frozen row, and the same question gets the same object',()=>{
  const names=leaves(DETAIL.auto).map(([path])=>path);
  for(const [set,hand] of [[DETAIL,false],[HAND_DETAIL,true]])for(const name of DETAIL_COLUMNS){
    const row=set[name];
    assert.deepEqual(leaves(row).map(([path])=>path),names,name);
    for(const [path,value] of leaves(row))assert.ok(value!==undefined&&!(typeof value==='number'&&!Number.isFinite(value)),`${name} ${path}`);
    assert.ok(Object.isFrozen(row)&&Object.isFrozen(row.city)&&Object.isFrozen(row.city.infill)&&Object.isFrozen(row.sky),name);
    assert.equal(row.hand,hand);
  }
  assert.equal(detailFor('high',display('balanced',{mode:'sharp'})),detailFor('high',display('fast',{mode:'sharp'})));
  assert.equal(detailFor('nonsense'),detailFor('auto'));
  assert.notEqual(detailFor('auto'),detailFor('auto',null,{hand:true}));
});

test('a slow display changes the row of 자동 and 균형 and of nothing a person chose for itself',()=>{
  const slow=display('constrained');
  for(const name of ['auto','medium']){
    const row=detailFor(name,slow);
    assert.equal(row.lean,true);assert.equal(row.ground.error,DETAIL.slow.ground.error);assert.equal(row.plants.woods,'low');
    assert.equal(row.trails,true,'the feeling of speed stays on a display that was only graded down');
  }
  assert.equal(detailFor('medium',slow).sky,detailFor('medium',slow).sky);
  assert.equal(detailFor('medium',slow).sky.picture,SKY_GRADES.medium.picture,'균형 holds the sky at its middle detail');
  assert.equal(detailFor('high',{mode:'sharp',tier:'constrained',lean:false}).lean,false);
  // The layers draw less for a late main thread while the picture keeps its grade (display_resolution.js `busy`).
  const busy=detailFor('auto',display('fast',{lean:true}));
  assert.equal(busy.lean,true);assert.equal(busy.sky.picture,SKY_GRADES.high.picture);
});

test('no choice lifts the limits of a phone',()=>{
  for(const name of DETAIL_COLUMNS){
    const hand=HAND_DETAIL[name],desk=DETAIL[name];
    assert.equal(hand.picture.oit||hand.picture.fxaa||hand.trails,false,name);
    assert.ok(hand.ground.error>=desk.ground.error&&hand.ground.tiles<=desk.ground.tiles&&hand.city.error>=desk.city.error,name);
    assert.ok(hand.city.memoryMB<=desk.city.memoryMB&&hand.city.fetches<=desk.city.fetches&&hand.city.infill.reach<desk.city.infill.reach,name);
    assert.ok(hand.decks.detail<=1500&&hand.decks.faces<=4000&&hand.decks.carriers<=150&&hand.aircraft.people<=16,name);
    assert.ok(hand.aircraft.models<=8&&hand.aircraft.whole===1&&hand.streaks<=10,name);
    assert.equal(hand.sky.shade,null,'no shadows of the city on a phone');assert.ok(hand.sky.picture<=1024);
    assert.equal(hand.plants.woods,'handheld');
  }
});

test('a flight room keeps more and turns all the time, and asks for exactly what the map asks for',()=>{
  const kept=new Set(['ground.tiles','ground.tilesBeside','city.memoryMB','city.memoryBesideMB','city.foveated']);
  for(const hand of [false,true])for(const quality of ['auto','high','medium','low'])for(const tier of ['fast','balanced','constrained']){
    const shown=display(tier,{mode:quality==='high'?'sharp':quality==='low'?'efficient':'auto',lean:quality==='low'||quality!=='high'&&tier==='constrained'});
    const map=detailFor(quality,shown,{hand}),room=detailFor(quality,shown,{hand,scenes:2,turns:true});
    const other=leaves(map).filter(([path,value],k)=>JSON.stringify(value)!==JSON.stringify(leaves(room)[k][1])).map(([path])=>path);
    assert.ok(other.every(path=>kept.has(path)),`${quality} ${tier} ${hand?'phone':'computer'}: ${other}`);
    assert.ok(room.ground.tilesBeside>0&&room.city.memoryBesideMB>0&&room.city.foveated===false&&map.city.foveated===true);
  }
});

test('no number of detail is written in either page: they come from the one table',()=>{
  const keys='(?:maximumScreenSpaceError|screenSpaceError|foveatedScreenSpaceError|tileCacheSize|cacheBytes|cacheMiB|'+
    'maximumCacheOverflowBytes|aerodtSmallPixels|aerodtFarError|farShare|farLeast|circleLeast|treeError|maxPhotoRange|fxaa\\.enabled|'+
    'orderIndependentTranslucency|minimumScale|smallPixels|backlog|drained)';
  const written=new RegExp(`\\b${keys}\\s*(?:=|:)\\s*(?:\\d[\\d.e]*|true|false)\\b[^\\n]*`,'g');
  // The cache of a globe that is taken away, and FXAA put off because the row says so.
  const allowed=[/^tileCacheSize=0;/,/^fxaa\.enabled=false;/];
  for(const path of ['visualization/web/globe.js','platform/web/app.js','visualization/web/field_world.js','visualization/web/drone_sky.js',
    'solutions/aam/flight_simulation/ui/drone_scene.js','solutions/aam/flight_simulation/ui/drone_studio.js']){
    const found=[...read(path).replace(/^\s*\/\/[^\n]*/gm,'').matchAll(written)].map(match=>match[0]).filter(text=>!allowed.some(one=>one.test(text)));
    assert.deepEqual(found,[],path);
  }
  for(const path of ['visualization/web/globe.js','solutions/aam/flight_simulation/ui/drone_scene.js'])
    assert.match(read(path),/get detailRow\(\) ?\{ ?return detailFor\(/,path);
});

test('고화질 that falls short of its pace draws the far things as 자동 and keeps everything else it was chosen for',()=>{
  const chosen=detailFor('high',{mode:'sharp'}),eased=detailFor('high',{mode:'sharp',eased:1}),auto=detailFor('auto');
  assert.equal(eased,DETAIL.eased1);assert.equal(eased.eased,1);assert.equal(chosen.eased,0);
  assert.equal(eased.grade,'high');assert.equal(eased.lean,false);
  assert.equal(eased.ground.error,auto.ground.error);assert.equal(eased.city.error,auto.city.error);
  assert.equal(eased.plants.trees,auto.plants.trees);assert.equal(eased.aircraft.models,auto.aircraft.models);
  for(const part of ['picture','sky','decks','trails','water'])assert.deepEqual(eased[part],chosen[part],part);
  assert.equal(eased.ground.tiles,chosen.ground.tiles);assert.equal(eased.city.memoryMB,chosen.city.memoryMB);
  assert.equal(eased.plants.woods,chosen.plants.woods);
  const more=detailFor('high',{mode:'sharp',eased:2}),slow=DETAIL.slow;
  assert.equal(more,DETAIL.eased2);assert.equal(more.grade,'high');assert.equal(more.lean,false);
  assert.ok(more.ground.error>eased.ground.error&&more.ground.error<slow.ground.error,'the ground between 자동 and slow');
  assert.ok(detailFor('high',{mode:'sharp',eased:2},{hand:true}).ground.error>=detailFor('high',{mode:'sharp'},{hand:true}).ground.error,'never finer than before');
  for(const name of ['error','circleShare'])assert.equal(more.city[name],slow.city[name],name);
  assert.deepEqual(more.city.infill,slow.city.infill);assert.equal(more.city.shape,auto.city.shape);
  assert.equal(more.aircraft.models,slow.aircraft.models);assert.equal(more.aircraft.watchedPixels,chosen.aircraft.watchedPixels,'the one that is watched stays whole');
  for(const part of ['picture','sky','decks','trails','water'])assert.deepEqual(more[part],chosen[part],part);
  assert.equal(detailFor('auto',{mode:'auto',eased:2}),detailFor('auto',{mode:'auto'}),'the other choices have grades of their own');
});

// 2026-12-31, the owner: "고화질은 없어, 근데 그 일반 화질 등에서 계속 나타나, 버티포트 위 모델부터 주변 다".
test('every choice on a computer holds the moving picture still, 경량 with its one sample above all',()=>{
  for(const quality of GRADES)for(const tier of ['fast','balanced','constrained'])
    assert.equal(detailFor(quality,display(tier)).steady,true,`${quality} ${tier}`);
  assert.equal(detailFor('low',display('fast',{mode:'efficient'}),{hand:true}).steady,false);
});
