"""Production-size deterministic controller study. One process per saved revision."""
from math import inf
from time import perf_counter
from models.packages.electric_lab.design import design, family
from engine.runtime.electric_lab.motion import ElectricFlight
from . import trials, tuning, pilot_check

COUNT = 30
FINALISTS = 4
# Independent disturbances, cold starts and pilot reversals. Holdouts are not
# used to choose the next gains. A motor-out is deliberately a separate test.
SEARCH = (
    ("step", {}), ("gust", {}), ("landing", {}), ("mission", {}),
    ("pilot", {}), ("gust", dict(wind_azimuth_deg=90,wind_speed_mps=2)),
    ("step", dict(temp=35,elevation=600)), ("landing", dict(wind_speed_mps=2,wind_elevation_deg=30)),
    ("mission", dict(wind_speed_mps=2,wind_azimuth_deg=0)), ("pilot", dict(heading=-65.,wind=(1.2,-2.,.4))))
HOLDOUT = (
    ("pilot",dict(heading=132.,wind=(-1.,2.,-.5))),
    ("gust",dict(wind_azimuth_deg=135,wind_elevation_deg=15,wind_speed_mps=1.)),
    ("landing",dict(temp=-10,elevation=300,wind_azimuth_deg=-110,wind_speed_mps=2.5)),
    ("step",dict(temp=27,elevation=900,wind_azimuth_deg=25,wind_speed_mps=1.5)),
    ("mission",dict(temp=25,wind_azimuth_deg=70,wind_speed_mps=1.)))
RUNS = COUNT*len(SEARCH)+FINALISTS*len(HOLDOUT)


def proposal(d, ranks):
    if not ranks:
        return d
    seen = {tuple(row["gains"].values()) for row in ranks}
    anchor = min(ranks,key=lambda r:(not r["eligible"],-r["passed"],r["score"]))["gains"]
    limits = family()["limits"]
    def values():
        yield from tuning.SEEDS
        for h in (.20, .10, .045, .02):
            for k in tuning.PARAMETERS:
                lo,hi = limits[k]
                for sign in (-1,1):
                    yield tuple(round(min(hi,max(lo,anchor[j]+sign*h*(hi-lo))),4) if j==k else anchor[j]
                                for j in tuning.PARAMETERS)
        for n in range(COUNT+1):
            yield (.75+n*.025,1.,1.4)
    gains = next(g for g in values() if g not in seen)
    return design({**d,**dict(zip(tuning.PARAMETERS,gains))})


def evaluate(d, case, params):
    if case=="pilot":
        return pilot_check.check(d,**params)
    run = trials.trial(d,dict(params,case=case),targets=True)
    return tuning.measure(run,d["cruise_mps"])


def study(d, progress, evaluate_case=evaluate):
    start = perf_counter()
    ranks, rows, fleet = [], [], []
    runs = seconds = 0
    def run(x, index, scenarios):
        nonlocal runs,seconds
        results = []
        for scene,params in scenarios:
            m = evaluate_case(x, scene, params)
            results.append(m)
            runs += 1
            seconds += m["duration_s"]
            progress(dict(completed=runs,total=RUNS,candidate=index+1,case=scene,
                          passed=m["passed"],holdout=scenarios is HOLDOUT))
        return results
    def score(observations):
        costs=[s["score"] for s in observations]
        return .75*sum(costs)/len(costs)+.25*max(costs)
    for i in range(COUNT):
        x = proposal(d,ranks)
        scenes = run(x,i,SEARCH)
        fleet.append(x)
        rows.append(scenes)
        ranks.append(dict(index=i,gains={k:x[k] for k in tuning.PARAMETERS},
                          score=score(scenes),passed=sum(s["passed"] for s in scenes),
                          eligible=tuning.guarded(rows[0],scenes)))
    ordered=sorted(ranks[1:],key=lambda r:(not r["eligible"],-r["passed"],r["score"]))
    selected=None
    best=inf
    for rank in [ranks[0],*ordered[:FINALISTS-1]]:
        i=rank["index"]
        check=run(fleet[i],i,HOLDOUT)
        rows[i].extend(check)
        rank["validated"]=rank["eligible"] and tuning.guarded(rows[0][len(SEARCH):],check)
        rank["verified_passed"]=sum(s["passed"] for s in check)
        final=score(rows[i])
        if rank["validated"] and final < best:
            selected,best=i,final
    def summary(items):
        return [{k:m[k] for k in ("case","passed","reason","peak_deg","height_rms_m","impact_mps","stop_mps","max_mps") if k in m}
                for m in items]
    result = dict(evaluations=COUNT,runs=runs,selected=selected,candidates=ranks,search_count=len(SEARCH),
                  simulated_s=round(seconds,2),elapsed_s=round(perf_counter()-start,2),dt_s=ElectricFlight.DT,
                  before=score(rows[0]),checks=summary(rows[0]),baseline_checks=summary(rows[0]))
    if selected is not None:
        x = fleet[selected]
        result.update(design=x,after=best,checks=summary(rows[selected]),
                      comparisons=[dict(case=k,before=a,after=b)
                                   for k,a,b in zip(tuning.SCENES,rows[0],rows[selected])],
                      gains=trials.examine(x,{})["gains"])
    else:
        result.update(after=None)
    return result


def main():
    import json
    import sys
    def send(data):
        print(json.dumps(data,allow_nan=False,default=lambda a:a.item(),separators=(",",":")),flush=True)
    send(dict(result=study(design(json.load(sys.stdin)),send)))


if __name__ == "__main__":
    main()
