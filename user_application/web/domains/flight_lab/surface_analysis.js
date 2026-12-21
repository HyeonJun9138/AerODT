import * as T from 'three';
import {solveState} from './surface_sections.js';

// Pressure is stored per vertex, in the coordinates of the very same GLB used
// by rendering and picking. No duplicate visible model or image-space mask.
function skinRole(object){
  const name=object.material?.name||'';
  if(['panel_line','bezel','rim','stencil','cap','tip','red','green','rubber'].includes(name))return null;
  if(name.startsWith('stock_')&&!['stock_Graphite_composite','stock_Carbon_twill',
    'stock_KP2A_SKID_lower_slate','stock_KP2A_SKID_cheat_line_teal','stock_Carbon_boom'].includes(name))return null;
  for(let p=object;p;p=p.parent){
    if(/^(Tilt_|Rotor_|Gear)/.test(p.name))return null;
    if(p.name==='Mounts')return 'support';
    if(p.name==='MainWing')return 'wing';
    if(p.name==='JoinedWing')return 'joined';
    if(p.name==='LiftBoom')return 'boom';
    if(p.name==='Tail')return 'tail';
    if(p.name==='Fuselage')return 'body';
  }
  return 'body';
}

function capture(root,span,solids){
  const records=[];
  root.updateWorldMatrix(true,true);
  const inverse=root.matrixWorld.clone().invert();
  root.traverse(item=>{
    if(!item.isMesh)return;
    for(let node=item;node;node=node.parent)if(node.name==='Interior')return;
    const role=skinRole(item);
    const geo=item.geometry,position=geo.getAttribute('position'),normal=geo.getAttribute('normal');
    if(!role){
      if(['stencil','panel_line','bezel'].includes(item.material?.name))return;
      let origin=inverse,hinge=null;
      for(let p=item;p;p=p.parent){
        if(/^Rotor_/.test(p.name))return;
        if(/^Tilt_\d+$/.test(p.name)){
          const point=new T.Vector3().setFromMatrixPosition(p.matrixWorld)
            .applyMatrix4(inverse).multiplyScalar(1/span);
          hinge={id:Number(p.name.slice(5)),x:-point.x,y:point.y,z:point.z};
          origin=p.matrixWorld.clone().invert();
          break;
        }
      }
      const local=origin.clone().multiply(item.matrixWorld),xyz=new T.Vector3();
      const pos=new Float32Array(position.count*3);
      for(let j=0;j<position.count;j++)
        xyz.fromBufferAttribute(position,j).applyMatrix4(local).multiplyScalar(1/span).toArray(pos,3*j);
      solids.push({pos,idx:geo.index?.array,hinge});
      return;
    }
    const xform=inverse.clone().multiply(item.matrixWorld);
    const nform=new T.Matrix3().getNormalMatrix(xform);
    const xyz=new T.Vector3(),pos=new Float32Array(position.count*3),norm=new Float32Array(pos.length),ny=new Float32Array(position.count);
    for(let j=0;j<position.count;j++){
      xyz.fromBufferAttribute(position,j).applyMatrix4(xform).multiplyScalar(1/span).toArray(pos,3*j);
      xyz.fromBufferAttribute(normal,j).applyMatrix3(nform).normalize().toArray(norm,3*j);
      ny[j]=xyz.y;
    }
    records.push({item,material:item.material,original:geo,span,inverse:xform.invert(),
      shape:{pos,norm,ny,idx:geo.index?.array,role}});
  });
  return records;
}

const identity=new T.Matrix4();
function analysisMesh(record,patch){
  const geo=new T.BufferGeometry();
  geo.setIndex(new T.BufferAttribute(patch.idx,1));
  geo.setAttribute('position',new T.BufferAttribute(patch.pos,3));
  geo.setAttribute('normal',new T.BufferAttribute(patch.norm,3));
  // Patch positions arrive normalized. Scaling does not rotate normals.
  // Most exported primitives already live in the aircraft root frame.
  const p=patch.pos,span=record.span;
  for(let i=0;i<p.length;i++)p[i]*=span;
  if(!record.inverse.equals(identity))geo.applyMatrix4(record.inverse);
  // Subdivision uses only edge midpoints, so the original bounds enclose
  // every new vertex. Avoid scanning the complete skin on the first draw.
  if(!record.original.boundingSphere)record.original.computeBoundingSphere();
  geo.boundingSphere=record.original.boundingSphere.clone();
  return geo;
}

