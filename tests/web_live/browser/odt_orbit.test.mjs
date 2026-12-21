// The orbit geometry of the operating scenario viewer (odt_orbit.js) against the Python
// model it is a port of, solutions/satellite/mission_simulation/orbit.py.
//
// Every reference number below was given by that Python model for the elements, places and
// epoch written here. The short ones are the numbers the build specification prints, held
// to the tolerance it names; the long ones are the model's full output, held far tighter,
// so a formula that drifts from the Python by a metre or a millimetre shows up.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as moduleExports from '../../../solutions/satellite/verification/ui/odt/scenario/odt_orbit.js';
import {EARTH_RADIUS_M,EARTH_RATE_RAD_S,J2,MU_M3_S2,distance,earthFixedState,elevationDeg,geodetic,greenwichAngle,inertialState,orbitOf,
  ringPoints,surfacePoint} from '../../../solutions/satellite/verification/ui/odt/scenario/odt_orbit.js';

const read=path=>readFileSync(new URL(`../../../${path}`,import.meta.url),'utf8');

// The pass of the scenario data (its PASS, ORBITS and PLACES), written out again here
// because this package stands on no other.
const EPOCH=1806890400;   // 2027-04-05T02:00:00Z, 11:00 in Korea
const ELEMENTS={
  A:{altitude_km:500,inclination_deg:97.401808,raan_deg:354.591579,phase_deg:33.677558},
  B:{altitude_km:500,inclination_deg:97.401808,raan_deg:354.591579,phase_deg:38.077558},
  C:{altitude_km:500,inclination_deg:97.401808,raan_deg:357.091579,phase_deg:35.277558},
  D:{altitude_km:500,inclination_deg:97.401808,raan_deg:357.091579,phase_deg:39.677558},
  X:{altitude_km:560,inclination_deg:97.401808,raan_deg:352.091579,phase_deg:39.577558}};
const PLACES={G:[36.37,127.36],G2:[34.43,127.54],T:[33.36,126.53]};
// Scenario: orbit second of story 0, number of steps. A story lasts (steps + 2) builds of 8 s.
const STORIES={n1:[-12,5],n2:[-12,5],n3:[-55,4],a1:[-24,5],a2:[-55,5],a3:[-24,5],a4:[-20,4],a5:[-20,4],a6:[-20,4],a7:[-20,4],a8:[-24,5]};
const BUILD_S=8,MASK_DEG=10;

