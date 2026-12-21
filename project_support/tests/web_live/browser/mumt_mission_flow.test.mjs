// MUMT mission planning: DSS_KU's drawing rules (mission_flow.js) and what the planning page
// draws and saves from them (mumt_planning_studio.js helpers).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GUIDED_MISSION_STEPS,MissionFlow,STAGE_LABELS,areaSelfIntersects,distanceToLineMeters,lineBufferRing,normalizeAreaPoints} from '../../../../user_application/web/domains/mumt/planning/mission_flow.js';
import {documentKind,missionRows,planFeatures,widthPreview} from '../../../../user_application/web/domains/mumt/planning/mumt_planning_studio.js';

const MISSION_TYPES={0:'Not used',1:'협업기동임무',2:'협업수색공격임무',3:'협업경계임무',4:'협업공중부대엄호임무',5:'협업지상부대엄호임무',6:'협업도심수색공격임무',7:'편대비행모드'};
const at=(i,j=0)=>({latitude:38+i*0.01,longitude:127.4+j*0.01});
// Points are kept to 8 decimals, as DSS_KU kept them.
const r=p=>({latitude:Number(p.latitude.toFixed(8)),longitude:Number(p.longitude.toFixed(8))});
function flow(packageType=1){
  let clock=0;
  const f=new MissionFlow({missionTypes:MISSION_TYPES,now:()=>clock});
  f.tick=ms=>{clock+=ms;};
  f.setPackageType(packageType);
  return f;
}
// The 0203 reference: three take-overs, three hand-overs, an RTB, a flight area and a prohibited area.
function reference(f){
  f.begin0203();
  for(let i=0;i<3;i++)f.click(at(i,0));
  for(let i=0;i<3;i++)f.click(at(i,1));
  f.click(at(0,2));f.finish();
  for(const p of [at(0,3),at(0,4),at(1,4)])f.click(p);f.finish();
  for(const p of [at(2,3),at(2,4),at(3,4)])f.click(p);f.finish();
}
const drawLine=(f,points=[at(4,0),at(4,1)])=>{
  for(const p of points.slice(f.activePoints.length?1:0))f.click(p);
  f.widthDown(at(4,0.5));f.widthUp({latitude:at(4,0.5).latitude+0.001,longitude:at(4,0.5).longitude});f.tick(400);
};
const drawArea=(f,from=5)=>{for(const p of [at(from,0),at(from,1),at(from+1,1)])f.click(p);f.finish();};

test('the 0203 reference comes first, in DSS_KU\'s order, and opens the guided missions',()=>{
  const f=flow(1);
  f.begin0203();
  assert.equal(f.stage,'takeover');assert.match(f.instruction,/UAV4, UAV5, UAV6 순서/);
  f.click(at(0));f.click(at(1));
  assert.equal(f.stage,'takeover');assert.equal(f.progress(),'인수 지점 2/3');
  f.click(at(2));assert.equal(f.stage,'handover');
  for(let i=0;i<3;i++)f.click(at(i,1));
  assert.equal(f.stage,'rtb');
  assert.equal(f.finish(),false,'an RTB is needed');assert.match(f.notice,/복귀 지점/);
  f.click(at(0,2));f.finish();assert.equal(f.stage,'flight_area');
  f.click(at(0,3));f.click(at(0,4));
  assert.equal(f.finish(),false);assert.match(f.notice,/점 3개 이상/);
  f.click(at(1,4));f.finish();assert.equal(f.stage,'prohibited_area');assert.equal(f.state.flightAreas.length,1);
  for(const p of [at(2,3),at(2,4),at(3,4)])f.click(p);f.finish();
  assert.ok(f.referenceReady());
  assert.equal(f.stage,'mission_line');assert.match(f.instruction,/작전 유형 1 임무 1\/6 · 협업기동임무 \/ ACP/);
  assert.deepEqual(f.workflow().reference,{status:'완료',state:'done',detail:'인수 3/3 · 인계 3/3 · 복귀 1 · 비행 구역 1 · 금지 구역 1'});
});

