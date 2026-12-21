"""Score camera-only receiver tracks against visible simulator instance IDs on a selected split."""

import argparse
from collections import Counter, defaultdict
import io
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

import numpy as np
import shapely
from PIL import Image
from scipy.optimize import linear_sum_assignment

from intelligence.training.drone_urban.campus_capture import CLASSES, level_vectors, native_bird_instances, rays, unpack_truth, verify_dataset
from intelligence.training.drone_urban.street_range_geometry import body_rays
from data.python.aerodt.data.run_logger import RunLogger
from engine.simulation.campus_street_traffic import CampusStreetTraffic
from user_application.apps.web_dashboard.domains.drone_urban import UrbanPerception
from user_application.apps.web_dashboard.domains.camera_instances import MODEL_SHA256,optical_session
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
from .__main__ import ROOT, write_json


class StreetReferences:
    """Offline reference fixtures and named map footprints in the flight's metre frame."""

    def __init__(self,site,launch):
        self.buildings=[shapely.Polygon(np.asarray(b["footprint"])-launch) for b in site["buildings"]]
        self.building_names=[b["id"] for b in site["buildings"]]
        lamps=[]
        for way in site["paths"]:
            if way["kind"] not in ("road","avenue","service"):continue
            next_m=9.;curb=way["width_m"]/2+.8
            for a,b in zip(way["points"],way["points"][1:]):
                dn,de=np.subtract(b,a)
                length=np.hypot(dn,de)
                if length==0:continue
                while next_m<length:
                    lamps.append([a[0]+(dn*next_m-de*curb)/length-launch[0],a[1]+(de*next_m+dn*curb)/length-launch[1]])
                    next_m+=32
                next_m-=length
        self.lamps=np.asarray(lamps)

    def identify(self,label,points,pose):
        heading=np.deg2rad(pose["heading_deg"]);s,c=np.sin(heading),np.cos(heading)
        n=pose["north_m"]-s*points[:,0]-c*points[:,2];e=pose["east_m"]+c*points[:,0]-s*points[:,2]
        ids=np.zeros(len(n),int);distance=np.full(len(n),np.inf)
        if label==8:
            close=np.flatnonzero(np.hypot(self.lamps[:,0]-pose["north_m"],self.lamps[:,1]-pose["east_m"])<35)
            for k in close:
                separation=np.hypot(n-self.lamps[k,0],e-self.lamps[k,1])
                better=(separation<=2)&(separation<distance)
                ids[better]=10000+k;distance[better]=separation[better]
        else:
            for k,poly in enumerate(self.buildings):
                l,t,r,b=poly.bounds
                near=(n>=l-1)&(n<=r+1)&(e>=t-1)&(e<=b+1)
                if not near.any():continue
                idx=np.flatnonzero(near);xy=shapely.points(n[idx],e[idx])
                separation=shapely.distance(poly,xy)
                better=(separation<=1)&(separation<distance[idx])
                ids[idx[better]]=20000+k;distance[idx[better]]=separation[better]
        return ids


def surface_truth(path):
    with Image.open(path) as picture:
        return unpack_truth(picture.convert("RGB"))


def visible_instances(path, pose, rig, directions, street, optical=None, decoded=None):
    code, labels, instances = surface_truth(path) if decoded is None else decoded
    size = code.shape[0] // 2
    surfaces = defaultdict(list)
    lens_support=defaultdict(Counter)
    lens_boxes=defaultdict(dict)
    optical_hits=Counter()
    radial_residuals=defaultdict(list)
    estimated=(np.frombuffer(optical,dtype=np.uint8,count=code.size*4).reshape(*code.shape,4)
               if optical is not None else None)
    for cam, mount in enumerate(rig["mounts"]):
        y, x = divmod(cam, 2)
        tile = np.s_[y*size:(y+1)*size, x*size:(x+1)*size]
        depths = np.expm1(code[tile].astype(float) * (np.log(129)/4094))
        ids, kinds = instances[tile], labels[tile]
        valid = (ids > 0) & (code[tile] > 0) & (code[tile] < 4094)
        for idx in np.unique(ids[valid]):
            selected = valid & (ids == idx)
            label = int(np.bincount(kinds[selected]).argmax())
            frd = np.asarray(mount["offset_frd_m"]) + directions[cam][selected]*depths[selected,None]
            ned = level_vectors(frd, pose["pitch_deg"], pose["roll_deg"])
            local = np.stack((ned[:,1],-ned[:,2],-ned[:,0]), axis=1)
            surfaces[int(idx),label].append(local)
            lens_support[int(idx),label][cam]+=len(local)
            if label in (1,2,3,9,11,12):
                py,px=np.nonzero(selected)
                lens_boxes[int(idx),label][cam]=np.asarray([px.min(),py.min(),px.max()+1,py.max()+1])*640/size
        for label in (5,8):
            selected=(kinds==label)&(depths>=.25)&(depths<33)
            if not selected.any():continue
            frd=np.asarray(mount["offset_frd_m"])+directions[cam][selected]*depths[selected,None]
            ned=level_vectors(frd,pose["pitch_deg"],pose["roll_deg"])
            points=np.stack((ned[:,1],-ned[:,2],-ned[:,0]),axis=1)
            keys=street.identify(label,points,pose)
            if estimated is not None:
                estimates=estimated[tile][selected]
                classified=(estimates[:,0]==label)&(estimates[:,2]>=255*(.67 if label==5 else .36))
                measured=np.expm1(estimates[:,1].astype(float)*np.log(129)/255)
                residual=measured-depths[selected]
            for key in np.unique(keys[keys>0]):
                surfaces[int(key),label].append(points[keys==key])
                lens_support[int(key),label][cam]+=int(np.count_nonzero(keys==key))
                if estimated is not None:
                    hit=(keys==key)&classified
                    optical_hits[int(key),label]+=np.count_nonzero(hit)
                    if np.any(hit):radial_residuals[int(key),label].append(residual[hit])
    truth = []
    for (idx,label),parts in surfaces.items():
        points = np.concatenate(parts)
        if len(points) < 12:
            continue
        lo,hi = np.percentile(points,[2,98],axis=0)
        center = (lo+hi)/2
        if 2 <= np.linalg.norm(center) <= 20:
            support=lens_support[idx,label]
            horizontal=np.linalg.norm(center[[0,2]])
            across=np.array([center[2],-center[0]])/horizontal if horizontal>.05 else None
            breadth=float(np.diff(np.percentile(points[:,[0,2]]@across,[2,98]))[0]) if across is not None else None
            truth.append(dict(id=idx,label=label,p=center,pixels=len(points),height=hi[1]-lo[1],
                              breadth=breadth,across=across,strongest_lens=support.most_common(1)[0][0],lenses=sorted(support)))
            truth[-1]["lens_boxes"]=lens_boxes.get((idx,label),{})
            if estimated is not None and label in (5,8):
                errors=radial_residuals[idx,label]
                truth[-1]["static_optical"]=dict(classified_pixels=int(optical_hits[idx,label]),
                    median_range_bias_m=float(np.median(np.concatenate(errors))) if errors else None)
    return truth


