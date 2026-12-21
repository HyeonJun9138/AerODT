// How the satellite pointer snap and the trimmed satellite menu are wired in. These lines live
// in files shared with other work in progress, so this test stays with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');

test('hover and click both go through the satellite snap after the UAM one',()=>{
  const globe=read('digital_twin/visualization/web/globe.js');
  assert.match(globe,/import \{pickNearbySatellite\} from '\.\/satellite_picking\.js';/);
  assert.match(globe,/const near=pickNearbyUam\(this\.C,this\.viewer\.scene,position,picked,this\.entityScene,this\.flightLayer\);\s*return pickNearbySatellite\(this\.viewer\.scene,position,near,this\.entityScene\);/);
});

test('the satellite menu offers no name switch: the pointer names a satellite',()=>{
  const app=read('user_application/web/app.js');
  assert.ok(app.includes("items:satellite?[['models','3D 모델']]:[['labels','이름표'],['models','3D 모델']]"));
  // Said on hover over the menu's switch since 2026-11-24, not as a line of small print under it (DESIGN.md 글).
  assert.ok(app.includes('이름은 점에 마우스를 올리면 표시'));
});
