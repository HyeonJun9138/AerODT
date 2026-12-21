"""Capture close-range road users in reserved campus neighbourhoods under three skies."""
import argparse
import json
import math
import random
import numpy as np

from intelligence.training.drone_urban.campus_capture import CONDITIONS, collect_campus, verify_dataset
from engine.simulation.campus_street_traffic import CampusStreetTraffic
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
from .__main__ import ROOT, RunLogger, write_json
from .campus import capture_origin
from PIL import Image


def lamp_views(site, course, anchors, seed, repeats, training, distance_band):
    from .evaluate_object_tracks import StreetReferences
    rng = random.Random(seed)
    origin = np.asarray(course.launch_ne_m)
    lamps = StreetReferences(site, origin).lamps + origin
    records = []
    for condition in CONDITIONS:
        for block in anchors:
            if (block["split"] == "train") != training:
                continue
            excluded = [a["ne"] for a in anchors if a["split"] != block["split"]]
            nearby = [p for p in lamps if math.dist(p, block["ne"]) <= 45 and
                      all(math.dist(p, a) >= 62 for a in excluded)]
            if not nearby:
                continue
            for i in range(repeats):
                pole = rng.choice(nearby)
                angle = rng.uniform(-math.pi, math.pi)
                distance = rng.uniform(*distance_band)
                ne = pole + distance*np.array([math.cos(angle), math.sin(angle)])
                if any(math.dist(ne, a) < 62 for a in excluded):
                    continue
                n, e = ne-origin
                pose = dict(north_m=n, east_m=e, altitude_m=rng.uniform(2, 10),
                            heading_deg=rng.uniform(-180, 180), pitch_deg=rng.uniform(-15, 15),
                            roll_deg=rng.uniform(-12, 12), time_s=rng.uniform(1, 190))
                records.append(dict(stem=f"{condition}_{block['block']}_lamp_{i:03}", block=block["block"],
                                    split=block["split"], condition=condition, pose=pose, native=i == 0,
                                    subject="street_lamp"))
    if not records:
        raise ValueError("No street lamps in the selected camera blocks")
    return records


def street_views(site, course, anchors, seed, repeats, subjects=None, training=False, distance_band=None, surround=False):
    rng=random.Random(seed)
    traffic=CampusStreetTraffic(site,course.launch_ne_m)
    samples=[(t,actor) for t in range(2,320,3) for actor in traffic.sample(t)]
    n0,e0=course.launch_ne_m
    rows=[]
    for weather in CONDITIONS:
        for block in anchors:
            if (block["split"]=="train")!=training:
                continue
            other=[a["ne"] for a in anchors if a["split"]!=block["split"]]
            close={}
            for t,actor in samples:
                p=(actor["north_m"]+n0,actor["east_m"]+e0)
                if math.dist(block["ne"],p)<36 and all(math.dist(p,a)>=62 for a in other):
                    close.setdefault(actor["kind"],[]).append((t,actor))
            for kind,options in sorted(close.items()):
                if subjects and kind not in subjects:
                    continue
                rng.shuffle(options)
                for i in range(repeats):
                    for t,actor in options:
                        bearing=rng.uniform(-math.pi,math.pi)
                        distance=rng.uniform(*(distance_band or {"bird":(.9,4),"person":(2,7),"bicycle":(3,8),
                                                "car":(4,11),"van":(5,13),"bus":(7,17)}[kind]))
                        n=actor["north_m"]-distance*math.cos(bearing)
                        e=actor["east_m"]-distance*math.sin(bearing)
                        if not all(math.dist((n+n0,e+e0),a)>=62 for a in other):
                            continue
                        height=actor["height_m"]+(rng.uniform(-.5,1.2) if kind=="bird" else rng.uniform(1.2,4.7))
                        if surround:
                            height=max(.9,actor["height_m"]+rng.uniform(-2,7) if kind=="bird" else rng.uniform(1.2,9))
                        azimuth=rng.uniform(-180,180) if surround else rng.choice([-90,90])+rng.uniform(-19,19)
                        pose=dict(north_m=n,east_m=e,altitude_m=height,heading_deg=math.degrees(bearing)+
                                  azimuth,roll_deg=rng.uniform(-9,9),
                                  pitch_deg=rng.uniform(-12,12),time_s=t)
                        rows.append(dict(stem=f"{weather}_{block['block']}_{kind}_{i:02}",condition=weather,
                                         block=block["block"],split=block["split"],subject=kind,
                                         instance=actor["id"],pose=pose,native=weather=="day" and i==0))
                        options.remove((t,actor))
                        break
    return rows