def detector_support(truth, boxes, native_birds=()):
    """Match independent outlines per producer, class and lens before the 3D position gate."""
    sources = ({"legacy": boxes} if isinstance(boxes, list) else
               {"legacy": boxes["legacy"], "street": boxes["street"]["rows"],
                "bus_proposal": boxes["street"].get("bus_proposals", []),
                "person_proposal": boxes["street"].get("person_proposals", [])})
    references = defaultdict(list)
    for obj in truth:
        for camera, bounds in obj.get("lens_boxes", {}).items():
            references[camera, obj["label"]].append((obj["id"], bounds))
    support = defaultdict(list)
    for source, rows in sources.items():
        detections = defaultdict(list)
        for row in rows:
            detections[row[0], row[1]].append(row[3:7])
        for key in references.keys() & detections.keys():
            ids, bounds = zip(*references[key])
            a = np.asarray(bounds, dtype=float)[:, None]
            b = np.asarray(detections[key], dtype=float)[None, :]
            inter = np.maximum(0, np.minimum(a[..., 2:], b[..., 2:]) - np.maximum(a[..., :2], b[..., :2])).prod(axis=2)
            union = (a[..., 2:] - a[..., :2]).prod(axis=2) + (b[..., 2:] - b[..., :2]).prod(axis=2) - inter
            overlap = inter / np.maximum(union, 1e-9)
            indices, assigned = linear_sum_assignment(np.where(overlap >= .30, 1 - overlap, 1e6))
            for i, j in zip(indices, assigned):
                if overlap[i, j] >= .30:
                    support[ids[i], key[1]].append(dict(camera=key[0], detector=source, iou=round(float(overlap[i,j]), 3)))
    # A native heatmap predicts a point rather than a rectangle. Use the same
    # angular tolerance as the full-lens score (8 native pixels), one bird per peak.
    for camera in {p["cam"] for p in native_birds}:
        peaks=[p for p in native_birds if p["cam"]==camera]
        outlines=references.get((camera,3),[])
        if not outlines:continue
        bounds=np.asarray([box for _,box in outlines])[:,None]
        xy=np.asarray([[p["u"],p["v"]] for p in peaks])*640
        delta=np.maximum(0,np.maximum(bounds[...,:2]-xy,xy-bounds[...,2:]))
        error=np.linalg.norm(delta,axis=2)
        tolerance=8*640/2048
        rows,cols=linear_sum_assignment(np.where(error<=tolerance,error,1e6))
        for i,j in zip(rows,cols):
            if error[i,j]<=tolerance:
                support[outlines[i][0],3].append(dict(camera=camera,detector="native_bird",q=peaks[j]["q"]))
    return support


def associate(truth, observations):
    if not truth or not observations:
        return [], 0
    distance = np.linalg.norm(np.asarray([o["p"] for o in truth])[:,None] -
                              np.asarray([o["p"] for o in observations])[None,:], axis=2)
    rows, cols = linear_sum_assignment(np.where(distance<=2, distance, 1e6))
    matches=[(int(i),int(j),float(distance[i,j])) for i,j in zip(rows,cols) if distance[i,j]<=2]
    used = {j for _,j,_ in matches}
    duplicates = sum(j not in used and min(distance[:,j])<=2 for j in range(len(observations)))
    return matches, int(duplicates)


