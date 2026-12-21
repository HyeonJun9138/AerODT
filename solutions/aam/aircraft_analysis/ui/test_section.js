import * as T from 'three';
import {chamber} from './section_geometry.js';
import {panelMap,turntableMap,lightMap,meshMap,instrument,plateMap} from './section_surfaces.js';

const {halfLength:L,halfWidth:W,halfHeight:H,bevel:C,screen:S,screenRadius:R}=chamber;
const {PI,cos,sin,sqrt}=Math;
const octagon=[[H,-W+C],[H,W-C],[H-C,W],[-H+C,W],[-H,W-C],[-H,-W+C],[-H+C,-W], [H-C,-W]];
const steel=(color,roughness=.5,metalness=.42,map=null)=>new T.MeshStandardMaterial({
  color,roughness,metalness,map,side:T.DoubleSide,envMapIntensity:.56
});
const luminous=(color,level=1,options={})=>new T.MeshBasicMaterial({
  color:new T.Color(color).multiplyScalar(level),side:T.DoubleSide,...options
});

// Instance the recurring ribs, panels and bolts. No independent objects are
// animated except for the balance coupling and the two fan hubs.
function fixtures(group){
  const batches=new Map(),unit=new T.BoxGeometry(),plane=new T.PlaneGeometry();
  const pose=new T.Object3D();
  function part(geometry,mat,x,y,z,a=1,b=1,c=1,rx=0,ry=0,rz=0){
    if(!batches.has(geometry))batches.set(geometry,new Map());
    const batch=batches.get(geometry);
    if(!batch.has(mat))batch.set(mat,[]);
    pose.position.set(x,y,z);pose.scale.set(a,b,c);pose.rotation.set(rx,ry,rz);pose.updateMatrix();
    batch.get(mat).push(pose.matrix.clone());
  }
  function commit(){
    for(const [shape,materials] of batches){
      for(const [mat,poses] of materials){
        const result=new T.InstancedMesh(shape,mat,poses.length);
        poses.forEach((matrix,i)=>result.setMatrixAt(i,matrix));
        result.receiveShadow=mat.isMeshStandardMaterial;
        if(mat.transparent)result.renderOrder=mat.userData.order||0;
        group.add(result);
      }
    }
  }
  return {part,box:(mat,...args)=>part(unit,mat,...args),
    face:(mat,x,y,z,w,h,rx=0,ry=0,rz=0)=>part(plane,mat,x,y,z,w,h,1,rx,ry,rz),commit};
}

// Allow the entrance animation and input to advance between texture builds.
async function materials(yieldTask){
  const panel=panelMap('wall'),vent=panelMap('vent');
  await yieldTask();
  const floor=panelMap('floor'),plate=plateMap();
  await yieldTask();
  const disk=turntableMap();
  await yieldTask();
  const instruments=[
    instrument('AIR SPEED','m/s',1,125,'#74d6ff'),instrument('DYNAMIC PRESSURE','Pa',0,9600,'#4cd6bb'),
    instrument('ANGLE OF ATTACK','°',1,24,'#f0bf63'),instrument('ROTOR TILT','°',1,90,'#99ccff')
  ];
  return {
    seam:steel(0x161e29,.56),trim:steel(0x8996a2,.30,.68),base:steel(0x354457),
    panel:steel(0xdbe4ef,.54,.32,panel),
    vent:steel(0xf4f8ff,.57,.25,vent),
    floor:steel(0xc2cbd5,.43,.51,floor),
    disk:steel(0xffffff,.37,.53,disk),
    paint:steel(0xffb638,.48,.08),white:steel(0xdbedff,.46,.16),
    plate:steel(0xffffff,.47,.11,plate),
    lamp:luminous(0xe1f5ff,5.3),runway:luminous(0xffdf94,2.35),cyan:luminous(0x48c9fa,2.2),
    spill:luminous(0x95ccff,.92,{map:lightMap(),transparent:true,depthWrite:false,
      opacity:.66,blending:T.AdditiveBlending,forceSinglePass:true}),
    instruments,display:instruments.map(({map})=>luminous(0xffffff,1.4,{map})),
    glass:new T.MeshStandardMaterial({color:0x4894cb,metalness:.18,roughness:.15,transparent:true,
      opacity:.24,depthWrite:false,side:T.DoubleSide,forceSinglePass:true}),
  };
}