def street_sequence(site,course,anchors,seed,block=None,subject=None,arc=False):
    """A translating, turning camera sees the same block and its moving actors for ten seconds."""
    traffic=CampusStreetTraffic(site,course.launch_ne_m)
    starts=street_views(site,course,anchors,seed,4,{subject} if subject else {"person","car","van","bus","bicycle"})
    candidates=[r for r in starts if r["condition"]=="day" and r["split"]=="test" and (block is None or r["block"]==block)]
    def diversity(row):
        pose=row["pose"];kinds=set();near=0
        for actor in traffic.sample(pose["time_s"]):
            gap=math.hypot(pose["north_m"]-actor["north_m"],pose["east_m"]-actor["east_m"])
            if 2<=gap<=17:
                kinds.add(actor["kind"]);near+=1
        return (int("person" in kinds)+bool(kinds.intersection({"car","van","bus"})),len(kinds),min(near,6))
    for row in sorted(candidates,key=diversity,reverse=True):
        p=row["pose"];course_rad=math.radians(p["heading_deg"]);sequence=[]
        if arc:
            # A fixed road location anchors the test path. Moving actors remain on the simulator clock.
            origin=next(a for a in traffic.sample(p["time_s"]) if a["id"]==row["instance"])
            dn,de=p["north_m"]-origin["north_m"],p["east_m"]-origin["east_m"]
        for i in range(51):
            t=i*.20
            pose=dict(p,time_s=round(p["time_s"]+t,3),heading_deg=p["heading_deg"]+12*t,
                      north_m=p["north_m"]+.5*t*math.cos(course_rad),east_m=p["east_m"]+.5*t*math.sin(course_rad))
            if arc:
                a=math.radians(18*t)
                pose.update(north_m=origin["north_m"]+dn*math.cos(a)-de*math.sin(a),
                            east_m=origin["east_m"]+dn*math.sin(a)+de*math.cos(a))
            global_ne=(pose["north_m"]+course.launch_ne_m[0],pose["east_m"]+course.launch_ne_m[1])
            if any(math.dist(global_ne,a["ne"])<62 for a in anchors if a["split"]!="test"):
                break
            path="arc" if arc else "turn"
            sequence.append(dict(row,stem=f"day_{row['block']}_{path}_{i:03d}",sequence=path+"_"+row["block"],
                                 pose=pose,native=i in (0,25,50)))
        if len(sequence)==51:
            return sequence
    raise ValueError("No reserved street block can contain this camera movement")


def encounter_sequence(site,course,anchors,seed,kind,split,block=None):
    """Place a continuous camera pass beside an existing crossing or behind a passing bus."""
    traffic=CampusStreetTraffic(site,course.launch_ne_m)
    rng=random.Random(seed)
    times=rng.sample(range(8,21600),2000)
    origin=np.asarray(course.launch_ne_m)
    allowed=[a for a in anchors if a["split"]==split and (not block or a["block"]==block)
             and (split!="val" or int(a["block"].split("_")[1])<3)]
    excluded=np.asarray([a["ne"] for a in anchors if a["split"]!=split])-origin
    def location(actor):
        return np.array([actor["north_m"],actor["east_m"]])
    for t in times:
        actors=traffic.sample(t)
        for area in allowed:
            centre=np.asarray(area["ne"])-origin
            nearby=[a for a in actors if math.dist((a["north_m"],a["east_m"]),centre)<45]
            for person in (a for a in nearby if a["kind"]=="person"):
                p=location(person)
                for other in nearby:
                    if other["kind"]!=("person" if kind=="pair" else "bus") or person["id"]==other["id"]:continue
                    offset=location(other)-p
                    distance=np.linalg.norm(offset)
                    if kind=="pair":
                        if not .65<=distance<=3.5:continue
                        if math.cos(math.radians(person["heading_deg"]-other["heading_deg"]))>.5:continue
                        # A side-on view includes both people before and after they pass.
                        angle=math.radians(person["heading_deg"]+rng.choice((-90,90))+rng.uniform(-25,25))
                        view=np.array([math.cos(angle),math.sin(angle)])
                        camera=p+.5*offset+rng.uniform(5,10)*view
                    else:
                        if not 2<=distance<=10:continue
                        view=offset/distance
                        angle=math.radians(other["heading_deg"])
                        if abs(view@[math.cos(angle),math.sin(angle)])>.55:continue
                        camera=location(other)+rng.uniform(3.8,6)*view
                    side=np.array([-view[1],view[0]])
                    path=[]
                    timeseries=np.linspace(-6,6,61)
                    for i,dt in enumerate(timeseries):
                        state={a["id"]:a for a in traffic.sample(t+dt)}
                        eye=camera+side*.22*dt
                        points=np.stack([eye,location(state[person["id"]]),location(state[other["id"]])])
                        if np.linalg.norm(points[:,None]-excluded,axis=2).min()<62:break
                        if not 2<=np.linalg.norm(points[1]-eye)<=18:break
                        # Keep the camera outside the blocking vehicle throughout the pass.
                        if kind=="bus":
                            angle=math.radians(state[other["id"]]["heading_deg"])
                            axis=np.array([math.cos(angle),math.sin(angle)])
                            delta=eye-points[2]
                            if abs(delta@axis)<6.5 and abs(delta@[-axis[1],axis[0]])<2:break
                        heading=math.degrees(math.atan2(-view[1],-view[0]))+90+3*dt
                        pose=dict(north_m=float(eye[0]),east_m=float(eye[1]),altitude_m=2.4 if kind=="bus" else 3.6,
                                  heading_deg=heading,roll_deg=0.,pitch_deg=0.,time_s=round(t+dt,3))
                        name=f"{kind}_{area['block']}"
                        path.append(dict(stem=f"day_{name}_{i:03}",sequence=name,condition="day",split=split,block=area["block"],
                                         subject="person",instance=person["id"],encounter=kind,other_instance=other["id"],
                                         pose=pose,native=i in (0,30,60)))
                    if len(path)==61:return path
    return None


