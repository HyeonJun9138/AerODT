// The operator's side of the twin, in three dimensions: the road users and fliers of a received recognition message
// (/communication/drone_perception_link.js) as the actors the campus scene draws (campus_optical_scene.js update).
// The scene that stands for the real world in this simulation is then drawn a second time from the message alone:
// the site as the operator's side has it (ground, buildings, trees), and on it only what the aircraft said it sees.
// What the message does not say is not known here: a car's model and paint are the scene's own choice by its number.
const KINDS={1:'person',15:'child',2:'car',11:'van',12:'bus',9:'bicycle',10:'scooter',3:'bird',13:'drone'};
// A track fading out is drawn until it is mostly gone, as the map draws it.
const SHOWN_FROM=.45;
// What stands in for a kind the site's scene has no model of (a course without children, vans or buses).
const STAND_INS={child:'person',van:'car',bus:'car',bicycle:'person',scooter:'person'};

export class ReconstructedActors{
  constructor(){this.known=new Map();this.time=null;}
  // objects: a received message's objects carried on to `time_s` (RecognitionReceiver.read). Returns actor samples.
  // drawable: the kinds the scene has models of (a Set; all when not given). A kind it has none of is drawn as its
  // stand-in, or not at all: the aircraft recognises a child also where the scene was built without children.
  actors(objects,time_s,drawable=null){
    const dt=this.time==null||time_s<this.time?0:Math.min(.5,time_s-this.time);
    if(this.time!=null&&time_s<this.time)this.known.clear();
    this.time=time_s;
    const rows=[],followed=new Set();
    for(const object of objects){
      let kind=KINDS[object.label];
      if(kind&&drawable&&!drawable.has(kind))kind=drawable.has(STAND_INS[kind])?STAND_INS[kind]:null;
      if(!kind||object.alpha<SHOWN_FROM)continue;
      followed.add(object.id);
      const [east,up,south]=object.velocity,speed=Math.hypot(east,south);
      const memory=this.known.get(object.id)??{travel:0,heading:0};
      // Walked or ridden distance drives the stride; a flier's wings beat with time.
      memory.travel+=speed*dt;
      // Which way it faces: as the aircraft says, else the way it moves, else as it last faced.
      if(object.heading_deg!=null)memory.heading=object.heading_deg;
      else if(speed>.4)memory.heading=((Math.atan2(east,-south)*180/Math.PI)%360+360)%360;
      this.known.set(object.id,memory);
      const airborne=kind==='bird'||kind==='drone';
      rows.push({
        // People are drawn together as one crowd (campus_pedestrian_instances.js takes every person of a crowd).
        id:(kind==='person'?'crowd-seen-':'seen-')+object.id,kind,north_m:-object.south_m,east_m:object.east_m,
        height_m:airborne?object.up_m:0,heading_deg:memory.heading,travel_m:memory.travel,
        ...(airborne?{phase_rad:time_s*(kind==='bird'?14:60)}:{}),...(kind==='drone'?{marker_id:1+object.id%2}:{}),
      });
    }
    for(const id of this.known.keys())if(!followed.has(id))this.known.delete(id);
    return rows;
  }
}
