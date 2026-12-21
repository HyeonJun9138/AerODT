// The drone field's photo buildings stand on the ground the field is drawn on (2026-11-25): on bare-earth terrain
// they are raised by the geoid there plus the map's constant, not by the site's figure measured against World Terrain,
// which left buildings and bridge piers 5-8 m in the air. Their walls are lit as the operations map lights them, and
// the sun's glitter on the water is laid on at half strength at most.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {vworldBuildingLift,BARE_EARTH_BASE_OFFSET} from '../../../../digital_twin/visualization/web/building_streaming.js';

const read=path=>readFileSync(new URL('../../../../'+path,import.meta.url),'utf8');
const site=JSON.parse(read('data/simulation/drone/gwangnaru_rotor.json'));

test('on bare earth the Gwangnaru city is raised by the geoid, on any other ground by the site\'s own figure',()=>{
  const {longitude,latitude,height_m,orthometric_height_m}=site.origin,geoid=height_m-orthometric_height_m;
  // a geoid grid that says what the site's own two heights say
  const bare={metadata:{surface:'bare_earth',geoid:{west:longitude-.5,north:latitude+.5,dx:.5,dy:.5,width:3,height:3,values:Array(9).fill(geoid)}}};
  const lift=vworldBuildingLift(bare,site.vworld_lift_m,{longitude,latitude});
  assert.ok(Math.abs(lift-(geoid+BARE_EARTH_BASE_OFFSET))<.06,`geoid ${geoid.toFixed(1)} + ${BARE_EARTH_BASE_OFFSET}: ${lift}`);
  assert.ok(site.vworld_lift_m-lift>4,'the site\'s figure stood them metres higher than this ground');
  assert.equal(vworldBuildingLift({metadata:{surface:'surface'}},site.vworld_lift_m,{longitude,latitude}),site.vworld_lift_m);
  assert.equal(vworldBuildingLift(undefined,site.vworld_lift_m,{longitude,latitude}),site.vworld_lift_m);
});

test('the drone scene tells its buildings which ground they stand on before they load',()=>{
  const buildings=read('user_application/web/domains/drone/drone_buildings.js'),scene=read('user_application/web/domains/drone/drone_scene.js');
  assert.match(scene,/for \(const layer of this\.buildings\) layer\.ground = \(\) => this\.environment;/);
  assert.match(buildings,/await Promise\.race\(\[Promise\.resolve\(this\.ground\?\.\(\)\)\.catch\(\(\) => null\), new Promise\(resolve => setTimeout\(resolve, GROUND_WAIT_MS\)\)\]\);/);
  assert.match(buildings,/const lift = vworldBuildingLift\(viewer\.scene\.terrainProvider, sited, \{longitude, latitude\}\);/);
  assert.ok(buildings.indexOf('await Promise.race')<buildings.indexOf('await loadVWorldBuildings'),'the ground is known before the city is asked for');
  // lit walls, a light hand on the exposure
  assert.match(buildings,/PHOTO_SHADE_GLSL,\r?\n/);assert.match(buildings,/buildingPhotoShade\(rgb, fsInput\.attributes\.positionEC, fsInput\.attributes\.positionWC\)/);
  const curve=buildings.match(/rgb = rgb \/ \(([\d.]+) \+ ([\d.]+) \* rgb\);/);
  assert.ok(curve&&Math.abs(Number(curve[1])+Number(curve[2])-1)<1e-9&&Number(curve[1])>=.8,'white stays white and mid tones rise by a fifth at most');
});

test('the glitter on the water never hides the water',()=>{
  const ground=read('digital_twin/visualization/web/ground_detail.js');
  const cap=ground.match(/aerodtOver\(over, glintM, clamp\(glint \* ([\d.]+), 0\.0, ([\d.]+)\) \* wet/);
  assert.ok(cap&&Number(cap[2])<=.5&&Number(cap[1])<=1,`laid on at ${cap?.[2]} at most`);
});
