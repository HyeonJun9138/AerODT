"""Score two visible pedestrians and optically confirmed bus occlusions after receiver replay."""
import argparse
import json
from itertools import groupby
import re

import numpy as np
from PIL import Image

from intelligence.training.drone_urban.street_range_geometry import lens_pixel, level_vectors
from engine.simulation.campus_street_traffic import CampusStreetTraffic
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses


def blocking_rays(code, ids, person, bus_id, pose, rig, height):
    """Test three points on the pedestrian's vertical axis against the named bus's visible depth."""
    dn=person["north_m"]-pose["north_m"]
    de=person["east_m"]-pose["east_m"]
    heading=np.deg2rad(pose["heading_deg"])
    forward=dn*np.cos(heading)+de*np.sin(heading)
    right=de*np.cos(heading)-dn*np.sin(heading)
    level=np.array([[forward,right,height-h] for h in (.30,.90,1.5)])
    body=level@level_vectors(np.eye(3),pose["pitch_deg"],pose["roll_deg"]).T
    half=np.deg2rad(rig["hfov_deg"]/2)
    side=code.shape[0]//2
    tested=blocked=0
    covered=set()
    for cam,mount in enumerate(rig["mounts"]):
        oy,ox=divmod(cam,2)
        for level_index,vector in enumerate(body-np.asarray(mount["offset_frd_m"])):
            uv=lens_pixel(vector,mount,half)
            if np.linalg.norm(uv-.5)>=.5:continue
            x,y=(uv*side).astype(int)
            row,col=oy*side+y,ox*side+x
            tested+=1
            if not 0<code[row,col]<4094:continue
            depth=np.expm1(float(code[row,col])*np.log(129)/4094)
            if ids[row,col]==bus_id and depth+.2<np.linalg.norm(vector):
                blocked+=1
                covered.add(level_index)
    return tested,blocked,len(covered)


def encounter_events(frames,kind):
    if kind=="pair":
        both=[s for s in frames if all(p["visible"] for p in s["people"])]
        def paired(frame):
            ids=[p["track"] for p in frame["people"]]
            return None not in ids and ids[0]!=ids[1]
        near=[s for s in both if s["separation_m"]<=3]
        previous=None
        histories={p["id"]:[] for p in frames[0]["people"]}
        last_owner={}
        transfers=0
        swaps=links=0
        for s in frames:
            for p in s["people"]:
                if p["track"] is None:continue
                history=histories[p["id"]]
                if not history or history[-1]!=p["track"]:history.append(p["track"])
                owner=last_owner.get(p["track"])
                transfers+=int(owner is not None and owner!=p["id"])
                last_owner[p["track"]]=p["id"]
            if not paired(s):
                previous=None
                continue
            ids=tuple(p["track"] for p in s["people"])
            if previous is not None:
                links+=1
                swaps+=int(ids==previous[::-1])
            previous=ids
        return dict(both_visible=len(both),both_located=sum(map(paired,both)),near_visible=len(near),
                    near_located=sum(map(paired,near)),consecutive_pair_links=links,exchanged_ids=swaps,
                    identity_history=histories,track_owner_changes=transfers)
    episodes=[]
    for hidden,group in groupby(range(len(frames)),key=lambda i:not frames[i]["people"][0]["visible"]):
        if not hidden:continue
        gap=list(group)
        indices=[i for i in gap if frames[i]["fully_blocked"]]
        if not indices:continue
        first,last=indices[0],indices[-1]
        before=next((s for s in reversed(frames[:first]) if s["people"][0]["visible"]),None)
        after=next((s for s in frames[last+1:] if s["people"][0]["visible"]),None)
        event=dict(start_s=frames[first]["time_s"],frames=len(indices),end_s=frames[last]["time_s"],
                   unconfirmed_gap_frames=len(gap)-len(indices))
        # Intermittently unresolved depth does not create extra reappearances.
        # Require named-bus evidence near both boundaries and in at least half the gap.
        bracketed=bool(before and after and 2*len(indices)>=len(gap) and frames[first]["time_s"]-before["time_s"]<=.61
                       and after["time_s"]-frames[last]["time_s"]<=.61)
        event.update(bracketed=bracketed)
        if bracketed:
            event["between_visible_samples_s"]=round(after["time_s"]-before["time_s"],3)
            # A few partly exposed edge pixels may cease to support a metric
            # track just before the last visible frame. Record both outcomes.
            prior=next((s["people"][0]["track"] for s in reversed(frames[:first])
                        if before["time_s"]-s["time_s"]<=.61 and s["people"][0]["visible"]
                        and s["people"][0]["track"] is not None),None)
            immediate=after["people"][0]["track"]
            event.update(last_visible_track=before["people"][0]["track"],prior_track=prior,first_visible_track=immediate,
                         same_id_at_return=prior==immediate if prior is not None and immediate is not None else None,
                         prior_id_observed_while_hidden_frames=sum(prior in frames[i].get("observed_person_tracks",[]) for i in indices)
                         if prior is not None else None,returned_track=None,same_id_within_600ms=None)
            visible_again=[]
            for s in frames[last+1:]:
                if s["time_s"]<after["time_s"]:continue
                if not s["people"][0]["visible"]:break
                visible_again.append(s)
            first_box=next((s for s in visible_again if s["people"][0].get("detector_support")),None)
            first_position=next((s for s in visible_again if s["people"][0]["track"] is not None),None)
            event.update(visible_window_s=round(visible_again[-1]["time_s"]-after["time_s"],3),
                         first_box_after_s=round(first_box["time_s"]-after["time_s"],3) if first_box else None,
                         first_position_after_s=round(first_position["time_s"]-after["time_s"],3) if first_position else None)
            for s in visible_again:
                if s["time_s"]-after["time_s"]>.61:break
                track=s["people"][0]["track"]
                if track is not None:
                    event.update(identified_after_s=round(s["time_s"]-after["time_s"],3),returned_track=track,
                                 same_id_within_600ms=track==prior if prior is not None else None)
                    break
        episodes.append(event)
    bracketed=[e for e in episodes if e["bracketed"]]
    return dict(fully_blocked_frames=sum(s["fully_blocked"] for s in frames),episodes=episodes,
                bracketed_events=len(bracketed),prior_identified=sum(e["prior_track"] is not None for e in bracketed),
                located_within_600ms=sum(e["returned_track"] is not None for e in bracketed),
                same_id_within_600ms=sum(e["same_id_within_600ms"] is True for e in bracketed))


