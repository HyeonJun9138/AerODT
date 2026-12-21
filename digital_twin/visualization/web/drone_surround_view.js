import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {CAMERA_ORDER} from './drone_camera_rig.js';
import {CameraEnvironmentLight} from './camera_environment_light.js';

// Back-project each point on the common surface into the four original, calibrated images.
// The texture is sRGB. Filtering between cameras takes place after the GPU decodes it to linear light.
const vertexShader = `
varying vec3 groundPoint;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.);
  groundPoint = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;
const fragmentShader = `
uniform sampler2D atlas;
uniform mat3 levelToBody;
uniform vec3 origins[4], axes[4], imageUps[4], imageRights[4];
uniform float halfAngle, edgeInset;
uniform bool directionsOnly;
uniform bool estimateRanges, useRanges;
uniform sampler2D ranges;
uniform vec2 rangeSize, displaySize;
varying vec3 groundPoint;

vec2 lensUV(int i, vec3 ray, out float radius) {
  radius = acos(clamp(dot(ray, axes[i]), -1., 1.)) / halfAngle;
  vec2 xy = vec2(dot(ray, imageRights[i]), dot(ray, imageUps[i]));
  vec2 disk = xy * (radius / max(length(xy), .000001));
  return (vec2(float(i - (i / 2) * 2), float(i / 2)) + .5 + vec2(.5,-.5)*disk)*.5;
}
vec4 projectPair(ivec2 pair, vec3 direction, float inverseRange) {
  float radius;
  return vec4(lensUV(pair.x,normalize(direction-origins[pair.x]*inverseRange),radius),
              lensUV(pair.y,normalize(direction-origins[pair.y]*inverseRange),radius));
}
float difference(vec3 a, vec3 b) {
  return dot(abs(sqrt(a)-sqrt(b)),vec3(.27,.51,.22));
}
float matchPatch(vec4 uv, vec4 dx, vec4 dy, vec4 centres) {
  vec4 disk = uv-centres;
  if (max(dot(disk.xy,disk.xy),dot(disk.zw,disk.zw))>.0605) return 1.;
  float cost=0.;
  for (int i=0; i<5; i++) {
    vec4 p=uv+(i==1?dx:i==2?-dx:i==3?dy:i==4?-dy:vec4(0.));
    cost+=min(.24,difference(textureLod(atlas,p.xy,1.25).rgb,textureLod(atlas,p.zw,1.25).rgb));
  }
  return cost*.2;
}