const SAT=Object.fromEntries(Object.entries(ELEMENTS).map(([id,elements])=>[id,orbitOf(elements)]));
const at=(id,seconds)=>earthFixedState(SAT[id],EPOCH,seconds).position;
const place=id=>surfacePoint(...PLACES[id]);
const seconds=(first,last)=>Array.from({length:last-first+1},(_,index)=>first+index);
const storyEnd=id=>STORIES[id][0]+(STORIES[id][1]+2)*BUILD_S;
const FIRST_S=Math.min(...Object.values(STORIES).map(([start])=>start)),LAST_S=Math.max(...Object.keys(STORIES).map(storyEnd));
const length=vector=>Math.sqrt(vector[0]*vector[0]+vector[1]*vector[1]+vector[2]*vector[2]);
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const near=(actual,expected,tolerance,label)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${label}: ${actual} is not within ${tolerance} of ${expected}`);
const nearVector=(actual,expected,tolerance,label)=>{
  assert.equal(actual.length,3,label);
  expected.forEach((value,index)=>near(actual[index],value,tolerance,`${label} [${index}]`));
};
const centre=time=>[0,1,2].map(axis=>['A','B','C','D'].reduce((sum,id)=>sum+at(id,time)[axis],0)/4);
// Distance from a point to the nearest stretch of a closed line of points.
const offLine=(point,line)=>Math.min(...line.slice(1).map((end,index)=>{
  const start=line[index],along=[end[0]-start[0],end[1]-start[1],end[2]-start[2]],from=[point[0]-start[0],point[1]-start[1],point[2]-start[2]];
  const part=Math.max(0,Math.min(1,dot(from,along)/dot(along,along)));
  return length([from[0]-along[0]*part,from[1]-along[1]*part,from[2]-along[2]*part]);
}));

test('the constants are the Python model\'s own and the epoch is 11:00 in Korea on 5 April 2027',()=>{
  const python=read('solutions/satellite/mission_simulation/orbit.py');
  for(const [name,value] of Object.entries({MU_M3_S2,EARTH_RADIUS_M,J2,EARTH_RATE_RAD_S})){
    const line=python.match(new RegExp(`^${name} = (\\S+)\\s*$`,'m'));
    assert.ok(line,`${name} is written in orbit.py`);
    assert.equal(value,Number(line[1]),name);
  }
  assert.deepEqual([MU_M3_S2,EARTH_RADIUS_M,J2,EARTH_RATE_RAD_S],[3.986004418e14,6378137,1.08262668e-3,7.2921150e-5]);
  assert.equal(Date.parse('2027-04-05T02:00:00Z')/1000,EPOCH);
});

test('an orbit is worked out from the degrees and kilometres the scenario data writes',()=>{
  const a=SAT.A;
  assert.deepEqual(Object.keys(a).sort(),['inclination_rad','mean_motion_rad_s','node_rate_rad_s','period_s','phase_rad','raan_rad','radius_m']);
  assert.equal(a.radius_m,6878137);
  // Degrees times pi over 180, as Python's math.radians: the model's own radians to the last digit.
  assert.deepEqual([a.inclination_rad,a.raan_rad,a.phase_rad],[1.6999822469953532,6.188790553395583,0.5877842711313565]);
  assert.deepEqual([SAT.X.raan_rad,SAT.X.phase_rad],[6.1451573220957245,0.690758696999022]);
  // The model's full numbers, to one part in a thousand million.
  near(a.period_s/5676.978028525859,1,1e-9,'period');
  near(a.mean_motion_rad_s/0.0011067834463349404,1,1e-9,'mean motion');
  near(a.node_rate_rad_s/1.9910639208810853e-7,1,1e-9,'node rate');
  // The same three as the specification prints them.
  assert.equal(a.period_s.toFixed(3),'5676.978');
  assert.equal(a.mean_motion_rad_s.toExponential(7),'1.1067834e-3');
  assert.equal(a.node_rate_rad_s.toExponential(7),'1.9910639e-7');
  assert.equal(a.period_s,2*Math.PI/a.mean_motion_rad_s);
  // Sun-synchronous: the node goes round with the Sun, one turn a year, eastward.
  near(a.node_rate_rad_s*365.2422*86400,2*Math.PI,1e-6,'node drift over a year');
  // The four satellites share one size and tilt of orbit; the unidentified node flies 60 km higher and so slower.
  for(const id of ['B','C','D'])for(const key of ['radius_m','inclination_rad','mean_motion_rad_s','period_s','node_rate_rad_s'])assert.equal(SAT[id][key],a[key],`${id} ${key}`);
  assert.equal(SAT.B.raan_rad,a.raan_rad);
  assert.equal(SAT.D.raan_rad,SAT.C.raan_rad);
  assert.equal(SAT.X.radius_m,6938137);
  near(SAT.X.period_s/5751.4227003163205,1,1e-9,'period of X');
  near(SAT.X.node_rate_rad_s/1.9314480459744058e-7,1,1e-9,'node rate of X');
  // An equatorial orbit flown eastward has its node drifting westward, a polar one none.
  assert.ok(orbitOf({altitude_km:500,inclination_deg:0,raan_deg:0,phase_deg:0}).node_rate_rad_s<0);
  near(orbitOf({altitude_km:500,inclination_deg:90,raan_deg:0,phase_deg:0}).node_rate_rad_s,0,1e-20,'polar node rate');
});

test('the Greenwich angle is the mean rotation angle of the Earth, inside one turn before and after the year 2000',()=>{
  near(greenwichAngle(EPOCH),3.8947914262,5e-11,'at the epoch, as the specification prints it');
  const pins=[[EPOCH,3.8947914262295615],[EPOCH+48,3.898291640460804],[EPOCH-55,3.8907807607880414],[946728000,4.894961212735793],
    [0,1.749336567190902],[-1e9,3.239458626292381],[1e8,5.370235544121524]];
  for(const [unix_s,expected] of pins){
    const angle=greenwichAngle(unix_s);
    near(angle,expected,1e-12,`at ${unix_s}`);
    assert.ok(angle>=0&&angle<2*Math.PI,`at ${unix_s} inside one turn`);
  }
  // Noon of 1 January 2000 is where the count of days starts.
  near(greenwichAngle(946728000),280.46061837*Math.PI/180,1e-15,'at the start of the day count');
  // It turns at the rate the velocity is corrected with.
  near((greenwichAngle(EPOCH+48)-greenwichAngle(EPOCH))/48,EARTH_RATE_RAD_S,1e-10,'rate');
});

test('a satellite stands where the Python model puts it in the Earth-fixed frame',()=>{
  // As the specification prints them: 1 m, 0.02 m/s.
  nearVector(at('A',-55),[-3619408.1,4737513.8,3429958.7],1,'A at -55 s');
  nearVector(at('A',0),[-3419579.2,4616239.1,3782272.2],1,'A at 0 s');
  nearVector(at('A',48),[-3235698.0,4495127.3,4078340.1],1,'A at 48 s');
  nearVector(at('D',0),[-3265733.8,4204627.8,4354865.8],1,'D at 0 s');
  nearVector(at('X',0),[-2917820.4,4517529.3,4383605.6],1,'X at 0 s');
  nearVector(earthFixedState(SAT.A,EPOCH,0).velocity,[3742.09,-2375.23,6282.21],0.02,'velocity of A at 0 s');
  // The model's full output: a micrometre, a micrometre a second.
  const full=[
    ['A',-55,[-3619408.097621772,4737513.768643582,3429958.7323394213],[3523.587997823403,-2032.2875247671254,6525.236834895232]],
    ['A',0,[-3419579.177883655,4616239.141931031,3782272.20351172],[3742.0886529303257,-2375.2330711245136,6282.205783980308]],
    ['A',48,[-3235697.974178087,4495127.274931248,4078340.102644456],[3919.306623284229,-2668.7939287725176,6051.055149995474]],
    ['A',3600,[-357780.7632883408,-1251174.9005744117,-6753911.6728280075],[-3569.8636482309676,6714.761591347222,-1054.8128211680246]],
    ['B',0,[-3173443.692674553,4420704.7635051105,4206589.24951276],[4008.1543912323705,-2777.4173277988443,5942.53272678325]],
    ['C',0,[-3527552.9378470145,4398543.5527510345,3939283.3708694004],[3947.8827827276814,-2353.2639751757097,6162.872103577324]],
    ['D',0,[-3265733.7909604544,4204627.838213972,4354865.800396627],[4222.581440915059,-2738.1486190585942,5810.218722063769]],
    ['X',0,[-2917820.4061958245,4517529.308908598,4383605.599401941],[3949.757964440069,-3070.55725903085,5793.408240010557]]];
  for(const [id,time,position,velocity] of full){
    const state=earthFixedState(SAT[id],EPOCH,time);
    assert.deepEqual(Object.keys(state),['position','velocity']);
    nearVector(state.position,position,1e-6,`${id} at ${time} s`);
    nearVector(state.velocity,velocity,1e-6,`velocity of ${id} at ${time} s`);
  }
  // The four stand at 500 km for the whole pass, the unidentified node at 560 km.
  for(const time of [FIRST_S,0,LAST_S]){
    for(const id of ['A','B','C','D'])near(length(at(id,time)),6878137,1e-6,`radius of ${id} at ${time} s`);
    near(length(at('X',time)),6938137,1e-6,`radius of X at ${time} s`);
  }
});

test('the inertial state lies on the circle at the circular speed',()=>{
  const state=inertialState(SAT.A,0);
  assert.deepEqual(Object.keys(state),['position','velocity']);
  nearVector(state.position,[5651994.901799642,-1028658.9324661781,3782272.20351172],1e-6,'A inertial at 0 s');
  nearVector(state.velocity,[-4279.462230175692,-414.60427790713373,6282.205783980308],1e-6,'A inertial velocity at 0 s');
  const hour=inertialState(SAT.A,3600);
  nearVector(hour.position,[-874765.5160555645,963447.4548861597,-6753911.6728280075],1e-6,'A inertial at 3600 s');
  nearVector(hour.velocity,[7517.697803685403,-568.676396378519,-1054.8128211680246],1e-6,'A inertial velocity at 3600 s');
  for(const time of [-55,0,48,3600]){
    const {position,velocity}=inertialState(SAT.A,time);
    near(length(position),SAT.A.radius_m,1e-6,`radius at ${time} s`);
    near(length(velocity),SAT.A.radius_m*SAT.A.mean_motion_rad_s,1e-9,`speed at ${time} s`);
    near(dot(position,velocity),0,1e-3,`velocity across the radius at ${time} s`);
    // Turning the frame about the pole leaves the height over the equator as it is.
    assert.equal(earthFixedState(SAT.A,EPOCH,time).position[2],position[2]);
    assert.equal(earthFixedState(SAT.A,EPOCH,time).velocity[2],velocity[2]);
  }
  // 7.613 km/s on the orbit, 7.059 km/s over the ground.
  assert.equal((length(state.velocity)/1000).toFixed(3),'7.613');
  assert.equal((EARTH_RADIUS_M*SAT.A.mean_motion_rad_s/1000).toFixed(3),'7.059');
  // After one revolution the satellite is back at its argument of latitude, on a plane the node drift has turned.
  const turned={...SAT.A,raan_rad:SAT.A.raan_rad+SAT.A.node_rate_rad_s*SAT.A.period_s};
  nearVector(inertialState(SAT.A,SAT.A.period_s).position,inertialState(turned,0).position,1e-5,'one revolution later');
  near(distance(inertialState(SAT.A,SAT.A.period_s).position,state.position),6493.522,0.001,'what the node drift moves it by in one revolution');
  // Each call answers with arrays of its own.
  const again=inertialState(SAT.A,0);
  assert.notEqual(again,state);
  assert.notEqual(again.position,state.position);
  assert.deepEqual(again,state);
});

test('the Earth-fixed velocity is the rate of the Earth-fixed position, less the slow turn of the plane',()=>{
  for(const [id,time] of [['A',-55],['A',0],['B',12],['C',-24],['D',44],['X',-20],['A',3600]]){
    const before=at(id,time-1),after=at(id,time+1),{position,velocity}=earthFixedState(SAT[id],EPOCH,time);
    const rate=[(after[0]-before[0])/2,(after[1]-before[1])/2,(after[2]-before[2])/2];
    // As in the Python model the velocity is the two-body one: the drift of the node moves the
    // position only, by 1.37 m/s at most on these orbits.
    nearVector(velocity,rate,1.4,`${id} at ${time} s`);
    assert.ok(SAT[id].node_rate_rad_s*SAT[id].radius_m<1.37,`${id}: the most the turn of the plane can be`);
    // With that turn about the pole put back, the two agree to what a second of the Greenwich angle resolves.
    const turn=SAT[id].node_rate_rad_s;
    nearVector([velocity[0]-turn*position[1],velocity[1]+turn*position[0],velocity[2]],rate,0.03,`${id} at ${time} s with the turn of the plane`);
  }
  // Seen from the turning Earth a satellite flying against the turn is faster than on its orbit.
  assert.ok(length(earthFixedState(SAT.A,EPOCH,0).velocity)>length(inertialState(SAT.A,0).velocity));
  near(length(earthFixedState(SAT.A,EPOCH,0).velocity),7688.37,0.01,'Earth-fixed speed of A');
});

test('earthFixedState writes into the out it is given and returns it',()=>{
  const out={position:[9,9,9],velocity:[9,9,9]},{position,velocity}=out;
  const answer=earthFixedState(SAT.A,EPOCH,0,out);
  assert.equal(answer,out);
  assert.equal(out.position,position);
  assert.equal(out.velocity,velocity);
  assert.deepEqual(Object.keys(out),['position','velocity']);
  assert.deepEqual(out,earthFixedState(SAT.A,EPOCH,0));
  nearVector(position,[-3419579.2,4616239.1,3782272.2],1,'A at 0 s in the kept arrays');
  // The same out is filled again for another satellite and another moment; nothing of the last call is left in it.
  assert.equal(earthFixedState(SAT.D,EPOCH,-43,out),out);
  assert.equal(out.position,position);
  assert.deepEqual(out,earthFixedState(SAT.D,EPOCH,-43));
  nearVector(position,[-3443875.91527613,4317051.167730239,4100189.810990338],1e-6,'D at -43 s in the kept arrays');
  nearVector(velocity,[4062.9780773685497,-2488.69133834601,6032.940262172052],1e-6,'velocity of D at -43 s in the kept arrays');
  // Arrays of numbers of any kind are filled the same way.
  const typed=earthFixedState(SAT.A,EPOCH,48,{position:new Float64Array(3),velocity:new Float64Array(3)});
  assert.ok(typed.position instanceof Float64Array);
  assert.deepEqual([...typed.position],earthFixedState(SAT.A,EPOCH,48).position);
  assert.deepEqual([...typed.velocity],earthFixedState(SAT.A,EPOCH,48).velocity);
  // Without an out every call answers with a state of its own.
  const one=earthFixedState(SAT.A,EPOCH,0),other=earthFixedState(SAT.A,EPOCH,0);
  assert.notEqual(one,other);
  assert.notEqual(one.position,other.position);
  assert.notEqual(one.velocity,other.velocity);
  assert.ok(Array.isArray(one.position)&&Array.isArray(one.velocity));
});

test('a place on the ground is a point of the sphere and a position reads back as latitude, longitude and height',()=>{
  nearVector(surfacePoint(36.37,127.36),[-3116453.5,4082055.0,3782218.4],1,'the ground station, as the specification prints it');
  nearVector(place('G'),[-3116453.4643892664,4082055.0170730078,3782218.42741191],1e-6,'G');
  nearVector(place('G2'),[-3205484.787234329,4171435.987274461,3606191.990680727],1e-6,'G2');
  nearVector(place('T'),[-3170995.962270495,4280665.751515472,3507323.3272448224],1e-6,'T');
  nearVector(surfacePoint(-12.5,-70.25,1234.5),[2104597.6709264196,-5861790.033190558,-1380748.7046277362],1e-6,'a place south and west, raised');
  assert.deepEqual(surfacePoint(36.37,127.36,0),surfacePoint(36.37,127.36));
  nearVector(surfacePoint(0,0),[EARTH_RADIUS_M,0,0],1e-9,'equator at Greenwich');
  nearVector(surfacePoint(0,90),[0,EARTH_RADIUS_M,0],1e-9,'equator at 90 E');
  nearVector(surfacePoint(90,0),[0,0,EARTH_RADIUS_M],1e-9,'north pole');
  for(const id of ['G','G2','T'])near(length(place(id)),EARTH_RADIUS_M,1e-6,`${id} on the sphere`);
  near(length(surfacePoint(36.37,127.36,500e3)),EARTH_RADIUS_M+500e3,1e-6,'a point 500 km up');

  const a=geodetic(at('A',0));
  assert.deepEqual(Object.keys(a),['latitude_deg','longitude_deg','height_m']);
  near(a.latitude_deg,33.36,1e-6,'latitude of A, as the specification prints it');
  near(a.longitude_deg,126.53,1e-6,'longitude of A, as the specification prints it');
  near(a.latitude_deg,33.359999901806326,1e-9,'latitude of A');
  near(a.longitude_deg,126.52999960951105,1e-9,'longitude of A');
  near(a.height_m,500000,1e-6,'height of A');
  // Under each satellite at the epoch: A over the imaging area, then C, B, D northward.
  const under=Object.fromEntries(['A','C','B','D','X'].map(id=>{const {latitude_deg,longitude_deg}=geodetic(at(id,0));return [id,[latitude_deg.toFixed(2),longitude_deg.toFixed(2)]];}));
  assert.deepEqual(under,{A:['33.36','126.53'],C:['34.94','128.73'],B:['37.70','125.67'],D:['39.28','127.84'],X:['39.18','122.86']});
  near(geodetic(at('X',0)).height_m,560000,1e-6,'height of X');
  const south=geodetic([1000,-2000,-7000000]);
  near(south.latitude_deg,-89.98169753522467,1e-9,'a point near the south pole, latitude');
  near(south.longitude_deg,-63.43494882292201,1e-9,'a point near the south pole, longitude');
  near(south.height_m,621863.357142848,1e-6,'a point near the south pole, height');
  // There and back.
  for(const [latitude,longitude,height] of [[36.37,127.36,0],[-12.5,-70.25,1234.5],[33.36,126.53,500e3],[0,180,10],[-89,-179.5,0]]){
    const back=geodetic(surfacePoint(latitude,longitude,height));
    near(back.latitude_deg,latitude,1e-9,`latitude ${latitude}`);
    near(back.longitude_deg,longitude,1e-9,`longitude ${longitude}`);
    near(back.height_m,height,1e-6,`height ${height}`);
  }
});

test('the satellites keep the distances the links are drawn over',()=>{
  const km=(pair,time)=>distance(at(pair[0],time),at(pair[1],time))/1000;
  // At the epoch, as the specification prints them (a metre), and the model's full output.
  for(const [pair,expected] of Object.entries({AB:528.073,CD:528.073,AC:289.313,BD:277.836,XB:325.658}))near(km(pair,0),expected,0.001,`${pair} at 0 s`);
  for(const [pair,expected] of Object.entries({AB:528073.2200676149,CD:528073.2200676132,AC:289313.34062582124,BD:277835.626633644,XB:325657.8654214678}))
    near(km(pair,0)*1000,expected,1e-6,`${pair} at 0 s, in metres`);
  // Two satellites of one plane stay 4.4 degrees of the circle apart: the chord does not change.
  const chord=2*SAT.A.radius_m*Math.sin(4.4*Math.PI/360);
  for(const time of seconds(FIRST_S,LAST_S)){
    near(km('AB',time)*1000,chord,1e-5,`AB at ${time} s`);
    near(km('CD',time)*1000,chord,1e-5,`CD at ${time} s`);
  }
  // The two planes close on each other as the formation flies north, over every story second (-55 to 44).
  assert.deepEqual([FIRST_S,LAST_S],[-55,44]);
  for(const [pair,first,last] of [['AC',297.663,282.149],['BD',287.016,270.074]]){
    near(km(pair,FIRST_S),first,0.001,`${pair} at the earliest story second`);
    near(km(pair,LAST_S),last,0.001,`${pair} at the latest story second`);
    for(const time of seconds(FIRST_S+1,LAST_S))assert.ok(km(pair,time)<km(pair,time-1),`${pair} closes at ${time} s`);
  }
  // The unidentified node is there in a7 only (-20 to 28 s), closing on B.
  assert.deepEqual([STORIES.a7[0],storyEnd('a7')],[-20,28]);
  near(km('XB',-20),329.902,0.001,'XB at the start of a7');
  near(km('XB',28),319.595,0.001,'XB at the end of a7');
  // A distance is the same both ways and nothing from a point to itself.
  assert.equal(distance(at('A',0),at('C',0)),distance(at('C',0),at('A',0)));
  assert.equal(distance(at('A',0),at('A',0)),0);
  assert.equal(distance([0,0,0],[3,4,12]),13);
});

test('the elevation of a satellite is its angle above the horizon of a place',()=>{
  const elevation=(id,where,time)=>elevationDeg(place(where),at(id,time));
  // As the specification prints them: a hundredth of a degree.
  near(elevation('A','T',0),90.0,0.01,'A over the imaging area at 0 s');
  near(elevation('A','T',-12),79.533,0.01,'A over the imaging area at -12 s');
  near(elevation('D','G',0),54.330,0.01,'D over the ground station at 0 s');
  near(elevation('D','G',-43),76.389,0.01,'D over the ground station at -43 s');
  near(elevation('D','G',36),37.324,0.01,'D over the ground station at 36 s');
  near(elevation('C','G2',-11),74.614,0.01,'C over the second ground station at -11 s');
  // The model's full output. Straight overhead the arcsine is steep, so that one is held less tightly.
  near(elevation('A','T',0),89.99999532368915,1e-4,'A over the imaging area at 0 s, full');
  for(const [id,where,time,expected] of [['A','T',-12,79.53314892817724],['A','T',36,60.768366188618785],['D','G',0,54.33044422914361],
    ['D','G',-43,76.38904869112416],['D','G',36,37.32446969704493],['D','G',-55,73.0636431044976],['C','G2',-11,74.61391173538698]])
    near(elevation(id,where,time),expected,1e-9,`${id} over ${where} at ${time} s, full`);
  // Plain cases on a sphere.
  const ground=[EARTH_RADIUS_M,0,0];
  assert.equal(elevationDeg(ground,[EARTH_RADIUS_M+500e3,0,0]),90);
  near(elevationDeg(ground,[EARTH_RADIUS_M,1000,0]),0,1e-12,'on the horizon');
  near(elevationDeg(ground,[EARTH_RADIUS_M+1000,1000,0]),45,1e-9,'half way up');
  near(elevationDeg(ground,[EARTH_RADIUS_M-1000,0,1000]),-45,1e-9,'below the horizon');
  assert.equal(elevationDeg(ground,[-EARTH_RADIUS_M-500e3,0,0]),-90);
  // No direction to take: the model answers 90.
  assert.equal(elevationDeg(ground,ground),90);
  assert.equal(elevationDeg([0,0,0],[1,2,3]),90);
});

test('every beam of the scenarios is flown above the 10 degree mask',()=>{
  // Scenario, build, satellite, place, elevation at the first and the last second of the build.
  const beams=[['n1',1,'A','T',86.480,86.480],['n1',5,'D','G',40.481,37.324],['n2',1,'A','T',86.480,86.480],['n2',4,'D','G',43.974,40.481],
    ['n2',5,'D','G',40.481,37.324],['n3',1,'D','G',75.982,75.957],['n3',4,'D','G',68.491,63.480],['a1',5,'D','G',45.856,42.184],
    ['a2',1,'D','G',75.982,75.957],['a2',5,'C','G2',73.126,75.475]];
  for(const [scenario,build,id,where,first,last] of beams){
    const from=STORIES[scenario][0]+build*BUILD_S,to=from+BUILD_S,label=`${scenario} build ${build}, ${id} over ${where}`;
    assert.ok(build>=1&&build<=STORIES[scenario][1],`${label} is a step`);
    near(elevationDeg(place(where),at(id,from)),first,0.001,`${label} at ${from} s`);
    near(elevationDeg(place(where),at(id,to)),last,0.001,`${label} at ${to} s`);
    for(const time of seconds(from,to))assert.ok(elevationDeg(place(where),at(id,time))>MASK_DEG,`${label} at ${time} s`);
  }
  // The imaging pass tops straight overhead at the epoch, the contact over the ground station at -43 s.
  const overTarget=seconds(-4,4).map(time=>elevationDeg(place('T'),at('A',time)));
  assert.equal(overTarget.indexOf(Math.max(...overTarget))-4,0);
  const overStation=seconds(-47,-39).map(time=>elevationDeg(place('G'),at('D',time)));
  assert.equal(overStation.indexOf(Math.max(...overStation))-47,-43);
  near(Math.max(...overStation),76.389,0.001,'top of the contact');
  // That contact opens and closes on the mask well outside every story: -261 s to 175 s.
  assert.ok(elevationDeg(place('G'),at('D',-262))<MASK_DEG&&elevationDeg(place('G'),at('D',-261))>MASK_DEG);
  assert.ok(elevationDeg(place('G'),at('D',175))>MASK_DEG&&elevationDeg(place('G'),at('D',176))<MASK_DEG);
});

test('the formation flies north over Korea in the order A, C, B, D, plane 2 to the east of plane 1',()=>{
  const heading=(id,time)=>{
    const {position,velocity}=earthFixedState(SAT[id],EPOCH,time),{latitude_deg,longitude_deg}=geodetic(position);
    const latitude=latitude_deg*Math.PI/180,longitude=longitude_deg*Math.PI/180;
    const east=[-Math.sin(longitude),Math.cos(longitude),0],north=[-Math.sin(latitude)*Math.cos(longitude),-Math.sin(latitude)*Math.sin(longitude),Math.cos(latitude)];
    return Math.atan2(dot(velocity,east),dot(velocity,north))*180/Math.PI;
  };
  // An ascending pass, about 12 degrees west of north.
  for(const [id,expected] of Object.entries({A:-11.95881,B:-12.29065,C:-12.06929,D:-12.43525}))near(heading(id,0),expected,1e-4,`heading of ${id}`);
  for(const time of [FIRST_S,0,LAST_S]){
    const sub=Object.fromEntries(['A','B','C','D'].map(id=>[id,geodetic(at(id,time))]));
    assert.deepEqual(['A','B','C','D'].sort((one,other)=>sub[one].latitude_deg-sub[other].latitude_deg),['A','C','B','D'],`order at ${time} s`);
    assert.ok(sub.C.longitude_deg>sub.A.longitude_deg&&sub.D.longitude_deg>sub.B.longitude_deg,`plane 2 east of plane 1 at ${time} s`);
    for(const id of ['A','B','C','D'])assert.ok(earthFixedState(SAT[id],EPOCH,time).velocity[2]>0,`${id} northbound at ${time} s`);
  }
  // Along the flight from A: C 1.6, B 4.4, D 6.0 degrees of the circle.
  for(const [id,ahead] of Object.entries({C:1.6,B:4.4,D:6.0}))near(ELEMENTS[id].phase_deg-ELEMENTS.A.phase_deg,ahead,1e-9,`${id} ahead of A`);
  // The middle of the four: where the camera aims. At the epoch, at the earliest and at the latest story second.
  nearVector(centre(0),[-3346577.4,4410028.8,4070752.6],0.1,'centre at 0 s');
  const early=geodetic(centre(FIRST_S)),late=geodetic(centre(LAST_S));
  assert.deepEqual([early.latitude_deg.toFixed(2),early.longitude_deg.toFixed(2)],['32.88','128.09']);
  assert.deepEqual([late.latitude_deg.toFixed(2),late.longitude_deg.toFixed(2)],['39.08','126.43']);
  for(const id of Object.keys(STORIES))for(const time of [STORIES[id][0],storyEnd(id)]){
    const {latitude_deg,longitude_deg}=geodetic(centre(time));
    assert.ok(latitude_deg>32&&latitude_deg<40&&longitude_deg>125&&longitude_deg<129,`${id} centre at ${time} s over Korea`);
  }
});

test('the ring of an orbit is the whole circle as it lies at that moment, closed by its last point',()=>{
  const first=[-4551876.6,5156470.5,0];
  assert.deepEqual(ringPoints(SAT.A,EPOCH,0,5),[first,[664292.1,586404.1,6820822.2],[4551876.6,-5156470.5,0],[-664292.1,-586404.1,-6820822.2],first]);
  // The ring turns with the Earth and with the node: another plane, another moment.
  assert.deepEqual(ringPoints(SAT.C,EPOCH,48,5),
    [[-4755148,4969641.5,0],[640223.5,612590.9,6820822.2],[4755148,-4969641.5,0],[-640223.5,-612590.9,-6820822.2],[-4755148,4969641.5,0]]);
  const coarse=ringPoints(SAT.D,EPOCH,-55,73);
  assert.equal(coarse.length,73);
  assert.deepEqual([coarse[0],coarse[10],coarse[72]],[[-4792238.7,4933884.6,0],[-2593480.8,3644372.1,5225052.9],[-4792238.7,4933884.6,0]]);

  const ring=ringPoints(SAT.A,EPOCH,0);
  assert.equal(ring.length,181);
  assert.deepEqual([ring[0],ring[45],ring[90]],[first,[664292.1,586404.1,6820822.2],[4551876.6,-5156470.5,0]]);
  assert.deepEqual(ring[180],ring[0]);
  assert.notEqual(ring[180],ring[0]);
  assert.equal(ringPoints(SAT.A,EPOCH,0,121).length,121);
  for(const point of ring){
    assert.ok(Array.isArray(point)&&point.length===3);
    // On the circle, each coordinate given to a tenth of a metre.
    near(length(point),SAT.A.radius_m,0.09,'radius of a ring point');
    for(const value of point){
      near(value*10,Math.round(value*10),1e-6,'a tenth of a metre');
      assert.ok(!Object.is(value,-0),'no negative zero');
    }
  }
  // Even steps of 2 degrees round the circle.
  const step=2*SAT.A.radius_m*Math.sin(Math.PI/180);
  for(let index=1;index<ring.length;index++)near(distance(ring[index],ring[index-1]),step,0.2,`step ${index}`);
  // Every satellite is on the ring of its own plane at that same moment, within the sag of a 2 degree chord (1,048 m),
  // and the two of a plane share the ring. The other plane's ring passes more than 200 km away.
  for(const time of [FIRST_S,0,LAST_S]){
    const rings={P1:ringPoints(SAT.A,EPOCH,time),P2:ringPoints(SAT.C,EPOCH,time)};
    assert.deepEqual(ringPoints(SAT.B,EPOCH,time),rings.P1);
    assert.deepEqual(ringPoints(SAT.D,EPOCH,time),rings.P2);
    for(const [id,own,other] of [['A','P1','P2'],['B','P1','P2'],['C','P2','P1'],['D','P2','P1']]){
      assert.ok(offLine(at(id,time),rings[own])<1050,`${id} on its ring at ${time} s`);
      assert.ok(offLine(at(id,time),rings[other])>200e3,`${id} off the other ring at ${time} s`);
    }
  }
  // Each call answers with points of its own.
  const again=ringPoints(SAT.A,EPOCH,0);
  assert.notEqual(again,ring);
  assert.notEqual(again[0],ring[0]);
  assert.deepEqual(again,ring);
});

test('nothing is kept between calls and no argument is changed',()=>{
  const elements=Object.freeze({...ELEMENTS.A}),a=Object.freeze(orbitOf(elements)),d=Object.freeze(orbitOf(ELEMENTS.D));
  const ground=Object.freeze(surfacePoint(...PLACES.G)),high=Object.freeze(earthFixedState(a,EPOCH,0).position.slice());
  const run=()=>JSON.stringify([orbitOf(elements),greenwichAngle(EPOCH),inertialState(a,12),earthFixedState(a,EPOCH,12),surfacePoint(36.37,127.36,5),
    geodetic(high),distance(ground,high),elevationDeg(ground,high),ringPoints(a,EPOCH,12,9)]);
  const once=run();
  // Other orbits and other moments in between leave no trace.
  earthFixedState(d,EPOCH,-55);inertialState(d,3600);ringPoints(d,EPOCH,44,7);greenwichAngle(0);
  assert.equal(run(),once);
  assert.deepEqual(elements,ELEMENTS.A);
  assert.deepEqual(a,orbitOf(ELEMENTS.A));
  assert.deepEqual([...ground],surfacePoint(...PLACES.G));
});

test('the module is pure arithmetic: no imports, no DOM, no clock, no storage, plain text',()=>{
  const source=read('solutions/satellite/verification/ui/odt/scenario/odt_orbit.js');
  assert.deepEqual(Object.keys(moduleExports).sort(),['EARTH_RADIUS_M','EARTH_RATE_RAD_S','J2','MU_M3_S2','distance','earthFixedState','elevationDeg','geodetic',
    'greenwichAngle','inertialState','orbitOf','ringPoints','surfacePoint']);
  assert.doesNotMatch(source,/\bimport\b|\brequire\b/);
  assert.doesNotMatch(source,/document|window|navigator|globalThis|self\./);
  assert.doesNotMatch(source,/fetch\(|setTimeout|setInterval|requestAnimationFrame|localStorage|sessionStorage|performance|Date|Math\.random/);
  assert.doesNotMatch(source,/domains\/uam|Cesium/);
  // Plain ASCII: no middle dot, no byte order mark, nothing an editor could mangle.
  assert.ok(!source.includes(String.fromCharCode(0xb7)));
  assert.match(source,/^[\t\n\r\x20-\x7e]*$/);
  // The signatures other packages build on.
  for(const signature of ['export function orbitOf({altitude_km,inclination_deg,raan_deg,phase_deg})','export function greenwichAngle(unix_s)',
    'export function inertialState(orbit,seconds)','export function earthFixedState(orbit,epoch_unix_s,seconds,out={position:[0,0,0],velocity:[0,0,0]})',
    'export function surfacePoint(latitude_deg,longitude_deg,height_m=0)','export function geodetic(position)','export function distance(a,b)',
    'export function elevationDeg(ground,satellite)','export function ringPoints(orbit,epoch_unix_s,seconds,count=181)'])assert.ok(source.includes(signature),signature);
});
