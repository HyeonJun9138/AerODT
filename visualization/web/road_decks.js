import {siteFrame} from './skyline_mesh.js';

const literals=v=>'vec3('+v.map(x=>x.toFixed(6)).join(',')+')';

// Tight boxes around the old, raised V-World slabs, in metres along,
// across and above each crossing. The lower roads and the high north-south
// flyover at Tancheon must both survive. Also works on the XHR fallback
// where the photo worker cannot tag the bridge materials.
function localFrame(lon,lat,x,y,z,e,n){
  const {point,east,north,up}=siteFrame(lon,lat,z),length=Math.hypot(e,n);
  const centre=point.map((p,i)=>p+x*east[i]+y*north[i]);
  const axis=(a,b)=>literals(east.map((v,i)=>(a*v+b*north[i])/length));
  return `vec3 d=p-${literals(centre)};
        vec3 local=vec3(dot(d,${axis(e,n)}),dot(d,${axis(-n,e)}),dot(d,${literals(up)}));`;
}
export const ROAD_DECK_CUT=`
bool cityDeckReplaced(vec3 p, float deck) {
    if (deck < 1.5) {
        // With no replacement in view, only the demolished flyover can
        // be missing. Reject other latitudes before the frame transform.
        if (deck < .5 && abs(p.z - ${siteFrame(126.920426,37.52479,43.6).point[2].toFixed(6)}) > 800.) return false;
        ${localFrame(126.920426,37.52479,-410.5,-470.5,43.6,-186,-147)}
        if (local.x < 243.) return deck > .5 && all(lessThan(abs(local),vec3(159.,45.,2.6)));
        // The former Yeongdeungpo Rotary flyover is still in the photos,
        // above the at-grade intersection. Follow its bend, including the
        // thin side walls, without cutting the adjacent blocks.
        float bend = 3. - .24*max(0.,local.x-373.) - .022*max(0.,local.x-427.);
        return local.x < 551. && abs(local.y-bend) < 10.2 && abs(local.z+3.8) < 5.4;
    }
    // The Bongeunsa-ro slab includes three pairs of old piers. It lies
    // north of the Olympic-ro crossing by more than half a kilometre.
    if (p.z > ${siteFrame(127.07181,37.512246).point[2].toFixed(6)}) {
        ${localFrame(127.07181,37.512246,-320.2,370.7,39.8,-302,-35.5)}
        return all(lessThan(abs(local),vec3(155.,14.8,10.7)));
    }
    ${localFrame(127.07181,37.512246,-247.7,-211.9,41,-262.6,-56.4)}
    return all(lessThan(abs(local),vec3(136.5,19.5,2.5)));
}
`;