export function heatMaterial(){
  return new T.ShaderMaterial({
    side:T.DoubleSide,toneMapped:false,
    uniforms:{deltaScale:{value:0},stationPlane:{value:new T.Vector4(0,0,0,1)}},
    vertexShader:`
      attribute vec2 surfaceCp;
      uniform vec4 stationPlane;
      varying vec2 value;
      varying vec3 direction;
      varying float station;
      void main(){
        // Take coverage before interpolation so a clipped/normal edge never fades to grey.
        value=vec2(surfaceCp.x,abs(surfaceCp.y));
        direction=normalMatrix*normal;
        station=dot(stationPlane,modelMatrix*vec4(position,1.));
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }
    `,
    fragmentShader:`
      varying vec2 value;
      varying vec3 direction;
      varying float station;
      uniform float deltaScale;
      vec3 palette(float v){
        if(deltaScale>0.){
          vec3 signColor=v<0.?vec3(.025,.29,.84):vec3(.94,.19,.055);
          return mix(vec3(.92,.95,.96),signColor,sqrt(clamp(abs(v)/deltaScale,0.,1.)));
        }
        vec3 deep=vec3(.10,.18,.69),blue=vec3(.06,.53,.99),aqua=vec3(.05,.86,.89);
        vec3 neutral=vec3(.59,.92,.64),gold=vec3(1.,.77,.18),red=vec3(.94,.15,.10);
        if(v< -1.)return mix(deep,blue,clamp(v+2.,0.,1.));
        if(v< -.5)return mix(blue,aqua,2.*(v+1.));
        if(v<0.)return mix(aqua,neutral,2.*v+1.);
        if(v<.5)return mix(neutral,gold,2.*v);
        return mix(gold,red,clamp(2.*v-1.,0.,1.));
      }
      void main(){
        float cp=value.x/max(.001,value.y);
        vec3 n=normalize(direction);
        float light=.85+.12*abs(n.z)+.05*n.y;
        vec3 color=mix(vec3(.44,.49,.54),palette(cp),smoothstep(.50,.82,value.y));
        float pixels=abs(station)/max(.00001,fwidth(station));
        color=mix(mix(vec3(1.),vec3(.06,.10,.16),smoothstep(.40,1.1,pixels)),
                  color*light,smoothstep(1.15,1.9,pixels));
        gl_FragColor=vec4(pow(max(vec3(0.),color),vec3(2.2)),1.);
        #include <colorspace_fragment>
      }
    `
  });
}

