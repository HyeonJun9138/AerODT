import test from 'node:test';
import assert from 'node:assert/strict';
import {LUMA,goldenSky,SKY_COLUMNS,SKY_HEIGHTS,SKY_ROWS,plainTable,skyTable} from '../../../visualization/web/sky_radiance.js';
import {SCENE_TIMES,SCENE_WEATHER,lookParameters} from '../../../visualization/web/scene_look.js';
import {skyTableInTurns} from '../../../visualization/web/sky_radiance.js';

test('the fallback yields to input between table rows without changing pixels or lighting',async()=>{
  for(const sunElevation of [44,2,-18]){
    const look={sunElevation,visibility:15500,overcast:.42,depth:.3};
    let turns=0,now=0;
    const made=await skyTableInTurns(look,async()=>{turns++;},()=>++now);
    assert.deepEqual(made,skyTable(look));
    if(sunElevation>0)assert.ok(turns>1);
  }
});

const luma=c=>c[0]*LUMA[0]+c[1]*LUMA[1]+c[2]*LUMA[2],made=new Map();
const table=(time,weather)=>{
  const key=`${time}/${weather}`;
  if(!made.has(key)){
    const p=lookParameters({time,weather});
    made.set(key,skyTable({sunElevation:p.sun.elevation,visibility:p.haze.visibility,overcast:p.overcast,depth:p.cloud.depth}));
  }
  return made.get(key);
};
const texel=(t,row,column,slice=0)=>{const o=((slice*SKY_ROWS+row)*SKY_COLUMNS+column)*4;return [0,1,2].map(n=>t.pixels[o+n]);};
// Colour at a height above the horizon, across from the sun unless asked otherwise.
const at=(t,degrees,column=Math.round(.707*(SKY_COLUMNS-1)))=>texel(t,Math.round(Math.sqrt(Math.sin(degrees*Math.PI/180))*(SKY_ROWS-1)),column);

