import * as T from 'three';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';

// Local Y is up, -Z points forward. Dimensions describe generic civilian assets in metres.
export class CivilStreetModels {
  constructor() {
    this.geometry = new Set();
    this.prototypes = new Map();
    this.material = new T.MeshStandardMaterial({vertexColors:true, roughness:.76});
  }

  solid(build) {
    const parts = [];
    const piece = (source, color, [x,y,z], scale, rotation=[0,0,0]) => {
      const geo = source.index ? source.toNonIndexed() : source;
      geo.deleteAttribute('uv');
      const rgb = new T.Color(color), count = geo.getAttribute('position').count;
      const colors = new Float32Array(count*3);
      for(let i=0;i<count;i++) rgb.toArray(colors, i*3);
      geo.setAttribute('color',new T.BufferAttribute(colors,3));
      geo.scale(...scale);
      const q = new T.Quaternion().setFromEuler(new T.Euler(...rotation));
      geo.applyQuaternion(q);geo.translate(x,y,z);parts.push(geo);
      if (geo!==source) source.dispose();
    };
    const box = (color,pos,size,rotation) => piece(new T.BoxGeometry(),color,pos,size,rotation);
    const sphere = (color,pos,size) => piece(new T.SphereGeometry(1,12,8),color,pos,size);
    const cylinder = (color,pos,size,rotation) => piece(new T.CylinderGeometry(1,1,1,12),color,pos,size,rotation);
    build(box,sphere,cylinder);
    const geometry = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    this.geometry.add(geometry);
    return new T.Mesh(geometry,this.material);
  }

  vehicle(kind, color) {
    const bus = kind==='bus', van=kind==='van';
    const [width,length,height,r] = bus ? [2.44,9.4,2.96,.46] :
      van ? [1.94,4.96,2.18,.34] : [1.78,4.46,1.49,.31];
    return this.solid((box,sphere,cylinder)=>{
      const base = bus ? .40 : .34, sill = bus ? 1.24 : van ? 1.08 : .86;
      const cabin = bus ? length*.96 : van ? length*.80 : length*.56;
      box(color,[0,(base+sill)/2,0],[width,sill-base,length]);
      box(color,[0,(sill+height)/2,.04],[width*.90,height-sill,cabin]);
      const glass = 0x344c58;
      for(const side of [-1,1]){
        const windows = bus ? 8 : van ? 4 : 2;
        for(let i=0;i<windows;i++) box(glass,[side*width*.454,(sill+height)/2,cabin*((i+.5)/windows-.5)+.04],
          [.02,(height-sill)*.72,cabin/windows*.84]);
        for(const sign of [-1,1]) {
          const z=sign*length*.31, x=side*width*.48;
          cylinder(0x202528,[x,r,z],[r,.17,r],[0,0,Math.PI/2]);
          cylinder(0x939798,[side*(width*.48+.09),r,z],[r*.54,.023,r*.54],[0,0,Math.PI/2]);
        }
        for(const end of [-1,1])box(end<0?0xffedbc:0xaf3330,[side*width*.33,sill-.14,end*length*.502],
          [width*.22,.15,.03]);
        box(0x333e45,[side*width*.53,sill+.17,-cabin*.37],[.12,.10,.18]);
      }
      for(const end of [-1,1])box(glass,[0,(height+sill)/2,.04+end*cabin*.506],[width*.83,(height-sill)*.68,.025]);
      if(!bus&&!van)box(color,[0,.80,-length*.36],[width*.92,.16,length*.22],[-.06,0,0]);
      if(bus)box(0xc4c9c6,[0,height+.1,.65],[1.4,.2,3.3]);
    });
  }

  make(kind, variant=0) {
    const key=kind+'-'+variant;
    if (this.prototypes.has(key)) return this.prototypes.get(key).clone();
    const paint=[0x99a2a6,0x526e83,0xb26e55,0xe7e8e2];
    let node;
    if(['car','van','bus'].includes(kind))node=this.vehicle(kind,kind==='bus'?0x508e76:paint[variant%4]);
    if(kind==='lamp')node=this.solid((box,sphere,cylinder)=>{
      cylinder(0x464c4b,[0,.16,0],[.15,.32,.15]);
      cylinder(0x7e8888,[0,3.03,0],[.075,5.8,.075]);
      box(0x84908c,[.45,5.88,0],[.98,.09,.09],[0,0,-.07]);
      box(0x505759,[.93,5.84,0],[.60,.10,.23]);
      box(0xf3edcd,[.93,5.78,0],[.52,.03,.19]);
    });
    if(kind==='bicycle')node=this.solid((box,sphere,cylinder)=>{
      for(const z of [-.57,.57]){
        cylinder(0x2c3334,[0,.34,z],[.34,.065,.34],[0,0,Math.PI/2]);
        cylinder(0xa3abaa,[0,.34,z],[.27,.071,.27],[0,0,Math.PI/2]);
      }
      box(0xa65d43,[0,.51,0],[.07,.08,.92],[-.45,0,0]);
      box(0x526a78,[0,.68,.12],[.08,.56,.1],[.22,0,0]);
      box(0x353d43,[0,.9,.16],[.16,.08,.27]);
      box(0x56626a,[0,.72,-.43],[.07,.74,.07],[-.19,0,0]);
      box(0x3b4145,[0,1.05,-.51],[.54,.06,.06]);
      sphere(0x536d82,[0,1.19,.05],[.20,.34,.14]);
      sphere(0xad8979,[0,1.60,-.08],[.115,.14,.12]);
    });
    if(kind==='bird'){
      node=new T.Group();
      node.add(this.solid((box,sphere)=>{
        sphere(0x717779,[0,0,0],[.088,.085,.175]);
        sphere(0x5d6969,[0,.075,-.12],[.069,.07,.065]);
      }));
      for(const side of [-1,1]){
        const wing=this.solid((box,sphere)=>sphere(0x627074,[side*.14,0,.015],[.17,.025,.083]));
        wing.name=side<0?'leftWing':'rightWing';node.add(wing);
      }
    }
    if(!node)throw new Error('Unknown civilian model '+kind);
    this.prototypes.set(key,node);
    return node.clone();
  }

  dispose(){for(const g of this.geometry)g.dispose();this.material.dispose();}
}