function casing({face,box},m){
  const bay=L/4;
  for(let i=0;i<8;i++){
    const [y1,z1]=octagon[i],[y2,z2]=octagon[(i+1)%8];
    const y=(y1+y2)/2,z=(z1+z2)/2,ang=Math.atan2(z2-z1,y2-y1),v=Math.hypot(y2-y1,z2-z1);
    const cy=cos(ang),sz=sin(ang);
    const tile=(mat,x,s,d,w,h)=>face(mat,x,y+s*cy-d*sz,z+s*sz+d*cy,w,h,ang);
    const rail=(mat,x,s,d,w,h,thick)=>box(mat,x,y+s*cy-d*sz,z+s*sz+d*cy,w,h,thick,ang);
    // Side walls have actual apertures opening into recessed observation rooms.
    if(i===2||i===6)continue;
    const bevel=i%2===1,deck=i===4;
    tile(m.seam,0,0,-.002,2*L,v+.003);
    for(let j=0;j<8;j++){
      const x=-L+(j+.5)*bay;
      const n=bevel?1:4;
      for(let k=0;k<n;k++){
        const s=(k+.5-n/2)*v/n;
        tile(bevel?m.panel:deck?m.floor:m.panel,x,s,0,bay-.0012,v/n-.0012);
      }
      if(bevel){
        const s=y>0?.038:-.018;
        const w=bay*(y>0?.88:.74);
        const h=y>0?.057:.026;
        rail(m.seam,x,s,.007,w+.022,h+.026,.016);
        rail(m.trim,x,s,.015,w+.013,h+.012,.011);
        tile(y>0?m.lamp:m.runway,x,s,.021,w,h);
        tile(m.spill,x,s,.023,w*1.22,h*4.3);
        if(y>0)for(const a of [-1,1])rail(m.seam,x+a*w*.263,s,.023,.003,h,.003);
      }else if(!deck){
        for(const side of [-1,1]){
          const s=side*.424;
          rail(m.seam,x,s,.007,bay,.046,.014);
          tile(m.lamp,x,s,.015,bay*.90,.019);
          tile(m.spill,x,s,.018,bay,.13);
        }
      }
    }
    for(const sign of [-1,1]){
      rail(m.trim,0,sign*(v/2-.008),.004,L*2,.012,.008);
    }
    if(bevel)for(let j=-3;j<=3;j++)rail(m.trim,j*bay,0,.004,.009,v,.01);
  }
  // Deck edge drains, amber thresholds and painted arrows point downstream.
  for(const sign of [-1,1]){
    face(m.paint,0,-H+.001,.652*sign,L*2,.012,-PI/2);
    face(m.seam,0,-H+.001,.753*sign,L*2,.092,-PI/2);
    for(let j=-94;j<=94;j++){
      box(m.trim,j*.0198,-H+.001,.753*sign,.007,.003,.082);
    }
    for(let j=-5;j<=5;j++){
      const x=j*.327;
      for(const side of [-1,1]){
        face(m.paint,x,-H+.002,.578*sign+side*.012,.044,.009,-PI/2,0,-side*.62);
      }
    }
    for(const j of [-1,1]){
      for(let i=0;i<21;i++)face(m.white,j*(.53+i*.055),-H+.002,.161*sign,.003,i%5===0?.064:.025,-PI/2);
    }
  }
}

function gallery({box,face},m,sign){
  const bay=L/4,side=sign>0?PI:0;
  const wall=(mat,x,y,outside,w,h)=>face(mat,x,y,(W+outside)*sign,w,h,0,side);
  const beam=(mat,x,y,outside,w,h,t)=>box(mat,x,y,(W+outside)*sign,w,h,t);
  const top=H-C;
  for(let j=0;j<8;j++){
    const x=(j-3.5)*bay;
    wall(m.vent,x,-.224,0,bay-.002,.402);
    wall(m.panel,x,.377,0,bay-.002,.096);
    if(j<2||j>5)wall(m.vent,x,.153,0,bay-.002,.349);
  }
  for(const y of [-top,-.023,.33,top])beam(m.trim,0,y,-.003,2*L,.013,.009);
  for(let j=-3;j<=3;j++){
    beam(m.trim,j*bay,0,-.005,.012,top*2,.01);
  }
  const width=bay*4;
  beam(m.seam,0,.13,.47,width+.08,.84,.027);
  beam(m.panel,0,.35,.235,width,.043,.47);
  beam(m.base,0,-.057,.235,width,.065,.47);
  for(const edge of [-1,1])beam(m.base,edge*width/2,.14,.239,.025,.436,.48);
  // Consoles, instrument screens and a ceiling rail are behind the glass, so
  // they exhibit different parallax when viewed from the inlet and diffuser.
  beam(m.trim,0,.05,.22,width,.012,.158);
  beam(m.seam,0,.007,.265,width,.08,.03);
  beam(m.lamp,0,.324,.292,width-.12,.008,.031);
  for(let j=0;j<8;j++){
    const x=(j-3.5)*bay*.5;
    beam(m.seam,x,.121,.239,.191,.103,.016);
    beam(m.seam,x,.071,.24,.019,.032,.019);
    wall(m.display[(sign>0?7-j:j)%4],x,.121,.229,.18,.091);
    beam(m.trim,x,.06,.186,.143,.009,.052);
    beam(m.base,x,.204,.436,.22,.32,.022);
    beam(m.cyan,x,.253,.418,.137,.006,.004);
    if(j%2===0)beam(m.lamp,x,.316,.185,bay*.37,.006,.041);
  }
  for(let i=-2;i<=2;i++)beam(m.seam,i*bay,.153,-.009,.028,.37,.035);
  for(const y of [-.013,.318])beam(m.seam,0,y,-.012,width,.029,.035);
  wall(m.glass,0,.153,-.018,width,.33);
  wall(m.plate,sign*bay*2.5,.151,-.002,bay*.84,bay*.21);
  beam(m.base,0,-.322,-.008,width,.038,.017);
  for(let j=-4;j<=4;j++)wall(m.cyan,j*.202,-.321,-.018,.164,.004);
}

