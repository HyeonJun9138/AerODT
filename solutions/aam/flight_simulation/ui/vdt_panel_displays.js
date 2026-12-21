import {BANK_MARKS, FLIGHT_PATH_MIN_MPS, HORIZON_COLORS, OWN_AIRCRAFT_POINTS, angleDelta, batteryLevel, compassLabel,
  formatAltitude, formatSpeed, formatVertical, tapeMarks, unitSet, vsiFraction} from '../../../../platform/web/flight_instruments.js';

const INK = '#f5f9fc', DIM = '#9db2bf', CYAN = '#35d8ff', PLAN = '#ff5cf0', GREEN = '#44e87c';
const AMBER = '#ffc933', BG = '#04080c', RULE = '#32414b', RAD = Math.PI / 180;
const finite = Number.isFinite;
const W = 400, H = 312, LOWER_W = 740, LOWER_H = 145;
const STANDBY_W = 220, STANDBY_H = 206;
const BATTERY_COLORS = {none:DIM, ok:GREEN, low:AMBER, critical:'#ff5448'};

function number(value, digits = 0) {
  if (!finite(value)) return '—';
  const n = Number(value.toFixed(digits));
  return n.toFixed(digits);
}
const bearing = a => finite(a) ? String((Math.round(a) % 360 + 360) % 360).padStart(3, '0') + '°' : '—';
const limit = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