test('a clear noon is a real blue: deep overhead, pale and still cool at the horizon',()=>{
  const t=table('noon','clear'),high=at(t,75),middle=at(t,25),low=at(t,1);
  assert.ok(high[2]>high[1]&&high[1]>high[0]&&high[2]-high[0]>85,String(high));
  assert.ok(luma(high)<luma(middle)&&luma(middle)<luma(low),'brighter towards the horizon');
  assert.ok(low[2]>=low[0]&&luma(low)>170&&luma(low)<225,String(low));
  assert.ok(Math.max(...middle)<240,'no blue that a photograph does not hold');
  // A little cloud is not a little haze.
  const fair=table('noon','fair');
  for(const degrees of [1,10,25,75])assert.ok(at(fair,degrees).every((v,n)=>Math.abs(v-at(t,degrees)[n])<7));
});
test('distance fades into the horizon of the same bearing, so there is no seam',()=>{
  for(const [time,weather] of [['noon','clear'],['sunset','fair'],['noon','rain'],['morning','haze']]){
    const t=table(time,weather);
    for(const column of [0,12,24,47]){
      const air=[0,1,2].map(n=>t.pixels[(SKY_ROWS*SKY_HEIGHTS.length*SKY_COLUMNS+column)*4+n]);
      assert.ok(texel(t,1,column).every((v,n)=>Math.abs(v-air[n])<=1),`${time} ${weather} ${column}`);
    }
  }
});
test('a low sun is warm towards itself and cool away from it, and the sky has no step in it',()=>{
  const t=table('sunset','fair'),towards=at(t,3,2),away=at(t,40,SKY_COLUMNS-1);
  assert.ok(luma(towards)>luma(away)+60);assert.ok(towards[0]>=towards[2]);assert.ok(away[2]>away[0]+20);
  for(const [time,weather] of [['sunset','fair'],['noon','clear'],['noon','cloudy'],['night','fair']]){
    const s=table(time,weather);
    for(let row=3;row<SKY_ROWS;row++)for(let column=20;column<SKY_COLUMNS;column++){   // beside the glare of the sun
      const here=texel(s,row,column),below=texel(s,row-1,column),left=texel(s,row,column-1);
      for(let n=0;n<3;n++)assert.ok(Math.abs(here[n]-below[n])<=22&&Math.abs(here[n]-left[n])<=22,`${time} ${weather} ${row} ${column}`);
    }
  }
});
test('a closed deck is a neutral grey light: cloudy is not murky, rain hangs darker, snow brighter',()=>{
  const [cloudy,rain,snow]=['cloudy','rain','snow'].map(w=>table('noon',w));
  for(const t of [cloudy,rain,snow])for(const degrees of [1,20,60]){
    const c=at(t,degrees);assert.ok(Math.max(...c)-Math.min(...c)<18,`grey, not beige or blue: ${c}`);assert.ok(c[2]>=c[0]);
  }
  const mean=t=>luma(at(t,20));
  assert.ok(mean(cloudy)>165);assert.ok(mean(rain)<mean(cloudy)-20);assert.ok(mean(snow)>mean(cloudy));
  assert.ok(luma(at(cloudy,1))>luma(at(cloudy,60)),'lighter where the eye runs out below the deck');
  // Mist is grey as well.
  const haze=at(table('noon','haze'),3);assert.ok(Math.max(...haze)-Math.min(...haze)<24&&haze[2]>=haze[0],`not the colour of dust: ${haze}`);
});
test('the light on the clouds follows the hour: white by day, warm in the evening, dim at night',()=>{
  const {lit:noon,shade}=table('noon','fair'),{lit:evening}=table('sunset','fair'),{lit:night}=table('night','fair');
  assert.ok(noon[0]/noon[2]<1.35&&luma(noon)>2.5);assert.ok(luma(shade)<luma(noon)*.2&&shade[2]>shade[0]);
  assert.ok(evening[0]/evening[2]>1.8);assert.ok(luma(night)<.08);
  // Blue is taken out of the light first, and thick haze takes all colours alike.
  const thin=table('noon','clear').tint,thick=table('noon','haze').tint;
  assert.ok(thin[2]>1.5&&thin[0]<.8&&thick[2]<1.3&&thick[0]>.8);
  assert.ok(Math.abs(luma(thin)-1)<.02,'the brightness still goes with the visibility asked for');
});
test('every look has a whole table of numbers a screen can show, and one to stand in for it',()=>{
  const size=SKY_COLUMNS*(SKY_ROWS*SKY_HEIGHTS.length+1)*4;
  for(const time of Object.keys(SCENE_TIMES))for(const weather of Object.keys(SCENE_WEATHER)){
    const t=table(time,weather);
    assert.equal(t.pixels.length,size);
    for(const colour of [t.lit,t.shade,t.tint])assert.ok(colour.length===3&&colour.every(v=>Number.isFinite(v)&&v>0));
    const plain=plainTable(lookParameters({time,weather}).tones);
    assert.equal(plain.pixels.length,size);
    assert.ok([plain.lit,plain.shade,plain.tint].every(c=>c.every(Number.isFinite)));
  }
});

test('away from a low sun the sky has its layers: blue-grey, a narrow pink belt, and blue above it',()=>{
  const back=degrees=>goldenSky(Math.sin(degrees*Math.PI/180),1),warm=([r,,b])=>r-b;
  assert.ok(warm(back(0))<0&&warm(back(3))>.08&&warm(back(9))<-.1&&warm(back(40))<-.3,'grey, pink, blue');
  assert.ok(warm(goldenSky(.02,0))>.3,'gold towards it');
  // The sky that is drawn has them too, in clear air; and no step from one place to the next.
  const clear=table('sunset','clear'),last=SKY_COLUMNS-1;
  const pink=at(clear,3,last),blue=at(clear,14,last);
  assert.ok(pink[0]>pink[2]+12&&blue[2]>blue[0]+20,`${pink} ${blue}`);
  for(let away=0;away<1;away+=.02)for(const up of [0,.05,.2]){
    const a=goldenSky(up,away),b=goldenSky(up,away+.02);
    assert.ok(a.every((v,n)=>Math.abs(v-b[n])<.05));
  }
});