def facade_projection(face,pose,rig):
    """Project nine points of the reconstructed face onto the most axial calibrated lens."""
    start,end=np.asarray(face["start"]),np.asarray(face["end"])
    points=np.repeat(start+np.array([[.2],[.5],[.8]])*(end-start),3,axis=0)
    points[:,1]+=np.tile([.2,.5,.8],3)*face["height"]
    level=np.column_stack((-points[:,2],points[:,0],-points[:,1]))
    body=level@level_vectors(np.eye(3),pose["pitch_deg"],pose["roll_deg"]).T
    mounts=rig["mounts"]
    vectors=body[:,None,:]-np.asarray([m["offset_frd_m"] for m in mounts])
    ranges=np.linalg.norm(vectors,axis=2)
    unit=vectors/np.maximum(ranges[:,:,None],1e-8)
    axes=np.asarray([m["direction_frd"] for m in mounts]);up=np.asarray([m["image_up_frd"] for m in mounts])
    dots=(unit*axes).sum(axis=2)
    i=np.arange(len(points));cam=np.argmax(dots,axis=1)
    ray=unit[i,cam];angle=np.arccos(np.clip(dots[i,cam],-1,1))
    xy=np.column_stack(((ray*np.cross(axes[cam],up[cam])).sum(axis=1),-(ray*up[cam]).sum(axis=1)))
    uv=.5+xy/np.maximum(np.linalg.norm(xy,axis=1,keepdims=True),1e-8)*(angle/np.deg2rad(rig["hfov_deg"]))[:,None]
    return points,cam,uv,ranges[i,cam],angle<=np.deg2rad(rig["hfov_deg"])/2


def score_facade_depth(face,pose,rig,truth,features=None):
    points,cam,uv,ranges,in_lens=facade_projection(face,pose,rig)
    code,labels=truth[:2];side=code.shape[0]//2
    px=np.clip((uv*side).astype(int),0,side-1)
    x=px[:,0]+cam%2*side;y=px[:,1]+cam//2*side
    valid=in_lens&(code[y,x]>0)&(code[y,x]<4094)
    building=valid&(labels[y,x]==5)
    measured=np.expm1(code[y[building],x[building]].astype(float)*np.log(129)/4094)
    residual=ranges[building]-measured
    close=np.abs(residual)<=1
    result=dict(comparable=int(valid.sum()),building=int(building.sum()),within_1m=int(close.sum()),
                median_abs_m=float(np.median(np.abs(residual))) if len(residual) else None)
    if features is not None:
        pixels,names=features
        tags=pixels[y[building],x[building]]
        supported=close&(measured>=2)&(measured<=20)&(tags!=0)
        votes=Counter(tags[supported])
        if votes and votes.most_common(1)[0][1]>=5:
            tag=votes.most_common(1)[0][0]
            used=building.nonzero()[0][supported&(tags==tag)]
            offsets=level_vectors(np.asarray([m["offset_frd_m"] for m in rig["mounts"]]),pose["pitch_deg"],pose["roll_deg"])
            origins=np.column_stack((offsets[:,1],-offsets[:,2],-offsets[:,0]))[cam[used]]
            ratio=np.expm1(code[y[used],x[used]].astype(float)*np.log(129)/4094)/ranges[used]
            actual=origins+(points[used]-origins)*ratio[:,None]
            result.update(feature=names[str(tag)],centre=points[used].mean(axis=0).tolist(),actual=actual.mean(axis=0).tolist())
    return result


def visible_building_features(features,truth):
    pixels,names=features
    code,labels=truth[:2]
    near=(labels==5)&(code>=np.log(3)*4094/np.log(129))&(code<=np.log(21)*4094/np.log(129))
    tags,counts=np.unique(pixels[near],return_counts=True)
    visible={names[str(tag)] for tag,n in zip(tags,counts) if tag and n>=12}
    return visible,int(near.sum()),int(np.count_nonzero(pixels[near]))


def photographed_buildings(faces,tracks,features,truth,previous):
    visible,near_pixels,identified_pixels=visible_building_features(features,truth)
    by_track=defaultdict(set)
    for f in faces:
        if "feature" in f:by_track[f["track"]].add(f["feature"])
    found=defaultdict(set)
    for track,keys in by_track.items():
        if len(keys)==1 and keys<=visible:found[next(iter(keys))].add(track)
    linked=found.keys()&previous.keys()
    support=[f for f in faces if f.get("feature") in found and f["track"] in found[f["feature"]]]
    pairs={}
    for j,f in enumerate(support):
        for other in support[:j]:
            if f["feature"]==other["feature"]:continue
            key=tuple(sorted((f["feature"],other["feature"])))
            def horizontal(field):
                dx,_,dz=np.subtract(f[field],other[field])
                return float(np.hypot(dx,dz))
            actual=horizontal("actual")
            if key not in pairs or actual<pairs[key][0]:pairs[key]=(actual,horizontal("centre"))
    summary=dict(visible=len(visible),found=len(found),predicted=len(tracks),neighbour_frames=int(len(visible)>1),
                 separated_frames=int(len(visible)>1 and found.keys()==visible),duplicates=sum(len(ids)-1 for ids in found.values()),
                 exact_roster_frames=int(len(visible)>1 and found.keys()==visible and len(tracks)==len(visible)),
                 mixed=sum(len(keys)>1 for keys in by_track.values()),links=len(linked),
                 id_changes=sum(found[k].isdisjoint(previous[k]) for k in linked),near_pixels=near_pixels,
                 identified_pixels=identified_pixels)
    return summary,found,[abs(a-b) for a,b in pairs.values()]


