// Landing assist: what the page does with the frames the server sends, apart from drawing them.
// Decoding the compressed byte planes, blending poses between frames, the colours of the grid's
// cells, and the shape of the training curve. Nothing here touches the DOM or Cesium, so the tests
// run it as it is (ADR 20261123_uam_landing_assist).

export const UNKNOWN=0,REMEMBERED=1,FRESH=2,OFF_DECK=3;
export const SOURCE_NAMES={1:'nose_down',2:'belly',3:'left',4:'right',5:'vertiport_lidar'};
export const SENSOR_BITS={nose_down:1,belly:2,left:4,right:8,vertiport_lidar:16};
export const STATUS={clear:{tone:'ok',icon:'check'},occupied:{tone:'danger',icon:'stand'},unconfirmed:{tone:'caution',icon:'help'}};
export const ADVICE_TONE={approach:'info',land:'ok',hold:'caution',go_around:'danger',abort:'danger',landed:'ok'};

function base64Bytes(text){
  const binary=globalThis.atob(text);
  const out=new Uint8Array(binary.length);
  for(let k=0;k<binary.length;k++)out[k]=binary.charCodeAt(k);
  return out;
}
// zlib (RFC 1950) is what the browser calls 'deflate'.
export async function inflate(text){
  const stream=new Blob([base64Bytes(text)]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function decodeFrame(wire){
  const optional=text=>text?inflate(text):Promise.resolve(null);
  const [state,probability,height,sources,points,pointSources,occupied,evidence,generatedHeight,generatedShare]=await Promise.all([
    inflate(wire.grid.state),inflate(wire.grid.probability),inflate(wire.grid.height),inflate(wire.grid.sources),
    inflate(wire.points),inflate(wire.point_sources),inflate(wire.truth.occupied),
    optional(wire.grid.evidence),optional(wire.grid.generated_height),optional(wire.grid.generated_share)]);
  const raw=new Int16Array(points.buffer,points.byteOffset,points.byteLength/2);
  const metres=new Float32Array(raw.length);
  for(let k=0;k<raw.length;k++)metres[k]=raw[k]/100;
  return {index:wire.i,t:wire.t,pose:wire.pose,state,probability,height,sources,points:metres,pointSources,
    evidence,generatedHeight,generatedShare,ai:wire.ai??null,
    objects:wire.objects??[],guidance:wire.guidance,sensors:wire.sensors??[],alerts:wire.alerts??[],
    truth:{...wire.truth,occupied}};
}

const lerp=(a,b,k)=>a+(b-a)*k;
const lerpAngle=(a,b,k)=>a+((((b-a)%360)+540)%360-180)*k;
// The vehicle between two frames: the display draws at its own rate, the sensors report at five.
export function blendPose(a,b,k){
  if(!b||k<=0)return a;if(k>=1)return b;
  return {...a,t:lerp(a.t,b.t,k),x:lerp(a.x,b.x,k),y:lerp(a.y,b.y,k),z:lerp(a.z,b.z,k),
    vx:lerp(a.vx,b.vx,k),vy:lerp(a.vy,b.vy,k),vz:lerp(a.vz,b.vz,k),
    yaw_deg:lerpAngle(a.yaw_deg,b.yaw_deg,k),pitch_deg:lerp(a.pitch_deg,b.pitch_deg,k),roll_deg:lerp(a.roll_deg,b.roll_deg,k)};
}

// Deck frame (x along the vertiport heading, y to its left) to east and north.
export function deckToEnu(x,y,headingDeg){
  const h=headingDeg*Math.PI/180,s=Math.sin(h),c=Math.cos(h);
  return [x*s-y*c,x*c+y*s];
}

// ---- the grid painted onto the deck
// Fresh and free is left clear so the deck shows; remembered is veiled; never seen is hatched;
// obstacles are tinted by how sure the model is. Colours are for the dark cabin display.
export const GRID_COLOURS={
  remembered:'rgba(120,132,150,0.30)',unknownFill:'rgba(14,18,26,0.55)',unknownHatch:'rgba(236,180,74,0.55)',
  obstacle:[255,94,72],remember_obstacle:[214,140,120],evidence:[240,180,41],generated:[176,140,255],
};
// A cell the generative model fills: nothing is seeing it now and most of its draws put something there.
export function generatedAt(frame,k){
  return Boolean(frame.generatedShare)&&frame.state[k]!==FRESH&&frame.state[k]!==OFF_DECK&&frame.generatedShare[k]>=128&&frame.probability[k]<128;
}
export function paintGrid(ctx,frame,{size=64,pixels=8,showUnknown=true,showObstacles=true,showEvidence=false,showGenerated=false}={}){
  const w=size*pixels;
  ctx.clearRect(0,0,w,w);
  if(!frame)return;
  const {state,probability}=frame;
  // Row 0 of the grid is the lowest y (south of the deck frame); the canvas draws it at the bottom.
  for(let iy=0;iy<size;iy++){
    const py=(size-1-iy)*pixels;
    for(let ix=0;ix<size;ix++){
      const k=iy*size+ix,s=state[k],px=ix*pixels;
      if(s===OFF_DECK)continue;
      const drawn=showGenerated&&generatedAt(frame,k);
      if(s===UNKNOWN){
        if(showUnknown){
          ctx.fillStyle=GRID_COLOURS.unknownFill;ctx.fillRect(px,py,pixels,pixels);
          ctx.strokeStyle=GRID_COLOURS.unknownHatch;ctx.lineWidth=1;
          ctx.beginPath();ctx.moveTo(px,py+pixels);ctx.lineTo(px+pixels,py);ctx.stroke();
        }
        if(drawn)paintGenerated(ctx,px,py,pixels,frame.generatedShare[k]/255);
        continue;
      }
      if(s===REMEMBERED){ctx.fillStyle=GRID_COLOURS.remembered;ctx.fillRect(px,py,pixels,pixels);}
      const p=probability[k]/255;
      if(showObstacles&&p>=.5){
        const [r,g,b]=s===FRESH?GRID_COLOURS.obstacle:GRID_COLOURS.remember_obstacle;
        ctx.fillStyle=`rgba(${r},${g},${b},${(.35+.5*(p-.5)/.5).toFixed(3)})`;
        ctx.fillRect(px+1,py+1,pixels-2,pixels-2);
      }else if(showEvidence&&frame.evidence&&frame.evidence[k]>=38){
        // What the model is weighing but has not called an obstacle: a mark that grows with its score.
        const e=frame.evidence[k]/255,[r,g,b]=GRID_COLOURS.evidence,side=Math.max(2,Math.round(pixels*(.25+.5*e)));
        ctx.fillStyle=`rgba(${r},${g},${b},${(.3+.6*e).toFixed(3)})`;
        ctx.fillRect(px+(pixels-side)/2,py+(pixels-side)/2,side,side);
      }
      if(drawn)paintGenerated(ctx,px,py,pixels,frame.generatedShare[k]/255);
    }
  }
}
// An estimate, not an observation: an outlined cell with a dot, never a solid one.
function paintGenerated(ctx,px,py,pixels,share){
  const [r,g,b]=GRID_COLOURS.generated;
  ctx.fillStyle=`rgba(${r},${g},${b},${(.12+.2*share).toFixed(3)})`;ctx.fillRect(px,py,pixels,pixels);
  ctx.strokeStyle=`rgba(${r},${g},${b},${(.5+.4*share).toFixed(3)})`;ctx.lineWidth=1;ctx.strokeRect(px+.5,py+.5,pixels-1,pixels-1);
  ctx.fillStyle=`rgba(${r},${g},${b},.9)`;ctx.fillRect(px+pixels/2-1,py+pixels/2-1,2,2);
}

// How much of the touchdown area the frame has seen fresh (the display's own count, for its readout).
export function coverageOf(frame,radius,{size=64,cell=1,origin=-32}={}){
  if(!frame)return 0;
  let inside=0,fresh=0;
  for(let iy=0;iy<size;iy++)for(let ix=0;ix<size;ix++){
    const x=origin+cell*(ix+.5),y=origin+cell*(iy+.5);
    if(x*x+y*y>radius*radius)continue;
    inside++;if(frame.state[iy*size+ix]===FRESH)fresh++;
  }
  return inside?fresh/inside:0;
}

// ---- words and numbers
export function ageText(seconds){
  if(seconds===null||seconds===undefined||!Number.isFinite(seconds))return '자료 없음';
  return seconds<.05?'방금':`${seconds.toFixed(1)}초 전`;
}
export function clockText(seconds){
  if(!Number.isFinite(seconds))return '0:00';
  const s=Math.max(0,Math.floor(seconds));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
}
export function percent(value,digits=0){return Number.isFinite(value)?`${(value*100).toFixed(digits)}%`:'—';}
export function sensorTone(sensor){
  if(!sensor)return 'idle';
  if(sensor.status==='fault'||sensor.status==='link_lost')return 'danger';
  if(sensor.status==='delayed'||(sensor.onboard&&sensor.age_s>.5))return 'caution';
  return 'ok';
}

// The frame to show at playback time t, and how far between it and the next the vehicle is.
export function frameAt(t,rate,count){
  const position=Math.max(0,t*rate),index=Math.min(Math.floor(position),Math.max(count-1,0));
  return {index,blend:Math.min(Math.max(position-index,0),1)};
}

// ---- the perception as stages, with what each made of this frame
export function pipelineRows(frame,model){
  const ai=frame?.ai;if(!ai)return [];
  const ms=value=>Number.isFinite(value)?`${value<10?value.toFixed(1):Math.round(value)} ms`:'';
  const rows=[
    {id:'sensors',label:'센서 반환',value:ai.returns.toLocaleString(),time:ms(ai.ms.sensors)},
    {id:'grid',label:'관측 격자',value:`${ai.cells_fresh.toLocaleString()}칸, 사각 ${ai.cells_blind.toLocaleString()}${Number.isFinite(ai.clutter)&&ai.clutter>=.01?`, 잡음 ${(ai.clutter*100).toFixed(0)}%`:''}`,time:ms(ai.ms.grid)},
    {id:'cells',label:'칸 판정',value:`근거 ${ai.cells_evidence} → 확정 ${ai.cells_obstacle}`,time:ms(ai.ms.cells)},
    {id:'objects',label:'물체',value:`${ai.objects}개`,time:ms(ai.ms.objects)}];
  if(model?.flow)rows.push({id:'generate',label:'생성 추정',value:`${ai.cells_generated}칸`,time:ms(ai.ms.generate)});
  return rows;
}
const KIND_MODES={cluster:'형상',vote:'칸 투표',combined:'형상 × 칸 투표'};
export function stackText(model){
  if(!model)return '';
  const kind=KIND_MODES[model.class_mode]??'형상';
  return [model.cells,`종류: ${kind}`,model.flow?`생성 ${model.flow_steps}단계 × ${model.flow_samples}표본`:null].filter(Boolean).join(', ');
}
// The same stack as short parts for the display's chips: who judges a cell, who names a kind, and how the estimate is drawn.
// The cell judge is said by its kind, not by the model's name (the model's name is already in its picker).
export function stackParts(model){
  if(!model)return [];
  const ruled=model.id==='rule'||String(model.cells??'').startsWith('규칙');
  const own=ruled?'규칙':'MLP';
  const cells=model.cell_mode==='bev'?'BEV 합성곱':model.cell_mode==='ensemble'?`${own} + BEV 평균`:own;
  return [{id:'cells',label:'칸 판정',value:cells},{id:'kind',label:'종류',value:KIND_MODES[model.class_mode]??'형상'},
    model.flow?{id:'flow',label:'생성',value:`${model.flow_steps}단계 × ${model.flow_samples}표본`}:null].filter(Boolean);
}
// An object's kind as bars, the likeliest first.
export function classBars(scores,labels){
  return (scores??[]).map((value,k)=>({label:labels[k]??String(k),value})).filter(row=>Number.isFinite(row.value)).sort((a,b)=>b.value-a.value);
}
// A confusion matrix as cells shaded by the share of their row.
export function confusionCells(matrix){
  return (matrix??[]).map(row=>{const total=row.reduce((a,b)=>a+b,0);return row.map(count=>({count,share:total?count/total:0}));});
}
// Training's history as curves by stage: the job's rows carry their stage, a card's are already apart.
export function historyByStage(source){
  const out={cells:[],objects:[],bev:[],flow:[]};
  if(Array.isArray(source)){for(const row of source)if(out[row.stage])out[row.stage].push(row);}
  else for(const stage of Object.keys(out))out[stage]=source?.[stage]??[];
  return out;
}
export const CURVE_SERIES={
  cells:[{key:'train_loss',label:'학습'},{key:'held_loss',label:'평가'}],
  objects:[{key:'train_loss',label:'학습'}],
  bev:[{key:'train_loss',label:'학습 (전체)'},{key:'held_loss',label:'평가 (장애물)'}],
  flow:[{key:'train_loss',label:'학습'},{key:'held_loss',label:'평가'}],
};
export const CURVE_EXTRA={cells:['held_f1','평가 F1'],objects:['held_accuracy','평가 정확도'],bev:['held_f1','평가 F1'],flow:['held_blind_iou','사각지대 IoU']};

// ---- the training curve: one axis (loss), one or two series, scaled into a box
export function lossCurve(history,{width=520,height=180,pad={left:40,right:12,top:10,bottom:24},series=CURVE_SERIES.cells}={}){
  const rows=(history??[]).filter(row=>Number.isFinite(row.train_loss));
  if(!rows.length)return null;
  const values=rows.flatMap(row=>series.map(s=>row[s.key]).filter(Number.isFinite));
  const top=Math.max(...values)*1.08,bottom=0;
  const epochs=rows.map(row=>row.epoch),first=Math.min(...epochs),last=Math.max(...epochs,first+1);
  const x=epoch=>pad.left+(epoch-first)/(last-first)*(width-pad.left-pad.right);
  const y=value=>pad.top+(1-(value-bottom)/(top-bottom))*(height-pad.top-pad.bottom);
  const ticks=[0,.25,.5,.75,1].map(k=>({value:bottom+k*(top-bottom),y:y(bottom+k*(top-bottom))}));
  return {width,height,pad,ticks,x,y,first,last,
    lines:series.map(s=>({key:s.key,label:s.label,points:rows.filter(row=>Number.isFinite(row[s.key])).map(row=>[x(row.epoch),y(row[s.key]),row.epoch,row[s.key]])})),
    rows};
}

export function pathData(points){return points.map(([x,y],k)=>`${k?'L':'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');}
