// Horizontal translation in site east/north metres. Keep the navigation heading and altitude.
const rad=Math.PI/180;
export class StreetRegistration {
  constructor(site){
    this.edges=[];
    for(const building of site.buildings){
      const p=building.footprint;
      for(let i=0;i<p.length;i++){
        const [n,e]=p[i],[n2,e2]=p[(i+1)%p.length],length=Math.hypot(e2-e,n2-n);
        if(length>=3)this.edges.push({n,e,dx:(e2-e)/length,dy:(n2-n)/length,length,building});
      }
    }
    this.reset();
  }
  reset(){this.previous=null;this.accepted=null;}
  offset(time){const f=this.accepted;return f&&time>=f.time&&time-f.time<=2.5?f:null;}
  matches(pose,tracks,anchor){
    if(!anchor)return [];
    const h=pose.heading_deg*rad,s=Math.sin(h),c=Math.cos(h);
    const world=([x,,z])=>[anchor[1]+pose.east_m+c*x-s*z,anchor[0]+pose.north_m-s*x-c*z];
    const matches=[];
    for(const t of tracks){
      if(t.label!==5||(t.age??0)>0)continue;
      for(const face of t.wallFaces??[]){
        const a=world(face.start),b=world(face.end),dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
        if(length<2||face.height<1.5)continue;
        const ranked=[];
        for(const edge of this.edges){
          if(Math.abs(dx*edge.dx+dy*edge.dy)/length<.985)continue;
          const along=p=>(p[0]-edge.e)*edge.dx+(p[1]-edge.n)*edge.dy;
          if(Math.min(along(a),along(b)) < -1.2||Math.max(along(a),along(b)) > edge.length+1.2)continue;
          const nx=-edge.dy,ny=edge.dx;
          const residual=p=>nx*(edge.e-p[0])+ny*(edge.n-p[1]);
          const left=residual(a),right=residual(b),score=Math.max(Math.abs(left),Math.abs(right));
          if(score<=2.5)ranked.push({id:t.id,edge,nx,ny,d:(left+right)/2,score});
        }
        ranked.sort((a,b)=>a.score-b.score);
        const [best,second]=ranked;
        if(best&&(!second||second.score-best.score>.65))matches.push(best);
      }
    }
    return matches;
  }
  update(pose,tracks,anchor){
    const time=pose.time_s;
    if(this.previous&&time<=this.previous.time)this.reset();
    const matches=this.matches(pose,tracks,anchor);
    let xx=0,xy=0,yy=0,xd=0,yd=0;
    for(const {nx,ny,d} of matches){xx+=nx*nx;xy+=nx*ny;yy+=ny*ny;xd+=nx*d;yd+=ny*d;}
    const det=xx*yy-xy*xy,n=matches.length;
    // One wall, or several parallel walls, leaves the along-street position unobservable.
    if(n>=2&&det/(n*n)>.07){
      const e=(xd*yy-yd*xy)/det,north=(yd*xx-xd*xy)/det;
      const worst=Math.max(...matches.map(m=>Math.abs(m.nx*e+m.ny*north-m.d)));
      if(Math.hypot(e,north)<=2.5&&worst<=.55){
        const p=this.previous;
        if(p&&time>p.time&&time-p.time<=1.5&&Math.hypot(e-p.e,north-p.n)<.65)
          this.accepted={e:(e+p.e)/2,n:(north+p.n)/2,time};
        this.previous={e,n:north,time};
      }else this.previous=null;
    }else this.previous=null;
    return matches;
  }
}