def score_native_birds(path,rig,pose,tracks):
    points=defaultdict(list)
    for mount,lens in zip(rig["mounts"],native_bird_instances(path)):
        for idx,(uv,depth) in lens.items():
            frd=mount["offset_frd_m"]+body_rays(uv,mount,rig["hfov_deg"])*depth[:,None]
            ned=level_vectors(frd,pose["pitch_deg"],pose["roll_deg"])
            points[idx].append(np.column_stack((ned[:,1],-ned[:,2],-ned[:,0])))
    visible=[]
    for idx,cloud in points.items():
        observed=np.concatenate(cloud)
        if len(observed)<12:continue
        center=np.percentile(observed,[2,98],axis=0).mean(axis=0)
        if 2<=np.linalg.norm(center)<=20:visible.append(dict(id=idx,p=center.tolist(),pixels=len(observed)))
    birds=[t for t in tracks if t["label"]==3]
    matches,duplicates=associate(visible,birds)
    return dict(visible=visible,predicted=len(birds),duplicates=duplicates,
                matches=[[visible[i]["id"],birds[j]["id"],round(error,3)] for i,j,error in matches])


def actor_centre_matches(visible, tracks, actors, dynamic_ids):
    """Independently locate visible actors by their horizontal world centres."""
    references = []
    for item in visible:
        actor = actors.get(dynamic_ids.get(item["id"]))
        if actor is not None:
            references.append(dict(id=item["id"], p=[actor["east_m"], actor["north_m"]]))
    estimates = []
    for track in tracks:
        center = track.get("bodyWorld") or track["world"]
        estimates.append(dict(id=track["id"], p=[center[0], -center[2]]))
    pairs, _ = associate(references, estimates)
    return len(references), [(references[i]["id"], estimates[j]["id"], error) for i, j, error in pairs]