def score(work,run):
    from intelligence.training.drone_urban.campus_capture import unpack_truth, verify_dataset
    from .__main__ import ROOT
    from .street_instances import dataset_path
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}",run):raise ValueError("Invalid replay run")
    folder=work/"logs/runs"/run
    read=lambda p:json.loads(p.read_bytes())
    if read(folder/"manifest.json")["status"]!="completed":raise ValueError("Completed receiver replay required")
    report=read(folder/"objects.json")
    if report.get("camera_gap_s"):raise ValueError("Artificial camera dropout is not natural occlusion")
    dataset=dataset_path(work,report["dataset"])
    records=read(dataset/"frames.json")
    if verify_dataset(dataset,records)!=report["sha256"]:raise ValueError("Replay and capture hashes differ")
    definition=read(dataset/"campus_capture.json")
    by_stem={r["stem"]:r for r in records}
    rows=[by_stem[s["stem"]] for s in report["samples"]]
    if (not rows or len(rows)!=len(records) or rows[0].get("encounter") not in {"pair","bus"} or
            any(r["split"]!=report["split"] for r in rows) or
            any(a["pose"]["time_s"]>=b["pose"]["time_s"] for a,b in zip(rows,rows[1:])) or
            len({(r["sequence"],r["encounter"],r["instance"],r["other_instance"]) for r in rows})!=1):
        raise ValueError("Expected one complete chronological pedestrian encounter")
    site,courses=campus_courses(ROOT/"data/simulation/drone")
    traffic=CampusStreetTraffic(site,courses["campus_loop"].launch_ne_m)
    kind=rows[0]["encounter"]
    first,second=rows[0]["instance"],rows[0]["other_instance"]
    tracked=[first,second] if kind=="pair" else [first]
    actors=definition["dynamic_ids"]
    frames=[]
    for row,sample in zip(rows,report["samples"]):
        pose=row["pose"]
        state={a["id"]:a for a in traffic.sample(pose["time_s"])}
        visible={p["id"]:p for p in sample["visible_instances"] if p["label"]==1}
        matches={ref:track for ref,track,cls,_ in sample["matches"] if cls==1}
        with Image.open(dataset/"frames"/(row["stem"]+".png")) as image:
            code,_,ids=unpack_truth(image.convert("RGB"))
        people=[]
        for key in tracked:
            ref=actors[key][0]
            people.append(dict(id=key,visible=ref in visible,pixels=int(np.count_nonzero(ids==ref)),track=matches.get(ref),
                               detector_support=visible.get(ref,{}).get("detector_support",[])))
        frame=dict(time_s=pose["time_s"],people=people,
                   observed_person_tracks=[o["id"] for o in sample["observed_objects"] if o["label"]==1])
        if kind=="pair":
            frame["separation_m"]=round(float(np.hypot(state[first]["north_m"]-state[second]["north_m"],
                                                        state[first]["east_m"]-state[second]["east_m"])),3)
        else:
            measured=row.get("encounter_heights")
            height=(measured["camera_m"]-measured["feet_m"] if measured else
                    pose["altitude_m"]+definition["body_clearance_m"]-state[first]["height_m"])
            tested,blocked,levels=blocking_rays(code,ids,state[first],actors[second][0],pose,definition["calibration"],height)
            frame.update(tested_rays=tested,blocked_rays=blocked,blocked_height_levels=levels,
                         fully_blocked=people[0]["pixels"]==0 and levels==3 and blocked==tested)
        frames.append(frame)
    return dict(evaluation=run,dataset=dataset.name,sha256=report["sha256"],split=report["split"],kind=kind,
                person=first,other=second,summary=encounter_events(frames,kind),frames=frames)


def main():
    from .__main__ import ROOT, RunLogger, write_json
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evaluation",required=True)
    args=parser.parse_args()
    work=ROOT/"data/workspace"
    log=RunLogger(work,"drone_pedestrian_encounter_score",vars(args))
    try:
        result=score(work,args.evaluation)
        write_json(log.run_dir/"encounter.json",result)
        log.log("evaluation","Scored physical pedestrian encounter after RGB-only replay",data=result["summary"])
        log.finish("completed");print(log.run_id,flush=True)
    except BaseException as exc:
        log.finish("failed",str(exc));raise


if __name__=="__main__":
    main()

