"""Capture individual rectilinear RGB lenses and visible instances for traffic detection."""
import argparse
import base64
from contextlib import contextmanager
import io
import json
import math
from pathlib import Path
import random
from urllib.parse import urlsplit

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

from .campus_capture import PAGE, RIG, ROOT, THREE
from engine.simulation.campus_street_traffic import CampusAirTraffic, CampusStreetTraffic
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses


def targets(mask, actors, wide=False):
    rgb = np.asarray(Image.open(io.BytesIO(mask)))
    kinds = rgb[:, :, 1] if wide else rgb[:, :, 1] & 15
    ids = rgb[:, :, 2].astype(np.int32)
    if wide:
        ids += rgb[:, :, 0].astype(np.int32) * 256
    side = ids.shape[0]
    y, x = np.where(ids>0)
    if not len(x):
        return []
    combined = ids[y,x]*16+kinds[y,x]
    size = int(combined.max())+1
    counts = np.bincount(combined, minlength=size)
    left, top = np.full(size,side),np.full(size,side)
    right, bottom = np.zeros(size,int),np.zeros(size,int)
    np.minimum.at(left,combined,x);np.minimum.at(top,combined,y)
    np.maximum.at(right,combined,x+1);np.maximum.at(bottom,combined,y+1)
    result = []
    for actor in actors:
        key = actor["id"]*16+actor["label"]
        if key>=size or counts[key]<5:
            continue
        box = [left[key]/side,top[key]/side,right[key]/side,bottom[key]/side]
        result.append(dict(actor,box=box,pixels=int(counts[key])))
    return result


# "photo" draws the ground as the aerial photograph alone, as it was before the near detail (--ground).
GROUND = None
# "transmission" draws windows and lamp lenses through three's transmission, as before 2026-12-12 (--glass).
GLASS = None


@contextmanager
def capture_page(url):
    def serve(route):
        tail=urlsplit(route.request.url).path.removeprefix("/__campus_capture/")
        if not tail:
            return route.fulfill(body=PAGE,content_type="text/html")
        if tail=="truth.js":
            return route.fulfill(path=str(ROOT/"intelligence/training/drone_urban/campus_truth.js"),content_type="text/javascript")
        file=(THREE/tail.removeprefix("three/")).resolve()
        if tail.startswith("three/") and file.is_relative_to(THREE.resolve()) and file.is_file():
            return route.fulfill(path=str(file),content_type="text/javascript")
        route.abort()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="msedge",headless=True,args=["--enable-webgl","--ignore-gpu-blocklist"])
        page=browser.new_page()
        page.set_default_timeout(90000)
        page.route("**/__campus_capture/**",serve)
        query="&".join(f"{key}={value}" for key,value in (("ground",GROUND),("glass",GLASS)) if value)
        page.goto(url.rstrip("/")+"/__campus_capture/"+(f"?{query}" if query else ""))
        page.wait_for_function("typeof captureWideTraffic === 'function'")
        try:
            yield page
        finally:
            browser.close()


def open_capture(page, lighting, side, live_models=False):
    profile = json.loads(RIG.read_bytes())["models"]["camera"]
    profile["reality_cameras"].update(width_px=side,height_px=side)
    page.evaluate("x=>openCampusCapture(x)",dict(condition=lighting,size=side,rig=profile,ids=[],wideTraffic=True,
                                                liveModels=live_models,courseId="campus_lakeside"))


