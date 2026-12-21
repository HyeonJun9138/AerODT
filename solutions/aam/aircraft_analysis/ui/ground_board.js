import * as T from 'three';

// A raised, level plate in the existing chamber. Geometry and contact shadow
// follow the very same floor height used to turn the near-wall velocity.
export function groundBoard(){
  const map=document.createElement('canvas');
  map.width=map.height=1024;
  const ctx=map.getContext('2d');
  ctx.fillStyle='#536375';ctx.fillRect(0,0,1024,1024);
  for(let i=1;i<24;i++){
    const p=Math.round(1024*i/24);
    ctx.fillStyle=i%6?'#62707f':'#768693';
    ctx.fillRect(0,p,1024,2);ctx.fillRect(p,0,2,1024);
    if(i%6)continue;
    for(let j=1;j<4;j++){
      const x=256*j;
      ctx.fillStyle='#9badbc';
      ctx.fillRect(x-8,p-1,18,4);ctx.fillRect(x-1,p-8,4,18);
    }
  }
  ctx.strokeStyle='#97d5e2';ctx.lineWidth=4;
  ctx.strokeRect(13,13,998,998);
  for(let i=0;i<4;i++){
    ctx.fillStyle='#eeb05b';
    ctx.fillRect(24,24,56,8);ctx.fillRect(24,24,8,56);
    ctx.translate(1024,0);ctx.rotate(Math.PI/2);
  }
  const grid=new T.CanvasTexture(map);
  grid.colorSpace=T.SRGBColorSpace;
  grid.anisotropy=4;
  const top=new T.MeshStandardMaterial({map:grid,roughness:.88,metalness:.08});
  const side=new T.MeshStandardMaterial({color:0x354252,roughness:.59,metalness:.28});
  const board=new T.Mesh(new T.BoxGeometry(1.59,.019,1.42).translate(0,-.0095,0),
    [side,side,top,side,side,side]);
  board.receiveShadow=true;board.visible=false;
  return board;
}
