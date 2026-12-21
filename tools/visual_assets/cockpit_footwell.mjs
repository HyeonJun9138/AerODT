import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// Pilot footwell in the same +X nose, +Y up, +Z right frame as the cabin
// glass. Dimensions measured on the published rigs before their root scale.
// Each station is [x, floor y, inner half-width, sill y]. The upper return
// runs into the window rail. The toe board ends inside the instrument case.
const raised = [
  [1.64,.55,.473,.835], [1.88,.60,.482,.85], [2.03,.644,.464,.855],
  [2.105,.656,.44,.86], [2.16,.663,.413,.878], [2.20,.677,.396,.899],
  [2.245,.685,.381,.931], [2.29,.692,.359,.965], [2.323,.697,.335,.979],
];
const kit = [
  [1.61,.545,.456,.805], [1.86,.545,.452,.81], [2.07,.545,.436,.817],
  [2.16,.545,.419,.825], [2.22,.545,.406,.833], [2.267,.545,.385,.848],
  [2.302,.545,.359,.864], [2.321,.545,.34,.873],
];
const sideBySide = [
  [-.18,.516,.64,.872], [.31,.516,.64,.885], [.58,.516,.629,.914],
  [.77,.516,.613,.935], [.92,.516,.582,.949], [.987,.516,.526,.972],
  [1.027,.516,.492,.977],
];

// OpenVSP cabins have a common shelf but different nose widths. Half widths
// in the NAV frame measured on Cabin_panel, including the offset tandem pods.
const shelfWidth=new Map([
  ['nasa_lift_cruise',.66],['nasa_multi_tiltrotor',.60],['nasa_qsmr',.68],
  ['nasa_quadrotor_collflap',.69],['nasa_quadrotor_rpm',.69],['nasa_side_by_side',.63],
  ['nasa_tiltduct_cross',.60],['nasa_tiltduct_direct',.60],['nasa_tiltwing',.66],
]);

// The original OpenVSP occupant placeholders overlap the finished seat kit.
const placeholders=new Map([
  ['nasa_qsmr',['VSP_Payload_033.fpax','VSP_Seat']],
  ['nasa_quadrotor_collflap',['VSP_fseats']],
]);

