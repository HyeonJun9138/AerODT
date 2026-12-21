"""Capture independent turning flights in gaps between nearby named campus buildings."""
import argparse
import json
import math
import random

from shapely.geometry import LineString, Point, Polygon

from intelligence.training.drone_urban.campus_capture import CONDITIONS, collect_campus, verify_dataset
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
from .__main__ import ROOT, RunLogger, write_json
from .campus import capture_origin


def building_passes(site,course,anchors,seed,split="test",*,traverse=False,block_id=None,weather=None,frontage=False):
    rng=random.Random(seed)
    buildings=[(b["id"],Polygon(b["footprint"])) for b in site["buildings"]]
    reserved=[a["ne"] for a in anchors if a["split"]!=split]
    # A long footprint can border two geographically separate camera routes.
    # A reserved pair can be sampled at most 36*sqrt(2) + 18 m from its anchor.
    protected_targets={name for name,polygon in buildings if split=="train" and any(
        polygon.distance(Point(anchor))<=36*math.sqrt(2)+18 for anchor in reserved)}
    rows=[]
    for block in (a for a in anchors if a["split"]==split and (block_id is None or a["block"]==block_id)):
        n,e=block["ne"]
        nearby=[(name,polygon) for name,polygon in buildings if polygon.distance(Point(n,e))<65]
        pairs={}
        for _ in range(700):
            x,y=n+rng.uniform(-36,36),e+rng.uniform(-36,36)
            if any(math.dist((x,y),a)<65 for a in reserved):continue
            p=Point(x,y)
            closest=sorted((polygon.distance(p),name) for name,polygon in nearby)
            if not closest or closest[0][0]<3:continue
            if frontage:
                if closest[0][0]>16:continue
                key=(closest[0][1],)
                cost=abs(closest[0][0]-9)
            else:
                if len(closest)<2 or closest[1][0]>18:continue
                key=tuple(sorted(name for _,name in closest[:2]))
                cost=abs(closest[0][0]-7)+abs(closest[1][0]-9)
            if protected_targets.intersection(key):continue
            if key not in pairs or cost<pairs[key][0]:pairs[key]=(cost,x,y)
        for j,(names,(_,x,y)) in enumerate(sorted(pairs.items(),key=lambda it:it[1][0])[:3]):
            heading=rng.uniform(-180,180)
            angle=math.radians(heading)
            path=[(x+.2*i*math.cos(angle),y+.2*i*math.sin(angle)) for i in range(9)]
            if traverse:
                candidates=[]
                for direction in range(12):
                    a=angle+math.pi*direction/12
                    dx,dy=math.cos(a),math.sin(a)
                    line=LineString([(x-8*dx,y-8*dy),(x+8*dx,y+8*dy)])
                    if any(line.distance(Point(other))<65 for other in reserved):continue
                    clearance=min(line.distance(polygon) for _,polygon in buildings)
                    if clearance>=2:candidates.append((clearance,dx,dy))
                if not candidates:continue
                _,dx,dy=max(candidates)
                path=[(x+(.4*i-8)*dx,y+(.4*i-8)*dy) for i in range(41)]
            if any(math.dist(point,other)<65 for point in path for other in reserved):continue
            for sky,condition in enumerate(CONDITIONS):
                start=1+rng.uniform(0,200)
                if weather is not None and condition!=weather:continue
                tag=f"{condition}_{block['block']}_buildings_{j}"
                for i,(north,east) in enumerate(path):
                    pose=dict(north_m=north-course.launch_ne_m[0],
                              east_m=east-course.launch_ne_m[1],altitude_m=3.0+sky*2,
                              heading_deg=heading+80*i/(len(path)-1),pitch_deg=2*math.sin(i/4),roll_deg=2*math.cos(i/4),
                              time_s=start+.2*i)
                    rows.append(dict(stem=f"{tag}_{i:02d}",block=block["block"],split=split,sequence=tag,
                                     condition=condition,pose=pose,native=i==len(path)//2,subject="buildings",
                                     buildings=names,building_labels=True))
    if not rows:raise ValueError(f"No matching building route in {split} blocks")
    return rows


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url")
    parser.add_argument("--seed",type=int,default=310747)
    parser.add_argument("--split",choices=("train","val","test"),default="test")
    parser.add_argument("--traverse",action="store_true",help="Translate 16 m through the gap while turning 80 degrees")
    parser.add_argument("--frontage",action="store_true",help="Follow a visible street frontage even when only one footprint is registered")
    parser.add_argument("--block")
    parser.add_argument("--condition",choices=CONDITIONS)
    parser.add_argument("--native-all",action="store_true",help="Retain all four full-resolution camera images at every exposure")
    args=parser.parse_args()
    work=ROOT/"data/workspace"
    active=json.loads((work/"models/drone_urban/campus_active.json").read_bytes())
    parent=json.loads((work/"logs/runs"/active["run_id"]/"evaluation.json").read_bytes())["dataset"]
    anchors=json.loads((work/"datasets/drone_urban"/parent/"campus_capture.json").read_bytes())["anchors"]
    site,courses=campus_courses(ROOT/"data/simulation/drone")
    course=courses["campus_loop"];rows=building_passes(site,course,anchors,args.seed,args.split,
        traverse=args.traverse,block_id=args.block,weather=args.condition,frontage=args.frontage)
    if args.native_all:
        for row in rows:row["native"]=True
    log=RunLogger(work,"drone_building_pair_capture",dict(seed=args.seed,parent=parent,split=args.split,
        traverse=args.traverse,block=args.block,condition=args.condition,native_all=args.native_all,frontage=args.frontage))
    print(log.run_id,len(rows),flush=True)
    try:
        dest=work/"datasets/drone_urban"/log.run_id
        capture_mode={"train":"traffic_training","val":"traffic_holdout","test":"reference_test"}[args.split]
        with capture_origin(args.base_url) as url:
            frames=collect_campus(dest,url,site,course,active["size"],1,args.seed,
                lambda done,total,row:log.log("capture","Building pair",data={"done":done,"total":total}),
                **{capture_mode:(anchors,rows)})
        write_json(log.run_dir/"capture.json",dict(dataset=log.run_id,sha256=verify_dataset(dest,frames),
                   split=args.split,exposures=len(frames),blocks=sorted({r["block"] for r in frames})))
        log.finish("completed");print(log.run_id,flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc));raise


if __name__=="__main__":
    main()