// Compare two simultaneous exposures along the virtual centre ray. Inverse
// range is used only to sample the contributing lenses for this output pixel.
float centreInverseRange(ivec2 pair, vec3 direction, vec4 projected, float prior) {
  vec4 uv=prior==0.?projected:projectPair(pair,direction,0.);
  vec3 horizontal=normalize(cross(direction,abs(direction.y)<.9?vec3(0.,1.,0.):vec3(1.,0.,0.)));
  vec3 vertical=cross(horizontal,direction);
  vec4 dx=projectPair(pair,normalize(direction+.005*horizontal),0.)-uv;
  vec4 dy=projectPair(pair,normalize(direction+.005*vertical),0.)-uv;
  vec4 centres=(vec4(pair.x%2,pair.x/2,pair.y%2,pair.y/2)+.5)*.5;
  float original=matchPatch(projected,dx,dy,centres);
  if (original<.014 || original>=1.) return -1.;
  // The fisheye locus is smooth over the 5–8 cm mount offsets. Three exact
  // projections locate it; the selected sample is projected exactly below.
  vec4 one=projectPair(pair,direction,1.)-uv;
  vec4 bend=(projectPair(pair,direction,2.)-uv-2.*one)*.5;
  float best=original, winner=prior;
  for (int i=0; i<=16; i++) {
    float inv=float(i)*.125;
    float cost=matchPatch(uv+inv*(one+(inv-1.)*bend),dx,dy,centres);
    if (cost<best) {best=cost;winner=inv;}
  }
  float middle=winner;
  for (int i=0; i<4; i++) {
    float inv=middle+float(i<2?i-2:i-1)*.04;
    if(inv<=0. || inv>2.) continue;
    float cost=matchPatch(uv+inv*(one+(inv-1.)*bend),dx,dy,centres);
    if (cost<best) {best=cost;winner=inv;}
  }
  if (best>=.045 || best>=original*.65 || original-best<=.010) return -1.;
  vec4 choice=projectPair(pair,direction,winner);
  float broad=matchPatch(choice,dx*3.4,dy*3.4,centres);
  float broadOriginal=matchPatch(projected,dx*3.4,dy*3.4,centres);
  if (broad>.045 || broad>=broadOriginal*.76) return -1.;
  // Keep a real feature fixed in one source at a time. An equally good distant
  // match in either direction is common on repeating windows and stone joints.
  float radius;
  vec3 fromA=normalize(direction-origins[pair.x]*winner);
  vec3 fromB=normalize(direction-origins[pair.y]*winner);
  vec2 infinityA=lensUV(pair.x,fromB,radius), infinityB=lensUV(pair.y,fromA,radius);
  vec2 deltaA=lensUV(pair.x,normalize(fromB+origins[pair.y]-origins[pair.x]),radius)-infinityA;
  vec2 deltaB=lensUV(pair.y,normalize(fromA+origins[pair.x]-origins[pair.y]),radius)-infinityB;
  float limit=max(.009,(best+broad)*.66);
  for (int j=0;j<9;j++) {
    float other=float(j)*.25;
    if (abs(other-winner)<.16) continue;
    if (matchPatch(vec4(choice.xy,infinityB+other*deltaB),dx*2.,dy*2.,centres)<limit ||
        matchPatch(vec4(infinityA+other*deltaA,choice.zw),dx*2.,dy*2.,centres)<limit) return -1.;
  }
  return winner;
}

