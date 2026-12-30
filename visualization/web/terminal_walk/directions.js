// A raster of walkable pixels for the manager's map. Only the on-screen guide
// uses it. The passenger planner and the operating day's clocks are independent.
import {BODY,along,bearing,delta,distance} from './floor.js';

const dot=(p,f)=>p[0]*f[0]+p[1]*f[1];
const width=.46;
const around=(b,x,y)=>along(b.center,b.f,x*(b.x+BODY),y*(b.y+BODY));

// The line drawn on the map must also fit the visitor's swept footprint.
function clear(boxes,a,b) {
  const vx=b[0]-a[0],vy=b[1]-a[1];
  for(const box of boxes) {
    const dx=a[0]-box.center[0],dy=a[1]-box.center[1];
    const x=box.r[0]*dx+box.r[1]*dy,y=box.f[0]*dx+box.f[1]*dy;
    const u=box.r[0]*vx+box.r[1]*vy,v=box.f[0]*vx+box.f[1]*vy;
    const w=box.x+BODY,h=box.y+BODY;
    if(Math.min(x,x+u)>=w||Math.max(x,x+u)<=-w||Math.min(y,y+v)>=h||Math.max(y,y+v)<=-h)continue;
    if(Math.abs(u*y-v*x)<Math.abs(v)*w+Math.abs(u)*h+1e-8)return false;
  }
  return true;
}

function obstacles(floor,level,cleared){
  const boxes=[...(level?floor.exterior:floor.blocks)];
  if(!level) {
    const lo=cleared?floor.back:floor.line-3.89+BODY,hi=cleared?floor.line-BODY:floor.line+5;
    boxes.push({center:floor.hall(0,(lo+hi)/2),x:floor.half,y:(hi-lo)/2,
      f:floor.f,r:[floor.f[1],-floor.f[0]]});
  }
  return boxes;
}

function pixels(floor,level,cleared,boxes){
  const ring=level||cleared?(level?floor.deck:floor.t.outline_m).map(floor.local):
    [[-floor.half,floor.back],[floor.half,floor.line]];
  const edge=level?floor.upper:floor.surface,xs=ring.map(p=>p[0]),ys=ring.map(p=>p[1]);
  const x0=Math.min(...xs),y0=Math.min(...ys);
  const step=Math.max(width,(Math.max(...xs)-x0)/620,(Math.max(...ys)-y0)/620);
  const cols=Math.ceil((Math.max(...xs)-x0)/step)+3,rows=Math.ceil((Math.max(...ys)-y0)/step)+3;
  const blocked=new Uint8Array(cols*rows);
  const offsets=[1,-1,cols,-cols,cols+1,cols-1,1-cols,-1-cols];
  const barriers=new Uint8Array(blocked.length);
  const centre=index=>floor.hall(x0+(index%cols-1)*step,y0+(Math.floor(index/cols)-1)*step);
  const grid=p=>{
    const [x,y]=floor.local(p);
    return [1+Math.round((x-x0)/step),1+Math.round((y-y0)/step)];
  };
  // Clip each row to the convex outline once. Repeated per-pixel transforms of
  // the complete deck were the most expensive part of entering the concourse.
  for(let row=0;row<rows;row++){
    const start=row*cols,point=centre(start);
    let lo=1,hi=cols-2;
    for(const side of edge){
      const u=step*(side.n[0]*floor.f[1]-side.n[1]*floor.f[0]);
      const d=side.limit-dot(point,side.n);
      if(u>1e-9)lo=Math.max(lo,Math.ceil(d/u));
      else if(u< -1e-9)hi=Math.min(hi,Math.floor(d/u));
      else if(d>0){hi=0;break;}
    }
    if(row===0||row===rows-1||lo>hi){blocked.fill(1,start,start+cols);continue;}
    blocked.fill(1,start,start+lo);blocked.fill(1,start+hi+1,start+cols);
  }
  for(const box of boxes) {
    const corners=[around(box,-1,-1),around(box,1,-1),around(box,1,1),around(box,-1,1)].map(grid);
    const xx=corners.map(p=>p[0]),yy=corners.map(p=>p[1]);
    const xmax=Math.min(cols-2,Math.max(...xx)+1),ymax=Math.min(rows-2,Math.max(...yy)+1);
    for(let y=Math.max(1,Math.min(...yy)-1);y<=ymax;y++)for(let x=Math.max(1,Math.min(...xx)-1);x<=xmax;x++) {
      const i=y*cols+x;
      if(blocked[i])continue;
      const d=delta(centre(i),box.center);
      const dy=Math.abs(dot(d,box.f))-box.y-BODY,dx=Math.abs(dot(d,box.r))-box.x-BODY;
      if(dx<0&&dy<0){blocked[i]=1;continue;}
      // A rotated corner can cut the segment even when both grid centres are free.
      if(dx>step*1.5||dy>step*1.5)continue;
      const at=centre(i);
      for(const k of [0,2,4,5]) {
        const n=i+offsets[k];
        if(!blocked[n]&&!clear([box],at,centre(n))){
          barriers[i]|=1<<k;
          barriers[n]|=1<<(k<4?k^1:k^3);
        }
      }
    }
  }
  const near=p=>{
    const [x,y]=grid(p);
    let best=-1,d=Infinity;
    for(let r=0;r<=4&&best<0;r++)for(let j=y-r;j<=y+r;j++)for(let i=x-r;i<=x+r;i++){
      const k=j*cols+i;
      if(blocked[k]!==0)continue;
      const xy=centre(k),at=distance(p,xy);
      if(at<d&&clear(boxes,p,xy)){best=k;d=at;}
    }
    return best;
  };
  return {cols,blocked,centre,near,barriers,offsets};
}