def select_visible_encounter(log,url,site,course,definition,size,args):
    """Select the fixture using only rendered reference visibility, before running any model."""
    from intelligence.training.drone_urban.campus_capture import unpack_truth
    from .evaluate_pedestrian_encounters import blocking_rays
    anchors=definition["anchors"]
    paths=[]
    infeasible=[]
    probes=[]
    slots=(5,30,55)
    for n in range(10):
        path=encounter_sequence(site,course,anchors,args.seed+n,args.encounter,args.encounter_split or "test",args.block)
        if path is None:
            infeasible.append(args.seed+n)
            continue
        paths.append((args.seed+n,path))
        probes.extend(dict(path[i],stem=f"probe_{n:02}_{i:02}",native=False) for i in slots)
    if not paths:
        write_json(log.run_dir/"visibility_selection.json",dict(selected=None,infeasible=infeasible,probes=[]))
        raise ValueError("No encounter with both actors and camera inside the requested neighbourhood")
    folder=log.run_dir/"visibility_probes"
    rows=collect_campus(folder,url,site,course,size,len(slots),args.seed,
        lambda n,total,row:log.log("probe","Rendered encounter visibility",data={"done":n,"total":total}),
        **{("traffic_training" if args.encounter_split=="train" else "traffic_holdout"):(anchors,probes)})
    checksum=verify_dataset(folder,rows)
    ref=json.loads((folder/"campus_capture.json").read_bytes())
    traffic=CampusStreetTraffic(site,course.launch_ne_m)
    results=[]
    selected=None
    for n,(seed,path) in enumerate(paths):
        flags=[];evidence=[]
        for slot,row in zip(slots,rows[n*len(slots):(n+1)*len(slots)]):
            with Image.open(folder/"frames"/(row["stem"]+".png")) as image:
                code,_,ids=unpack_truth(image.convert("RGB"))
            people=[ref["dynamic_ids"][key][0] for key in (row["instance"],row["other_instance"])]
            counts=[int(np.count_nonzero(ids==key)) for key in people]
            record=dict(slot=slot,pixels=counts)
            if args.encounter=="pair":
                ok=min(counts)>=24
            elif slot==30:
                person=next(a for a in traffic.sample(row["pose"]["time_s"]) if a["id"]==row["instance"])
                heights=row["encounter_heights"]
                rays,blocked,levels=blocking_rays(code,ids,person,people[1],row["pose"],ref["calibration"],heights["camera_m"]-heights["feet_m"])
                record.update(rays=rays,blocked=blocked,blocked_height_levels=levels)
                ok=counts[0]==0 and levels==3 and rays==blocked
            else:
                ok=counts[0]>=24
            flags.append(ok);evidence.append(record)
        results.append(dict(seed=seed,block=path[0]["block"],observations=evidence,eligible=all(flags)))
        if all(flags) and selected is None:selected=n
    write_json(log.run_dir/"visibility_selection.json",dict(sha256=checksum,selected=selected,infeasible=infeasible,probes=results))
    if selected is None:raise ValueError("No rendered encounter met the requested visibility conditions")
    return paths[selected][1]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url")
    parser.add_argument("--seed",type=int,default=79131)
    parser.add_argument("--repeats",type=int,default=1)
    parser.add_argument("--subjects",nargs="+",choices=("person","bicycle","bird","car","van","bus"))
    parser.add_argument("--range-m",type=float,nargs=2,metavar=("MIN","MAX"),
                        help="Horizontal camera-to-subject distance in metres")
    parser.add_argument("--training",action="store_true",help="Capture subjects and optical centres inside training blocks")
    parser.add_argument("--surround",action="store_true",help="Vary the full camera heading and altitude across lens seams")
    parser.add_argument("--sequence",action="store_true",help="Capture a continuous ten-second, 120 degree camera turn in a held-out block")
    parser.add_argument("--encounter",choices=["pair","bus"],help="Capture two passing pedestrians or a bus crossing a pedestrian's line of sight")
    parser.add_argument("--encounter-split",choices=["train","val","test"],help="Geographic split for the encounter (default: test)")
    parser.add_argument("--block",help="Select a reserved test neighbourhood for the continuous turn")
    parser.add_argument("--sequence-subject",choices=("person","car","van","bus","bicycle","bird"),
                        help="Place the start of the held-out flight near this actor")
    parser.add_argument("--arc",action="store_true",help="Fly a half-circle around a fixed point on the held-out street")
    parser.add_argument("--native-all",action="store_true",help="Save all four full-resolution cameras at every exposure")
    parser.add_argument("--native-bird-labels",action="store_true",help="Save original RGB plus visible bird IDs and depths at native pixel centres")
    parser.add_argument("--lamps",action="store_true",help="Sample views 2–20 m around stationary street lights")
    args=parser.parse_args()
    if args.lamps and (args.subjects or args.sequence or args.surround):
        parser.error("Lamp capture samples camera headings around stationary fixtures")
    if args.sequence and (args.training or args.subjects or args.range_m or args.surround or args.repeats!=1):
        parser.error("A sequence uses one held-out mixed street block")
    if args.encounter and (args.sequence or args.range_m or args.subjects or args.training or args.surround or args.lamps or args.repeats!=1):
        parser.error("An encounter selects its own continuous camera path")
    if args.encounter_split and not args.encounter:parser.error("--encounter-split requires --encounter")
    if (args.block and not args.encounter or args.sequence_subject or args.arc) and not args.sequence:
        parser.error("--block, --sequence-subject and --arc select a continuous flight")
    if args.repeats<1:
        parser.error("Positive repeat count required")
    if args.range_m and not (0<args.range_m[0]<args.range_m[1] and math.isfinite(args.range_m[1])):
        parser.error("--range-m requires two increasing positive finite distances")
    work=ROOT/"data/workspace"; registry=work/"models/drone_urban"
    parent=json.loads((registry/"campus_active.json").read_bytes())
    reference=json.loads((work/"logs/runs"/parent["run_id"]/"evaluation.json").read_bytes())
    definition=json.loads((work/"datasets/drone_urban"/reference["dataset"]/"campus_capture.json").read_bytes())
    purpose="traffic_training" if args.training or args.encounter_split=="train" else "traffic_holdout"
    log=RunLogger(work,"drone_campus_"+purpose,{"parent_dataset":reference["dataset"],"seed":args.seed,
                                                         "repeats":args.repeats,"subjects":args.subjects,"range_m":args.range_m,
                                                         "sequence":args.sequence,"block":args.block,"native_all":args.native_all,
                                                         "surround":args.surround,"sequence_subject":args.sequence_subject,"arc":args.arc,
                                                         "lamps":args.lamps,"native_bird_labels":args.native_bird_labels,
                                                         "encounter":args.encounter,"encounter_split":args.encounter_split})
    try:
        site,courses=campus_courses(ROOT/"data/simulation/drone");course=courses["campus_loop"]
        folder=work/"datasets/drone_urban"/log.run_id
        with capture_origin(args.base_url) as url:
            rows=(select_visible_encounter(log,url,site,course,definition,parent["size"],args) if args.encounter else
                  lamp_views(site,course,definition["anchors"],args.seed,args.repeats,args.training,args.range_m or (2,20)) if args.lamps else
                  street_sequence(site,course,definition["anchors"],args.seed,args.block,args.sequence_subject,args.arc) if args.sequence else
                  street_views(site,course,definition["anchors"],args.seed,args.repeats,args.subjects,args.training,args.range_m,args.surround))
            for row in rows:
                if args.native_all or args.native_bird_labels:row["native"]=True
                if args.native_bird_labels:row["native_bird_labels"]=True
            print(log.run_id,len(rows),flush=True)
            frames=collect_campus(folder,url,site,course,parent["size"],args.repeats,args.seed,
                lambda done,total,row:log.log("capture","Street exposure",data={"done":done,"total":total,"subject":row["subject"]}),
                **{purpose:(definition["anchors"],rows)})
        checksum=verify_dataset(folder,frames)
        write_json(log.run_dir/"capture.json",{"dataset":folder.name,"sha256":checksum,
                   "counts":{split:sum(r["split"]==split for r in rows) for split in sorted({r["split"] for r in rows})}})
        log.finish("completed");print(checksum,flush=True)
    except BaseException as error:
        log.finish("failed",str(error));raise


if __name__=="__main__":
    main()