// Find a locally supported disparity before moving any colour. Independent
// accept/reject decisions at each pixel would tear a continuous window edge.
vec2 neighbourhoodRange(float guide) {
  vec2 cell=gl_FragCoord.xy*rangeSize/displaySize-.5;
  ivec2 middle=ivec2(floor(cell+.5));
  float bins[12], weight[25], depths[25], available=0.;
  for(int b=0;b<12;b++)bins[b]=0.;
  for(int j=0;j<25;j++){
    ivec2 ij=middle+ivec2(j%5-2,j/5-2);
    vec4 sampleRange=texelFetch(ranges,clamp(ij,ivec2(0),ivec2(rangeSize)-1),0);
    vec2 d=vec2(ij)-cell;
    float w=sampleRange.g*exp2(-.38*dot(d,d))/(1.+3.*abs(guide-sampleRange.b));
    float inv=sampleRange.r*2., bin=inv*5.5;
    int low=int(floor(bin));
    bins[low]+=w*(1.-fract(bin));
    bins[min(low+1,11)]+=w*fract(bin);
    available+=w;weight[j]=w;depths[j]=inv;
  }
  if(available<.08)return vec2(0.);
  int peak=0;
  for(int b=1;b<12;b++)if(bins[b]>bins[peak])peak=b;
  float count=0.,sum=0.;
  for(int j=0;j<25;j++){
    float w=weight[j]*(1.-smoothstep(.12,.30,abs(depths[j]-float(peak)/5.5)));
    count+=w;sum+=w*depths[j];
  }
  float confidence=smoothstep(.10,.90,count)*smoothstep(.42,.73,count/available);
  return vec2(sum/max(count,.00001),confidence);
}
void main() {
  vec3 bodyPoint = levelToBody * groundPoint;
  vec3 color = vec3(0.);
  float total = 0.;
  vec2 uv[4], gradientsX[4], gradientsY[4];
  vec3 samples[4];
  ivec2 pair=ivec2(0);
  vec2 supports=vec2(-1.);
  for (int i = 0; i < 4; ++i) {
    vec3 ray = normalize(directionsOnly ? bodyPoint : bodyPoint - origins[i]);
    float radius;
    uv[i]=lensUV(i,ray,radius);
    gradientsX[i]=dFdx(uv[i]); gradientsY[i]=dFdy(uv[i]);
    if (radius >= 1. - edgeInset) continue;
    float weight = pow(1. - radius * radius, directionsOnly ? 4. : 2.);
    samples[i]=textureGrad(atlas,uv[i],gradientsX[i],gradientsY[i]).rgb;
    if (weight>supports.x) {supports=vec2(weight,supports.x);pair=ivec2(i,pair.x);}
    else if (weight>supports.y) {supports.y=weight;pair.y=i;}
    color += weight * samples[i];
    total += weight;
  }
  vec3 original=color/max(total,.000001);
  float guide=dot(sqrt(original),vec3(.27,.51,.22));
  if (estimateRanges) {
    float inv=-1.;
    float prior=directionsOnly?0.:1./max(.001,length(bodyPoint));
    if (prior<=2. && supports.y>max(.000001,.12*supports.x) && difference(samples[pair.x],samples[pair.y])>.014) {
      inv=centreInverseRange(pair,normalize(bodyPoint),vec4(uv[pair.x],uv[pair.y]),prior);
    }
    gl_FragColor=vec4(max(0.,inv)*.5,inv>=0.?1.:0.,guide,1.);
    return;
  }
  if (useRanges && supports.y>0.) {
    vec2 matched=neighbourhoodRange(guide);
    if(matched.y>.001) {
      vec3 direction=normalize(bodyPoint),corrected=vec3(0.);
      float sum=0.;
      for(int i=0;i<4;i++) {
        float radius;
        vec2 p=lensUV(i,normalize(direction-origins[i]*matched.x),radius);
        if(radius>=1.-edgeInset) continue;
        float weight=pow(1.-radius*radius,directionsOnly?4.:2.);
        corrected+=weight*textureGrad(atlas,p,gradientsX[i],gradientsY[i]).rgb;
        sum+=weight;
      }
      if(sum>.000001)color=mix(original,corrected/sum,matched.y)*total;
    }
  }
  gl_FragColor = vec4(total > .000001 ? color / total : vec3(.012), 1.);
  #include <colorspace_fragment>
}`;

// +X right, +Y up, -Z towards the nose. Heading is removed in this aircraft-relative view.
const fromFrd = ([f, r, d]) => new T.Vector3(r, -d, -f);
const vecArray = () => CAMERA_ORDER.map(() => new T.Vector3());
const radians = T.MathUtils.degToRad;
const degrees = T.MathUtils.radToDeg;
const lookFocalLength = 1 / Math.tan(radians(66 / 2));

function bowlGeometry() {
  const points = [new T.Vector2(0, 0), new T.Vector2(1, 0)];
  for (let i = 1; i <= 32; i++) {
    const angle = i * Math.PI / 32;
    points.push(new T.Vector2(1 + Math.sin(angle), 1 - Math.cos(angle)));
  }
  points.push(new T.Vector2(0, 2));
  return new T.LatheGeometry(points, 96);
}

function disposeModel(model) {
  const resources = new Set();
  model?.traverse(node => {
    if (!node.isMesh) return;
    resources.add(node.geometry);
    for (const mat of [].concat(node.material)) {
      resources.add(mat);
      for (const property of Object.values(mat)) if (property?.isTexture) resources.add(property);
    }
  });
  for (const resource of resources) resource.dispose();
}

// Both the parking-style view and the reconstructed scene project the same calibrated exposure.
export class CameraAtlasProjection {
  constructor(renderer, alignSurface=false) {
    this.alignSurface=alignSurface;
    this.texture = new T.Texture();
    this.texture.flipY = false;
    this.texture.colorSpace = T.SRGBColorSpace;
    this.texture.generateMipmaps = true;
    this.texture.minFilter = T.LinearMipmapLinearFilter;
    this.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const uniforms = this.uniforms = {atlas: {value: this.texture}, levelToBody: {value: new T.Matrix3()},
      origins: {value: vecArray()}, axes: {value: vecArray()}, imageUps: {value: vecArray()}, imageRights: {value: vecArray()},
      halfAngle: {value: 1}, edgeInset: {value: 0}, directionsOnly: {value: false},
      estimateRanges:{value:false}, useRanges:{value:false},
      ranges:{value:null}, rangeSize:{value:new T.Vector2()}, displaySize:{value:new T.Vector2()}};
    this.material = new T.ShaderMaterial({uniforms, vertexShader, fragmentShader, side: T.DoubleSide});
    this.bowl = new T.Mesh(bowlGeometry(), this.material);
  }

  update({rig, height_m}, image, bodyMatrix) {
    const u = this.uniforms, key = JSON.stringify(rig);
    if (key !== this.calibration) {
      (rig.order ?? CAMERA_ORDER).forEach((id, i) => {
        const mount = rig.mounts.find(m => m.id === id);
        u.origins.value[i].copy(fromFrd(mount.offset_frd_m));
        const axis = u.axes.value[i].copy(fromFrd(mount.direction_frd)).normalize();
        const up = u.imageUps.value[i].copy(fromFrd(mount.image_up_frd)).normalize();
        u.imageRights.value[i].crossVectors(axis, up).normalize();
      });
      u.halfAngle.value = radians(rig.hfov_deg / 2);
      u.edgeInset.value = 2 / rig.width_px;
      const offset=Math.max(...u.origins.value.map(origin=>origin.length()));
      this.shortBaseline=offset>0 && offset<=.10 && rig.width_px>=1024;
      this.calibration = key;
    }
    u.levelToBody.value.setFromMatrix4(bodyMatrix).transpose();
    this.bowl.position.y = -height_m;
    this.bowl.scale.setScalar(Math.max(9, height_m * 2.5));
    this.texture.image = image;
    this.texture.needsUpdate = true;
  }

  prepareRanges(renderer,scene,camera,aircraft) {
    const u=this.uniforms;
    u.useRanges.value=false;u.ranges.value=null;
    if(!this.shortBaseline || !(u.directionsOnly.value || this.alignSurface))return;
    const size=renderer.getDrawingBufferSize(u.displaySize.value);
    const scale=Math.min(1/3,640/Math.max(size.x,size.y));
    const w=Math.max(1,Math.ceil(size.x*scale)), h=Math.max(1,Math.ceil(size.y*scale));
    this.rangeTarget??=new T.WebGLRenderTarget(w,h,{minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthBuffer:true});
    this.rangeTarget.setSize(w,h);
    u.rangeSize.value.set(w,h);
    const previous=renderer.getRenderTarget(),visible=aircraft.visible;
    try {
      aircraft.visible=false;u.estimateRanges.value=true;
      renderer.setRenderTarget(this.rangeTarget);renderer.render(scene,camera);
    } finally {
      u.estimateRanges.value=false;aircraft.visible=visible;renderer.setRenderTarget(previous);
    }
    u.ranges.value=this.rangeTarget.texture;u.useRanges.value=true;
  }

  dispose() {
    this.rangeTarget?.dispose();
    this.texture.dispose();
    this.bowl.geometry.dispose();
    this.material.dispose();
  }
}

export class DroneSurroundView {
  constructor(canvas, onScale) {
    this.canvas = canvas;
    this.onScale = onScale;
    this.renderer = new T.WebGLRenderer({canvas, antialias: true, alpha: false});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 3));
    this.scene = new T.Scene();
    this.projection = new CameraAtlasProjection(this.renderer,true);
    this.floor = new T.Mesh(new T.PlaneGeometry(2, 2), this.projection.material);
    this.floor.rotation.x = -Math.PI / 2;
    this.bowl = this.projection.bowl;
    this.sphere = new T.Mesh(new T.SphereGeometry(1, 64, 40), this.projection.material);
    this.sphere.visible = false;
    this.body = new T.Group();
    const sun = this.sun = new T.DirectionalLight(0xfff5e4, 2.1);
    sun.position.set(-3, 6, 2);
    this.fill=new T.HemisphereLight(0xe4f4ff,0xa39784,2.1);
    this.scene.add(this.floor,this.bowl,this.sphere,this.body,this.fill,sun);
    this.top = new T.OrthographicCamera(-1, 1, 1, -1, .02, 2000);
    this.top.up.set(0, 0, -1);
    this.top.position.set(0, 8, 0);
    this.top.lookAt(0, 0, 0);
    this.orbit = new T.PerspectiveCamera(53, 1, .02, 2000);
    // OrbitControls supplies pointer, keyboard-button and pinch navigation. Its orthographic
    // zoom changes focal length while the rendered lens stays at the capture centre.
    this.aim = new T.OrthographicCamera(-1, 1, 1, -1, .01, 4);
    this.lens = new T.PerspectiveCamera(66, 1, .01, 4);
    this.controls = new OrbitControls(this.orbit, canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = false;
    this.controls.minPolarAngle = .07;
    this.controls.maxPolarAngle = Math.PI / 2 - .06;
    this.controls.minDistance = .85;
    this.controls.maxDistance = 12;
    this.controls.minZoom = 1 / (lookFocalLength * Math.tan(radians(105 / 2)));
    this.controls.maxZoom = 1 / (lookFocalLength * Math.tan(radians(28 / 2)));
    this.controls.addEventListener('change', () => {
      if (this.mode === 'panorama') this.onLookChange?.(this.lookAngles());
      this.draw();
    });
    this.controls.addEventListener('start', () => { if (this.mode === 'panorama') this.onManualLook?.(); });
    this.mode = 'top';
    this.reset();
    this.resize = new ResizeObserver(() => this.draw());
    this.resize.observe(canvas);
  }

  async loadModel(url) {
    const scene = (await new GLTFLoader().loadAsync(url)).scene;
    if (this.disposed) {disposeModel(scene); return;}
    this.model = scene;
    // The camera-quad asset is authored in metres, +Z nose and +Y up.
    scene.rotation.y = Math.PI;
    this.body.add(scene);
    this.draw();
  }

  setActive(active) {
    this.active = active;
    this.controls.enabled = active && this.mode !== 'top';
    if (active) this.draw();
  }

  setMode(mode) {
    this.mode = mode;
    const panorama = mode === 'panorama';
    this.controls.object = panorama ? this.aim : this.orbit;
    this.controls.minDistance = panorama ? 1 : .85;
    this.controls.maxDistance = panorama ? 1 : 12;
    this.controls.minPolarAngle = panorama ? radians(.5) : .07;
    this.controls.maxPolarAngle = panorama ? radians(179.5) : Math.PI / 2 - .06;
    this.controls.rotateSpeed = panorama ? -.65 : 1;
    this.controls.enabled = this.active && mode !== 'top';
    this.controls.update();
    this.draw();
  }

  lookAngles() {
    const p = this.aim.position;
    return [degrees(Math.atan2(-p.x, p.z)), degrees(Math.asin(T.MathUtils.clamp(-p.y / p.length(), -1, 1))),
      degrees(2 * Math.atan(1 / (lookFocalLength * this.aim.zoom)))].map(v => Math.round(v * 10) / 10);
  }

  setLook(bearing, elevation, field) {
    if (![bearing, elevation, field].every(Number.isFinite)) return;
    const previousZoom = this.aim.zoom;
    const a = radians(bearing), e = radians(T.MathUtils.clamp(elevation, -89.5, 89.5));
    this.aim.position.set(-Math.sin(a) * Math.cos(e), -Math.sin(e), Math.cos(a) * Math.cos(e));
    this.aim.zoom = 1 / (lookFocalLength * Math.tan(radians(T.MathUtils.clamp(field, 28, 105) / 2)));
    this.aim.updateProjectionMatrix();
    if (this.mode === 'panorama') {
      this.controls.update();
      if (this.aim.zoom !== previousZoom) {
        this.onLookChange?.(this.lookAngles());
        this.draw();
      }
    }
  }

  reset() {
    this.zoom = 1;
    this.setLook(0, 0, 66);
    this.orbit.position.set(.70,.49,2.12);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.draw();
  }

  navigate(action) {
    if (this.mode === 'panorama') {
      const [a, e, f] = this.lookAngles();
      const step = f / 7;
      this.setLook(a + (action === 'right' ? step : action === 'left' ? -step : 0),
        e + (action === 'up' ? step : action === 'down' ? -step : 0),
        f * (action === 'in' ? .84 : action === 'out' ? 1 / .84 : 1));
    } else if (this.mode === 'top') {
      if (action !== 'in' && action !== 'out') return;
      this.zoom = T.MathUtils.clamp(this.zoom * (action === 'in' ? 1.22 : 1 / 1.22), .4, 4);
    } else {
      const orbit = new T.Spherical().setFromVector3(this.orbit.position);
      if (action === 'in' || action === 'out') orbit.radius = T.MathUtils.clamp(orbit.radius *
        (action === 'in' ? .84 : 1 / .84), this.controls.minDistance, this.controls.maxDistance);
      if (action === 'left' || action === 'right') orbit.theta += action === 'left' ? -.24 : .24;
      if (action === 'up' || action === 'down') orbit.phi = T.MathUtils.clamp(orbit.phi +
        (action === 'up' ? -.16 : .16), this.controls.minPolarAngle, this.controls.maxPolarAngle);
      this.orbit.position.setFromSpherical(orbit);
      this.controls.update();
    }
    this.draw();
  }

  update(observation, image, look) {
    const {height_m, pitch_deg, roll_deg} = observation;
    this.body.rotation.set(radians(pitch_deg), 0, -radians(roll_deg), 'XYZ');
    this.body.updateMatrix();
    this.height = height_m;
    this.floor.position.y = -height_m;
    this.projection.update(observation, image, this.body.matrix);
    this.lightPose=observation;
    if(look){
      this.updatingFrame=true;
      try { this.setLook(...look); } finally { this.updatingFrame=false; }
    }
    this.draw();
  }

  draw() {
    if (!this.active || this.height === undefined || this.disposed || this.updatingFrame) return;
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    if (!width || !height) return;
    if (this.width !== width || this.pixelHeight !== height) {
      this.renderer.setSize(width, height, false);
      this.width = width;
      this.pixelHeight = height;
    }
    const aspect = width / height, top = this.mode === 'top';
    const panorama = this.mode === 'panorama';
    this.floor.visible = top;
    this.bowl.visible = this.mode === 'orbit';
    this.body.visible = !panorama;
    if(this.body.visible&&this.model&&this.lightPose){
      this.cameraLight??=new CameraEnvironmentLight(this.renderer,this.projection);
      this.scene.environment=this.cameraLight.update(this.lightPose);
      this.scene.environmentIntensity=1.55;
      this.sun.intensity=1.25;this.fill.intensity=.58;
    }
    this.sphere.visible = panorama;
    this.projection.uniforms.directionsOnly.value = panorama;
    if (top) {
      const metres = T.MathUtils.clamp(this.height * 2.3, 2.8, 18) / this.zoom;
      this.top.top = metres / 2;
      this.top.bottom = -this.top.top;
      this.top.right = this.top.top * aspect;
      this.top.left = -this.top.right;
      this.top.far = Math.max(100, this.height + 20);
      this.floor.scale.setScalar(Math.max(this.top.top, this.top.right) * 1.05);
      this.top.updateProjectionMatrix();
      this.onScale(height / metres);
    } else if (panorama) {
      this.lens.quaternion.copy(this.aim.quaternion);
      this.lens.aspect = aspect;
      this.lens.fov = degrees(2 * Math.atan(1 / (lookFocalLength * this.aim.zoom)));
      this.lens.updateProjectionMatrix();
    } else {
      this.orbit.aspect = aspect;
      this.orbit.far = Math.max(100, this.bowl.scale.x * 6);
      this.orbit.updateProjectionMatrix();
    }
    const camera=top ? this.top : panorama ? this.lens : this.orbit;
    this.projection.prepareRanges(this.renderer,this.scene,camera,this.body);
    this.renderer.render(this.scene,camera);
  }

  dispose() {
    this.disposed = true;
    this.resize.disconnect();
    this.controls.dispose();
    disposeModel(this.model);
    this.cameraLight?.dispose();
    this.projection.dispose();
    this.floor.geometry.dispose();
    this.sphere.geometry.dispose();
    this.renderer.dispose();
  }
}