function rect(c, x, y, w, h, color) { c.fillStyle = color; c.fillRect(x,y,w,h); }
function text(c, value, x, y, size, color = INK, align = 'left', weight = 600, maxWidth) {
  c.fillStyle = color; c.textAlign = align;
  c.font = weight + ' ' + size + 'px Bahnschrift, "Segoe UI", sans-serif';
  if (maxWidth === undefined) c.fillText(value, x, y);
  else c.fillText(value, x, y, maxWidth);
}
function line(c, x, y, x2, y2, color = RULE, width = 1) {
  c.strokeStyle = color; c.lineWidth = width;
  c.beginPath(); c.moveTo(x,y); c.lineTo(x2,y2); c.stroke();
}
function polygon(c, points, fill, outline, width = 1) {
  c.beginPath();
  points.forEach(([x,y], i) => i ? c.lineTo(x,y) : c.moveTo(x,y));
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (outline) { c.lineWidth = width; c.strokeStyle = outline; c.stroke(); }
}
function ring(c, x, y, r, color, width = 1, from = 0, to = 2*Math.PI) {
  c.beginPath(); c.arc(x,y,r,from,to); c.strokeStyle = color; c.lineWidth = width; c.stroke();
}
function footer(c, id, title, right) {
  rect(c,0,291,W,21,'#0b1218'); line(c,0,291,W,291);
  text(c,id,8,306,13,INK); text(c,title,10 + id.length*8.5,306,12,DIM);
  text(c,right,392,306,12,CYAN,'right');
}
function field(c,label,value,x,y,width,color=INK) {
  text(c,label,x,y,12,CYAN); text(c,value,x,y+20,19,color,'left',650,width);
}
function bearingRose(c,x,y,r,heading,detailed) {
  ring(c,x,y,r,DIM);
  if (!finite(heading)) return;
  for (let a=0; a<360; a+=5) {
    const t=(a-heading)*RAD, u=Math.sin(t), v=-Math.cos(t), major=a%30===0;
    const tick=major?8:a%10===0?4.5:2.5;
    line(c,x+r*u,y+r*v,x+(r-tick)*u,y+(r-tick)*v,major?INK:DIM,major?1.7:1);
    if (major && (detailed || a%90===0)) {
      text(c,compassLabel(a),x+(r-16)*u,y+(r-16)*v+4,detailed?14:11,INK,'center');
    }
  }
}
function tape(c,x,w,value,spec,altitude,speedLabel='TAS') {
  const cy=112,top=46,bottom=181,edge=altitude?x:x+w,dir=altitude?1:-1;
  rect(c,x,top,w,bottom-top,'rgba(3,8,15,0.75)');
  c.save(); c.beginPath(); c.rect(x,top,w,bottom-top); c.clip();
  for(const mark of tapeMarks(value,{...spec,px:spec.px*.66,half:(bottom-top)/2+8})) {
    if (mark.n<0) continue;
    const y=cy+mark.offset;
    line(c,edge,y,edge+dir*(mark.label?8:4),y,INK,mark.label?1.6:1);
    if(mark.label) text(c,String(mark.n),edge+dir*11,y+5,13,INK,altitude?'left':'right');
  }
  c.restore();
  const far=altitude?x+w:x;
  polygon(c,[[far,cy-13],[edge+dir*8,cy-13],[edge,cy],[edge+dir*8,cy+13],[far,cy+13]],'#020508',INK,1.7);
  text(c,number(value,spec.digits),altitude?x+w-4:x+w-10,cy+7,20,INK,'right');
  text(c,altitude?'AGL':speedLabel,x+2,41,12,INK); text(c,spec.label,x+w-1,41,11,INK,'right');
}
function attitude(c,state,showFlightPath=true) {
  const cx=194,cy=112,k=3.15,roll=state?.roll_deg,pitch=state?.pitch_deg;
  c.save(); c.beginPath(); c.rect(0,23,W,170); c.clip();
  if (finite(roll)&&finite(pitch)) {
    c.save(); c.translate(cx,cy); c.rotate(-roll*RAD); c.translate(0,pitch*k);
    const sky=c.createLinearGradient(0,-160,0,0),earth=c.createLinearGradient(0,0,0,160);
    for(const [i,color] of HORIZON_COLORS.sky.entries()) sky.addColorStop(i,color);
    for(const [i,color] of HORIZON_COLORS.earth.entries()) earth.addColorStop(i,color);
    rect(c,-600,-670,1200,670,sky); rect(c,-600,0,1200,670,earth); line(c,-600,0,600,0,INK,2);
    for(let a=-60;a<=60;a+=2.5) {
      if (!a || Math.abs((a-pitch)*k)>53) continue;
      const ten=a%10===0,span=ten?30:a%5===0?19:9,y=-a*k;
      for(const side of [-1,1]) {
        const end=side*(9+span);
        line(c,side*9,y,end,y,INK,1.5);
        if (ten) { line(c,end,y,end,y+(a>0?4:-4),INK,1.5);text(c,String(Math.abs(a)),side*(span+22),y+4,12,INK,'center'); }
      }
    }
    const gs=Math.hypot(state.north_mps,state.east_mps);
    if (showFlightPath && gs>=FLIGHT_PATH_MIN_MPS && finite(state.climb_mps)&&finite(state.heading_deg)) {
      const drift=angleDelta(Math.atan2(state.east_mps,state.north_mps)/RAD,state.heading_deg);
      const x=limit(drift,-25,25)*k, y=-limit(Math.atan2(state.climb_mps,gs)/RAD,-30,30)*k;
      ring(c,x,y,5.5,GREEN,2); line(c,x-12,y,x-5.5,y,GREEN,2); line(c,x+5.5,y,x+12,y,GREEN,2); line(c,x,y-10,x,y-5.5,GREEN,2);
    }
    c.restore();
    const radius=72;
    ring(c,cx,cy,radius,INK,1.2,-150*RAD,-30*RAD);
    for(const a of BANK_MARKS) {
      const t=a*RAD,u=Math.sin(t),v=-Math.cos(t),r=radius+(a%30===0?8:4);
      line(c,cx+radius*u,cy+radius*v,cx+r*u,cy+r*v,INK,1.6);
    }
    polygon(c,[[cx-4.5,cy-radius-8],[cx+4.5,cy-radius-8],[cx,cy-radius-1]],AMBER,'#15171a');
    c.save();c.translate(cx,cy);c.rotate(-roll*RAD);polygon(c,[[0,1-radius],[-5,9-radius],[5,9-radius]],INK,'#172229');c.restore();
    for(const side of [-1,1]) for(const [color,width] of [['#111719',5.5],[AMBER,3]]) {
      c.beginPath();c.moveTo(cx+side*50,cy);c.lineTo(cx+side*21,cy);c.lineTo(cx+side*21,cy+6);c.lineWidth=width;c.strokeStyle=color;c.stroke();
    }
    rect(c,cx-2.5,cy-2.5,5,5,AMBER);
  } else {
    line(c,78,39,305,181,'#814335');line(c,305,39,78,181,'#814335');
    rect(c,cx-44,cy-11,88,22,BG);text(c,'ATT DATA',cx,cy+5,16,AMBER,'center');
  }
  c.restore();
}
function standby(c,state,units) {
  const s = unitSet(units);
  c.save();
  c.beginPath(); c.rect(0,18,STANDBY_W,149); c.clip();
  c.translate(110 - .88*194, 95 - .88*112);
  c.scale(.88,.88);
  attitude(c,state,false);
  c.restore();
  text(c,'STBY ATT',7,14,14,INK);
  text(c,s.speed.label+' / '+s.altitude.label,STANDBY_W-7,14,12,CYAN,'right');
  line(c,0,17,STANDBY_W,17); line(c,0,168,STANDBY_W,168); line(c,109,171,109,202);
  text(c,state?.speedLabel??'TAS',7,182,12,DIM); text(c,formatSpeed(state?.airspeed_mps,units),101,200,24,INK,'right');
  text(c,'AGL',116,182,12,DIM); text(c,formatAltitude(state?.altitude_m,units),212,200,24,INK,'right');
}
function primary(c,state,units) {
  const s=unitSet(units), hdg=state?.heading_deg, vertical=state?.climb_mps;
  const regime=state?.flight_regime?.toUpperCase()||'STBY';
  rect(c,0,0,W,23,'#070d12');
  text(c,'PFD',8,16,13,DIM);text(c,regime,200,16,15,state?GREEN:DIM,'center');
  text(c,state?'FLIGHT DATA':'STBY',392,16,12,DIM,'right');line(c,0,22,W,22);
  attitude(c,state);
  tape(c,4,55,finite(state?.airspeed_mps)?state.airspeed_mps*s.speed.per_mps:NaN,s.speed,false,state?.speedLabel);
  tape(c,309,55,finite(state?.altitude_m)?state.altitude_m*s.altitude.per_m:NaN,s.altitude,true);
  rect(c,368,46,31,135,'rgba(3,8,15,.8)');text(c,s.vertical.label,398,41,10,INK,'right');
  for(const frac of [-1,-.5,0,.5,1]) {
    const y=112-frac*54;line(c,389,y,398,y,INK,frac===0?2:1);
    if (frac) text(c,String(Math.abs(frac)*s.vertical.full/(units==='si'?1:1000)),386,y+4,10,DIM,'right');
  }
  const frac=vsiFraction(vertical*s.vertical.per_mps,s.vertical.full);
  if (finite(vertical)&&frac!==null) {const y=112-frac*54;polygon(c,[[369,y-4.5],[378,y],[369,y+4.5]],INK);}
  line(c,0,193,W,193);
  const soc=state?.vdt?.battery?.soc_pct, level=batteryLevel(soc);
  text(c,level==='critical'?'BATT CRIT':level==='low'?'BATT LOW':'BATT',8,215,12,level==='low'||level==='critical'?BATTERY_COLORS[level]:DIM);
  text(c,number(soc,1)+' %',125,215,18,INK,'right');
  rect(c,8,222,117,3,RULE);if(finite(soc)) rect(c,8,222,117*limit(soc,0,100)/100,3,BATTERY_COLORS[level]);
  text(c,'PITCH',8,250,12,DIM);text(c,number(state?.pitch_deg,1)+'°',125,250,17,INK,'right');
  text(c,'BANK',8,275,12,DIM);text(c,number(state?.roll_deg,1)+'°',125,275,17,INK,'right');
  bearingRose(c,199,254,34,hdg,false);
  polygon(c,[[199,247],[195,259],[199,256],[203,259]],AMBER);
  polygon(c,[[195,218],[203,218],[199,223]],CYAN);
  text(c,'HDG',163,209,10,CYAN);text(c,bearing(hdg),233,209,17,INK,'right');
  text(c,'VERTICAL SPEED',264,215,12,CYAN);text(c,formatVertical(vertical,units)+' '+s.vertical.label,264,236,18);
  text(c,'GROUND SPEED',264,259,12,CYAN);
  const ground=Math.hypot(state?.north_mps,state?.east_mps);
  text(c,formatSpeed(ground,units)+' '+s.speed.label,264,279,17);
  footer(c,'PFD','PRIMARY FLIGHT',s.speed.label+' · '+s.altitude.label);
}
function rangeText(m) {return !finite(m)?'—':m<1000?Math.round(m)+' m':number(m/1000,m<10000?1:0)+' km';}
function navigation(c,state,scenario,units,northUp) {
  const n=state?.north_m,e=state?.east_m,h=state?.heading_deg,located=finite(n)&&finite(e),oriented=located&&finite(h);
  const ground=state?.ground_service, taxi=ground?.drive;
  const goal=ground?.stage==='taxi_in' ? ground.gate : ground?.fato;
  const wps=taxi ? [taxi] : scenario?.waypoints??[];
  const complete=Boolean(!taxi && wps.length && state?.mission?.complete);
  const idx=taxi?0:complete?wps.length-1:state?.mission?.index,wp=wps[idx];
  const dest=taxi ? 'TAXI' : wp?.id?.toUpperCase()??(wp?'WP'+(idx+1):'HOME');
  const dn=(wp?.north_m??0)-n,de=(wp?.east_m??0)-e,dis=Math.hypot(dn,de),gs=Math.hypot(state?.north_mps,state?.east_mps);
  const leg=oriented&&dis>1?bearing(Math.atan2(de,dn)/RAD):'—';
  const base=taxi ? 10 : 100;
  const range=base*2**Math.ceil(Math.log2(Math.max(base,(finite(dis)?dis:0)*1.16)/base));
  const reference=northUp?0:h, mode=northUp?'NORTH UP':'HDG UP';
  const cx=104,cy=157,r=89,ang=(reference??0)*RAD,cs=Math.cos(ang),sn=Math.sin(ang);
  const map=(north,east)=>[cx+((east-e)*cs-(north-n)*sn)*r/range,cy-((north-n)*cs+(east-e)*sn)*r/range];
  field(c,complete?'DEST':wp?'NEXT':'REF',located?dest:'—',8,15,95,wp?PLAN:INK);field(c,'DIS',rangeText(dis),113,15,90);
  field(c,'BRG',leg,217,15,70);field(c,'GS',formatSpeed(gs,units)+' '+unitSet(units).speed.label,298,15,96);
  for(const x of [104,208,289])line(c,x,0,x,39);line(c,0,40,W,40);
  bearingRose(c,cx,cy,r,reference,true);
  ring(c,cx,cy,r/2,RULE);
  c.save();c.beginPath();c.arc(cx,cy,r-1,0,2*Math.PI);c.clip();
  c.setLineDash([4,6]);line(c,cx-r,cy,cx+r,cy,RULE);line(c,cx,cy-r,cx,cy+r,RULE);c.setLineDash([]);
  if(oriented) {
    const pad=map(0,0);
    if(wps.length) {
      c.beginPath();c.moveTo(...(taxi?[cx,cy]:pad));
      if(!taxi && scenario.ground_track?.length) {for(const [north,east] of scenario.ground_track)c.lineTo(...map(north,east));}
      else {for(const p of wps)c.lineTo(...map(p.north_m,p.east_m));}
      c.strokeStyle=PLAN;c.lineWidth=2;c.stroke();
      for(const [i,p] of wps.entries()) {
        const [x,y]=map(p.north_m,p.east_m);
        if(Math.hypot(x-cx,y-cy)>r-4) continue;
        polygon(c,[[x,y-4],[x+4,y],[x,y+4],[x-4,y]],BG,i===idx?INK:PLAN,1.6);
        if(i===idx)text(c,dest,x+6,y-6,12,PLAN,'left',600,73);
      }
    }
    if (!taxi) {c.strokeStyle=CYAN;c.lineWidth=1.6;c.strokeRect(pad[0]-3.5,pad[1]-3.5,7,7);}
    c.save();c.translate(cx,cy);
    if(northUp)c.rotate(h*RAD);
    polygon(c,OWN_AIRCRAFT_POINTS.map(([x,y])=>[(x-100)*.84,(y-100)*.84]),INK,'#080a0b');
    c.restore();
  }
  c.restore();polygon(c,[[cx,56],[cx-5,65],[cx+5,65]],AMBER);
  text(c,mode,8,265,12,DIM);text(c,bearing(h),195,265,16,INK,'right');
  line(c,206,53,206,276);
  if (taxi) {
    field(c,'TAXI TO',goal+' · '+rangeText(taxi.remaining_m),218,69,174,PLAN);
    text(c,taxi.blocked?'TAXIWAY EDGE':taxi.can_dock?'STOPPED':'MANUAL TAXI',218,114,13,taxi.blocked?AMBER:DIM);
  } else {
    field(c,complete?'ARRIVAL':wp?'ACTIVE LEG':'REFERENCE',wp?dest:'HOME PAD',218,69,174,wp?PLAN:INK);
    text(c,complete?'PLAN COMPLETE':wp?(idx+1)+' / '+wps.length:wps.length?'PLAN LOADED':'NO FLIGHT PLAN',218,114,13,DIM);
  }
  line(c,217,130,392,130);field(c,'MAP RANGE',rangeText(range),218,152,166);
  const track=gs>1?Math.atan2(state.east_mps,state.north_mps)/RAD:NaN;
  field(c,'GROUND TRACK',bearing(track),218,209,166);
  footer(c,'NAV','NAVIGATION',mode);
}
function systems(c,state,frame) {
  const pack=state?.vdt?.battery,soc=pack?.soc_pct,chargeColor=BATTERY_COLORS[batteryLevel(soc)];
  const video=frame?.canvas;
  const cameraOn=Boolean(video?.width&&video?.height);
  text(c,cameraOn?'CAM 01 / GIMBAL':'ELECTRICAL',8,18,15,CYAN);
  text(c,cameraOn?(state?.paused?'HOLD':'VIDEO'):'CAM STBY',392,18,12,cameraOn?GREEN:DIM,'right');
  line(c,0,25,W,25);
  if(cameraOn) {
    const box={x:7,y:31,w:386,h:164};
    rect(c,box.x,box.y,box.w,box.h,'#010204');
    const factor=Math.min(box.w/video.width,box.h/video.height),w=video.width*factor,h=video.height*factor;
    c.drawImage(video,box.x+(box.w-w)/2,box.y+(box.h-h)/2,w,h);
    rect(c,9,178,84,16,'rgba(2,7,10,.78)');text(c,'GMB '+number(frame.gimbal)+'°',13,190,12,INK);
    line(c,7,198,393,198);
    text(c,'BATT',9,217,12,CYAN);text(c,number(soc,1)+' %',144,217,18,chargeColor,'right');
  } else {
    text(c,'BATTERY',14,55,15,DIM);text(c,number(soc,1)+' %',385,84,39,chargeColor,'right');
    rect(c,15,98,370,9,'#1b2b31');if(finite(soc))rect(c,15,98,3.7*limit(soc,0,100),9,chargeColor);
    for(const percentage of [0,25,50,75,100]) {
      const x=15+3.7*percentage;line(c,x,110,x,116,DIM);text(c,String(percentage),x,131,11,DIM,percentage===0?'left':percentage===100?'right':'center');
    }
    field(c,'DC BUS',number(pack?.voltage_v)+' V',15,164,167);field(c,'PACK CURRENT',number(pack?.current_a)+' A',213,164,170);
    line(c,196,148,196,197);line(c,8,207,392,207);
  }
  if(cameraOn) {
    field(c,'BUS',number(pack?.voltage_v)+' V',9,243,121);
    field(c,'CURRENT',number(pack?.current_a)+' A',142,243,117);
    field(c,'POWER',number(finite(pack?.power_w)?pack.power_w/1000:NaN)+' kW',270,243,123);
  } else {
    text(c,'PACK POWER',15,235,13,CYAN);text(c,number(finite(pack?.power_w)?pack.power_w/1000:NaN)+' kW',384,264,28,INK,'right');
  }
  footer(c,cameraOn?'VISION':'ELEC',cameraOn?'EXTERNAL VISION':'ELECTRIC PROPULSION',cameraOn?'AIRFRAME CAM':'DC BUS');
}
function tiltDial(c,x,y,value,label,target,rate) {
  const r=36;
  ring(c,x,y,r,RULE,3,-Math.PI/2,0);
  for(const deg of [0,15,30,45,60,75,90]) {
    const t=(deg-90)*RAD;line(c,x+(r-6)*Math.cos(t),y+(r-6)*Math.sin(t),x+r*Math.cos(t),y+r*Math.sin(t),DIM,1.4);
  }
  if(finite(value)) {
    const a=(limit(value,0,90)-90)*RAD;
    line(c,x,y,x+(r-5)*Math.cos(a),y+(r-5)*Math.sin(a),CYAN,3);ring(c,x,y,2,CYAN,2);
  }
  if(finite(target)) {
    const a=(limit(target,0,90)-90)*RAD;
    line(c,x+(r-2)*Math.cos(a),y+(r-2)*Math.sin(a),x+(r+6)*Math.cos(a),y+(r+6)*Math.sin(a),PLAN,3);
  }
  if(finite(rate))text(c,number(rate,1)+'°/s',x+78,y+19,12,CYAN,'right',600,45);
  text(c,label,x-7,y+19,13,DIM);text(c,number(value,1)+'°',x-7,y+42,21);
}
function controls(c,state) {
  const v=state?.vdt,tilt=v?.tilt_from_vertical_deg,def=v?.surface_deg;
  const target=v?.tilt_target_from_vertical_deg,rate=v?.tilt_rate_deg_s,cmd=v?.surface_cmd_deg;
  const stops=v?.surface_limit_deg,known=stops?.length===3&&stops.every(x=>finite(x)&&x>0);
  text(c,'FLIGHT CONTROLS',12,18,16,INK);text(c,'ACTUAL POSITION',LOWER_W-12,18,12,CYAN,'right');
  if(target?.some(finite)||cmd?.some(finite)) {
    line(c,510,6,510,18,PLAN,3);text(c,'TARGET',518,18,12,PLAN);
  }
  line(c,10,24,LOWER_W-10,24);line(c,234,32,234,135);
  text(c,'NACELLE TILT',12,42,12,CYAN);
  tiltDial(c,28,89,tilt?.[0],'LEFT',target?.[0],rate?.[0]);
  tiltDial(c,142,89,tilt?.[1],'RIGHT',target?.[1],rate?.[1]);
  text(c,'SURFACE DEFLECTION',250,42,12,CYAN);
  const start=413,end=643,mid=(start+end)/2;
  for(const [i,label] of ['AILERON','V-TAIL L','V-TAIL R'].entries()) {
    const y=62+26*i,value=def?.[i],stop=known?stops[i]:30;
    text(c,label,250,y+5,16,DIM);line(c,start,y,end,y,RULE,3);
    if(known)text(c,'±'+stop+'°',396,y+5,14,DIM,'right',600,46);
    for(const pos of [start,(start+mid)/2,mid,(mid+end)/2,end])line(c,pos,y-4,pos,y+4,DIM,pos===mid?2:1);
    if(finite(value)) {
      const mark=mid+limit(value/stop,-1,1)*(end-mid);
      line(c,mid,y,mark,y,GREEN,3);polygon(c,[[mark-4.5,y-9],[mark+4.5,y-9],[mark,y-2]],INK);
    }
    if(finite(cmd?.[i])) {
      const desired=mid+limit(cmd[i]/stop,-1,1)*(end-mid);
      line(c,desired,y+1,desired,y+9,PLAN,3);
    }
    text(c,number(value,1)+'°',LOWER_W-16,y+5,18,INK,'right');
  }
  for(const [x,label] of [[start,known?'−MAX':'−30°'],[mid,'0°'],[end,known?'+MAX':'+30°']])
    text(c,label,x,137,11,DIM,'center');
}

