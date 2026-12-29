// The aerial photograph as a camera with a true white would have taken it, and what in it is a plant.
//
// V-World's photograph lies under a green veil. Measured over 2.4 million pixels of Seoul: what is grey
// there (asphalt, concrete) reads 101, 115, 100, and its shadows read 22, 47, 40 where they should be
// near black. The balance below brings both back to neutral. Nothing is stored or sent: it is worked out
// where the picture is drawn, and the photograph itself is never changed.
export const PHOTO_BALANCE=Object.freeze({gain:[1.05,1.20,1.22],lift:[.024,-.100,-.060]});
const vec=v=>`vec3(${v.map(n=>Number(n).toFixed(4)).join(',')})`;
export const PHOTO_TONE_GLSL=`
vec3 photoTone(vec3 photo){
  vec3 c=max(photo*${vec(PHOTO_BALANCE.gain)}+${vec(PHOTO_BALANCE.lift)},vec3(0.));
  return mix(c,1.-.2*exp(-(c-.8)/.2),step(.8,c));
}
// Of a balanced colour: 1 for leaves and grass, 0 for paving, water, soil and roofs painted teal.
float plantShare(vec3 c){
  float l=dot(c,vec3(.2126,.7152,.0722))+.06;
  return smoothstep(.015,.085,(c.g-max(c.r,c.b))/l)*smoothstep(-.10,.03,(c.r-c.b)/l)*(1.-smoothstep(.56,.70,l));
}
`;
const smooth=(low,high,value)=>{const t=Math.max(0,Math.min(1,(value-low)/(high-low)));return t*t*(3-2*t);};
// The same two for a worker that reads the photograph itself. Colours are 0..1.
export function photoTone(photo,out=[0,0,0]){
  for(let k=0;k<3;k++){
    const c=Math.max(0,photo[k]*PHOTO_BALANCE.gain[k]+PHOTO_BALANCE.lift[k]);
    out[k]=c<.8?c:1-.2*Math.exp(-(c-.8)/.2);
  }
  return out;
}
export function plantShare([r,g,b]){
  const l=.2126*r+.7152*g+.0722*b+.06;
  return smooth(.015,.085,(g-Math.max(r,b))/l)*smooth(-.10,.03,(r-b)/l)*(1-smooth(.56,.70,l));
}