test('Type 1: lines get a width dragged out from them, the next line starts where the last ended, and the sequence completes',()=>{
  const f=flow(1);reference(f);
  f.click(at(4,0));f.click(at(4,1));
  assert.equal(f.stage,'width','two points of a guided line go straight to the width');
  f.widthDown(at(4,0.5));
  const width=f.widthAt({latitude:at(4,0.5).latitude+0.001,longitude:at(4,0.5).longitude});
  assert.ok(Math.abs(width-2*111.32)<4,`twice the distance from the line (${width})`);
  f.widthUp({latitude:at(4,0.5).latitude+0.001,longitude:at(4,0.5).longitude});
  assert.equal(f.state.missions.length,1);assert.equal(f.state.missions[0].lineList[0].width,width);
  assert.equal(f.click(at(9,9)),false,'a click right after the width is not a new point');
  f.tick(400);
  // Step 2 carries the last point of step 1 as its start.
  assert.deepEqual(f.activePoints,[r(at(4,1))]);assert.match(f.instruction,/이전 임무 마지막점이 시작점/);
  f.click(at(5,1));assert.equal(f.stage,'width');drawLine(f,[at(4,1),at(5,1)]);
  drawArea(f,6);drawArea(f,8);drawLine(f);drawLine(f);
  assert.equal(f.stage,'mission_complete');assert.equal(f.state.missions.length,6);
  assert.deepEqual(f.state.missions.map(m=>[m.inputMissionType,m.regionType]),GUIDED_MISSION_STEPS[1].map(s=>[s.missionType,s.regionType]));
  assert.equal(f.addMission(),false);assert.match(f.notice,/이미 끝났습니다/);
});

test('Type 2: one to three boundary lines in one mission, as many boundary areas, as many target lines',()=>{
  const f=flow(2);reference(f);
  drawLine(f);f.click(at(5,2));drawLine(f,[at(4,1),at(5,2)]);drawArea(f,6);
  assert.match(f.instruction,/경계지역 선 1\/3/);
  drawLine(f);
  assert.ok(f.choice,'after a boundary line: another one, or on to the areas');
  assert.deepEqual(f.choice.choices.map(c=>c.label),['경계 선 추가 (2/3)','구역 입력으로 진행']);
  f.choose(0);drawLine(f);
  assert.equal(f.state.missions[3].lineList.length,2,'both boundary lines in the one movement mission');
  f.choose(1);
  assert.match(f.instruction,/경계 구역 1\/2/);
  drawArea(f,10);drawArea(f,12);
  assert.equal(f.state.missions[4].areaList.length,2);
  assert.match(f.instruction,/목표지역 선 1\/2/);
  drawLine(f);drawLine(f);
  assert.equal(f.state.missions[5].lineList.length,2);
  drawLine(f);drawLine(f);
  assert.equal(f.stage,'mission_complete');
  assert.deepEqual(f.state.missions.map(m=>[m.inputMissionType,m.regionType]),[[1,3],[1,6],[5,6],[1,7],[3,7],[1,6],[1,3],[1,2]]);
});

test('Type 4: the boundary area asks whether each is a hole, the outer one and then the hole',()=>{
  const f=flow(4);reference(f);
  drawLine(f);drawArea(f,5);drawLine(f);
  for(const p of [at(7,0),at(7,1),at(8,1)])f.click(p);f.finish();
  assert.equal(f.stage,'hole_pick');assert.equal(f.picker.kind,'hole');assert.match(f.instruction,/일반 구역/);
  f.pickHole(false);
  assert.match(f.instruction,/목표지역\(제외 구역\)을 이어서/);
  for(const p of [at(7.2,0.2),at(7.2,0.6),at(7.6,0.6)])f.click(p);f.finish();
  assert.match(f.instruction,/제외 구역을 고르/);
  f.pickHole(true);
  assert.deepEqual(f.state.missions[3].areaList.map(a=>a.isHole),[false,true]);
  drawLine(f);drawLine(f);drawLine(f);
  assert.equal(f.stage,'mission_complete');assert.equal(f.state.missions.length,7);
});

