// Static site coordinates are north/east metres. Lamp spacing describes the simulated street furniture.
export function streetLampSites(paths){
  const lamps=[];
  for(const way of paths){
    if(!['road','avenue','service'].includes(way.kind))continue;
    let next=9;
    for(let i=1;i<way.points.length;i++){
      const [n,e]=way.points[i-1],[bn,be]=way.points[i],dn=bn-n,de=be-e,length=Math.hypot(dn,de);
      if(!length)continue;
      const curb=way.width_m/2+.8;
      for(;next<length;next+=32){
        lamps.push({n:n+(dn*next-de*curb)/length,e:e+(de*next+dn*curb)/length,yaw:Math.atan2(-de,-dn)});
      }
      next-=length;
    }
  }
  return lamps;
}

export class StreetLandmarkSurvey {
  constructor(site){
    this.sites=[
      ...[...site.trees,...(site.observation_trees??[])].map(([n,e,height,base=0],i)=>({id:'tree-'+i,number:i+1,label:4,n,e,height,base})),
      ...streetLampSites(site.paths).map(({n,e},i)=>({id:'lamp-'+i,number:i+1,label:8,n,e,height:3.87,base:.06})),
    ];
  }
  nearby(anchor,pose){
    if(!anchor||!pose.navigation_source)return [];
    const north=anchor[0]+pose.north_m,east=anchor[1]+pose.east_m;
    return this.sites.filter(p=>Math.hypot(p.n-north,p.e-east)<(p.label===4?52:40)).map(p=>({
      id:p.id,number:p.number,label:p.label,height:p.height,siteNE:[p.n,p.e],world:[p.e-anchor[1],p.base,anchor[0]-p.n]}));
  }
}
