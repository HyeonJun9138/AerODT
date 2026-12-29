// VDT flies off the drone field (Jamsil is 5.7 km from the Gwangnaru pad). The field's photo buildings stopped
// 1.6 km from the pad, so from there on the flight had none under it or ahead of it (2026-11-29, measured: 0 building
// tiles drawn in cruise, and no more asked for). They are now kept round each view's camera and round the aircraft.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {followingBuildingBox,FOLLOW_GROWS_OVER_M} from '../../../visualization/web/building_streaming.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
const site=JSON.parse(read('data/simulation/drone/gwangnaru_rotor.json'));
const flight=read('solutions/aam/flight_simulation/mission/vdt_flight.py');
const follow=Number(flight.match(/^PHOTO_BUILDINGS_FOLLOW_M = (\d+)$/m)?.[1]);

test('over the pad the box is the field\'s own, so nothing more loads before the studio opens',()=>{
  const limit=site.photo_buildings_m;
  assert.deepEqual(followingBuildingBox({limit,follow,away:0}),{reach:limit,toEast:limit,toWest:limit,toNorth:limit,toSouth:limit});
});

test('it widens as the aircraft leaves and holds the full reach from then on',()=>{
  const limit=site.photo_buildings_m;let last=limit;
  for(let away=0;away<=FOLLOW_GROWS_OVER_M*2;away+=50){
    const {reach}=followingBuildingBox({limit,follow,away});
    assert.ok(reach>=last-1e-9&&reach<=follow+1e-9,`${away} m: ${reach}`);last=reach;
  }
  assert.equal(followingBuildingBox({limit,follow,away:FOLLOW_GROWS_OVER_M}).reach,follow);
  assert.equal(followingBuildingBox({limit,follow,away:25000}).reach,follow);
});

test('the box holds the reach round the camera and round the aircraft, wherever the aircraft is from the camera',()=>{
  const limit=site.photo_buildings_m;
  for(const [east,north] of [[0,0],[-3900,-4100],[2500,0],[0,-5700],[800,1900]]){
    const box=followingBuildingBox({limit,follow,away:5000,east,north});
    // the camera is at the origin, the aircraft at (east, north): both must have `reach` of box on every side
    for(const [x,y] of [[0,0],[east,north]]){
      assert.ok(box.toEast-x>=box.reach-1e-9&&box.toWest+x>=box.reach-1e-9,`east-west of ${x}`);
      assert.ok(box.toNorth-y>=box.reach-1e-9&&box.toSouth+y>=box.reach-1e-9,`north-south of ${y}`);
    }
    // and no further than that: the box is the two squares' bounding box
    assert.equal(box.toEast+box.toWest,2*box.reach+Math.abs(east));
    assert.equal(box.toNorth+box.toSouth,2*box.reach+Math.abs(north));
  }
});

test('the small monitor and the pilot standing at the field keep the field\'s own reach, round themselves and the aircraft',()=>{
  const limit=site.photo_buildings_m;
  // the aircraft 4 km to the south-west of the camera, 5 km from the pad
  const box=followingBuildingBox({limit,follow,away:5000,east:-2900,north:-2800,wide:false});
  assert.equal(box.reach,limit);
  assert.deepEqual([box.toEast,box.toWest,box.toNorth,box.toSouth],[limit,limit+2900,limit,limit+2800]);
  // a third of the ground the following reach would keep for the same look
  const wide=followingBuildingBox({limit,follow,away:5000,east:-2900,north:-2800});
  const area=b=>(b.toEast+b.toWest)*(b.toNorth+b.toSouth);
  assert.ok(area(box)<area(wide)/3,`${area(box)/1e6} of ${area(wide)/1e6} km2`);
});

test('VDT asks for following buildings that reach the whole Seoul route from the aircraft\'s side',()=>{
  assert.ok(follow>site.photo_buildings_m,'the following reach is wider than the field\'s');
  assert.match(flight,/site\.update\(range_m=25000, pad_radius_m=6, photo_buildings_follow_m=PHOTO_BUILDINGS_FOLLOW_M\)/);
  // the route's legs: no waypoint is left without buildings because it is far from the pad
  const far=Math.max(...site.missions.vdt_seoul.waypoints.map(w=>Math.hypot(w.north_m,w.east_m)));
  assert.ok(far>site.photo_buildings_m,'the route leaves the field\'s own box');
});

test('the scene tells each view\'s buildings where the aircraft is and whether the view travels with it',()=>{
  const buildings=read('solutions/aam/flight_simulation/ui/drone_buildings.js'),scene=read('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(scene,/this\.buildings\.forEach\(\(layer, i\) => \{\s+layer\.focus = \(\) => this\.dronePosition;/);
  assert.match(scene,/layer\.outside = \(\) => !i && \(this\.view === 'chase' \|\| this\.view === 'top'\);/);
  assert.match(scene,/this\.flyingField = this\.city && !vdt && !site\.deck && !site\.runway;/);
  assert.match(scene,/const travelling = this\.vdt \|\| \(this\.city && state\.distance_m > this\.site\.range_m\);/);
  const travel=scene.indexOf("this.buildings[0].travel(travelling && this.view !== 'ground');"),update=scene.indexOf('layer.update(time, recording, this.terrainPressure, this.monitor.measurement?.p50Ms);');
  assert.ok(travel>0&&update>travel&&update-travel<900,'each frame says which views travel before the buildings are updated');
  assert.match(buildings,/const follow = site\.photo_buildings_follow_m;/);
  assert.match(buildings,/if \(this\.follow\) this\.followAircraft\(\);/);
  // which views take the following reach: a travelling picture, not the monitor and not the standing pilot
  assert.match(scene,/this\.buildings\[1\]\.asMonitor\(!this\.fullResolutionFeed && this\.view !== 'fpv'\);/);
  assert.match(buildings,/get wide\(\) \{\r?\n\s*return this\.everyLevel \? this\.travelling : !this\.small;/);
  assert.match(buildings,/followingBuildingBox\(\{limit: this\.limit, follow: this\.follow, wide, away, east: at\.x, north: at\.y\}\)/);
  // a field without the setting keeps its box on the pad
  assert.match(buildings,/this\.follow = Number\.isFinite\(follow\) && follow > limit \? follow : 0;/);
  // the planes are made east, west, north, south and each keeps its normal's side
  assert.match(buildings,/planes: \[\[1, 0\], \[-1, 0\], \[0, 1\], \[0, -1\]\]/);
  assert.match(buildings,/\[sides\.toWest, sides\.toEast, sides\.toSouth, sides\.toNorth\]\.forEach/);
});

test('VDT draws the KP-2A every other view draws, not the retired September rig',()=>{
  assert.doesNotMatch(flight,/"flight_model\.glb"/);
  // each KP-2A exterior is drawn from its own record's flown model (kp2a_exterior, 2026-12-03)
  assert.match(flight,/model_url=f"\{base\}\/\{visual\['path'\]\}\?v=\{visual\['sha256'\]\[:12\]\}"/);
  assert.match(flight,/visual = asset\["flight_visual"\]/);
});
