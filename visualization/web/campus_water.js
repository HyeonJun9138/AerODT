import * as T from 'three';

// The mapped lake and its island use the aerial photograph below as their base colour.
// A low-frequency reflection probe captures the same photographed skyline as the four cameras.
// The sun (`light`: its direction towards the sun, colour and strength of the scene's lighting) glints on the ripples.
export class CampusWater {
  constructor(features,[north,east],sky,light=null) {
    this.group=new T.Group();this.probes=new Map();
    const sunColour=new T.Color(light?.color??0xffffff).multiplyScalar(light?.strength??0);
    this.material=new T.ShaderMaterial({
      side:T.DoubleSide,transparent:true,depthWrite:false,
      uniforms:{sky:{value:sky},surroundings:{value:null},hasProbe:{value:false},simTime:{value:0},
        sunDirection:{value:new T.Vector3(...(light?.direction??[0,1,0])).normalize()},sunColour:{value:sunColour}},
      vertexShader:`varying vec3 surface;
        void main(){surface=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(surface,1.);}`,
      fragmentShader:`uniform sampler2D sky;uniform samplerCube surroundings;uniform bool hasProbe;
        uniform float simTime;uniform vec3 sunDirection,sunColour;varying vec3 surface;
        vec2 ripple(vec2 p,vec2 k,float t,float amplitude){
          vec2 along=normalize(k),across=vec2(-along.y,along.x);
          float phase=dot(p,k)+t+.66*sin(dot(p,across)*.13+t*.17);
          float pixelPhase=length(vec2(dFdx(phase),dFdy(phase)));
          float resolved=1.-smoothstep(.55,2.95,pixelPhase);
          float group=.74+.26*sin(dot(p,across)*.074+dot(p,along)*.039+t*.12);
          return along*(amplitude*group*resolved*cos(phase));
        }
        void main(){
          vec2 p=surface.xz;float t=simTime;float footprint=max(length(dFdx(p)),length(dFdy(p)));
          vec2 slope=ripple(p,vec2(.51,.23),t*.81,.010)+ripple(p,vec2(.48,-1.21),-t*1.30,.014)
                    +ripple(p,vec2(1.70,.92),t*1.72,.018)+ripple(p,vec2(-2.41,3.02),-t*2.11,.015)
                    +ripple(p,vec2(6.7,3.3),t*2.89,.013)+ripple(p,vec2(1.2,11.4),-t*3.50,.012);
          vec3 n=normalize(vec3(-slope.x,1.,-slope.y));
          vec3 eye=normalize(cameraPosition-surface),r=reflect(-eye,n);
          vec2 uv=vec2(atan(r.z,r.x)*.15915494+.5,asin(clamp(r.y,-1.,1.))*.31830989+.5);
          vec3 reflected=hasProbe?textureCube(surroundings,r,1.+smoothstep(.08,2.,footprint)).rgb:texture2D(sky,uv).rgb;
          float fresnel=.020+.980*pow(1.-clamp(dot(n,eye),0.,1.),5.);
          // The sun on the water: a broad sheen where the surface faces it, and a tight glint on the ripples that
          // face it exactly. Far away the ripples merge, and the glint widens and dims with them.
          float facing=max(dot(r,sunDirection),0.);
          float tight=mix(1800.,260.,smoothstep(.05,1.2,footprint));
          vec3 sun=sunColour*(.22*pow(facing,90.)+1.6*pow(facing,tight));
          float lit=clamp(dot(sun,vec3(.299,.587,.114)),0.,1.);
          gl_FragColor=vec4(reflected*(1.-lit)+sun,max(.035+.76*fresnel,lit));
          #include <colorspace_fragment>
        }`
    });
    const extent=new T.Box3();
    for(const f of features){
      const ring=pts=>{
        const p=pts.map(([n,e])=>new T.Vector2(e-east,n-north));
        if(p.length>1&&p[0].equals(p[p.length-1]))p.pop();
        return p;
      };
      const outline=ring(f.points),holes=(f.holes??[]).map(ring);
      const polygon=new T.Shape(outline);polygon.holes=holes.map(v=>new T.Path(v));
      const geometry=new T.ShapeGeometry(polygon);geometry.rotateX(-Math.PI/2);
      const lake=new T.Mesh(geometry,this.material);lake.position.y=.018;
      this.group.add(lake);extent.expandByObject(lake);
    }
    this.center=extent.getCenter(new T.Vector3());
  }

