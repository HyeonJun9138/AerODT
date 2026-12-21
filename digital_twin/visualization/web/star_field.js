// Catalogue stars and the Milky Way are drawn at infinity in one environment pass.
import {milkyWayMesh} from './milky_way_mesh.js';

const CATALOGUE_URL=new URL('./bright_star_catalog.json',import.meta.url).href;
const DIRECTION_STYLE_SIZE=5;
const VERTEX_SIZE=7;
const MAX_STARS=8192;
const RAD=Math.PI/180;
const NEAR_DISTANCE_M=9e5;
const FAR_DISTANCE_M=1.8e8;
const LOG_DISTANCE_SPAN=Math.log(FAR_DISTANCE_M/NEAR_DISTANCE_M);
const REFERENCE_HEIGHT_PX=900;
const CORNERS=[[-1,-1],[1,-1],[1,1],[-1,1]];
const skyMeshes=new WeakMap();
let catalogueRequest;

const VERTEX=`
in vec3 direction;
in vec2 style;
in vec2 corner;
uniform float u_exposure;
uniform float u_pixelScale;
out vec3 v_tint;
out vec2 v_point;
out float v_opacity;
out float v_halo;
flat out float v_star;

void main() {
    vec3 ray = czm_viewRotation * (czm_temeToPseudoFixed * direction);
    vec4 clip = czm_projection * vec4(ray, 0.0);
    float exposure = sqrt(u_exposure);
    v_point = corner;
    v_star = abs(corner.x);
    v_halo = 0.0;

    if (v_star > 0.5) {
        float light = min(1.0, pow(10.0, -0.08 * (style.x - 0.4)));
        float warmth = smoothstep(-0.20, 1.5, style.y);
        float diameter = mix(4.7, 10.8, light) * u_pixelScale;
        clip.xy += corner * diameter * clip.w / czm_viewport.zw;
        v_tint = mix(vec3(0.84, 0.91, 1.0), vec3(1.0, 0.91, 0.79), warmth);
        v_opacity = 1.30 * exposure * mix(0.29, 1.0, light);
        v_halo = mix(0.16, 0.31, light * light);
    } else {
        v_tint = mix(vec3(0.56, 0.67, 0.87), vec3(0.90, 0.79, 0.70), style.y);
        v_opacity = exposure * style.x;
    }

    gl_Position = vec4(clip.xy, 0.0, clip.w);
}`;

const FRAGMENT=`
in vec3 v_tint;
in vec2 v_point;
in float v_opacity;
in float v_halo;
flat in float v_star;

void main() {
    float opacity = v_opacity;
    vec3 tint = v_tint;
    if (v_star > 0.5) {
        float radius2 = dot(v_point, v_point);
        float core = exp(-13.0 * radius2);
        float halo = exp(-3.6 * radius2) * (1.0 - smoothstep(0.42, 1.0, radius2));
        opacity = min(0.96, opacity * (core + v_halo * halo));
        tint = mix(v_tint, vec3(1.0), 0.55 * core);
    }
    out_FragColor = vec4(tint, opacity);
}`;

function catalogueVertices(rows){
  const vertices=new Float32Array(rows.length*DIRECTION_STYLE_SIZE);
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    if(!Array.isArray(row)||row.length!==4||!row.every(Number.isFinite))throw new Error('Invalid star catalogue row');
    const [ra,dec,magnitude,colour]=row;
    const declination=dec*RAD,cosDec=Math.cos(declination),offset=i*DIRECTION_STYLE_SIZE;
    vertices[offset]=cosDec*Math.cos(ra*RAD);
    vertices[offset+1]=cosDec*Math.sin(ra*RAD);
    vertices[offset+2]=Math.sin(declination);
    vertices[offset+3]=magnitude;
    vertices[offset+4]=colour;
  }
  return vertices;
}

function skyMesh(stars){
  const cached=skyMeshes.get(stars);
  if(cached)return cached;
  const band=milkyWayMesh();
  const bandVertices=band.vertices.length/DIRECTION_STYLE_SIZE;
  const starCount=stars.length/DIRECTION_STYLE_SIZE;
  const vertices=new Float32Array((bandVertices+4*starCount)*VERTEX_SIZE);
  const indices=new Uint16Array(band.indices.length+6*starCount);
  indices.set(band.indices);
  // Draw the diffuse band first. Its vertices have no screen-space offset.
  for(let vertex=0;vertex<bandVertices;vertex++){
    const start=vertex*DIRECTION_STYLE_SIZE;
    vertices.set(band.vertices.subarray(start,start+DIRECTION_STYLE_SIZE),vertex*VERTEX_SIZE);
  }
  for(let star=0;star<starCount;star++){
    const start=star*DIRECTION_STYLE_SIZE;
    const directionAndStyle=stars.subarray(start,start+DIRECTION_STYLE_SIZE);
    const firstVertex=bandVertices+4*star;
    for(let corner=0;corner<4;corner++){
      const offset=(firstVertex+corner)*VERTEX_SIZE;
      vertices.set(directionAndStyle,offset);
      vertices.set(CORNERS[corner],offset+DIRECTION_STYLE_SIZE);
    }
    indices.set([firstVertex,firstVertex+1,firstVertex+2,firstVertex,firstVertex+2,firstVertex+3],band.indices.length+6*star);
  }
  const mesh={vertices,indices};
  skyMeshes.set(stars,mesh);
  return mesh;
}