test('without a guided sequence a mission starts with the round type and region pickers',()=>{
  const f=flow(9);reference(f);
  assert.equal(f.stage,'mission_pick');
  f.click(at(5,5));
  assert.equal(f.picker.kind,'type');
  f.click(at(6,6));assert.deepEqual(f.picker.at,r(at(6,6)),'clicking elsewhere moves the picker there');
  assert.equal(f.pickRegion(3),false,'a region is not taken before a type');
  f.pickType(2);assert.equal(f.picker.kind,'region');assert.equal(f.stage,'region_pick');
  f.pickRegion(6);assert.equal(f.stage,'mission_area');assert.deepEqual(f.activePoints,[r(at(6,6))]);
  f.click(at(5,6));f.click(at(6,6));f.finish();
  assert.equal(f.stage,'hole_pick','a search area asks whether it is a hole');
  f.pickHole(false);
  assert.equal(f.state.missions[0].inputMissionType,2);assert.equal(f.stage,'mission_pick');
  f.click(at(1,1));f.pickType(0);f.pickRegion(3);
  assert.equal(f.state.missions[1].inputMissionType,0,'a Not used mission is kept as a placeholder');
  f.click(at(1,1));f.pickType(1);assert.ok(f.cancel());assert.equal(f.stage,'idle');assert.match(f.instruction,/취소/);
});

test('the enemy needs a mission; each target is tied to the chosen one or to the last',()=>{
  const f=flow(1);
  assert.equal(f.startTargets(),false);assert.match(f.notice,/임무를 먼저/);
  reference(f);drawLine(f);
  f.startTargets();assert.equal(f.stage,'target_place');
  f.targetType=3;f.click(at(7,7));
  f.targetMission=1;f.targetType=6;f.click(at(7,8));
  assert.deepEqual(f.state.targets.map(t=>[t.targetID,t.targetType,t.inputMissionID]),[[1,3,1],[2,6,1]]);
  f.finish();assert.notEqual(f.stage,'target_place');
});

test('undo takes back the last input, whatever stage it was in',()=>{
  const f=flow(1);reference(f);
  assert.equal(f.undoLabel,'단계 완료');
  f.undo();
  assert.equal(f.stage,'prohibited_area');assert.equal(f.state.prohibitedAreas.length,0);assert.equal(f.activePoints.length,3);
  f.undo();assert.equal(f.activePoints.length,2);
  while(f.undoStack.length)f.undo();
  assert.equal(f.undo(),false);assert.match(f.notice,/되돌릴 입력이 없습니다/);
});

test('reset keeps the settings; a loaded plan is ready for more',()=>{
  const f=flow(3);reference(f);f.state.refAgl=700;
  f.reset();
  assert.equal(f.stage,'takeover');assert.equal(f.state.takeOver.length,0);assert.equal(f.state.refAgl,700);assert.equal(f.state.packageType,3);
  f.load({packageType:2,missions:[{inputMissionType:1,regionType:3,lineList:[],areaList:[],coordinateList:[]}],takeOver:[at(0)]});
  assert.equal(f.stage,'mission_complete');assert.equal(f.state.packageType,2);assert.deepEqual(f.state.handOver,[]);
});

test('geometry is DSS_KU\'s: corridors around lines, distances, and a bow tie put in order',()=>{
  const ring=lineBufferRing([[127,38],[127.01,38]],200);
  assert.equal(ring.length,5);assert.deepEqual(ring[0],ring.at(-1));
  assert.ok(Math.abs(distanceToLineMeters({latitude:38+100/111320,longitude:127.005},[[127,38],[127.01,38]])-100)<0.5);
  const crossed=[{latitude:0,longitude:0},{latitude:1,longitude:1},{latitude:1,longitude:0},{latitude:0,longitude:1}];
  assert.ok(areaSelfIntersects(crossed));assert.ok(!areaSelfIntersects(normalizeAreaPoints(crossed)));
  assert.equal(lineBufferRing([[127,38]],100),null);
});