// Reuse the same map until the manager changes level, chooses a new gate or
// steps off the highlighted aisle. A moving arrow never replans all passengers.
export class Directions {
  constructor(floor){this.floor=floor;}
  path(user,to) {
    const section=user.level?'roof':user.cleared?'hall':'entry';
    if(this.section!==section) {
      this.section=section;
      this.grid=null;
      this.boxes=obstacles(this.floor,user.level,user.cleared);
      this.steps=null;
    }
    const from=user.at,boxes=this.boxes;
    if(clear(boxes,from,to))return [to];
    if(!this.grid)this.grid=pixels(this.floor,user.level,user.cleared,boxes);
    const {cols,blocked,centre,near,barriers,offsets}=this.grid;
    if(this.to===to&&this.steps?.length){
      while(this.steps.length>1&&clear(boxes,from,this.steps[1]))this.steps.shift();
      if(clear(boxes,from,this.steps[0])&&distance(this.start,from)<4)return this.steps;
    }
    this.to=to;this.start=from;this.steps=null;
    const start=near(from),end=near(to);
    if(start<0||end<0)return [];
    const queue=new Int32Array(blocked.length),previous=new Int32Array(blocked.length);
    queue[0]=start;
    previous[start]=start;
    let count=1;
    for(let h=0;h<count&&!previous[end];h++){
      const here=queue[h];
      for(let k=0;k<8;k++) {
        if(barriers[here]&(1<<k))continue;
        const diff=offsets[k];
        const n=here+diff;
        if(previous[n]||blocked[n]!==0)continue;
        if(Math.abs(diff)>1&&Math.abs(diff)!==cols) {
          const dx=diff-(diff<0?-cols:cols);
          if(blocked[here+dx]||blocked[n-dx])continue;
        }
        previous[n]=here;
        queue[count++]=n;
      }
    }
    if(!previous[end])return [];
    const reverse=[to];
    for(let p=end;p!==start;p=previous[p])reverse.push(centre(p));
    reverse.push(centre(start));
    const route=[];
    for(let a=from,i=reverse.length-1;i>=0;){
      let next=i;
      while(next>0&&clear(boxes,a,reverse[next-1]))next--;
      if(!clear(boxes,a,reverse[next]))return [];
      a=reverse[next];route.push(a);i=next-1;
    }
    return this.steps=route;
  }
  guide(user,target){
    if(!target||user.ride)return target;
    const path=this.path(user,target.at);
    if(!path.length)return {...target,blocked:true};
    const arrow=path[0];
    const bearingTo=bearing(delta(arrow,user.at))-user.yaw;
    const away=path.reduce((sum,p,i)=>sum+distance(i?path[i-1]:user.at,p),0);
    return {...target,path,away,angle:Math.atan2(Math.sin(bearingTo),Math.cos(bearingTo))};
  }
}