def capture(folder, url, count=1440, side=448, start=0, held_out=False, vehicle_views=False,
            street_views=False, rider_views=False, parked_views=False):
    folder.mkdir(parents=True,exist_ok=True)
    site,courses=campus_courses(ROOT/"data/simulation/drone")
    course=courses["campus_lakeside"]
    air=CampusAirTraffic(course.points,course.chainage,lakeside=True)
    traffic=CampusStreetTraffic(site,course.launch_ne_m,air,crossings=True,lakeside=True)
    poly=course.points[:1+max(range(len(course.points)),key=lambda i:math.dist(course.points[0],course.points[i]))]
    forward=math.atan2(poly[-1][1]-poly[0][1],poly[-1][0]-poly[0][0])
    paths=list(zip(poly,poly[1:]))
    path=[0.]
    for a,b in paths:
        path.append(path[-1]+math.dist(a,b))
    # Holdouts use separate sections with buffers, independent traffic times and camera attitudes.
    spans={"train":[(0,.29),(.70,1)],"val":[(.34,.44)],"test":[(.50,.64)]}
    trees=[dict(north_m=n-course.launch_ne_m[0],east_m=e-course.launch_ne_m[1],kind="tree")
           for n,e,*_ in [*site["trees"],*site.get("observation_trees",[])]]
    with capture_page(url) as page:
        for lighting in ("day","overcast","dusk"):
            open_capture(page,lighting,side,live_models=street_views)
            if parked_views:
                parking=page.evaluate("campusParkingPoints()")
                groups=sorted({point["group"] for point in parking},
                              key=lambda group:min(point["north"] for point in parking if point["group"]==group))
                parking_split={group:("test" if i%5==1 else "val" if i%5==3 else "train")
                               for i,group in enumerate(groups)}
                parking_slots={f"parked:{p['key']}":parking_split[p["group"]] for p in parking}
                parking_by_split={split:[p for p in parking if parking_split[p["group"]]==split]
                                  for split in ("train","val","test")}
                if not all(parking_by_split.values()):
                    raise ValueError("Independent parking rows are required for each dataset split")
            for i in range(start,start+count):
                if ("day","overcast","dusk","day","day","overcast")[i%6]!=lighting:continue
                split="test" if held_out else ("test","val","train","train","train","train","train","train","train","train")[i%10]
                stem=folder/f"{split}_{i:05}"
                if stem.with_suffix(".json").exists():continue
                rng=random.Random(512791+i)
                a,b=rng.choice(spans[split])
                distance=rng.uniform(a,b)*path[-1]
                j=min(len(poly)-2,int(np.searchsorted(path,distance,side="right")-1))
                f=(distance-path[j])/(path[j+1]-path[j])
                n,e=(poly[j][k]+f*(poly[j+1][k]-poly[j][k]) for k in (0,1))
                offset=rng.uniform(-8,10)
                n-=offset*math.sin(forward);e+=offset*math.cos(forward)
                tm=rng.uniform(1,700);alt=rng.uniform(4.3,10.8)
                heading=math.degrees(forward)+rng.choice([0,180])+rng.uniform(-55,55)
                lens=rng.choices([0,1,2,3,4,5],weights=[.12,.19,.17,.17,.19,.16])[0]
                actors=traffic.sample(tm)
                # Lens choice, including targeted views, must be independent of the geographical split.
                if rider_views:
                    alt=rng.uniform(4.1,12.5)
                    focus=("bicycle","scooter","child","person","bicycle","scooter","child","tree","car","bus")[i//10%10]
                elif street_views:
                    alt=rng.uniform(*rng.choice([(3.9,6.3),(6.3,10.3),(10.3,17.0),(17.0,25.0)]))
                    focus=rng.choice(["bus","car","van","child","bicycle","scooter","bird","tree","tree",None])
                elif vehicle_views:
                    focus=rng.choices(["bus","car","van","drone",None],weights=[.38,.25,.19,.09,.09])[0]
                else:
                    focus=rng.choices([None,"bird","van"],weights=[.55,.27,.18])[0]
                if parked_views:
                    obj=rng.choice(parking_by_split[split])
                    heading=math.degrees(obj["heading"])+rng.choice([0,68,122,180,243,301])+rng.uniform(-27,27)
                    lens=rng.choice([1,2,3,4,5])
                    alt=rng.uniform(4.4,15.8)
                    distance=alt*rng.uniform(.12,.90) if lens==1 else rng.uniform(max(9,.93*alt),46)
                    n=obj["north"]-distance*math.cos(math.radians(heading))
                    e=obj["east"]-distance*math.sin(math.radians(heading))
                    heading-=[0,0,-90,90,0,180][lens]
                    heading+=rng.uniform(-26,26)
                elif focus:
                    selected=[x for x in (trees if focus=="tree" else actors) if x["kind"]==focus
                              and math.hypot(x["north_m"]-n,x["east_m"]-e)<(75 if focus=="tree" else 42 if rider_views else 33)]
                    if selected:
                        obj=rng.choice(selected)
                        if rider_views:
                            lens=rng.choice([1,2,3,4,5])
                            angle=math.radians(obj.get("heading_deg",0)+rng.choice([0,65,124,180,244,306])+rng.uniform(-22,22))
                            distance=alt*rng.uniform(.25,.87) if lens==1 else alt*rng.uniform(.96,2.5)
                            attempt_n=obj["north_m"]+distance*math.cos(angle)
                            attempt_e=obj["east_m"]+distance*math.sin(angle)
                            chain=(attempt_n-poly[0][0])*math.cos(forward)+(attempt_e-poly[0][1])*math.sin(forward)
                            if a*path[-1]<chain<b*path[-1]:
                                n,e=attempt_n,attempt_e
                        if (vehicle_views or street_views) and focus in ("bus","car","van"):
                            # Sample both ends and both sides at vehicle scale. Keep
                            # the same street and surrounding traffic in the image.
                            aspect=math.radians(obj["heading_deg"]+rng.choice([0,90,180,270])+rng.uniform(-27,27))
                            distance=rng.uniform(6,31)
                            trial_n=obj["north_m"]+distance*math.cos(aspect)
                            trial_e=obj["east_m"]+distance*math.sin(aspect)
                            # Avoid pulling a centred target into an adjacent data split.
                            chain=(trial_n-poly[0][0])*math.cos(forward)+(trial_e-poly[0][1])*math.sin(forward)
                            target=(obj["north_m"]-poly[0][0])*math.cos(forward)+(obj["east_m"]-poly[0][1])*math.sin(forward)
                            if all(a*path[-1]<value<b*path[-1] for value in (chain,target)):
                                n,e=trial_n,trial_e
                        if not rider_views:
                            lens=rng.choice([1,2,3,4,5] if vehicle_views or street_views else [2,3,4,5])
                        heading=math.degrees(math.atan2(obj["east_m"]-e,obj["north_m"]-n))
                        heading-= [0,0,-90,90,0,180][lens]
                        heading+=rng.uniform(-18,18) if rider_views else rng.uniform(-45,45) if vehicle_views or street_views else rng.uniform(-35,35)
                nearby=[dict(x,id=x["id"].replace("crowd-shore-","walk-shore-")) for x in actors
                        if math.hypot(x["north_m"]-n,x["east_m"]-e)<(108 if street_views else 63)]
                pitch=rng.uniform(-20,17) if street_views else rng.uniform(-10,9)
                roll=rng.uniform(-23,23) if street_views else rng.uniform(-11,11)
                state=dict(north_m=n,east_m=e,altitude_m=alt,heading_deg=heading%360,pitch_deg=pitch,
                           roll_deg=roll,time_s=tm,urban_actors=nearby)
                result=page.evaluate("x=>captureWideTraffic(x)",dict(state=state,lens=lens,audit="labels" if street_views else False))
                rows=targets(base64.b64decode(result["truth"]),result["targets"],wide=street_views)
                if parked_views:
                    relevant=[row for row in rows if row.get("parked") and row["pixels"]>=12]
                    if not relevant or not any(parking_slots[row["key"]]==split for row in relevant):
                        continue
                    if split=="train" and any(parking_slots[row["key"]]!="train" for row in relevant):
                        continue
                    if split!="train":
                        for row in relevant:
                            row["parking_split"]=parking_slots[row["key"]]
                stem.with_suffix(".jpg").write_bytes(base64.b64decode(result["rgb"]))
                stem.with_suffix(".json").write_text(json.dumps(dict(split=split,lens=lens,lighting=lighting,
                    pose={k:v for k,v in state.items() if k!="urban_actors"},targets=rows,
                    annotated_labels=[1,2,3,11,12,13,4,9,10,15] if street_views else [1,2,3,11,12,13]),
                    separators=(",",":")),encoding="utf8")
                if i%60<6:print(lighting,i,len(rows),flush=True)


def render_views(folder, url, views, side=448, shard=(0,1)):
    """Render the named lenses of each exposure with every visible instance: road users, trees and parked cars.

    A view is a dict with a file stem, the lighting, the lenses and the exposure state. Files already written are kept.
    """
    folder.mkdir(parents=True,exist_ok=True)
    views=[view for index,view in enumerate(views) if index%shard[1]==shard[0]]
    done=0
    with capture_page(url) as page:
        for lighting in ("day","overcast","dusk"):
            selected=[view for view in views if view["lighting"]==lighting
                      and not all((folder/f"{view['stem']}_{lens}.json").exists() for lens in view["lenses"])]
            if not selected:continue
            open_capture(page,lighting,side,live_models=True)
            for view in selected:
                state=view["exposure"]
                for lens in view["lenses"]:
                    stem=folder/f"{view['stem']}_{lens}"
                    if stem.with_suffix(".json").exists():continue
                    result=page.evaluate("x=>captureWideTraffic(x)",dict(state=state,lens=lens,audit="labels"))
                    rows=targets(base64.b64decode(result["truth"]),result["targets"],wide=True)
                    stem.with_suffix(".jpg").write_bytes(base64.b64decode(result["rgb"]))
                    stem.with_suffix(".json").write_text(json.dumps(dict(
                        split=view["split"],lens=lens,lighting=lighting,
                        pose={k:v for k,v in state.items() if k!="urban_actors"},targets=rows,
                        annotated_labels=[1,2,3,11,12,13,4,9,10,15],**view.get("record",{})),
                        separators=(",",":")),encoding="utf8")
                done+=1
                if done%50==0:print(lighting,done,len(views),flush=True)
    print("rendered",done,"of",len(views),flush=True)


def flight_views(trace):
    """The six lenses of every exposure of a recorded or native flight (flight_exposures.py), in daylight."""
    with trace.open(encoding="utf8") as stream:
        for line in stream:
            row=json.loads(line)
            yield dict(stem=f"flight_{row['frame']:06}",split="flight",lighting="day",lenses=range(6),
                       exposure=row["exposure"],record=dict(frame=row["frame"],time_s=row["t"],progress_m=row["p"]))


def training_flight_views(count,start,heights=None):
    from .flight_exposures import training_views
    # A band of heights is drawn with seeds of its own, so its views are not the low views raised.
    for row in training_views(count,start,**(dict(heights=heights,seed=731953+1_000_000) if heights else {})):
        yield dict(stem=f"{row['split']}_{row['index']:06}",split=row["split"],lighting=row["lighting"],
                   lenses=row["lenses"],exposure=row["exposure"],
                   record=dict(source=row["source"],traffic=row["traffic"]))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder",type=Path)
    parser.add_argument("--url",default="http://127.0.0.1:19093")
    parser.add_argument("--count",type=int,default=1440)
    parser.add_argument("--start",type=int,default=0)
    parser.add_argument("--held-out",action="store_true",help="Capture only the held-out road section with independently sampled lenses.")
    parser.add_argument("--vehicle-views",action="store_true",help="Oversample the front, rear and sides of road vehicles in live traffic.")
    parser.add_argument("--street-views",action="store_true",help="Capture varied heights and camera attitudes with riders, children and tagged trees.")
    parser.add_argument("--rider-views",action="store_true",help="Focus on the rider, bicycle or scooter deck and child pedestrian at resolvable distances.")
    parser.add_argument("--parked-views",action="store_true",help="Observe surveyed parked cars from different lenses and hold out parking rows.")
    parser.add_argument("--flight-views",action="store_true",help="Flight attitudes on the flown line and freer views along the whole road, every instance labelled.")
    parser.add_argument("--exposures",type=Path,help="Render the six lenses of every exposure of a flight written by flight_exposures.py.")
    parser.add_argument("--shard",default="0/1",help="Render every n-th view only, as k/n, to share the work between browsers.")
    parser.add_argument("--parking-points",action="store_true",help="Write the surveyed parked cars of the scene to the given file and stop.")
    parser.add_argument("--ground",choices=["photo"],help="photo: the ground as the aerial photograph alone, without the near detail.")
    parser.add_argument("--glass",choices=["transmission"],help="transmission: windows and lamp lenses as before 2026-12-12.")
    parser.add_argument("--heights",help="With --flight-views: low,high metres, every camera at a height in that band.")
    args=parser.parse_args()
    GROUND=args.ground
    GLASS=args.glass
    shard=tuple(int(value) for value in args.shard.split("/"))
    if args.parking_points:
        with capture_page(args.url) as page:
            open_capture(page,"day",448,live_models=True)
            args.folder.write_text(json.dumps(page.evaluate("campusParkingPoints()"))+"\n",encoding="utf8")
    elif args.exposures:
        render_views(args.folder,args.url,flight_views(args.exposures),shard=shard)
    elif args.flight_views:
        heights=tuple(float(value) for value in args.heights.split(",")) if args.heights else None
        render_views(args.folder,args.url,training_flight_views(args.count,args.start,heights),shard=shard)
    else:
        capture(args.folder,args.url,args.count,start=args.start,held_out=args.held_out,vehicle_views=args.vehicle_views,
                street_views=args.street_views or args.rider_views or args.parked_views,rider_views=args.rider_views,
                parked_views=args.parked_views)
