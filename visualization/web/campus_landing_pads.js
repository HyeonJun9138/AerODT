import * as T from 'three';
import {landingPadMarking} from './landing_pad_marking.js';

function rectangle(x,y,w,h){
  return [[x-w/2,y-h/2],[x+w/2,y-h/2],[x+w/2,y+h/2],[x-w/2,y+h/2]];
}

function padGeometry(glyph){
  const positions=[],colors=[];
  function paint(outline,altitude,ink){
    const color=new T.Color(ink),points=outline.map(([x,y])=>new T.Vector2(x,y));
    for(const face of T.ShapeUtils.triangulateShape(points,[])){
      // The ink's second plane coordinate lies along Three +Z.
      for(const i of [face[0],face[2],face[1]]){
        positions.push(points[i].x,altitude,points[i].y);
        colors.push(color.r,color.g,color.b);
      }
    }
  }
  const {asphalt,white,amber,cyan,anchorOffset:a,anchorSize:size}=landingPadMarking;
  paint(rectangle(0,0,1,1),.006,asphalt);
  for(const side of [-1,1]){
    paint(rectangle(side*.459,0,.019,.936),.011,white);
    paint(rectangle(0,side*.459,.90,.019),.011,white);
  }
  for(const y of [-a,a])for(const x of [-a,a]){
    paint(rectangle(x,y,size,size),.011,x===-a&&y===-a?amber:cyan);
  }
  paint(glyph,.011,white);
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  return geometry;
}

export class CampusLandingPads {
  constructor(pads,elevation){
    this.group=new T.Group();
    this.material=new T.MeshBasicMaterial({vertexColors:true,toneMapped:false});
    for(const {symbol,north_m,east_m,side_m,heading_deg} of pads){
      const glyph=landingPadMarking.glyphs[symbol];
      if(!Array.isArray(glyph))continue;
      const pad=new T.Mesh(padGeometry(glyph),this.material);
      pad.name=`Landing pad ${symbol}`;
      pad.position.set(east_m,elevation,-north_m);
      pad.rotation.y=-heading_deg*Math.PI/180;
      pad.scale.set(side_m,1,side_m);
      this.group.add(pad);
    }
  }

  dispose(){
    this.group.removeFromParent();
    for(const pad of this.group.children)pad.geometry.dispose();
    this.material.dispose();
  }
}
