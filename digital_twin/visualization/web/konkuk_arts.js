// Street-facing roof edge of the surveyed Art & Design Building in the campus north/east frame.
export const artsRoof={id:'g52890045900900332184542100',west:[231.726,-573.810],east:[212.200,-522.100]};
const dn=artsRoof.east[0]-artsRoof.west[0],de=artsRoof.east[1]-artsRoof.west[1],width=Math.hypot(dn,de);
const north=dn/width,east=de/width;
export const artsBearing=Math.atan2(north,east);

// Representative vegetation at the positions seen in the two street photographs.
// A fourth coordinate places the small pine on the elevated terrace.
export const artsTrees=[
  [19.5,-2.8,5.1,16.68],[38.8,5.0,11.9,0],[1.7,4.6,9.1,0],
  [-5.0,-6.4,9.3,0],[-5.8,-20.1,7.2,0],[-4.3,-35,8.9,0],
].map(([x,z,h,base])=>[artsRoof.west[0]+x*north-z*east,artsRoof.west[1]+x*east+z*north,h,base]);

export function artsCoordinates(n,h,e) {
  const a=n-artsRoof.west[0],b=e-artsRoof.west[1];
  return [a*north+b*east,h,-a*east+b*north];
}

// Only the street skin occupying the new void or colonnade is removed. Other surveyed faces
// stay available even in the gaps around the roof parapet and along the unphotographed wings.
export function coversArtsRecess(face) {
  // The surveyed tile represents the cafe as a six-sided wedge. Its sloping roof
  // crosses the shop windows and awnings visible in the historical field exposure.
  const cafe=face.every(([x,y,z])=>x>=-8.39&&x<=.10&&y>=-.06&&y<5.46&&z>=-22.60&&z<-.48) &&
    face.some(([x])=>x<-7.95);
  if(cafe)return true;
  if(!face.every(([x,,z])=>x>-.45&&x<56.7&&z>-.24&&z<1.85))return false;
  const y=face.map(v=>v[1]),bottom=Math.min(...y),top=Math.max(...y);
  if(top-bottom<1.5)return false;
  if(bottom<7.25&&top>1)return true;
  const x=face.map(v=>v[0]);
  return bottom<30.7&&top>16.6&&Math.max(...x)>16.7&&Math.min(...x)<31.1;
}

export function artsPanoramaLook(pose,launch,landmark='library') {
  if(!Array.isArray(launch)||launch.length!==2||!pose||
     ![...launch,pose.north_m,pose.east_m,pose.heading_deg,pose.height_m].every(Number.isFinite))return null;
  const [x,,z]=artsCoordinates(launch[0]+pose.north_m,0,launch[1]+pose.east_m);
  // View the recessed terrace on approach. At the west corner turn toward the actual connecting bridges.
  const westness=Math.min(1,Math.max(0,(-x-1)/20));
  const entrance=landmark==='entrance';
  const ax=(entrance?-4.0:24*(1-westness))-x,az=(entrance?1.1:-18*westness)-z;
  const n=ax*north-az*east,e=ax*east+az*north,range=Math.hypot(n,e);
  if(range<1)return null;
  return [((Math.atan2(e,n)*180/Math.PI-pose.heading_deg+540)%360)-180,
    Math.atan2((entrance?2.9:22)-pose.height_m,range)*180/Math.PI,entrance?49:75];
}