export function footwellMesh(profile,assetId) {
  const module=profile?.cockpit_module, fit=module?.transplant;
  const twin=assetId==='volocity', shelf=shelfWidth.get(assetId);
  if (!twin && !shelf && !module?.version?.startsWith('kp2a_')) return null;
  const scale=fit?.scale??[1,1,1];
  const shift=shelf ? profile?.screens?.find(s=>s.id==='nav')?.center : fit?.translation??[0,0,0];
  if (![scale,shift].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)) ||
      scale.some(x=>x<=0)) return null;
  const stations=shelf ? [
    [-.88,-.81,shelf+.06,-.266],[-.65,-.81,shelf+.08,-.25],[-.45,-.81,shelf+.08,-.232],
    [-.24,-.81,shelf+.064,-.206],[-.10,-.81,shelf+.03,-.163],[.048,-.81,shelf-.036,-.106],
  ] : twin ? sideBySide : fit ? kit : raised;
  const duct=assetId==='nasa_tiltduct_cross'||assetId==='nasa_tiltduct_direct';
  const positions=[], uv=[], indices=[];
  // The single atlas has a separate upper lip, rubber seal and vent tile.
  function patch(points,tile,u0=0,u1=1) {
    const base=positions.length/3;
    const coords=[[u0,0],[u1,0],[u1,1],[u0,1]];
    for (let i=0;i<4;i++) {
      const [x,y,z]=points[i].map((v,j)=>v*scale[j]+shift[j]);
      positions.push(x,-z,y);
      const [u,v]=coords[i];
      uv.push((256*(tile%4)+3+250*u)/1024,1-(256*Math.floor(tile/4)+3+250*v)/512);
    }
    indices.push(base,base+1,base+2,base,base+2,base+3);
  }
  // The outward flange reaches the skin. Only its inside is seen from the seat.
  function section([x,y,w,h],side) {
    const p=(z,b)=>[x,b,z*side];
    if(duct && x>=-.45)w=Math.min(w,.55-.18*x);
    const inset=twin ? .106 : .025;
    // Keep the KP2's moulded heel plates above the backing layer.
    const floor=y+(stations===raised ? -.012 : .011);
    return [p(w+.052,h+.006),p(w+.017,h+.006),p(w+.007,h),
      p(w,h-.013),p(w,h-.024),p(w-.004,h-.028),
      p(w-inset,y+.103),p(w-inset-.036,y+.052),p(w-inset-.066,floor),p(0,floor)];
  }
  const bands=[2,1,3,2,1,0,2,4,4];
  for (const side of [-1,1]) {
    let previous=section(stations[0],side);
    for (let i=1;i<stations.length;i++) {
      const current=section(stations[i],side);
      for(let k=0;k<bands.length;k++){
        patch([previous[k],current[k],current[k+1],previous[k+1]],bands[k],
          (i-1)/(stations.length-1),i/(stations.length-1));
      }
      previous=current;
    }
  }
  if(stations===raised){
    // Bevel the two sides of the raised heel plate without skinning over its tread.
    for(const side of [-1,1]){
      const strip=([x,y])=>[[x,y-.016,side*.17],[x,y+.048,side*.245],[x,y+.082,side*.32]];
      for(let i=2;i<stations.length;i++){
        const prev=strip(stations[i-1]),next=strip(stations[i]);
        patch([prev[0],next[0],next[1],prev[1]],2);
        patch([prev[1],next[1],next[2],prev[2]],0);
      }
    }
  }
  const [x,y,w,h]=stations.at(-1);
  const front=(dx,top,z)=>[x+dx,top,z];
  // The lower slope leaves both pedal rails and their hinges in front of the liner.
  const foot=x-(twin ? .175 : .073);
  const face=(a,z)=>[x-.013*(1-a), y+.048+(h-y-.048)*a,z];
  const edge=w+.012;
  patch([face(1,-edge),face(1,edge),face(0,edge),face(0,-edge)],5);
  patch([face(0,-edge),face(0,edge),[foot,y-.01,edge],[foot,y-.01,-edge]],4);
  // A rolled edge under the dash and two kick panels tie it into the side consoles.
  const top=shelf ? -.135 : twin ? .912 : fit ? .838 : .957;
  const lower=shelf ? -.31 : twin ? .816 : fit ? .703 : .868;
  const z0=shelf ? shelf-.078 : twin ? .462 : .322;
  for(const side of [-1,1]){
    const a=side*z0, b=side*(w+.031);
    const lip=[front(-.041,top,a),front(-.062,top-.018,b),
      front(-.108,lower-.016,b),front(-.055,lower,a)];
    patch(lip,0);
    const rear=[front(.005,h,a),front(.005,h,b),front(.005,y+.026,b),front(.005,y+.026,a)];
    for(let k=0;k<4;k++){
      const n=(k+1)%4;
      patch([lip[k],lip[n],rear[n],rear[k]],k===0?1:2);
    }
    const ventWidth=twin||shelf ? .067 : .05, z=side*(twin||shelf ? .33 : .185);
    const vent=(t,b)=>{const p=face(t,b);p[0]-=.002;return p;};
    patch([vent(.38,z-ventWidth),vent(.38,z+ventWidth),vent(.17,z+ventWidth),vent(.17,z-ventWidth)],6);
  }
  // Wrap the original centre volume with a chamfered, floor-mounted cover.
  if(duct || assetId==='nasa_multi_tiltrotor'){
    const end=duct ? -.362 : -.404;
    const contour=[[-.172,-.812],[-.172,-.424],[-.151,-.391],[.151,-.391],[.172,-.424],[.172,-.812]];
    const at=(i,x)=>[x,contour[i][1],contour[i][0]];
    for(let i=0;i<5;i++)patch([at(i,end),at(i,.04),at(i+1,.04),at(i+1,end)],i%2?1:0);
    patch([at(1,end),at(4,end),at(5,end),at(0,end)],2);
    patch([at(2,end),at(3,end),at(4,end),at(1,end)],1);
    patch([[end-.001,-.47,-.117],[end-.001,-.47,.117],[end-.001,-.58,.117],[end-.001,-.58,-.117]],6);
  }
  if(duct){
    // Keep the canard itself in place. Its root runs below the screen shelf.
    const rim=[[.038,-.147],[-.108,-.174],[-.139,-.214],[-.139,-.292],[-.109,-.326],[.038,-.34]];
    for(let i=0;i<rim.length-1;i++){
      const [a,b]=rim[i],[d,e]=rim[i+1];
      patch([[a,b,-.62],[a,b,.62],[d,e,.62],[d,e,-.62]],i%2?1:0);
    }
  }
  return {positions,uv,indices,omit:placeholders.get(assetId)??[]};
}

// Offline only. The flight client loads the finished GLB directly.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {profile,id}=JSON.parse(readFileSync(0,'utf8'));
  process.stdout.write(JSON.stringify(footwellMesh(profile,id)));
}