function propulsion(c,state,tilt=false) {
  const samples=tilt?state?.vdt?.tilt_from_vertical_deg:state?.rotors_rpm;
  text(c,tilt?'NACELLE TILT':'MOTOR SPEED',12,21,16,CYAN);
  text(c,tilt?'FROM VERTICAL':'RPM',388,21,13,DIM,'right');
  line(c,0,30,400,30);
  if (!samples?.some(finite)) text(c,'NO DATA',200,160,19,DIM,'center');
  else {
    const cols=Math.ceil(samples.length/6),rows=Math.ceil(samples.length/cols),w=400/cols;
    samples.forEach((v,i)=>{
      const x=(i%cols)*w,y=39+(Math.floor(i/cols)+.6)*230/rows;
      text(c,tilt&&samples.length===2?['LEFT','RIGHT'][i]:'R'+(i+1),x+10,y,14,DIM);
      text(c,number(v,tilt?1:0)+(tilt?'°':''),x+w-12,y,22,INK,'right',650,w-54);
      line(c,x+10,y+12,x+w-12,y+12);
    });
  }
  footer(c,tilt?'TILT':'EPU','PROPULSION','ACTUAL');
}

function practiceSummary(c,state,units) {
  const rpm=state.rotors_rpm?.filter(finite)??[];
  text(c,'FLIGHT DATA',14,23,16,CYAN);line(c,12,32,728,32);
  const s=unitSet(units);
  field(c,'GROUND SPEED',formatSpeed(Math.hypot(state.north_mps,state.east_mps),units)+' '+s.speed.label,14,65,161);
  field(c,'VERTICAL SPEED',formatVertical(state.climb_mps,units)+' '+s.vertical.label,196,65,161);
  field(c,'ROTOR RPM',rpm.length?number(Math.min(...rpm))+' – '+number(Math.max(...rpm)):'—',378,65,161);
  field(c,state.energy_estimated?'EST. BATTERY':'BATTERY',number(state.battery_pct,1)+' %',560,65,161);
}