def evaluate(folder, run, condition, block, split, with_instances,lamp_candidate=None,road_candidate=None,without_road=False,
             native_only=False,instance_source="optical",street_candidate=None,street_labels=None,without_street=False,
             camera_gap=None,without_appearance=False,lamp_pixels=None,bus_candidate=None,without_bus=False,without_body_fit=False,include_van_body_fit=False,bird_candidate=None,
             person_candidate=None,without_person=False):
    workspace=ROOT/"data/workspace"
    lab=UrbanPerception(workspace)
    active=lab.read("campus_active.json")
    if not active:
        raise FileNotFoundError("Published campus model required")
    model=lab.describe()["campus"]
    bird_model=None
    if bird_candidate:
        from intelligence.training.drone_urban.native_bird_inference import load_bird_candidate
        bird_model=load_bird_candidate(lab.directory,bird_candidate,active["calibration"],optical_session)
    pixel_candidate = None
    if lamp_pixels:
        from .lamp_pixels import LampPixelCandidate
        pixel_candidate = LampPixelCandidate(lab.directory(lamp_pixels), active)
    lamp=lab.lamp_observation(active,lamp_candidate) if lamp_candidate else model.get("lamp_observation")
    if lamp_candidate and not lamp:
        raise ValueError("Incompatible or incomplete lamp candidate")
    if lamp and lamp.get("lamp_pixels") and lamp["lamp_pixels"] != lamp_pixels:
        raise ValueError("The lamp geometry model needs its fitted RGB segmentation")
    road=lab.road_user_observation(active,road_candidate) if road_candidate else model.get("road_user_observation")
    if road_candidate and not road:
        raise ValueError("Incompatible or incomplete road-user candidate")
    if without_road:
        road=None
    definition=json.loads((folder/"campus_capture.json").read_bytes())
    if active["calibration"]!=definition["calibration"]:
        raise ValueError("Dataset and model use different optics")
    records=json.loads((folder/"frames.json").read_bytes())
    sha=verify_dataset(folder,records)
    rows=[r for r in records if r["split"]==split and (split!="val" or int(r["block"].split("_")[1])<3)
          and (not native_only or r["native"])
          and (condition=="all" or r["condition"]==condition)
          and (block is None or r["block"]==block)]
    if not rows:
        raise ValueError(f"No {split} exposures selected")
    if bird_model and not all(r["native"] for r in rows):
        raise ValueError("Native bird inference requires original RGB for every exposure. Use --native-only for paired comparisons.")
    if camera_gap and (not rows[0].get("sequence") or len({r.get("sequence") for r in rows})!=1 or
                       not 0<=camera_gap[0]<camera_gap[1]<=rows[-1]["pose"]["time_s"]-rows[0]["pose"]["time_s"]):
        raise ValueError("The camera gap must lie inside one continuous optical sequence")
    origin_time=rows[0]["pose"]["time_s"]
    labels=(1,2,3,5,8,9,11,12)
    directions=rays(active["size"])
    site,courses=campus_courses(ROOT/"data/simulation/drone")
    traffic=CampusStreetTraffic(site,courses["campus_loop"].launch_ne_m)
    street=StreetReferences(site,np.asarray(courses["campus_loop"].launch_ne_m))
    dynamic={entry[0]:name for name,entry in definition["dynamic_ids"].items()}
    counts=defaultdict(Counter);errors=defaultdict(lambda:defaultdict(list))
    last_match={};previous_visible=set();last_group=None;samples=[];street_run=None;used_labels=None
    previous_buildings={};previous_photos={}
    bus_run=person_run=None
    with TemporaryDirectory(dir=run) as scratch:
        work=Path(scratch);packed=work/"prediction.rgba"; rgb=work/"camera.rgba"
        with subprocess.Popen(["node",str(ROOT/"intelligence/training/drone_urban/replay_object_tracks.mjs")],
                              stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,encoding="utf8") as worker:
            try:
                for row in rows:
                    stem=folder/"frames"/row["stem"];pose=row["pose"]
                    group=row.get("sequence") or (row["stem"] if "subject" in row else row["condition"]+"-"+row["block"])
                    if group!=last_group:
                        last_match={};previous_visible=set();previous_buildings={};previous_photos={};last_group=group
                    optical={**pose,"height_m":pose["altitude_m"]}
                    with Image.open(stem.with_suffix(".jpg")) as image:rgb.write_bytes(image.convert("RGBA").tobytes())
                    jpeg=stem.with_suffix(".jpg").read_bytes()
                    data,_=lab.campus_mask(jpeg,
                                          (optical["height_m"],pose["pitch_deg"],pose["roll_deg"]),active,rgba=True)
                    if pixel_candidate:
                        data = pixel_candidate.apply(jpeg, data)
                    packed.write_bytes(data)
                    detector_input=jpeg
                    if with_instances and instance_source=="native640":
                        if not row["native"]:
                            raise ValueError("A full-resolution source is required for every selected exposure")
                        with Image.open(stem.with_suffix(".native.jpg")) as original:
                            stream=io.BytesIO()
                            original.resize((1280,1280),Image.Resampling.LANCZOS).save(stream,"JPEG",quality=97)
                            detector_input=stream.getvalue()
                    if with_instances and not without_street:
                        boxes,street_model=lab.receiver_boxes(detector_input,
                            (optical["height_m"],pose["pitch_deg"],pose["roll_deg"]),data,active["run_id"],
                            street_candidate,street_labels,bus_candidate,without_bus,person_candidate,without_person)
                        if boxes is None:raise FileNotFoundError("Install the individual object detector before evaluation")
                        if street_candidate and street_model is None:
                            raise ValueError("The camera model changed during the staged evaluation")
                        if street_model:
                            street_run=street_model["run_id"]
                            bus_run=street_model.get("bus_proposal_model")
                            person_run=street_model.get("person_proposal_model")
                            used_labels=street_model["labels"]
                            boxes={"legacy":boxes,"street":street_model}
                    else:
                        boxes=lab.instance_boxes(detector_input) if with_instances else []
                        if boxes is None:raise FileNotFoundError("Install the individual object detector before evaluation")
                    contact=model.get("ground_contact") or {}
                    request=dict(group=group,rig=active["calibration"],side=active["size"],pose=optical,instances=boxes,
                                 packed=str(packed),rgb=str(rgb),lamp=lamp,road=road,contact=contact if contact.get("version")==1
                                 and contact.get("source_sha256")==active["sha256"] else None)
                    blind=bool(camera_gap and camera_gap[0]<=pose["time_s"]-origin_time<camera_gap[1])
                    request.update(cameraGap=blind,withoutAppearance=without_appearance)
                    birds=bird_model.predict(stem.with_suffix(".native.jpg")) if bird_model and not blind else []
                    if birds:request["nativeBirds"]=birds
                    if without_body_fit or include_van_body_fit:
                        request["bodyFitLabels"]=[] if without_body_fit else [2,11,12]
                    worker.stdin.write(json.dumps(request)+"\n");worker.stdin.flush()
                    tracks=json.loads(worker.stdout.readline())
                    # Only the scorer opens the truth image and the world trajectory.
                    decoded=None if blind else surface_truth(stem.with_suffix(".png"))
                    features=None
                    if not blind and row.get("building_labels"):
                        with Image.open(stem.with_suffix(".buildings.png")) as image:
                            features=np.asarray(image),row["building_features"]
                    truth=[] if blind else visible_instances(stem.with_suffix(".png"),pose,active["calibration"],directions,street,data,decoded)
                    outlines=detector_support(truth,boxes,birds)
                    t=pose["time_s"];actors={a["id"]:a for a in traffic.sample(t)}
                    earlier={a["id"]:a for a in traffic.sample(t-.05)}
                    observed=[o for o in tracks if o["age"]==0 and 2<=np.linalg.norm(o["p"])<=20]
                    sample={"stem":row["stem"],"time_s":t,"visible":len(truth),"tracked":len(observed),"matches":[],
                            "visible_instances":[{"id":g["id"],"label":g["label"],"p":g["p"].tolist(),
                                                  "pixels":g["pixels"],"lenses":g["lenses"],"strongest_lens":g["strongest_lens"],
                                                  **({"detector_support":outlines[g["id"],g["label"]]} if g["lens_boxes"] else {}),
                                                  **({"optical":g["static_optical"]} if "static_optical" in g else {})} for g in truth],
                            "observed_objects":[{key:o.get(key) for key in ("id","label","p","cameras","instance","positionKind",
                                                                "groundContact","shapeKind","dimensions","q","world","axisDeg","bodyHeadingDeg",
                                                                "bodyWorld","bodyCenter","bodyAxisYaw","courseDeg","speed","velocity","motion","imageRegion")} for o in observed]}
                    if row.get("native_bird_labels") and not blind:
                        sample["native_birds"]=score_native_birds(stem.with_suffix(".birds.json"),active["calibration"],pose,observed)
                    for label in labels:
                        gt=[g for g in truth if g["label"]==label]; pred=[o for o in observed if o["label"]==label]
                        # Building tiles extend beyond the named footprint catalogue. Count
                        # detections within its footprint coverage when scoring named buildings.
                        if label==5:
                            registered=street.identify(label,np.asarray([o["p"] for o in pred]),pose) if pred else []
                            keyed=[(o,int(key)) for o,key in zip(pred,registered) if key]
                            visible_ids={g["id"] for g in gt}
                            found_ids=visible_ids.intersection(key for _,key in keyed)
                            counts[label].update(visible_footprints=len(visible_ids),matched_footprints=len(found_ids),
                                                 duplicate_footprint_observations=sum(key in visible_ids for _,key in keyed)-len(found_ids))
                            sample["registered_building_observations"]=[{"track":o["id"],"footprint":key} for o,key in keyed]
                            # Judge each measured face independently. A box centre alone can
                            # hide a false join across two neighbouring registered buildings.
                            face_assignments=[]
                            sample["facade_depth"]=[]
                            for observation in pred:
                                keys=[]
                                for face in observation.get("wallFaces",[]):
                                    depth=score_facade_depth(face,pose,active["calibration"],decoded,features)
                                    sample["facade_depth"].append(dict(track=observation["id"],source=face.get("source") or observation["positionKind"],
                                                                      start=face["start"],end=face["end"],height=face["height"],**depth))
                                    counts[label].update(facade_comparable_samples=depth["comparable"],facade_building_samples=depth["building"],
                                                         facade_samples_within_1m=depth["within_1m"])
                                    if depth["median_abs_m"] is not None:
                                        errors[label]["facade_median_abs_range_m"].append(depth["median_abs_m"])
                                    start,end=np.asarray(face["start"]),np.asarray(face["end"])
                                    points=start+(end-start)*np.array([[.2],[.5],[.8]])
                                    votes=Counter(int(v) for v in street.identify(label,points,pose) if v)
                                    if votes:
                                        key,support=votes.most_common(1)[0]
                                        if support>=2:keys.append(key)
                                if keys:
                                    face_assignments.append({"track":observation["id"],"footprints":keys})
                            supported={k for row_ in face_assignments for k in row_["footprints"]}&visible_ids
                            building_tracks=defaultdict(set)
                            for a in face_assignments:
                                keys=set(a["footprints"])
                                if len(keys)==1 and keys<=visible_ids:
                                    building_tracks[next(iter(keys))].add(a["track"])
                            consecutive=building_tracks.keys()&previous_buildings.keys()
                            counts[label].update(
                                face_supported_visible_footprints=len(supported),
                                distinct_visible_buildings=len(building_tracks),
                                neighbouring_building_frames=int(len(visible_ids)>1),
                                separated_building_frames=int(len(visible_ids)>1 and building_tracks.keys()==visible_ids),
                                duplicate_face_tracks=sum(len(ids)-1 for ids in building_tracks.values()),
                                observed_building_links=len(consecutive),
                                changed_building_ids=sum(not (building_tracks[k]&previous_buildings[k]) for k in consecutive),
                                tracks_with_registered_faces=len(face_assignments),
                                cross_footprint_tracks=sum(len(set(a["footprints"]))>1 for a in face_assignments))
                            previous_buildings=building_tracks
                            sample["registered_building_faces"]=face_assignments
                            if features is not None:
                                stats,previous_photos,gaps=photographed_buildings(sample["facade_depth"],pred,features,decoded,previous_photos)
                                sample["photographed_buildings"]={**stats,"tracks":{k:sorted(v) for k,v in previous_photos.items()}}
                                counts[label].update({"photo_"+k:v for k,v in stats.items()})
                                errors[label]["visible_surface_separation_m"].extend(gaps)
                            pred=[o for o,_ in keyed]
                        pairs,duplicates=associate(gt,pred);c=counts[label]
                        c.update(truth=len(gt),predicted=len(pred),matched=len(pairs),duplicates=duplicates)
                        if label in (1,2,3,9,11,12):
                            detected={i for i,g in enumerate(gt) if outlines[g["id"],label]}
                            located={i for i,_,_ in pairs}
                            c.update(detected_2d=len(detected), detected_and_located=len(detected & located),
                                     missed_after_detection=len(detected - located), missed_without_detection=len(gt)-len(detected | located))
                            references,physical=actor_centre_matches(gt,pred,actors,dynamic)
                            c.update(actor_centres_visible=references, actor_centres_located=len(physical))
                            sample.setdefault("actor_centre_matches",[]).extend(
                                [idx,track,label,round(error,3)] for idx,track,error in physical)
                        if label==8:
                            assigned={j for _,j,_ in pairs}
                            for j,estimate in enumerate(pred):
                                if j in assigned:continue
                                closest=min((np.linalg.norm(np.asarray(estimate["p"])-g["p"]) for g in gt),default=np.inf)
                                if closest>2:
                                    c["unmatched_nearest_visible_2_to_5m" if closest<=5 else
                                      "unmatched_without_visible_within_5m"]+=1
                        for i,j,distance in pairs:
                            g,o=gt[i],pred[j];idx=g["id"];metrics=errors[label]
                            metrics["visible_center_m"].append(distance)
                            if idx in last_match and 0<t-last_match[idx][0]<=3.25:
                                changed=int(last_match[idx][1]!=o["id"])
                                c["links"]+=1;c["id_switches"]+=changed
                                if last_match[idx][2]!=g["strongest_lens"]:
                                    c["lens_handoffs"]+=1;c["handoff_id_switches"]+=changed
                                if idx not in previous_visible:
                                    c["visible_again"]+=1;c["return_id_switches"]+=changed
                            if idx in last_match and 3.25<t-last_match[idx][0]<6:
                                c["extended_reentries"]+=1
                                c["extended_id_switches"]+=int(last_match[idx][1]!=o["id"])
                            last_match[idx]=t,o["id"],g["strongest_lens"]
                            actor=actors.get(dynamic.get(idx))
                            if actor:
                                body=o.get("bodyWorld") or o["world"]
                                metrics["actor_center_horizontal_m"].append(float(np.hypot(
                                    body[0]-actor["east_m"],-body[2]-actor["north_m"])))
                                old=earlier[actor["id"]]
                                north=(actor["north_m"]-old["north_m"])/.05
                                east=(actor["east_m"]-old["east_m"])/.05
                                speed=np.hypot(north,east)
                                c.update(speed_references=1,course_references=int(speed>.25),
                                         speed_estimates=0,course_estimates=0,
                                         speeds_within_1_mps=0,courses_within_30_deg=0)
                                if o["speed"] is not None:
                                    vx,_,vz=o["velocity"]
                                    error=abs(np.hypot(vx,vz)-speed)
                                    metrics["horizontal_speed_error_mps"].append(error)
                                    metrics["horizontal_velocity_error_mps"].append(np.hypot(vx-east,-vz-north))
                                    c.update(speed_estimates=1,speeds_within_1_mps=int(error<=1))
                                if o.get("courseDeg") is not None and speed>.25:
                                    bearing=np.rad2deg(np.arctan2(east,north))
                                    angle=abs((o["courseDeg"]-bearing+180)%360-180)
                                    metrics["travel_direction_error_deg"].append(angle)
                                    c.update(course_estimates=1,courses_within_30_deg=int(angle<=30))
                                if o["axisDeg"] is not None and label in (2,11,12):
                                    metrics["axis_error_deg"].append(abs((o["axisDeg"]-actor["heading_deg"]+90)%180-90))
                                if label in (2,11,12):
                                    c.update(body_heading_references=1,body_heading_estimates=0,body_headings_within_30_deg=0,
                                             body_headings_over_90_deg=0)
                                    if o.get("bodyHeadingDeg") is not None:
                                        error=abs((o["bodyHeadingDeg"]-actor["heading_deg"]+180)%360-180)
                                        metrics["body_direction_error_deg"].append(error)
                                        c.update(body_heading_estimates=1,body_headings_within_30_deg=int(error<=30),
                                                 body_headings_over_90_deg=int(error>90))
                            if o.get("dimensions"):
                                dims=o["dimensions"]
                                metrics["visible_height_difference_m"].append(abs(dims["height"]-g["height"]))
                                yaw=o.get("geometryYaw")
                                if yaw is not None and g["across"] is not None:
                                    sin_yaw,cos_yaw=np.sin(yaw),np.cos(yaw)
                                    breadth=(abs(g["across"]@[sin_yaw,cos_yaw])*dims["length"]
                                             +abs(g["across"]@[cos_yaw,-sin_yaw])*dims["width"])
                                    metrics["visible_breadth_difference_m"].append(float(abs(breadth-g["breadth"])))
                            sample["matches"].append([idx,o["id"],label,round(distance,3)])
                    previous_visible={g["id"] for g in truth}
                    samples.append(sample)
            finally:
                worker.stdin.close()
            if worker.wait()!=0:raise RuntimeError("Receiver evaluation process failed")
    result={}
    for label in labels:
        c=counts[label];n=c["matched"]
        result[CLASSES[label]]={**c,"missed":c["truth"]-n,"false_positives":c["predicted"]-n,
          "precision":n/c["predicted"] if c["predicted"] else None,
          "recall":n/c["truth"] if c["truth"] else None,
          "errors":{k:{"n":len(v),"median":float(np.median(v)),"p95":float(np.percentile(v,95))} for k,v in errors[label].items() if v}}
    return dict(dataset=folder.name,sha256=sha,model=active["sha256"],split=split,exposures=len(rows),blocks=sorted({r["block"] for r in rows}),
                selection=f"{split} split, 2–20 m, at least 12 labelled lens pixels summed across the four cameras. One-to-one per class, 2 m gate.",
                actor_centre_selection="Visible actors with a simulator trajectory, one-to-one horizontal world-centre distance within 2 m. Independent of visible-surface position assignment.",
                body_centre_estimator=None if without_body_fit else ("fisheye_outline_v1_with_van" if include_van_body_fit else "fisheye_outline_v1_car_bus"),
                static_reference="Visible labelled surfaces within 2 m of simulated lamp stems or 1 m of a registered OSM building footprint. Building precision is limited to registered coverage.",
                photographed_building_reference="Provider feature IDs visible on at least 12 annotated pixels at 2–20 m. Each accepted face requires five of nine samples on one feature within 1 m radial error. Exact roster counts only multi-building frames with one track per visible feature and no extra tracks.",
                instance_model=MODEL_SHA256 if with_instances else None,
                instance_source=instance_source,native_only=native_only,lamp_pixels=lamp_pixels,bird_heatmap=bird_candidate,
                street_model=street_run,street_labels=used_labels,bus_proposal_model=bus_run,person_proposal_model=person_run,
                camera_gap_s=camera_gap,without_appearance=without_appearance,
                lamp_model=(lamp or {}).get("run_id"),
                road_user_model=(road or {}).get("run_id"),
                road_user_classes=sorted(map(int,(road or {}).get("classes",{}))),
                instance_labels=[CLASSES[v] for v in labels],classes=result,samples=samples)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--dataset",required=True);p.add_argument("--condition",choices=["day","overcast","dusk","all"],default="all")
    p.add_argument("--split",choices=["train","val","test"],default="test",
                   help="Use train to extract supervised observations for subsequent fitting")
    p.add_argument("--semantic-only",action="store_true",help="Score the same receiver with the individual detector switched off")
    p.add_argument("--native-only",action="store_true",help="Use only exposures that also retain the original four lenses")
    p.add_argument("--instance-source",choices=["optical","native640"],default="optical",
                   help="Source for individual outlines, with the calibrated depth network held fixed")
    p.add_argument("--lamp-candidate",help="Evaluate a finished, staged silhouette calibration in the receiver")
    p.add_argument("--bird-candidate",help="Project a staged native-vs-reduced bird heatmap in the receiver using original RGB lenses")
    bus=p.add_mutually_exclusive_group()
    bus.add_argument("--bus-candidate",help="Score a trained weak-proposal bus classifier in the four-lens receiver")
    bus.add_argument("--without-bus-proposals",action="store_true",help="Measure the receiver with the supplemental classifier disabled")
    person=p.add_mutually_exclusive_group()
    person.add_argument("--person-candidate",help="Score recovered pedestrian outlines through the real camera receiver")
    person.add_argument("--without-person-proposals",action="store_true",help="Score without the pedestrian proposal classifier")
    p.add_argument("--lamp-pixels",help="Evaluate a trained lamp pixel candidate at its validation threshold")
    road=p.add_mutually_exclusive_group()
    road.add_argument("--road-candidate",help="Evaluate a staged individual road-user range calibration")
    road.add_argument("--without-road-calibration",action="store_true",help="Use the original ground/depth estimator for comparison")
    street=p.add_mutually_exclusive_group()
    street.add_argument("--street-candidate",help="Evaluate a staged RGB centre detector and metric extent head")
    street.add_argument("--without-street",action="store_true",help="Compare the receiver before the campus instance detector")
    p.add_argument("--street-labels",type=int,nargs="+",choices=(1,2,3,9,11,12))
    p.add_argument("--camera-gap",type=float,nargs=2,metavar=("START","END"),help="Withhold camera observations for this interval of a recorded flight")
    p.add_argument("--without-appearance",action="store_true",help="Score the same flight using geometry for track association")
    body=p.add_mutually_exclusive_group()
    body.add_argument("--without-body-fit",action="store_true",help="Locate physical actors using the original tracked surface centre")
    body.add_argument("--include-van-body-fit",action="store_true",help="Evaluate the experimental van body prior alongside the deployed classes")
    p.add_argument("--block");args=p.parse_args()
    if args.bus_candidate and (args.semantic_only or args.without_street):
        p.error("Bus proposals require both instance detectors")
    if args.person_candidate and (args.semantic_only or args.without_street):
        p.error("Pedestrian proposals require both instance detectors")
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}",args.dataset):p.error("Invalid dataset run")
    if bool(args.street_candidate)!=bool(args.street_labels):
        p.error("A staged street model requires both its run and the class list")
    workspace=ROOT/"data/workspace";log=RunLogger(workspace,"drone_camera_object_evaluation",vars(args))
    try:
        report=evaluate(workspace/"datasets/drone_urban"/args.dataset,log.run_dir,args.condition,args.block,args.split,
                        not args.semantic_only,args.lamp_candidate,args.road_candidate,args.without_road_calibration,
                        args.native_only,args.instance_source,args.street_candidate,args.street_labels,args.without_street,
                        args.camera_gap,args.without_appearance,args.lamp_pixels,args.bus_candidate,args.without_bus_proposals,args.without_body_fit,args.include_van_body_fit,args.bird_candidate,
                        args.person_candidate,args.without_person_proposals)
        write_json(log.run_dir/"objects.json",report)
        log.log("evaluation","Camera objects compared with visible simulator instances",data={"exposures":report["exposures"]})
        log.finish("completed");print(log.run_id,flush=True)
    except Exception as exc:
        log.finish("failed",str(exc));raise


if __name__=="__main__":
    main()
