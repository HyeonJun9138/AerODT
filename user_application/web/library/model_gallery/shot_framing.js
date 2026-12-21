// A hand-framed shot owns its lens shift. Express it in picture heights:
// vertical FOV stays constant when the output aspect ratio differs from the
// preview. A panel opening or closing then cannot undo an alignment.
export class ShotFraming {
  reset(){this.end();this.shift=null;}
  center(){this.end();this.shift={x:0,y:0};}
  begin(offset,height,touch){
    this.origin={x:offset.x/height,y:offset.y/height};
    this.threshold=touch?11:7;
    this.lock={x:false,y:false};
  }
  end(){this.origin=null;}
  window(height){
    return this.shift?{x:this.shift.x*height,y:this.shift.y*height}:null;
  }
  align(camera,center,cssHeight,enabled){
    const p=camera.worldToLocal(center);
    const focal=.5*camera.zoom/Math.tan(camera.fov*Math.PI/360);
    // View offsets point right and down. Use the original drag coordinates
    // for release, so the correction never fights the operator's hand.
    const projected={x:-p.x*focal/p.z,y:p.y*focal/p.z};
    this.shift={...this.origin};
    for(const axis of ['x','y']){
      const distance=Math.abs(projected[axis]-this.origin[axis])*cssHeight;
      const radius=this.threshold*(this.lock[axis]?1.7:1);
      this.lock[axis]=enabled&&p.z<0&&cssHeight>0&&distance<=radius;
      if(this.lock[axis])this.shift[axis]=projected[axis];
    }
    return this.lock;
  }
}
