// MUMT mission planning: what the planning screen asks for next and what a click, a right
// click or a choice does to the plan. Ported from DSS_KU's mission creation screen
// (modules/info_manage/mission_creation_gui.py, 2026-11-19) with its stages, its guided
// mission sequences per package type, its wording and its undo. Nothing here draws or talks
// to a server: the page shows `stage`, `instruction`, `picker`, `choice` and the plan, and
// hands back what the person did (clicks as {latitude, longitude}).
//
// Stages: 0203 reference first (takeover, handover, rtb, flight_area, prohibited_area), then
// 0201 missions (mission_pick, region_pick, mission_line, width, mission_area, hole_pick), then
// target_place. A package type with a guided sequence (all five) gives the missions in the
// order of the 0201 contract; the person only draws them.
export const STAGE_LABELS=Object.freeze({
  idle:'대기',
  takeover:'UAV 인수 지점',handover:'UAV 인계 지점',rtb:'복귀 지점',
  flight_area:'비행 구역',prohibited_area:'비행 금지 구역',
  mission_pick:'임무 유형 선택',region_pick:'지역 유형 선택',
  mission_line:'임무 선 입력',mission_area:'임무 구역 입력',hole_pick:'구역 종류 선택',
  target_place:'적 배치',mission_complete:'임무 입력 완료',width:'선 폭 입력',
});
export const REFERENCE_STAGES=new Set(['takeover','handover','rtb','flight_area','prohibited_area']);
export const MISSION_STAGES=new Set(['mission_pick','region_pick','mission_line','mission_area','hole_pick','width']);
const DRAWING_STAGES=new Set(['mission_pick','target_place','takeover','handover','rtb','mission_line','flight_area','prohibited_area','mission_area']);
const AREA_STAGES=new Set(['flight_area','prohibited_area','mission_area']);
const UNDO_LIMIT=80;
const LINE='점 2개를 찍으면 선 폭 입력으로 넘어갑니다.';
const CARRY='이전 임무 마지막점이 시작점입니다. 점 1개를 더 찍으면 선 폭 입력으로 넘어갑니다.';
const AREA='점을 3개 이상 찍고 우클릭으로 완료합니다.';
const step=(missionType,regionType,shape,label,detail,extra={})=>
  Object.freeze({missionType,regionType,shape,label,detail,...(shape==='line'?{requiredPoints:2}:{}),...extra});
// The 0201 contract per package type (DSS_KU docs/reference/임무타입별 구현 상태.txt, 2026-07-09).
export const GUIDED_MISSION_STEPS=Object.freeze({
  1:[step(1,3,'line','협업기동임무 / ACP',LINE),step(1,4,'line','협업기동임무 / 공격대기지역',CARRY,{carryLast:true}),
    step(2,4,'area','협업수색공격임무 / 공격대기지역',AREA),step(2,6,'area','협업수색공격임무 / 목표지역',AREA),
    step(1,3,'line','협업기동임무 / ACP',LINE),step(1,2,'line','협업기동임무 / 통제권변경지역',LINE)],
  2:[step(1,3,'line','협업기동임무 / ACP',LINE),step(1,6,'line','협업기동임무 / 목표지역',CARRY,{carryLast:true}),
    step(5,6,'area','협업지상부대엄호임무 / 목표지역',AREA),
    step(1,7,'line','협업기동임무 / 경계지역','경계지역 선을 1~3개 입력합니다. 선마다 점 2개를 찍고 폭을 정합니다.',{mode:'package2_boundary_line'}),
    step(3,7,'area','협업경계임무 / 경계지역','앞에서 입력한 경계지역 선 개수만큼 구역을 입력합니다.',{mode:'package2_boundary_area'}),
    step(1,6,'line','협업기동임무 / 목표지역','경계지역 선 개수만큼 목표지역 선을 입력합니다. 선마다 점 2개를 찍고 폭을 정합니다.',{mode:'package2_target_line'}),
    step(1,3,'line','협업기동임무 / ACP',LINE),step(1,2,'line','협업기동임무 / 통제권변경지역',LINE)],
  3:[step(1,8,'line','협업기동임무 / 탑재지대',LINE),step(1,3,'line','협업기동임무 / ACP',CARRY,{carryLast:true}),
    step(1,9,'line','협업기동임무 / 착륙지대',CARRY,{carryLast:true}),step(4,9,'area','협업공중부대엄호임무 / 착륙지대',AREA),
    step(1,7,'line','협업기동임무 / 경계지역','경계지역 선을 1~3개 입력합니다. 선마다 점 2개를 찍고 폭을 정합니다.',{mode:'package3_boundary_line'}),
    step(3,7,'area','협업경계임무 / 경계지역','앞에서 입력한 경계지역 선 개수만큼 구역을 입력합니다.',{mode:'package3_boundary_area'}),
    step(1,9,'line','협업기동임무 / 착륙지대','경계지역 선 개수만큼 착륙지대 선을 입력합니다. 선마다 점 2개를 찍고 폭을 정합니다.',{mode:'package3_target_line'}),
    step(1,3,'line','협업기동임무 / ACP',LINE),step(1,2,'line','협업기동임무 / 통제권변경지역',LINE)],
  4:[step(1,4,'line','협업기동임무 / 공격대기지역',LINE),step(2,4,'area','협업수색공격임무 / 공격대기지역',AREA),
    step(1,7,'line','협업기동임무 / 경계지역',LINE),
    step(3,7,'area','협업경계임무 / 경계지역','경계지역 바깥 구역과 안쪽 목표지역(제외 구역)을 순서대로 입력합니다.',{mode:'package4_boundary_area',forceHoleChoice:true}),
    step(1,4,'line','협업기동임무 / 공격대기지역',LINE),step(1,3,'line','협업기동임무 / ACP',LINE),
    step(1,2,'line','협업기동임무 / 통제권변경지역',LINE)],
  5:[step(1,4,'line','협업기동임무 / 공격대기지역',LINE),step(2,4,'area','협업수색공격임무 / 공격대기지역',AREA),
    step(1,11,'line','협업기동임무 / 도서지역',LINE),step(6,11,'area','협업도심수색공격임무 / 도서지역',AREA),
    step(1,4,'line','협업기동임무 / 공격대기지역',LINE),step(1,3,'line','협업기동임무 / ACP',LINE),
    step(1,2,'line','협업기동임무 / 통제권변경지역',LINE)],
});