  // The reflection probe of each renderer is drawn into a second cube one face per call and shown once all six are
  // in, so the water never shows a half-made cube. Drawn whole at once, the six faces stopped the picture for one
  // frame every 65 m of flight and the reflections jumped; one face a call spreads that over six calls, which lets
  // the probe follow the aircraft every 30 m instead. The first probe of a renderer is drawn whole, as before.
  prepare(renderer,scene,n,e,t) {
    this.material.uniforms.simTime.value=t;
    if(!this.group.children.length)return;
    let probe=this.probes.get(renderer);
    if(!probe){
      const cube=()=>new T.WebGLCubeRenderTarget(256,{generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter});
      const front=cube(),back=cube();
      probe={front,back,camera:new T.CubeCamera(.4,2200,back),e:Infinity,n:Infinity,t:-1,face:-1,ready:false};
      this.probes.set(renderer,probe);
    }
    if(probe.face<0&&(Math.hypot(e-probe.e,n-probe.n)>30||(probe.t<1&&t-probe.t>6))){
      // A point on the lake, weighted towards the viewing shore, limits shoreline parallax.
      probe.camera.position.set(T.MathUtils.lerp(this.center.x,e,.28),1.35,T.MathUtils.lerp(this.center.z,-n,.28));
      probe.camera.updateMatrixWorld();
      probe.face=0;probe.next={e,n,t};
    }
    if(probe.face>=0){
      const last=probe.ready?probe.face:5;
      // Only what stands is reflected: the scene names what to leave out of the probe (`leaveOut`).
      const hidden=(this.leaveOut?.()??[]).filter(object=>object.visible);
      for(const object of hidden)object.visible=false;
      this.group.visible=false;
      const autoClear=renderer.autoClear;
      try{
        renderer.autoClear=true;
        for(;probe.face<=last;probe.face++)this.drawFace(renderer,scene,probe,probe.face);
      }finally{
        renderer.autoClear=autoClear;this.group.visible=true;
        for(const object of hidden)object.visible=true;
      }
      if(probe.face>5){
        [probe.front,probe.back]=[probe.back,probe.front];
        probe.camera.renderTarget=probe.back;
        Object.assign(probe,probe.next,{face:-1,ready:true});
      }
    }
    this.material.uniforms.surroundings.value=probe.front.texture;
    this.material.uniforms.hasProbe.value=probe.ready;
  }

  // One face of CubeCamera.update (three r180): mipmaps are made with the last face.
  drawFace(renderer,scene,probe,face){
    const camera=probe.camera,target=probe.back;
    if(camera.coordinateSystem!==renderer.coordinateSystem){
      camera.coordinateSystem=renderer.coordinateSystem;camera.updateCoordinateSystem();
    }
    const current=renderer.getRenderTarget(),currentFace=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
    const xr=renderer.xr.enabled;
    renderer.xr.enabled=false;
    target.texture.generateMipmaps=face===5;
    try{
      renderer.setRenderTarget(target,face,camera.activeMipmapLevel);
      renderer.render(scene,camera.children[face]);
    }finally{
      target.texture.generateMipmaps=true;
      renderer.setRenderTarget(current,currentFace,level);
      renderer.xr.enabled=xr;
    }
    if(face===5)target.texture.needsPMREMUpdate=true;
  }

  dispose() {
    for(const p of this.probes.values()){p.front.dispose();p.back.dispose();}
    for(const m of this.group.children)m.geometry.dispose();
    this.material.dispose();
  }
}