// The domain loader and all of its views share the same decoded catalogue.
export function loadStarCatalog(fetchImpl=globalThis.fetch){
  return catalogueRequest??=Promise.resolve().then(()=>fetchImpl(CATALOGUE_URL)).then(response=>{
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    return response.json();
  }).then(({schema,stars,credit})=>{
    if(schema!==1||!Array.isArray(stars)||!stars.length||stars.length>MAX_STARS||typeof credit!=='string')
      throw new Error('Invalid star catalogue');
    return {credit,vertices:catalogueVertices(stars)};
  }).catch(error=>{catalogueRequest=null;throw error;});
}

export class StarField {
  constructor(C,{brightness=()=>1,distance}={}){
    Object.assign(this,{C,brightness,distance});
    this.show=true;this.destroyed=false;this.catalogue=null;this.command=null;this.exposure=0;this.pixelScale=1;
  }
  setCatalog(catalogue){
    this.catalogue=catalogue;
    this.credit=new this.C.Credit(catalogue.credit);
  }
  build(context){
    const C=this.C,{vertices,indices}=skyMesh(this.catalogue.vertices);
    const vertexBuffer=C.Buffer.createVertexBuffer({context,typedArray:vertices,usage:C.BufferUsage.STATIC_DRAW});
    const indexBuffer=C.Buffer.createIndexBuffer({context,typedArray:indices,usage:C.BufferUsage.STATIC_DRAW,
      indexDatatype:C.IndexDatatype.UNSIGNED_SHORT});
    const strideInBytes=VERTEX_SIZE*Float32Array.BYTES_PER_ELEMENT;
    const attribute=(index,componentsPerAttribute,offsetInBytes)=>({index,vertexBuffer,componentsPerAttribute,offsetInBytes,
      componentDatatype:C.ComponentDatatype.FLOAT,strideInBytes});
    const vertexArray=new C.VertexArray({context,indexBuffer,attributes:[attribute(0,3,0),attribute(1,2,12),attribute(2,2,20)]});
    const shaderProgram=C.ShaderProgram.fromCache({context,attributeLocations:{direction:0,style:1,corner:2},
      vertexShaderSource:new C.ShaderSource({sources:[VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[FRAGMENT]})});
    const renderState=C.RenderState.fromCache({depthTest:{enabled:false},depthMask:false,blending:C.BlendingState.ALPHA_BLEND});
    this.command=new C.DrawCommand({owner:this,vertexArray,shaderProgram,renderState,count:indices.length,
      primitiveType:C.PrimitiveType.TRIANGLES,pass:C.Pass.ENVIRONMENT,modelMatrix:C.Matrix4.IDENTITY,
      uniformMap:{u_exposure:()=>this.exposure,u_pixelScale:()=>this.pixelScale}});
  }
  update(frameState){
    const {SCENE3D,MORPHING}=this.C.SceneMode;
    if(this.destroyed||!this.show||!this.catalogue||!frameState.passes?.render||
      (frameState.mode!==SCENE3D&&frameState.mode!==MORPHING))return;
    if(!this.command)this.build(frameState.context);
    const distance=this.distance?.()??frameState.camera?.positionCartographic?.height;
    const metres=Number.isFinite(distance)?distance:0;
    const t=Math.min(1,Math.log(Math.max(1,metres/NEAR_DISTANCE_M))/LOG_DISTANCE_SPAN);
    this.exposure=(.14+.34*t*t*(3-2*t))*this.brightness()*(frameState.morphTime??1);
    const ratio=frameState.pixelRatio||1;
    const cssHeight=(frameState.context.drawingBufferHeight??REFERENCE_HEIGHT_PX)/ratio;
    const viewportScale=Math.min(1.3,Math.max(1,Math.sqrt(cssHeight/REFERENCE_HEIGHT_PX)));
    this.pixelScale=Math.min(2,Math.max(.65,ratio))*viewportScale;
    frameState.creditDisplay?.addCreditToNextFrame?.(this.credit);
    return this.command;
  }
  isDestroyed(){return this.destroyed;}
  destroy(){
    if(this.destroyed)return;
    this.destroyed=true;
    this.command?.vertexArray.destroy();
    this.command?.shaderProgram.destroy();
    this.command=null;this.catalogue=null;
  }
}
