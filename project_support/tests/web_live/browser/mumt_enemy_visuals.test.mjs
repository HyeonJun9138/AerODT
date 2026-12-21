// The MUMT maps' enemy models and weapon effects: which model a run's entry is drawn with, how
// many rounds a launcher shows, which way a launcher turns, when a motor burns, who fires a
// MissionSim strike, and that both layers are wired to them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GROUND_MODELS,JAMMER_VISUALS,MISSION_TARGET_VISUALS,TARGET_VISUALS,THREAT_VISUALS,facing,jitter,roundsShown,trainAngle,visualFor}
  from '../../../../digital_twin/visualization/web/mumt_ground_models.js';
import {WEAPON_LOOKS,motorPhase,seeded} from '../../../../digital_twin/visualization/web/mumt_weapon_effects.js';
import {STRIKE_LOOKS,striker} from '../../../../digital_twin/visualization/web/mumt_run_layer.js';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
const RAD=Math.PI/180;

test('every run type has a model, and a scenario may name another',()=>{
  for(const id of [...Object.values(THREAT_VISUALS),...Object.values(TARGET_VISUALS),...Object.values(JAMMER_VISUALS),...Object.values(MISSION_TARGET_VISUALS)])
    assert.ok(GROUND_MODELS[id],id);
  assert.equal(visualFor('threat',{type:'SAM-A'}),'sam_site_a_like');
  assert.equal(visualFor('target',{type:'LRA',visual:'lra_mrl_like'}),'lra_mrl_like','the scenario names the rocket launcher position');
  assert.equal(visualFor('target',{type:'LRA',visual:'no_such_model'}),'lra_gun_like','an unknown name falls back to the type');
  assert.equal(visualFor('jammer',{kind:'radar',carrier:'ew1'}),null,'a jammer an aircraft carries is the aircraft');
  assert.equal(visualFor('jammer',{kind:'gnss'}),'gnss_jammer_like');
  assert.equal(visualFor('mission_target',{targetType:5}),'aa_gun_like');
});

test('the shipped scenarios and the contract name models the map knows',()=>{
  const contract=read('digital_twin/contracts/mumt_air.py');
  for(const id of contract.matchAll(/'([a-z0-9_]+_like)'/g))assert.ok(GROUND_MODELS[id[1]],id[1]);
  for(const name of ['air_defense_breakthrough','moving_target_hunt']){
    const scenario=JSON.parse(read(`data/simulation/examples/mumt_air/${name}.json`));
    for(const entry of [...scenario.threats,...scenario.targets,...scenario.jammers])
      if(entry.visual)assert.ok(GROUND_MODELS[entry.visual],`${name} ${entry.id} ${entry.visual}`);
  }
});

test('a launcher shows as many rounds as the run has missiles left',()=>{
  assert.equal(roundsShown(8,4),4,'a type A battery of eight rails starts half loaded with the scenario\'s four');
  assert.equal(roundsShown(8,0),0);
  assert.equal(roundsShown(6,12),6);
  assert.equal(roundsShown(2,undefined),2,'no count: all shown');
});

test('a turret turns the short way toward its target, anticlockwise positive',()=>{
  assert.ok(Math.abs(trainAngle(180,180))<1e-12,'on target: no turn');
  assert.ok(Math.abs(trainAngle(90,180)-90*RAD)<1e-12,'east of a south-facing site is a quarter turn to port');
  assert.ok(Math.abs(trainAngle(200,180)+20*RAD)<1e-12,'20 degrees to starboard is negative');
  assert.ok(Math.abs(trainAngle(10,350)+20*RAD)<1e-12,'across north');
});

test('sites face the south they expect the blue side from; a moving launcher faces its road',()=>{
  const site=facing({id:'site_a'},'threat');
  assert.ok(Math.abs(site-180)<=12,`a site faces about south (${site})`);
  assert.equal(facing({id:'site_a'},'threat'),site,'the same every time');
  assert.equal(facing({id:'tel1',heading:35},'target'),35);
  assert.equal(facing({id:'lra',heading:0},'target'),(180+jitter('lra')+360)%360,'a heading of 0 is a target that never moved');
});

test('a motor burns its booster, then its sustainer, then coasts; a bomb never burns',()=>{
  const sa3=WEAPON_LOOKS['SAM-A'];
  assert.equal(motorPhase(sa3,1),'boost');
  assert.equal(motorPhase(sa3,10),'sustain');
  assert.equal(motorPhase(sa3,40),null);
  assert.equal(motorPhase(WEAPON_LOOKS.BOMB,1),null);
  assert.equal(motorPhase(WEAPON_LOOKS['AAM-L'],80),'sustain','a ramjet burns all the way');
  for(const code of ['BOMB','STANDOFF','ARM','AAM-L','AAM-S','SAM-A','SAM-B','SAM-C','SAM-P','AAM-R'])assert.ok(WEAPON_LOOKS[code],code);
  const a=seeded('x'),b=seeded('x');
  assert.deepEqual([a(),a(),a()],[b(),b(),b()],'the same shot throws the same puffs');
});

test('a MissionSim strike comes from the LAH the run names, else the nearest LAH flying',()=>{
  const at=(lat,lon)=>({lat,lon});
  const aircraft=new Map([[1,{id:1,unmanned:false,alive:true,shown:at(38.0,127.4)}],[2,{id:2,unmanned:false,alive:true,shown:at(38.05,127.38)}],
    [4,{id:4,unmanned:true,alive:true,shown:at(38.05,127.383)}],[3,{id:3,unmanned:false,alive:false,shown:at(38.05,127.383)}]]);
  const target={targetID:1,targetType:1,coordinate:{latitude:38.05,longitude:127.383}};
  assert.equal(striker({...target,assignedTo:1},aircraft).id,1,'the attack the run assigned');
  assert.equal(striker({...target,assignedTo:4},aircraft).id,2,'a UAV carries no weapon: the nearest LAH still flying');
  assert.equal(striker({...target,coordinate:{}},new Map()),null);
  assert.equal(STRIKE_LOOKS[2].kind,'ATGM');
  assert.equal(STRIKE_LOOKS[1].kind,'ROCKET70');
});

test('both MUMT maps draw the enemy and the shooting',()=>{
  for(const path of ['digital_twin/visualization/web/mumt_air_layer.js','digital_twin/visualization/web/mumt_run_layer.js']){
    const source=read(path);
    assert.match(source,/import \{MumtGroundModels\} from '\.\/mumt_ground_models\.js'/);
    assert.match(source,/import \{MumtWeaponEffects\} from '\.\/mumt_weapon_effects\.js'/);
    assert.match(source,/this\.weapons\.close\(\);this\.ground\.close\(\);/);
  }
  const ground=read('digital_twin/visualization/web/mumt_ground_models.js');
  assert.match(ground,/modelMatrix:this\.matrix\(item\)/,'a ground-clamped model is made where it stands, never at the Earth\'s centre');
  assert.doesNotMatch(ground,/DEBUG-TEMP/);
  assert.doesNotMatch(read('digital_twin/visualization/web/mumt_weapon_effects.js'),/DEBUG-TEMP/);
});