export class SurfaceAnalysis{
  constructor(canvas,render,details,probe){
    this.canvas=canvas;this.render=render;this.details=details;this.probe=probe;
    this.material=heatMaterial();
    this.id=0;this.serial=0;this.records=[];this.ahead=[];
  }
  setup(root,d,geometry,compact){
    if(this.root===root){this.design=d;return;}
    this.reset();
    this.root=root;
    this.compact=compact;
    this.decals=[];
    root.traverse(item=>{
      if(item.isMesh&&['stencil','panel_line','bezel'].includes(item.material?.name))this.decals.push({item,visible:item.visible});
    });
    this.records=capture(root,geometry.extent_m,this.solids);
    this.design=d;
  }
  reset(){
    this.id=++this.serial;
    this.cancelSweep();this.preview=null;
    this.worker?.terminate();this.worker=null;
    this.paint(false);
    for(const {patch} of this.records)patch?.dispose();
    this.decals=[];this.records=[];this.solids=[];this.model=null;this.root=null;this.hasPatch=false;this.current=null;
    this.key=null;this.result=null;this.busy=false;this.next=null;
    this.section=null;this.preparing=false;
  }
  paint(show){
    const enabled=!!(show&&this.result&&!this.result.failed&&!this.result.still);
    if(this.painted===enabled)return;
    for(const r of this.records){
      r.item.material=enabled?this.material:r.material;
      r.item.geometry=enabled&&r.patch?r.patch:r.original;
    }
    for(const {item,visible} of this.decals??[])item.visible=visible&&!enabled;
    this.painted=enabled;
    if(!enabled)this.probe?.(null);
  }
  locate(z){
    if(this.section===z)return;
    this.section=z;this.render(false);
  }
  // Align the section marker with the body as the mount pitches. The
  // aircraft group is centred at the origin in normalized span units.
  orient(group){
    if(!this.painted)return;
    const plane=this.material.uniforms.stationPlane.value;
    if(this.section==null){plane.set(0,0,0,1);return;}
    this.axis??=new T.Vector3();
    const axis=this.axis.set(0,0,1).applyQuaternion(group.quaternion);
    plane.set(axis.x,axis.y,axis.z,-this.section-axis.dot(group.position));
  }
  hide(){
    this.cancelSweep();
    this.show=false;this.paint(false);
  }
  fieldKey(stats,tilt,wake,drive){
    const {alpha,speed,cl,inlet}=stats.tunnel;
    return JSON.stringify([alpha,wake||drive?speed:0,cl,wake,tilt,speed>.04?inlet:null,drive?.power,drive?.target,
      stats.rho,stats.thrust_weight,stats.disk_loading,this.design.motor_kw,
      drive?.interact,drive?.ground,drive?.ground?drive.gap:0,drive?.stand,drive?.lowerBound,drive?.flight]);
  }
  cancelSweep(){
    this.ahead.length=0;
  }
  // Keep at most two full solutions ahead of the displayed tilt. Only one
  // job can use the worker's pressure model and trace lanes at a time.
  prepareSweep(stats,drive,tilt,following){
    return this.preparePair({stats,drive,tilt},following==null?null:{stats,drive,tilt:following});
  }
  preparePair(first,second){
    if(!this.worker||!this.hasPatch)return true;
    const fill=(index,{stats,drive,tilt:angle})=>{
      const key=this.fieldKey(stats,angle,0,drive);
      if(this.ahead[index]?.key===key)return;
      this.ahead.length=index;
      this.ahead.push({id:++this.serial,key,state:solveState(this.design,stats,angle,0,drive)});
    };
    fill(0,first);
    if(second)fill(1,second);
    else this.ahead.length=1;
    this.startPreview();
    return !!this.ahead[0].data;
  }
  startPreview(){
    if(this.preview||this.busy)return;
    const work=this.ahead.find(item=>!item.data);
    if(!work)return;
    this.preview=work;
    this.worker.postMessage({id:work.id,state:work.state,needMesh:false});
  }
  receive(data){
    if(!this.preview){this.apply(data);return;}
    const work=this.preview;
    this.preview=null;
    // A stop, manual edit or tab change may have removed this work.
    if(this.next){this.send();return;}
    if(this.ahead.includes(work)&&data.id===work.id)work.data=data;
    this.startPreview();
  }
  request(stats,tilt,wake,show,drive=null,preparing=false){
    this.preparing=preparing;
    this.show=show;
    const key=this.fieldKey(stats,tilt,wake,drive);
    this.showDifference(!!drive&&(drive.difference||stats.tunnel.speed<=.04));
    if(key===this.key){
      this.paint(show);
      return;
    }
    this.key=key;
    // Keep the last complete field on the same mesh until the new solution
    // is ready. Its numerical readouts stay locked throughout the swap.
    this.probe?.(null);
    if(!show||!this.painted)this.paint(false);
    const ready=this.ahead[0];
    if(ready?.data&&ready.key===key){
      this.ahead.shift();
      this.id=ready.id;
      this.apply(ready.data);
      return;
    }
    this.cancelSweep();
    this.id=++this.serial;
    this.next={id:this.id,state:solveState(this.design,stats,tilt,wake,drive)};
    if(this.preview)this.busy=true;
    else if(!this.busy)this.send();
  }
  send(){
    const work=this.next;
    this.next=null;
    this.busy=true;
    if(!this.worker&&!this.noWorker){
      try{
        this.worker=new Worker(new URL('./surface_worker.js',import.meta.url),{type:'module'});
        this.worker.onmessage=e=>this.receive(e.data);
        this.worker.onerror=e=>{
          e.preventDefault();
          this.worker?.terminate();this.worker=null;this.noWorker=true;
          this.cancelSweep();
          if(this.preview){
            this.preview=null;
            if(this.next)this.send();
          }else this.fallback(this.current);
        };
        work.meshes=this.records.map(r=>r.shape);
        work.compact=this.compact;
        work.solids=this.solids;
      }catch{this.noWorker=true;}
    }
    work.needMesh=!this.hasPatch;
    this.current=work;
    if(this.worker){
      this.worker.postMessage(work);
      delete work.meshes;delete work.solids;
    }
    else this.fallback(work);
  }
  async fallback(work){
    // Never run a speculative warm-up on the main thread.
    if(this.preparing){this.key=null;this.busy=false;return;}
    try{
      const {prepareModel,surfaceSolution}=await import('./surface_job.js');
      if(!this.root||this.current!==work)return;
      if(work.id!==this.id){
        if(this.next)this.send();
        return;
      }
      const start=performance.now();
      this.model??=prepareModel(this.records.map(r=>r.shape),work.state,this.compact,this.solids);
      const patches=this.hasPatch?null:this.model.patches.map(p=>p&&{pos:p.pos.slice(),norm:p.norm.slice(),idx:p.idx});
      this.apply({id:work.id,patches,...surfaceSolution(this.model,work.state,true),ms:performance.now()-start});
    }catch{this.apply({id:work.id,failed:true});}
  }
  apply(data){
    if(!this.root)return;
    this.busy=false;
    if(this.next){this.send();return;}
    if(data.id!==this.id)return;
    if(!data.failed&&!data.still){
      for(const [i,r] of this.records.entries()){
        // Even a small, unrefined part needs its own pressure geometry. The
        // original GLB may already be bound for the normal view without Cp.
        r.patch??=data.patches?.[i]?analysisMesh(r,data.patches[i]):r.original.clone();
        r.raw=data.cp[i];
        r.delta=data.delta?.[i];
      }
      this.hasPatch=true;
      delete data.cp;
    }
    delete data.patches;
    delete data.delta;
    this.result=data;
    this.showDifference(this.diffRequested,true);
    this.paint(this.show);
    if(!this.preparing)this.details?.(data);
    else if(data.failed)this.key=null;
    this.render(true);
  }
  // Both maps share a single shader attribute. Changing the legend is
  // immediate, with no new aerodynamic solve or second GPU mesh.
  showDifference(wanted,refresh=false){
    this.diffRequested=wanted;
    const data=this.result;
    const active=!!(wanted&&data?.impact);
    if(!refresh&&active===this.difference)return;
    this.difference=active;
    this.material.uniforms.deltaScale.value=active?data.impact.scale:(data?.pressureScale??0);
    if(!data||data.failed||data.still)return;
    this.probe?.(null);
    for(const r of this.records){
      let values=r.raw;
      if(active){
        const delta=r.delta;
        values=r.change??=new Float32Array(r.raw.length);
        for(let j=0;j<delta.length;j++){
          const valid=Number.isFinite(delta[j]);
          values[2*j]=valid?delta[j]:0;
          values[2*j+1]=valid?1:0;
        }
      }
      const geo=r.patch,attr=geo.getAttribute('surfaceCp');
      if(attr){
        attr.array=values;
        attr.needsUpdate=true;
      }else geo.setAttribute('surfaceCp',new T.BufferAttribute(values,2).setUsage(T.DynamicDrawUsage));
    }
    if(!refresh)this.render(false);
  }
  pick(clientX,clientY,camera){
    if(!this.painted||this.busy||!this.root)return;
    const rect=this.canvas.getBoundingClientRect();
    const ray=new T.Raycaster();
    ray.setFromCamera({x:(clientX-rect.left)/rect.width*2-1,y:1-(clientY-rect.top)/rect.height*2},camera);
    const hit=ray.intersectObject(this.root,true).find(r=>r.object.visible);
    if(!hit||hit.object.material!==this.material){this.probe?.(null);return;}
    const geometry=hit.object.geometry,index=[hit.face.a,hit.face.b,hit.face.c];
    const attr=geometry.getAttribute('surfaceCp');
    const vertices=index.map(i=>new T.Vector3().fromBufferAttribute(geometry.getAttribute('position'),i));
    const local=hit.object.worldToLocal(hit.point.clone());
    const weights=T.Triangle.getBarycoord(local,...vertices,new T.Vector3())?.toArray();
    if(!weights)return;
    let cp=0,support=0,limited=false;
    for(let k=0;k<3;k++){
      const status=attr.getY(index[k]),w=weights[k];
      cp+=attr.getX(index[k])*w;
      support+=Math.abs(status)*w;
      if(status<0&&w>1e-6)limited=true;
    }
    this.probe?.(support>.8?{cp:limited?null:cp/support,limited,difference:this.difference,
      x:clientX-rect.left,y:clientY-rect.top}:null);
  }
  destroy(){
    this.reset();this.material.dispose();
  }
}