const clone=value=>value===undefined?null:JSON.parse(JSON.stringify(value));
export const roundPoint=point=>({latitude:Number(Number(point.latitude).toFixed(8)),longitude:Number(Number(point.longitude).toFixed(8))});

// ---- geometry on a local flat projection, as DSS_KU drew it
const R=6378137,RAD=Math.PI/180;
const asXY=(coord,origin)=>({x:(coord[0]-origin[0])*RAD*Math.cos(origin[1]*RAD)*R,y:(coord[1]-origin[1])*RAD*R});
const fromXY=(p,origin)=>[origin[0]+p.x/(RAD*(Math.cos(origin[1]*RAD)||1)*R),origin[1]+p.y/(RAD*R)];
export const pointCoord=p=>[Number(p.longitude),Number(p.latitude)];
export function centerCoord(points){
  if(!points?.length)return null;
  let lon=0,lat=0;for(const p of points){lon+=Number(p.longitude||0);lat+=Number(p.latitude||0);}
  return [lon/points.length,lat/points.length];
}
export function lineCenterCoord(points){
  if(!points?.length)return null;
  if(points.length===1)return pointCoord(points[0]);
  const mid=Math.floor((points.length-1)/2),a=points[mid],b=points[mid+1]??a;
  return [(Number(a.longitude)+Number(b.longitude))/2,(Number(a.latitude)+Number(b.latitude))/2];
}
// The corridor a line of the given full width covers, as a closed ring of [lon, lat].
export function lineBufferRing(line,fullWidth){
  if(!line||line.length<2||!Number.isFinite(fullWidth)||fullWidth<=0)return null;
  const half=Math.max(.5,Math.min(25000,fullWidth/2)),origin=line[0],points=line.map(c=>asXY(c,origin));
  const normals=[];
  for(let i=0;i<points.length-1;i++){
    const dx=points[i+1].x-points[i].x,dy=points[i+1].y-points[i].y,len=Math.hypot(dx,dy);
    normals.push(len?{x:-dy/len,y:dx/len}:{x:0,y:0});
  }
  const left=[],right=[];
  for(let i=0;i<points.length;i++){
    const prev=normals[Math.max(0,i-1)]??{x:0,y:0},next=normals[Math.min(normals.length-1,i)]??prev;
    let nx=prev.x+next.x,ny=prev.y+next.y;const n=Math.hypot(nx,ny);
    if(n<1e-6){nx=next.x||prev.x;ny=next.y||prev.y;}else{nx/=n;ny/=n;}
    left.push({x:points[i].x+nx*half,y:points[i].y+ny*half});right.push({x:points[i].x-nx*half,y:points[i].y-ny*half});
  }
  const ring=left.concat(right.reverse()).map(p=>fromXY(p,origin));
  if(ring.length<4)return null;
  ring.push(ring[0]);return ring;
}
export function distanceToLineMeters(point,line){
  if(!line||line.length<2)return 0;
  const origin=line[0],p=asXY(pointCoord(point),origin);let best=Infinity;
  for(let i=0;i<line.length-1;i++){
    const a=asXY(line[i],origin),b=asXY(line[i+1],origin),vx=b.x-a.x,vy=b.y-a.y,wx=p.x-a.x,wy=p.y-a.y,len2=vx*vx+vy*vy;
    const t=Math.max(0,Math.min(1,len2?(wx*vx+wy*vy)/len2:0));
    best=Math.min(best,Math.hypot(p.x-(a.x+t*vx),p.y-(a.y+t*vy)));
  }
  return Number.isFinite(best)?best:0;
}
export function areaSelfIntersects(points){
  if(!points||points.length<4)return false;
  const center=centerCoord(points)??pointCoord(points[0]),c=points.map(p=>asXY(pointCoord(p),center));
  const orient=(a,b,d)=>(b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x);
  const crosses=(a,b,d,e)=>orient(a,b,d)*orient(a,b,e)< -1e-9&&orient(d,e,a)*orient(d,e,b)< -1e-9;
  for(let i=0;i<c.length;i++){
    const i2=(i+1)%c.length;
    for(let j=i+1;j<c.length;j++){
      const j2=(j+1)%c.length;
      if(i2===j||j2===i||(i===0&&j2===0))continue;
      if(crosses(c[i],c[i2],c[j],c[j2]))return true;
    }
  }
  return false;
}
export function normalizeAreaPoints(points){
  const clean=(points??[]).filter(p=>p&&Number.isFinite(Number(p.latitude))&&Number.isFinite(Number(p.longitude)));
  if(clean.length<3||!areaSelfIntersects(clean))return clean.slice();
  const center=centerCoord(clean)??pointCoord(clean[0]);
  return clean.slice().sort((a,b)=>{const pa=asXY(pointCoord(a),center),pb=asXY(pointCoord(b),center);return Math.atan2(pa.y,pa.x)-Math.atan2(pb.y,pb.x);});
}