// The bell blends the octagonal room into a circular throat. The lip and
// acoustic rings are real cross-sections, not a textured image of a turbine.
function bell(sign){
  const xyz=[],uv=[],idx=[],N=192,M=14;
  for(let k=0;k<=M;k++){
    const q=k/M,t=1-(1-q)**2.4;
    for(let j=0;j<=N;j++){
      const phi=j*2*PI/N,y=cos(phi),z=sin(phi);
      const r0=Math.min(H/Math.abs(y),W/Math.abs(z),(H+W-C)/(Math.abs(y)+Math.abs(z)));
      const r=(r0+.003)*(1-t)+R*t;
      xyz.push(sign*(L+(S-L)*q),y*r,z*r);uv.push(j/8,q);
      if(k<M&&j<N){
        const a=k*(N+1)+j,b=a+N+1;
        idx.push(a,b,a+1,b,b+1,a+1);
      }
    }
  }
  const g=new T.BufferGeometry();
  g.setIndex(idx);g.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.computeVertexNormals();
  return g;
}

function impeller(){
  const xyz=[],idx=[],N=18,K=8;
  for(let j=0;j<=N;j++){
    const q=j/N,r=.102+.501*q,chord=.064+.072*sin(PI*.72*q);
    const twist=.98-.61*q,skew=.06*q+.168*q*q;
    for(let k=0;k<=K;k++){
      const p=k/K-.5;
      const x=chord*(p*sin(twist)+.09*(1-4*p*p))+.034*q;
      const a=skew+p*chord*cos(twist)/r;
      xyz.push(x,r*cos(a),r*sin(a));
      if(j<N&&k<K){
        const i=j*(K+1)+k;
        idx.push(i,i+1,i+K+1,i+K+1,i+1,i+K+2);
      }
    }
  }
  const g=new T.BufferGeometry();
  g.setIndex(idx);g.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
  g.computeVertexNormals();
  return g;
}

function ends(group,parts,m){
  const fans=[],blade=impeller(),spokes=12,angle=2*PI/spokes;
  const grate=luminous(0x8197a8,.48,{map:meshMap(),transparent:true,opacity:.62,depthWrite:false,forceSinglePass:true});
  grate.userData.order=1;
  const bladePaint=steel(0x8fa0ae,.31,.70);
  const collar=new T.TorusGeometry(.621,.014,10,128),light=new T.TorusGeometry(.605,.0046,8,128);
  const cylinder=new T.CylinderGeometry(.638,.638,.36,112,1,true);
  const tunnel=new T.CircleGeometry(.642,128);
  for(const sign of [-1,1]){
    const rotor=new T.Group();
    rotor.name=sign>0?'Supply fan':'Extraction fan';rotor.position.x=sign*(S+.159);
    const vanes=new T.InstancedMesh(blade,bladePaint,spokes);
    for(let i=0;i<spokes;i++)vanes.setMatrixAt(i,new T.Matrix4().makeRotationX(i*angle));
    rotor.add(vanes);
    const cap=new T.Mesh(new T.SphereGeometry(1,36,18),m.trim);
    cap.scale.set(.119,.122,.122);
    rotor.add(cap);
    const bolts=fixtures(rotor);
    for(let j=0;j<6;j++){
      const phi=j*PI/3;
      bolts.box(m.seam,-sign*.107,.052*cos(phi),.052*sin(phi),.011,.009,.009,phi);
    }
    bolts.commit();
    const {part,box}=parts;
    part(bell(sign),m.panel,0,0,0);
    part(cylinder,m.seam,sign*(S+.179),0,0,1,1,1,0,0,PI/2);
    part(tunnel,luminous(0x101d2b),sign*(S+.352),0,0,1,1,1,0,PI/2);
    part(tunnel,grate,sign*S,0,0,1,1,1,0,PI/2);
    part(collar,m.trim,sign*(S-.008),0,0,1,1,1,0,PI/2);
    part(light,sign>0?m.cyan:m.runway,sign*(S-.027),0,0,1,1,1,0,PI/2);
    for(let i=0;i<8;i++){
      const a=PI*(i+.5)/4;
      box(m.base,sign*(S+.024),.358*cos(a),.358*sin(a),.028,.54,.014,a);
    }
    for(const y of [-1,1])for(const z of [-1,1]){
      box(m.trim,sign*(L-.012),y*.259,z*.862,.029,.42,.019);
      box(m.seam,sign*(L-.030),y*.259,z*.862,.019,.353,.038);
      box(m.lamp,sign*(L-.046),y*.259,z*.862,.008,.311,.013);
    }
    group.add(rotor);fans.push(rotor);
  }
  return fans;
}