test('the page draws the plan in DSS_KU\'s marks and reads which document a file is',()=>{
  const f=flow(1);reference(f);drawLine(f);f.startTargets();f.click(at(9,9));
  const features=planFeatures(f,MISSION_TYPES);
  const kinds=features.reduce((all,feature)=>({...all,[feature.kind]:(all[feature.kind]??0)+1}),{});
  assert.equal(kinds.takeover,3);assert.equal(kinds.handover,3);assert.equal(kinds.rtb,1);assert.equal(kinds.target,1);
  assert.ok(kinds.mission_line_area===1&&kinds.mission_line>=1,'a line is drawn with its corridor');
  assert.ok(features.some(feature=>feature.label==='UAV4 인수')&&features.some(feature=>/^M1 협업기동임무$/.test(feature.label??'')));
  assert.deepEqual(widthPreview(f),{ring:null,line:null},'no corridor preview outside the width stage');
  assert.ok(!features.some(feature=>/^M\d+ [LA]\d+-\d+$/.test(feature.label??'')),'corners are not named one by one');
  const rows=missionRows(f,MISSION_TYPES,{1:'전차'});
  assert.deepEqual(rows.missions.map(m=>[m.no,m.name]),[[1,'협업기동임무']]);
  assert.equal(rows.targets.length,1);assert.equal(rows.targets[0].name,'전차');
  assert.ok(features.some(feature=>feature.kind==='target'&&feature.label==='T1'),'a target is named by its number and kind only');
  assert.equal(documentKind({inputMissionList:[]}),'0201');assert.equal(documentKind({TakeOverInfoList:[]}),'0203');
  assert.equal(documentKind({targetList:[]}),'TargetInfo');assert.equal(documentKind({x:1}),null);
  assert.equal(STAGE_LABELS.width,'선 폭 입력');
});

test('the page is wired: its scene, its routes, the studio entry and the domain',()=>{
  const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
  const studio=read('user_application/web/domains/mumt/planning/mumt_planning_studio.js');
  assert.match(studio,/import\('\/visualization\/mumt_scene\.js'\)/);
  for(const route of ['/api/mumt/catalog','/api/mumt/elevation','/api/mumt/plans','/api/mumt/plans/documents'])assert.ok(studio.includes(route),route);
  const app=read('user_application/web/app.js');
  assert.match(app,/mumt_planning:\(\)=>import\('\.\/domains\/mumt\/planning\/mumt_planning_studio\.js'\)/);
  assert.match(app,/new MumtPlanningStudio\(\{document,window,host\}\)\.start\(\)/);
  const catalog=read('user_application/web/domains/domain_catalog.js');
  assert.match(catalog,/mumt: Object\.freeze\(\{id:'mumt',label:'MUMT',kinds:\[\],sound:false\}\)/);
});

// The page speaks plainly: what DSS_KU showed while it was being built (ICD array names, type=3,
// width=800m, isHole) stays off the screen (2026-11-19 사용자 요청).
const DEV_WORDS=/[A-Za-z]+List\b|\[\]|type=|mission=|width|isHole|RegionType|Hole Area|InputMission|0201|0203/;
test('nothing the page says reads like a log or an ICD dump',()=>{
  for(const [stage,label] of Object.entries(STAGE_LABELS))assert.doesNotMatch(label,DEV_WORDS,stage);
  for(const type of [1,2,3,4,5]){
    const f=flow(type),said=new Set();
    const keep=()=>{said.add(f.instruction);said.add(f.notice);said.add(f.progress());
      const w=f.workflow();said.add(w.reference.detail);said.add(w.missions.detail);};
    f.begin0203();keep();
    for(let i=0;i<3;i++){f.click(at(i,0));keep();}
    for(let i=0;i<3;i++){f.click(at(i,1));keep();}
    f.finish();keep();f.click(at(0,2));keep();f.finish();keep();
    for(const p of [at(0,3),at(0,4),at(1,4)]){f.click(p);keep();}f.finish();keep();
    for(const p of [at(2,3),at(2,4),at(3,4)]){f.click(p);keep();}f.finish();keep();
    f.click(at(4,0));keep();f.click(at(4,1));keep();
    for(const text of said)if(text)assert.doesNotMatch(text,DEV_WORDS,`type ${type}: ${text}`);
  }
});