export function emptyPlan(){
  return {packageID:null,packageType:1,takeOver:[],handOver:[],rtb:[],flightAreas:[],prohibitedAreas:[],missions:[],targets:[],
    guidedMeta:{},demEnabled:true,refAgl:1000,missionAlt:0,areaLower:0,areaUpper:5000};
}

export class MissionFlow{
  constructor({missionTypes={},now=()=>Date.now(),onChange=()=>{}}={}){
    Object.assign(this,{missionTypes,now,onChange});
    this.state=emptyPlan();
    this.stage='idle';this.instruction='';this.notice='';
    this.activePoints=[];this.activeMission=null;
    this.pendingMissionPoint=null;this.pendingRegionMissionType=null;this.pendingRegionPoint=null;
    this.widthLine=[];this.widthValue=0;this.widthDragging=false;
    this.picker=null;this.choice=null;this.choiceActions=[];
    this.undoStack=[];this.suppressClickUntil=0;
    this.targetType=1;this.targetMission=0;
  }
  missionName(type){return this.missionTypes[type]||`유형 ${type}`;}
  // ---- what the screen shows
  get packageType(){return Number(this.state.packageType||1);}
  setPackageType(value){this.state.packageType=Number(value)||1;this.changed();}
  referenceStarted(){
    const s=this.state;
    return Boolean(s.takeOver.length||s.handOver.length||s.rtb.length||s.flightAreas.length||s.prohibitedAreas.length||REFERENCE_STAGES.has(this.stage));
  }
  referenceReady(){
    const s=this.state;
    return s.takeOver.length>=3&&s.handOver.length>=3&&s.rtb.length>0&&s.flightAreas.length>0&&s.prohibitedAreas.length>0;
  }
  missionStarted(){return Boolean(this.state.missions.length||this.activeMission||MISSION_STAGES.has(this.stage));}
  workflow(){
    const s=this.state,done=this.referenceReady(),active=REFERENCE_STAGES.has(this.stage);
    const reference={status:done?'완료':active?'입력중':this.referenceStarted()?'부분 입력':'미시작',state:done?'done':active?'active':'',
      detail:`인수 ${Math.min(s.takeOver.length,3)}/3 · 인계 ${Math.min(s.handOver.length,3)}/3 · 복귀 ${s.rtb.length} · 비행 구역 ${s.flightAreas.length} · 금지 구역 ${s.prohibitedAreas.length}`};
    const missionActive=MISSION_STAGES.has(this.stage);
    const name=this.activeMission?this.missionName(this.activeMission.inputMissionType)
      :this.pendingRegionMissionType!==null?this.missionName(this.pendingRegionMissionType):'';
    const missions={status:missionActive?'입력중':s.missions.length?'작성됨':'미시작',state:missionActive?'active':s.missions.length?'done':'',
      detail:missionActive?`${name||'임무 유형 선택 중'} · 현재 점 ${this.activePoints.length}개 · 저장된 임무 ${s.missions.length}개`
        :`저장된 임무 ${s.missions.length}개${done?' · 임무 추가 가능':' · 기준 정보를 먼저 완료'}`};
    return {reference,missions};
  }
  progress(){
    const s=this.state,n=this.activePoints.length;
    switch(this.stage){
      case 'takeover':return `인수 지점 ${s.takeOver.length}/3`;
      case 'handover':return `인계 지점 ${s.handOver.length}/3`;
      case 'rtb':return `복귀 지점 ${s.rtb.length}개`;
      case 'flight_area':return `점 ${n}개`;
      case 'prohibited_area':return `점 ${n}개`;
      case 'region_pick':return '지역 유형 선택 중';
      case 'mission_line':return `점 ${n}개`;
      case 'mission_area':return `점 ${n}개`;
      case 'hole_pick':return '구역 종류 선택 중';
      case 'target_place':return `TargetInfo: ${s.targets.length}개`;
      case 'mission_complete':return `임무 ${s.missions.length}개 완료`;
      case 'width':return `폭 ${this.widthValue||0} m`;
      default:return `임무 ${s.missions.length}개`;
    }
  }
  sequence(){
    const steps=this.guidedSteps();
    if(!steps)return null;
    const next=this.currentGuidedStep();
    return {total:steps.length,next,index:next?next.stepIndex+1:steps.length};
  }
  // ---- undo
  snapshot(label){
    return {label:label||'입력',state:clone(this.state),stage:this.stage,activePoints:clone(this.activePoints),activeMission:clone(this.activeMission),
      pendingMissionPoint:clone(this.pendingMissionPoint),pendingRegionMissionType:this.pendingRegionMissionType,
      pendingRegionPoint:clone(this.pendingRegionPoint),widthLine:clone(this.widthLine),widthValue:Number(this.widthValue||0)};
  }
  pushUndo(label){this.undoStack.push(this.snapshot(label));if(this.undoStack.length>UNDO_LIMIT)this.undoStack.shift();}
  get undoLabel(){return this.undoStack.at(-1)?.label??null;}
  undo(){
    const snap=this.undoStack.pop();
    if(!snap)return this.notify('되돌릴 입력이 없습니다.');
    this.state=clone(snap.state)??emptyPlan();this.stage=snap.stage||'idle';
    this.activePoints=clone(snap.activePoints)??[];this.activeMission=clone(snap.activeMission);
    this.pendingMissionPoint=clone(snap.pendingMissionPoint);this.pendingRegionMissionType=snap.pendingRegionMissionType;
    this.pendingRegionPoint=clone(snap.pendingRegionPoint);this.widthLine=clone(snap.widthLine)??[];this.widthValue=Number(snap.widthValue||0);
    this.widthDragging=false;this.choice=null;this.picker=null;
    this.say(`되돌림: ${snap.label}`);
    return true;
  }
  // ---- talking. `revision` counts changes of the plan and of what is being drawn; dragging a
  // width out changes only the width, so a view can redraw just the corridor.
  changed(kind='plan'){if(kind!=='width')this.revision=(this.revision??0)+1;this.onChange(this,kind);}
  say(text){this.instruction=text;this.changed();return true;}
  notify(text){this.notice=text;this.say(text);return false;}
  setStage(next,text){
    this.stage=next;this.choice=null;this.picker=null;
    if(next!=='width'){this.widthValue=0;}
    return this.say(text);
  }
  // ---- 0203
  begin0203(text){
    const s=this.state;
    s.takeOver=[];s.handOver=[];s.rtb=[];s.flightAreas=[];s.prohibitedAreas=[];s.guidedMeta={};
    this.activePoints=[];this.activeMission=null;this.pendingRegionMissionType=null;this.pendingRegionPoint=null;
    this.setStage('takeover',text||'UAV 인수 지점 3개를 찍으세요. UAV4, UAV5, UAV6 순서.');
  }
  finalizeReferenceArea(prohibited){
    if(this.activePoints.length<3)return this.notify('영역은 점 3개 이상 필요합니다.');
    const area=normalizeAreaPoints(this.activePoints);
    this.activePoints=[];
    if(prohibited){
      this.state.prohibitedAreas.push(area);
      return this.startNextMissionInput('기준 정보 입력 완료. 지도에서 첫 임무 시작 위치를 클릭하세요.');
    }
    this.state.flightAreas.push(area);
    return this.setStage('prohibited_area','비행 금지 구역을 그리세요. 점을 찍고 우클릭으로 완료합니다.');
  }
  // ---- 0201
  guidedSteps(){return GUIDED_MISSION_STEPS[this.packageType]??null;}
  guidedMeta(){if(!this.state.guidedMeta||typeof this.state.guidedMeta!=='object')this.state.guidedMeta={};return this.state.guidedMeta;}
  missionAt(index,type,region){const m=this.state.missions[index];return m&&m.inputMissionType===type&&m.regionType===region?m:null;}
  ensureMissionAt(index,type,region){
    let mission=this.missionAt(index,type,region);
    if(!mission){
      mission={inputMissionType:type,regionType:region,areaList:[],lineList:[],coordinateList:[]};
      if(this.state.missions.length<=index)this.state.missions.push(mission);else this.state.missions.splice(index,0,mission);
    }
    for(const key of ['areaList','lineList','coordinateList'])if(!Array.isArray(mission[key]))mission[key]=[];
    return mission;
  }
  // Package 2 and 3: one to three boundary lines, as many boundary areas, as many lines after them.
  repeatedStep(steps,base,keys){
    const count=this.state.missions.length,meta=this.guidedMeta();
    const lineMission=this.missionAt(base,1,7),areaMission=this.missionAt(base+1,3,7),afterMission=this.missionAt(base+2,1,keys.afterRegion);
    const lines=lineMission?.lineList?.length??0;
    if(lines>=3)meta[keys.lineDone]=true;
    if(!meta[keys.lineDone]){
      const next=Math.min(lines+1,3);
      return {...steps[base],stepIndex:base,repeatIndex:next,repeatTotal:3,detail:`경계지역 선 ${next}/3을 입력합니다. 점 2개를 찍고 폭을 정합니다.`};
    }
    const total=Math.max(1,Math.min(3,lines)),areas=areaMission?.areaList?.length??0;
    if(areas>=total)meta[keys.areaDone]=true;
    if(areas<total){
      const next=areas+1;
      return {...steps[base+1],stepIndex:base+1,repeatIndex:next,repeatTotal:total,
        detail:`경계지역 선 ${total}개와 순서대로 짝지을 경계 구역 ${next}/${total}을 입력합니다. 점을 3개 이상 찍고 우클릭으로 완료합니다.`};
    }
    const after=afterMission?.lineList?.length??0;
    if(after<total){
      const next=after+1;
      return {...steps[base+2],stepIndex:base+2,repeatIndex:next,repeatTotal:total,
        detail:`경계지역 선 ${total}개에 맞춰 ${keys.afterLabel} 선 ${next}/${total}을 입력합니다. 점 2개를 찍고 폭을 정합니다.`};
    }
    const nextIndex=base+3+Math.max(0,count-(base+3));
    return steps[nextIndex]?{...steps[nextIndex],stepIndex:nextIndex}:null;
  }
  package4Areas(){return this.missionAt(3,3,7)?.areaList??[];}
  currentGuidedStep(){
    const steps=this.guidedSteps();
    if(!steps)return null;
    const count=this.state.missions.length,type=this.packageType;
    if(type===2){
      if(count<3)return steps[count]?{...steps[count],stepIndex:count}:null;
      return this.repeatedStep(steps,3,{lineDone:'package2BoundaryLineDone',areaDone:'package2BoundaryDone',afterRegion:6,afterLabel:'목표지역'});
    }
    if(type===3){
      if(count<4)return steps[count]?{...steps[count],stepIndex:count}:null;
      return this.repeatedStep(steps,4,{lineDone:'package3BoundaryLineDone',areaDone:'package3BoundaryDone',afterRegion:9,afterLabel:'착륙지대'});
    }
    if(type===4){
      if(count<3)return steps[count]?{...steps[count],stepIndex:count}:null;
      const areas=this.package4Areas(),outer=areas.some(a=>a&&!a.isHole),hole=areas.some(a=>a&&a.isHole);
      if(!outer||!hole){
        const expectHole=outer&&!hole;
        return {...steps[3],stepIndex:3,repeatIndex:expectHole?2:1,repeatTotal:2,expectedHole:expectHole,
          detail:expectHole?'목표지역으로 쓸 안쪽 구역을 입력하고 제외 구역을 고릅니다.':'경계지역 바깥 구역을 입력하고 일반 구역을 고릅니다.'};
      }
      this.guidedMeta().package4BoundaryDone=true;
      const nextIndex=4+Math.max(0,count-4);
      return steps[nextIndex]?{...steps[nextIndex],stepIndex:nextIndex}:null;
    }
    return steps[count]?{...steps[count],stepIndex:count}:null;
  }
  guidedStepTitle(step){
    const repeat=step.repeatTotal?` (${step.repeatIndex}/${step.repeatTotal})`:'';
    return `작전 유형 ${this.packageType} 임무 ${step.stepIndex+1}/${this.guidedSteps().length}${repeat} · ${step.label}`;
  }
  lastMissionPoint(){
    const mission=this.state.missions.at(-1);
    if(!mission)return null;
    const line=mission.lineList?.at(-1)?.points,area=mission.areaList?.at(-1)?.points,coords=mission.coordinateList;
    const points=line?.length?line:area?.length?area:coords;
    return points?.length?{...points.at(-1)}:null;
  }
  startGuidedMissionInput(text){
    const guided=this.currentGuidedStep();
    this.activePoints=[];this.activeMission=null;this.pendingRegionMissionType=null;this.pendingRegionPoint=null;
    if(!guided)return this.setStage('mission_complete',text||`작전 유형 ${this.packageType}의 임무 입력이 끝났습니다. 저장하거나 적을 배치하세요.`);
    if(guided.carryLast){
      const last=this.lastMissionPoint();
      if(!last)return this.notify('이전 임무의 마지막 점을 찾을 수 없어 다음 임무를 시작할 수 없습니다.');
      this.activePoints=[last];
    }
    this.activeMission={inputMissionType:guided.missionType,regionType:guided.regionType,guided:true,guidedStepIndex:guided.stepIndex,
      guidedMode:guided.mode||'',forceHoleChoice:Boolean(guided.forceHoleChoice),expectedHole:typeof guided.expectedHole==='boolean'?guided.expectedHole:null};
    const prefix=text?`${text} `:'';
    return this.setStage(guided.shape==='line'?'mission_line':'mission_area',`${prefix}${this.guidedStepTitle(guided)}: ${guided.detail}`);
  }
  startNextMissionInput(text){
    if(this.guidedSteps())return this.startGuidedMissionInput(text);
    this.activePoints=[];this.activeMission=null;this.pendingRegionMissionType=null;this.pendingRegionPoint=null;
    return this.setStage('mission_pick',text||'다음 임무 시작 위치를 클릭한 뒤 임무 유형을 고르세요.');
  }
  finishGuidedMission(text){return this.guidedSteps()?this.startGuidedMissionInput(text):this.startNextMissionInput(text);}
  addMission(){
    if(!this.referenceReady())return this.notify("기준 정보를 먼저 완료하세요. 기준 정보가 '완료'가 되면 임무를 추가할 수 있습니다.");
    if(this.guidedSteps()){
      if(MISSION_STAGES.has(this.stage))return this.notify('이 작전 유형은 임무 순서가 정해져 있습니다. 진행 중인 단계를 먼저 끝내세요.');
      if(!this.currentGuidedStep())return this.notify(`작전 유형 ${this.packageType}의 임무 입력이 이미 끝났습니다.`);
      return this.startGuidedMissionInput('현재 작전 타입은 고정 임무 시퀀스를 따릅니다.');
    }
    if(!['idle','mission_pick','target_place'].includes(this.stage))return this.notify('현재 입력 단계를 완료한 뒤 임무를 추가하세요.');
    return this.startNextMissionInput('지도에서 임무 시작 위치를 클릭한 뒤 임무 유형을 고르세요.');
  }
  // ---- the pickers
  showTypePicker(point){
    this.pendingMissionPoint=point;this.activePoints=[point];
    this.picker={kind:'type',at:point};
    this.say('임무 유형을 고르세요. 고른 위치는 흰 점으로 표시됩니다.');
  }
  pickType(type){
    if(this.picker?.kind!=='type'||!this.pendingMissionPoint)return false;
    const at=this.pendingMissionPoint;
    this.pendingRegionMissionType=type;this.pendingRegionPoint=at;this.activePoints=[at];
    this.stage='region_pick';this.choice=null;
    this.picker={kind:'region',at};
    this.say(`${this.missionTypes[type]||'선택 임무'}: 지역 유형을 고르세요.`);
    return true;
  }
  pickRegion(region){
    if(this.picker?.kind!=='region'||this.pendingRegionMissionType===null)return false;
    const type=this.pendingRegionMissionType,at=this.pendingRegionPoint;
    this.picker=null;
    if(!Number.isFinite(region))return this.setStage('idle','임무 추가가 취소되었습니다.');
    this.activePoints=[at];this.activeMission={inputMissionType:type,regionType:region};
    this.pendingRegionMissionType=null;this.pendingRegionPoint=null;
    if(type===0){
      this.state.missions.push({inputMissionType:0,regionType:region,lineList:[],areaList:[],coordinateList:[]});
      this.activePoints=[];this.activeMission=null;
      return this.startNextMissionInput('Not used 임무가 추가되었습니다. 다음 임무 시작 위치를 클릭하세요.');
    }
    if(type===1||type===7)return this.setStage('mission_line',`${this.missionTypes[type]}: 선의 점을 찍고 우클릭한 뒤 폭을 끌어 정하세요.`);
    return this.setStage('mission_area',`${this.missionTypes[type]}: 구역의 점을 찍고 우클릭으로 완료합니다.`);
  }
  showHolePicker(){
    this.stage='hole_pick';
    this.picker={kind:'hole',at:this.activePoints.at(-1)??null};
    const expected=this.activeMission?.expectedHole??null;
    this.say(expected===true?'목표지역은 제외 구역을 고르세요.':expected===false?'경계지역 바깥은 일반 구역을 고르세요.'
      :'구역 종류를 고르세요. 일반 구역 또는 제외 구역을 고르면 저장됩니다.');
  }
  pickHole(isHole){
    if(this.picker?.kind!=='hole')return false;
    this.pushUndo('구역 종류 선택');
    this.picker=null;
    return this.completeMissionArea(Boolean(isHole));
  }
  // ---- areas and lines
  finalizeMissionArea(){
    if(!this.activeMission||this.activePoints.length<3)return this.notify('구역은 점 3개 이상이 필요합니다.');
    if(this.activeMission.guided&&this.activeMission.forceHoleChoice)return this.showHolePicker();
    if(this.activeMission.guided)return this.completeMissionArea(false);
    if(this.activeMission.inputMissionType===2||this.activeMission.inputMissionType===3)return this.showHolePicker();
    return this.completeMissionArea(false);
  }
  completeMissionArea(isHole){
    const mission=this.activeMission,guided=Boolean(mission?.guided),area=normalizeAreaPoints(this.activePoints),type=this.packageType;
    this.picker=null;
    if(guided&&type===2&&mission.guidedMode==='package2_boundary_area')return this.completeBoundaryArea(3,4,'package2BoundaryDone',area,isHole);
    if(guided&&type===3&&mission.guidedMode==='package3_boundary_area')return this.completeBoundaryArea(4,5,'package3BoundaryDone',area,isHole);
    if(guided&&type===4&&mission.guidedMode==='package4_boundary_area')return this.completePackage4Area(area,isHole);
    this.state.missions.push({inputMissionType:mission.inputMissionType,regionType:mission.regionType,areaList:[{isHole,points:area}],lineList:[],coordinateList:[]});
    this.activePoints=[];this.activeMission=null;
    if(guided)return this.finishGuidedMission('임무 구역 추가 완료.');
    return this.startNextMissionInput('임무 구역 추가 완료. 다음 임무 시작 위치를 클릭하세요.');
  }
  completeBoundaryArea(lineIndex,areaIndex,doneKey,area,isHole){
    const total=Math.max(1,Math.min(3,this.missionAt(lineIndex,1,7)?.lineList?.length??0));
    const mission=this.ensureMissionAt(areaIndex,3,7);
    mission.areaList.push({isHole:Boolean(isHole),points:area});
    this.activePoints=[];this.activeMission=null;
    const count=mission.areaList.length;
    if(count<total)return this.startGuidedMissionInput(`경계 구역 ${count}/${total} 저장 완료.`);
    this.guidedMeta()[doneKey]=true;
    return this.finishGuidedMission(`경계 구역 ${count}/${total} 저장 완료.`);
  }
  completePackage4Area(area,isHole){
    this.ensureMissionAt(3,3,7).areaList.push({isHole:Boolean(isHole),points:area});
    this.activePoints=[];this.activeMission=null;
    const areas=this.package4Areas(),outer=areas.some(a=>a&&!a.isHole),hole=areas.some(a=>a&&a.isHole);
    if(!outer)return this.startGuidedMissionInput('목표지역(제외 구역) 저장 완료. 경계지역 바깥 구역을 이어서 입력하세요.');
    if(!hole)return this.startGuidedMissionInput('경계지역 바깥 구역 저장 완료. 목표지역(제외 구역)을 이어서 입력하세요.');
    this.guidedMeta().package4BoundaryDone=true;
    return this.finishGuidedMission('경계지역 바깥 구역과 목표지역 저장 완료.');
  }
  beginWidth(){
    if(!this.activeMission||this.activePoints.length<2)return this.notify('선은 점 2개 이상이 필요합니다.');
    this.widthLine=this.activePoints.map(pointCoord);this.widthValue=0;
    this.stage='width';this.choice=null;
    this.say('마우스로 중심선에서 바깥쪽으로 드래그하세요. 좌우 폭 영역이 실시간으로 표시됩니다.');
    return true;
  }
  // The pointer during the width stage: the full width is twice its distance from the line.
  widthAt(point){
    if(this.stage!=='width')return this.widthValue;
    const half=Math.max(1,Math.round(distanceToLineMeters(point,this.widthLine)));
    this.widthValue=Math.max(2,Math.min(50000,half*2));
    this.changed('width');
    return this.widthValue;
  }
  widthDown(point){if(this.stage!=='width')return false;this.widthDragging=true;this.widthAt(point);return true;}
  widthUp(point){
    if(this.stage!=='width'||!this.widthDragging)return false;
    this.widthDragging=false;this.widthAt(point);
    this.pushUndo('폭 확정');
    return this.finishWidth(this.widthValue);
  }
  finishWidth(width){
    const mission=this.activeMission,guided=Boolean(mission?.guided),type=this.packageType,mode=mission?.guidedMode;
    const line={width,points:this.activePoints.slice()};
    const done=()=>{this.activePoints=[];this.activeMission=null;this.widthLine=[];this.suppressClickUntil=this.now()+350;};
    if(guided&&type===2&&mode==='package2_boundary_line')return this.completeBoundaryLine(3,'package2BoundaryLineDone',line,done);
    if(guided&&type===2&&mode==='package2_target_line')return this.completeAfterLine(3,4,5,6,'목표지역',line,done);
    if(guided&&type===3&&mode==='package3_boundary_line')return this.completeBoundaryLine(4,'package3BoundaryLineDone',line,done);
    if(guided&&type===3&&mode==='package3_target_line')return this.completeAfterLine(4,5,6,9,'착륙지대',line,done);
    this.state.missions.push({inputMissionType:mission.inputMissionType,regionType:mission.regionType,lineList:[line],areaList:[],coordinateList:[]});
    done();
    if(guided)return this.finishGuidedMission(`임무 선 추가 완료(폭 ${width} m).`);
    return this.startNextMissionInput(`임무 선 추가 완료(폭 ${width} m). 다음 임무 시작 위치를 클릭하세요.`);
  }
  completeBoundaryLine(index,doneKey,line,done){
    const mission=this.ensureMissionAt(index,1,7);
    mission.lineList.push(line);done();
    const count=mission.lineList.length;
    if(count>=3){this.guidedMeta()[doneKey]=true;return this.finishGuidedMission(`경계지역 선 ${count}/3 저장 완료.`);}
    // Another boundary line, or on to the areas: the person decides.
    this.stage='mission_complete';this.picker=null;this.widthValue=0;
    this.choice={title:'경계지역 선 입력',detail:`경계 선 ${count}개가 같은 협업기동임무에 들어갑니다.`,
      choices:[{label:`경계 선 추가 (${count+1}/3)`},{label:'구역 입력으로 진행',secondary:true}]};
    this.choiceActions=[
      ()=>{this.choice=null;this.guidedMeta()[doneKey]=false;return this.startGuidedMissionInput(`경계 선 ${count+1}/3 입력을 시작합니다.`);},
      ()=>{this.pushUndo('경계 선 입력 종료');this.guidedMeta()[doneKey]=true;this.choice=null;
        return this.startGuidedMissionInput(`경계 선 ${count}개에 맞춰 경계 구역 입력을 시작합니다.`);},
    ];
    this.say(`경계지역 선 ${count}/3 저장 완료. 경계 선을 더 추가하거나 경계 구역 입력으로 진행하세요.`);
    return true;
  }
  completeAfterLine(lineIndex,areaIndex,afterIndex,afterRegion,label,line,done){
    const lines=this.missionAt(lineIndex,1,7)?.lineList?.length??0,areas=this.missionAt(areaIndex,3,7)?.areaList?.length??0;
    const total=Math.max(1,Math.min(3,lines||areas));
    const mission=this.ensureMissionAt(afterIndex,1,afterRegion);
    mission.lineList.push(line);done();
    const count=mission.lineList.length;
    if(count<total)return this.startGuidedMissionInput(`${label} 선 ${count}/${total} 저장 완료.`);
    return this.finishGuidedMission(`${label} 선 ${count}/${total} 저장 완료.`);
  }
  choose(index){
    const action=this.choiceActions[index];
    if(!this.choice||!action)return false;
    this.choiceActions=[];
    return action();
  }
  // ---- the enemy
  targetMissionId(){
    const chosen=Number(this.targetMission||0);
    return Number.isFinite(chosen)&&chosen>0?chosen:Math.max(1,this.state.missions.length);
  }
  startTargets(){
    if(!this.state.missions.length)return this.notify('임무를 먼저 1개 이상 입력하세요. 적은 관련 임무가 있어야 배치할 수 있습니다.');
    this.activePoints=[];this.activeMission=null;this.pendingRegionMissionType=null;this.pendingRegionPoint=null;
    return this.setStage('target_place','지도에서 적 위치를 클릭하세요. 위의 적 종류와 관련 임무로 저장됩니다.');
  }
  addTargetAt(point){
    const targetID=this.state.targets.length+1,targetType=Number(this.targetType||1),inputMissionID=this.targetMissionId();
    this.state.targets.push({targetID,targetType,inputMissionID,location:point});
    this.say(`적 #${targetID} 배치 완료 · 관련 임무 ${inputMissionID}`);
    return true;
  }
  // ---- what the person does on the map
  click(at){
    if(this.now()<this.suppressClickUntil)return false;
    if(this.picker&&this.picker.kind!=='type')return false;
    const point=roundPoint(at),s=this.state;
    if(DRAWING_STAGES.has(this.stage))this.pushUndo('지도 입력');
    switch(this.stage){
      case 'mission_pick':return this.showTypePicker(point);
      case 'target_place':return this.addTargetAt(point);
      case 'takeover':
        s.takeOver.push(point);
        return s.takeOver.length>=3?this.setStage('handover','UAV 인계 지점 3개를 찍으세요. UAV4, UAV5, UAV6 순서.')
          :this.say(`UAV 인수 지점 ${s.takeOver.length}/3 입력됨.`);
      case 'handover':
        s.handOver.push(point);
        return s.handOver.length>=3?this.setStage('rtb','복귀 지점을 찍으세요. 다 찍었으면 우클릭합니다.')
          :this.say(`UAV 인계 지점 ${s.handOver.length}/3 입력됨.`);
      case 'rtb':s.rtb.push(point);return this.say(`복귀 지점 ${s.rtb.length}개 입력됨.`);
      case 'mission_line':{
        this.activePoints.push(point);
        if(this.activeMission?.guided){
          const required=Number(this.currentGuidedStep()?.requiredPoints||2);
          if(this.activePoints.length>=required)return this.beginWidth();
          return this.say(`선의 점 ${this.activePoints.length}/${required} 입력됨.`);
        }
        return this.say(`점 ${this.activePoints.length}개 입력됨. 우클릭으로 완료.`);
      }
      default:
        if(AREA_STAGES.has(this.stage)){this.activePoints.push(point);return this.say(`점 ${this.activePoints.length}개 입력됨. 우클릭으로 완료.`);}
        return false;
    }
  }
  // A right click: the end of what is being drawn.
  finish(){
    if(this.stage==='width')return this.notify('선 주변을 끌어서 폭을 정하세요.');
    if(['rtb','flight_area','prohibited_area','mission_line','mission_area','target_place'].includes(this.stage))this.pushUndo('단계 완료');
    switch(this.stage){
      case 'rtb':
        if(!this.state.rtb.length)return this.notify('복귀 지점이 1개 이상 필요합니다.');
        return this.setStage('flight_area','비행 구역을 그리세요. 점을 찍고 우클릭으로 완료합니다.');
      case 'flight_area':return this.finalizeReferenceArea(false);
      case 'prohibited_area':return this.finalizeReferenceArea(true);
      case 'mission_line':return this.beginWidth();
      case 'mission_area':return this.finalizeMissionArea();
      case 'target_place':return this.startNextMissionInput('적 배치를 종료했습니다. 다음 임무 시작 위치를 클릭하세요.');
      default:return false;
    }
  }
  // Escape: puts a picker or the choice away, as clicking elsewhere did.
  cancel(){
    if(this.picker?.kind==='type'){this.picker=null;this.activePoints=[];this.pendingMissionPoint=null;this.say('임무 유형 선택을 취소했습니다.');return true;}
    if(this.picker?.kind==='region'){return this.pickRegion(NaN);}
    return false;
  }
  reset(){
    this.pushUndo('초기화');
    const keep={packageType:this.state.packageType,demEnabled:this.state.demEnabled,refAgl:this.state.refAgl,missionAlt:this.state.missionAlt,
      areaLower:this.state.areaLower,areaUpper:this.state.areaUpper};
    this.state={...emptyPlan(),...keep};
    this.activePoints=[];this.activeMission=null;this.pendingRegionMissionType=null;this.pendingRegionPoint=null;
    return this.begin0203('초기화했습니다. UAV 인수 지점 3개부터 다시 찍으세요. UAV4, UAV5, UAV6 순서.');
  }
  // A plan read from a file: as saved, ready for more missions or the enemy.
  load(plan,text){
    this.pushUndo('시나리오 불러오기 전');
    this.state={...emptyPlan(),...clone(plan),guidedMeta:plan?.guidedMeta??{}};
    this.state.packageType=Number(this.state.packageType||1);
    this.activePoints=[];this.activeMission=null;this.pendingMissionPoint=null;this.pendingRegionMissionType=null;
    this.pendingRegionPoint=null;this.widthLine=[];this.widthValue=0;this.picker=null;this.choice=null;
    this.stage=this.state.missions.length?'mission_complete':'mission_pick';
    this.say(text||`불러오기 완료 · 임무 ${this.state.missions.length}개`);
    return true;
  }
  // Every point the plan has, for framing it on the map.
  points(){
    const s=this.state,all=[...s.takeOver,...s.handOver,...s.rtb,...s.flightAreas.flat(),...s.prohibitedAreas.flat()];
    for(const mission of s.missions){
      for(const line of mission.lineList??[])all.push(...line.points??[]);
      for(const area of mission.areaList??[])all.push(...area.points??[]);
      all.push(...mission.coordinateList??[]);
    }
    for(const target of s.targets)all.push(target.location??target);
    return all.filter(p=>Number.isFinite(Number(p?.latitude))&&Number.isFinite(Number(p?.longitude)));
  }
}