export function paintVdtDisplays(ctx,rectangles,state,scenario,units='aviation',video=null,options={}) {
  // Practice sends the common flight sample without a VDT electrical bus.
  // A groundspeed fallback has its own label. Never substitute it for measured TAS.
  const practice=state && !state.vdt;
  if (practice) {
    const ground=Math.hypot(state.north_mps,state.east_mps);
    const observation=state.actuator_observation;
    const hinges=observation?.schema_version===1?Object.values(observation.tilts??{}):[];
    const angles=observation?.airframe==='vtol-front-tiltrotor'
      ? ['FL','FR'].map(pos=>hinges.find(h=>h?.rotor_id==='Prop_'+pos+'_actuator')) : hinges;
    const tilt=angles.map(h=>finite(h?.actual_rad)?h.actual_rad/RAD:NaN);
    state={...state, ...(!finite(state.airspeed_mps)?{airspeed_mps:ground,speedLabel:'GS'}:{}),
      altitude_m:finite(state.terrain_rise_m)?state.grounded?0:Math.max(0,state.altitude_m-state.terrain_rise_m):state.altitude_m,
      vdt:{battery:{...state.battery,soc_pct:state.battery_pct},tilt_from_vertical_deg:state.nacelles?.tilt_from_vertical_deg??tilt}};
  }
  for(const [id,[x,y,w,h]] of Object.entries(rectangles)) {
    const [width,height] = id==='console' ? [LOWER_W,LOWER_H] : id==='standby' ? [STANDBY_W,STANDBY_H] : [W,H];
    ctx.save();ctx.translate(x,y);ctx.scale(w/width,h/height);
    ctx.beginPath();ctx.rect(0,0,width,height);ctx.clip();
    rect(ctx,0,0,width,height,BG);
    switch(id) {
      case 'pfd': primary(ctx,state,units); break;
      case 'nav': navigation(ctx,state,scenario,units,options.northUp); break;
      case 'system':
        if (!video && ['epu','tilt'].includes(options.system)) propulsion(ctx,state,options.system==='tilt');
        else systems(ctx,state,video);
        break;
      case 'console': practice?practiceSummary(ctx,state,units):controls(ctx,state); break;
      case 'standby': standby(ctx,state,units); break;
    }
    if (options.dim) rect(ctx,0,0,width,height,'rgba(0,0,0,'+options.dim*.16+')');
    ctx.restore();
  }
}