function balance(group,{part,box},m){
  const table=new T.CircleGeometry(.478,144);
  part(table,m.disk,0,-H+.003,0,1,1,1,-PI/2);
  part(new T.TorusGeometry(.482,.003,8,144),m.trim,0,-H+.003,0,1,1,1,PI/2);
  const section=(bottom,top,r1,r2,material)=>{
    const g=new T.CylinderGeometry(r2,r1,top-bottom,56);
    part(g,material,0,(bottom+top)*.5,0);
  };
  section(-H+.004,-H+.016,.121,.12,m.seam);
  section(-H+.016,-H+.038,.114,.077,m.trim);
  section(-H+.038,-H+.045,.077,.077,m.cyan);
  section(-H+.045,-H+.077,.077,.053,m.base);
  for(let i=0;i<12;i++){
    const a=i*PI/6;
    box(m.seam,.095*cos(a),-H+.029,.095*sin(a),.009,.008,.009,0,-a);
  }
  // The balance links to the underside of the moving body. Keeping the pivot
  // inside the body avoids a visible gap at non-zero angles of attack.
  const pivot=new T.Vector3(0,-H+.072,0),axis=new T.Vector3(0,1,0);
  const column=new T.Group(),delta=new T.Vector3();
  const shaft=new T.Mesh(new T.CylinderGeometry(.010,.020,1,16),m.trim);
  const sleeve=new T.Mesh(new T.CylinderGeometry(.022,.039,.59,28),m.base);
  const band=new T.Mesh(new T.CylinderGeometry(.024,.024,.016,28),m.paint);
  shaft.scale.x=1.65;sleeve.scale.x=1.38;band.scale.x=1.39;
  sleeve.position.y=-.205;band.position.y=.083;
  shaft.castShadow=sleeve.castShadow=true;
  column.add(shaft,sleeve,band);column.name='Balance';group.add(column);
  return target=>{
    delta.subVectors(target,pivot);
    column.scale.y=Math.max(.01,delta.length());
    column.quaternion.setFromUnitVectors(axis,delta.normalize());
    column.position.lerpVectors(pivot,target,.5);
  };
}

export async function testSection(yieldTask){
  const group=new T.Group(),m=await materials(yieldTask),parts=fixtures(group);
  group.name='Test section';
  casing(parts,m);
  gallery(parts,m,1);gallery(parts,m,-1);
  const fans=ends(group,parts,m),support=balance(group,parts,m);
  parts.commit();
  return {group,support,read(speed,rho,aoa,tilt,stand,flow,inlet){
    if(stand){
      const {net,capacity,induced,pressure,speedRatio}=stand;
      const unit=capacity>1e4?1000:1;
      m.instruments[0].set(net/unit,'NET THRUST',unit>1?'kN':'N',capacity/unit,2);
      m.instruments[1].set(pressure,'DISK PRESSURE','Pa',Math.max(1,pressure/(speedRatio**2||1)),1);
      m.instruments[2].set(induced,'INDUCED SPEED','m/s',Math.max(1,induced/(speedRatio||1)),1);
      m.instruments[3].set(tilt);
      return;
    }
    m.instruments[0].set(speed);
    if(flow){
      const {reference,rho,area}=flow.setup;
      const full=2*rho*reference**2*area*flow.disks.length;
      const unit=full>1e4?1000:1;
      m.instruments[1].set(flow.net/unit,'NET THRUST',unit>1?'kN':'N',full/unit,2);
    }else m.instruments[1].set(.5*rho*speed*speed);
    if(inlet)m.instruments[2].set(aoa,'RIG PITCH','°',24,1);
    else m.instruments[2].set(aoa);
    m.instruments[3].set(tilt);
  },drive(angle){
    fans[0].rotation.x=angle;
    fans[1].rotation.x=-angle;
  }};
}
