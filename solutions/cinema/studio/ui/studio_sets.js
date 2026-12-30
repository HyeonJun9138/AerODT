// Walk-around sets in the gallery's Y-up frame. All bays share one unit cube
// per material and wall, so the latticework does not cost one draw per beam.
const DEG=Math.PI/180;
export function studioSet(T,document,id,handheld){
  const root=new T.Group(),night=id==='hangar_night',tunnel=id==='tunnel';
  root.name=id;
  const boxGeometry=new T.BoxGeometry(),steel=new T.MeshStandardMaterial({roughness:.62,metalness:.42});
  const glow=new T.MeshBasicMaterial(),textures=[];
  const sides=[],eye=new T.Vector3(),vertical=new T.Vector3(0,1,0);
  function group(name){
    const result=new T.Group();result.name=name;root.add(result);return result;
  }
  function assembly(parent){
    const batches=[[],[]],m=new T.Object3D();
    function box(x,y,z,w,h,d,color,power=0,rotation=null){
      m.position.set(x,y,z);m.scale.set(w,h,d);m.quaternion.identity();
      if(rotation)m.quaternion.copy(rotation);
      m.updateMatrix();
      batches[power?1:0].push([m.matrix.clone(),new T.Color(color).multiplyScalar(power||1)]);
    }
    function beam(a,b,thick,color,power=0){
      const diff=new T.Vector3().subVectors(new T.Vector3(...b),new T.Vector3(...a));
      const length=diff.length();
      box(...a.map((v,i)=>(v+b[i])*.5),thick,length,thick,color,power,
        new T.Quaternion().setFromUnitVectors(vertical,diff.normalize()));
    }
    function finish(){
      batches.forEach((items,i)=>{
        if(!items.length)return;
        const mesh=new T.InstancedMesh(boxGeometry,i?glow:steel,items.length);
        items.forEach(([matrix,color],j)=>{mesh.setMatrixAt(j,matrix);mesh.setColorAt(j,color);});
        parent.add(mesh);
      });
    }
    return {box,beam,finish};
  }
  function painted(parent,w,h,x,y,z,draw,floor=false){
    const canvas=document.createElement('canvas');
    canvas.width=floor?(handheld?1024:2048):512;canvas.height=floor?canvas.width:256;
    const ctx=canvas.getContext('2d');
    ctx.scale(canvas.width/(floor?2048:512),canvas.height/(floor?2048:256));draw(ctx);
    const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;map.anisotropy=8;textures.push(map);
    const surface=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshStandardMaterial({map,roughness:.61,metalness:.12}));
    surface.position.set(x,y,z);if(floor)surface.rotation.x=-Math.PI/2;
    parent.add(surface);
  }
  // Concrete expansion seams, bay tape, wheel tracks and a marked stand.
  painted(root,48,56,0,0,0,ctx=>{
    ctx.fillStyle=tunnel?'#171b2e':night?'#475162':'#9da5a8';ctx.fillRect(0,0,2048,2048);
    let seed=1729;
    const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
    for(let i=0;i<44000;i++){
      ctx.fillStyle=rand()>.47?'#ffffff12':'#00000016';
      ctx.fillRect(rand()*2048,rand()*2048,rand()*6,rand()*3);
    }
    for(let i=0;i<=2048;i+=128){
      ctx.fillStyle='#14182760';ctx.fillRect(i,0,1,2048);ctx.fillRect(0,i,2048,1);
    }
    ctx.fillStyle=tunnel?'#8094af':'#f5b736';
    for(const side of [-1,1]){
      const x=1024+side*(tunnel?363:458);
      ctx.fillRect(x,0,5,2048);
      if(!tunnel){
        for(let y=0;y<2048;y+=60)ctx.fillRect(x+side*12,y,3,34);
        for(let i=0;i<18;i++){
          ctx.fillStyle='#10192408';ctx.fillRect(1024+side*(66+rand()*16),rand()*930,rand()*5,1000);
        }
        ctx.fillStyle='#f5b736';
      }
    }
    if(tunnel)return;
    ctx.fillRect(1021,0,6,830);ctx.fillRect(1021,1218,6,830);
    ctx.strokeStyle='#f7efda';ctx.lineWidth=4;
    for(const x of [716,1332])for(const y of [763,1285]){
      ctx.beginPath();ctx.moveTo(x,y+Math.sign(1024-y)*54);ctx.lineTo(x,y);ctx.lineTo(x+Math.sign(1024-x)*68,y);ctx.stroke();
    }
    ctx.fillStyle='#ffffffa0';ctx.textAlign='center';ctx.font='bold 58px Arial';ctx.fillText('03',1024,665);
    for(const vertical of [true,false]){
      const shade=ctx.createLinearGradient(0,0,vertical?0:2048,vertical?2048:0);
      for(const edge of [0,1]){
        const near=vertical?0:.07;
        shade.addColorStop(Math.abs(edge-near),'#021328bb');
        shade.addColorStop(Math.abs(edge-near-.115),'#02132800');
      }
      ctx.fillStyle=shade;ctx.fillRect(0,0,2048,2048);
    }
  },true);
  const overhead=group('roof');
  if(tunnel){
    const {box,beam,finish}=assembly(overhead);
    const path=[[-9,.02],[-9,5],[-5.5,8.5],[5.5,8.5],[9,5],[9,.02]];
    for(let i=-7;i<=7;i++){
      const z=i*3.8;
      for(let j=1;j<path.length;j++){
        const a=path[j-1],b=path[j];
        beam([...a,z],[...b,z],.34,'#253253');
        for(const dz of [-.208,.208])beam([...a,z+dz],[...b,z+dz],.082,j<3?'#40e6ff':j===3?'#e5f2ff':'#ba77ff',i%3===0?7:3);
      }
    }
    for(const x of [-9.3,9.3]){
      box(x,2,0,.15,7,56,'#172239');
      for(const y of [.18,.42,2,4.7])box(x*.97,y,0,.06,.045,56,x<0?'#4de8ff':'#dd80ff',3);
    }
    finish();
  }else{
    const structural=night?'#394964':'#465866',wall=night?'#465365':'#a9b7c1',yellow='#ed9c24';
    const light=night?'#ffcc84':'#fff4da',glass=night?'#619fcd':'#cef0ff';
    const {box,beam,finish}=assembly(overhead);
    box(0,13.7,0,48,.4,56,structural);
    for(let z=-27;z<=27;z+=6){
      for(const y of [10.6,13.1])box(0,y,z,48,.27,.3,structural);
      for(let i=-24;i<24;i+=3){
        beam([i,10.6,z],[i+1.5,13.1,z],.13,structural);
        beam([i+1.5,13.1,z],[i+3,10.6,z],.13,structural);
      }
      for(const x of [-17,-6,6,17]){
        box(x,10.25,z,5.8,.24,.65,'#273340');box(x,10.1,z,5.6,.08,.52,light,5);
      }
    }
    for(const x of [-22,22])box(x,9.45,0,.65,.58,55,yellow);
    box(0,9.97,-9,45,.87,.8,yellow);
    box(10.5,9.3,-9,2.7,.58,1.1,'#344252');
    for(const x of [10.36,10.64])box(x,7.85,-9,.045,2.4,.04,'#26282a');
    box(10.5,6.5,-9,.47,.44,.36,yellow);
    finish();
    for(let i=0;i<4;i++){
      const end=i%2===0,w=end?48:56,depth=end?28:24;
      const panel=group('bay-'+i);
      panel.rotation.y=i*Math.PI/2;
      sides.push({panel,depth});
      const {box,beam,finish}=assembly(panel),z=-depth;
      box(0,6.8,z,w,13.6,.22,wall);
      for(let x=-w/2;x<w/2;x+=.4)box(x,6.7,z+.12,.045,13.4,.064,structural);
      for(let x=-w/2;x<w/2;x+=4){
        const c=x+2;
        box(c,8.16,z+.2,3.85,2.2,.12,'#233443');
        for(let j=0;j<4;j++)for(let k=0;k<2;k++)
          box(c+(j-1.5)*.93,7.65+k*1.03,z+.28,.86,.94,.05,glass,night?.46:1.65);
        box(x,6.7,z+.35,.26,13.4,.44,structural);
        box(x,1.05,z+.62,.44,2.1,.34,yellow);
        for(const y of [.65,1.22,1.79])box(x,y,z+.64,.46,.2,.37,'#202b30');
        box(c,5.38,z+.42,2.1,.09,.23,light,3.6);
      }
      if(end){
        for(const x of [-6.1,6.1]){
          box(x,3.45,z+.78,12.15,6.9,.23,structural);
          for(let j=0;j<9;j++)box(x,.4+j*.74,z+.91,12,.7,.06,night?'#3b485e':'#899ba6');
          for(let j=0;j<7;j++){
            box(x+(j-3)*1.63,2.95,z+1,1.44,.74,.1,'#26374b');
            box(x+(j-3)*1.63,2.95,z+1.06,1.31,.59,.05,glass,night?.34:2.35);
          }
          box(x,1.13,z+.96,12,.15,.06,yellow);
        }
        box(0,7.05,z+.78,25,.3,.38,structural);
        for(const x of [-12.5,12.5])box(x,3.46,z+.7,.26,6.95,.75,yellow);
      }else{
        // Glazed service rooms behind the elevated inspection walk.
        box(0,2.9,z+1,w-2,5.8,1.6,structural);
        for(let j=-24;j<=24;j+=2)box(j,4.66,z+1.83,1.91,1.35,.12,glass,(j%6?.65:.25));
        box(0,3.46,z+2.5,w-2,.18,2.5,structural);
        for(let j=-26;j<=26;j+=2)box(j,4.03,z+3.7,.052,1.04,.05,yellow);
        for(const y of [4,4.53])box(0,y,z+3.7,w-3,.055,.06,yellow);
        for(let j=0;j<18;j++)box(11-j*.28,j*.19,z+4.6,.28,.15,1.15,structural);
        beam([11,1,z+5.2],[6,4.5,z+5.2],.068,yellow);
      }
      for(const x of [-16,16]){
        if(end)painted(panel,4.8,2.4,x,3.94,z+2.02,ctx=>{
          ctx.fillStyle='#132a41';ctx.fillRect(0,0,512,256);ctx.fillStyle='#f5b637';ctx.fillRect(0,0,13,256);
          ctx.fillStyle='#f1f5fd';ctx.font='bold 52px Arial';ctx.fillText('AerODT',35,70);ctx.font='bold 110px Arial';ctx.fillText('BAY 0'+(3+i),31,200);
        });
        box(x,2.17,z+2.1,4,.12,.15,light,3);
        // Rolling tool chests, drawer pulls, service cases and bollards.
        for(let j=-1;j<=1;j++){
          const a=x+j*2;
          box(a,.68,z+3,1.76,1.06,.94,j===0?'#c74e30':'#314659');
          box(a,1.26,z+3,1.83,.11,1,'#d2d9da');
          for(let k=0;k<5;k++)box(a,.33+k*.19,z+3.49,1.45,.043,.05,'#a9b2ba');
          for(const dx of [-.68,.68])box(a+dx,.1,z+3.3,.16,.2,.16,'#121416');
        }
        for(const dx of [-3.5,3.5])box(x+dx,.48,z+3.8,.13,.96,.13,yellow);
      }
      finish();
    }
  }
  const local=new T.Vector3();
  return {root,id,
    fit(radius,facing){root.scale.setScalar(radius/6.6);root.rotation.y=(facing+(tunnel?38:21))*DEG;},
    view(camera){
      root.worldToLocal(eye.copy(camera.position));
      root.visible=eye.y>0;
      overhead.visible=eye.y<(tunnel?8.7:13.35);
      for(const {panel,depth} of sides){
        panel.worldToLocal(local.copy(camera.position));
        panel.visible=local.z> -depth+3;
      }
    },
    dispose(){
      root.removeFromParent();
      root.traverse(m=>{if(m.isInstancedMesh)m.dispose();if(m.isMesh&&!m.isInstancedMesh){m.geometry.dispose();m.material.dispose();}});
      boxGeometry.dispose();steel.dispose();glow.dispose();
      for(const texture of textures){texture.dispose();texture.image.width=texture.image.height=0;}
    },
  };
}
