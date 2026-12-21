"""Rank controller gains against independent, repeatable closed-loop flights.

The unchanged aircraft is always candidate zero. All candidates must face the
same commands, atmosphere, mass, actuator limits and cold start. No OEI credit
is inferred from these healthy-aircraft runs.
"""
from math import isfinite, sqrt
from time import perf_counter

from digital_twin.model_library.packages.electric_lab.design import design
from digital_twin.runtime.electric_lab.motion import ElectricFlight


SCENES = ("step", "gust", "landing", "mission")
PARAMETERS = ("response", "damping", "velocity_gain")
TRIALS = 8
# Cross the bandwidth, damping and velocity-loop axes before refining the
# measured optimum. Keep spare seeds for an aircraft already using one.
SEEDS = ((1.25, 1.14, 1.68), (1.48, 1.12, 1.85), (1.5, .93, 2.5),
         (1.65, 1., 1.32), (.80, 1.02, 1.3), (1.12, .91, 1.85),
         (1., .85, 1.6), (1.32, 1.12, 2.4), (1.35, .9, 2.25))


def _next(d, ranks):
    seen = {tuple(r["gains"][k] for k in PARAMETERS) for r in ranks}
    if not seen:
        return d
    if len(ranks) >= 6:
        # Interpolate towards the runner-up, then try a short step past the
        # best observed candidate. Re-rank using actual flights at each step.
        ordered = sorted(ranks, key=lambda r: (not r["eligible"], -r["passed"], r["score"]))
        best = ordered[0]["gains"]
        for runner in ordered[1:]:
            if ordered[0]["eligible"] and not runner["eligible"]:
                break
            t = .45 if len(ranks) == 6 else -.36
            gains = {k:best[k]+t*(runner["gains"][k]-best[k]) for k in PARAMETERS}
            try:
                refined = design({**d, **gains})
            except ValueError:
                continue
            if tuple(refined[k] for k in PARAMETERS) not in seen:
                return refined
    values = next(s for s in SEEDS if s not in seen)
    return design({**d, **dict(zip(PARAMETERS, values))})


def _rms(samples):
    return sqrt(sum(v*v for v in samples)/max(1, len(samples)))


def measure(run, target_speed):
    """Dimensionless scores. Report the raw quantities alongside the score."""
    scene = run["case"]
    result = run["result"]
    frames = run["frames"]
    active = frames if scene == "mission" else ([s for s in frames if s["stage"] != "takeoff"] or frames)
    tilt = max(f["tilt_deg"] for f in frames)
    # Sample rate and actuator travel are the same even when replay is sped up.
    bank_rate = _rms([(b["roll_deg"]-a["roll_deg"])*10
                      for a, b in zip(frames, frames[1:]) if not b["grounded"]])
    saturation = sum(f["saturation"] > .98 for f in frames) / len(frames)
    if scene == "step":
        trace = [(f["east_mps"], f["target_east_mps"]) for f in active]
        excursion = max(0., max(abs(v) for v, _ in trace) - 3.)
        loss = _rms([v-r for v, r in trace])/1.5 + .5*excursion + .25*abs(trace[-1][0])
    elif scene == "gust":
        trace = [(f["east_m"], 0.) for f in active]
        loss = _rms([v for v, _ in trace]) + .35*result["peak_cross_m"] + abs(trace[-1][0])
    elif scene == "landing":
        trace = [(f["climb_mps"], f["target_climb_mps"]) for f in active]
        loss = _rms([v-r for v, r in trace]) + result["impact_mps"] + (result["pad_error_m"] or 0.)
    else:
        trace = [(f["north_mps"], f["target_north_mps"]) for f in active]
        cruise = result["cruise_mps"]
        loss = (abs((cruise or 0.) - target_speed)/target_speed*5
                + _rms([v-r for v, r in trace])/target_speed
                + .2*result["peak_cross_m"] + .5*result["impact_mps"])
    cruise_errors = [f["north_mps"]-f["target_north_mps"] for f in frames if f["stage"] == "cruise"]
    score = (loss + .9*result["rms_m"] + .12*(result["max_deg"]/25)**2
             + .12*(bank_rate/15)**2 + .18*saturation)
    ok = bool(result["passed"] and isfinite(score))
    # Keep full-rate indicators. Only the optional plot is decimated.
    step = max(1, (len(trace)+199)//200)
    samples = [[round(f["time_s"]-active[0]["time_s"], 2), round(v, 4), round(r, 4)]
               for f, (v, r) in zip(active, trace)]
    curve = samples[:-1:step]+samples[-1:]
    return dict(case=scene, score=score if ok else 100., passed=ok, reason=result["reason"],
                duration_s=result["duration_s"], height_rms_m=result["rms_m"],
                bank_rate_rms_dps=bank_rate, saturation_fraction=saturation, peak_deg=result["max_deg"],
                cross_m=result["peak_cross_m"], pad_m=result["pad_error_m"], impact_mps=result["impact_mps"],
                cruise_mps=result["cruise_mps"], cruise_rms_mps=_rms(cruise_errors) if cruise_errors else None,
                max_tilt_deg=tilt, energy_wh=result["energy_wh"],
                tracking_rms=_rms([v-r for v, r in trace]), plot=curve,
                stages=[s["stage"] for s in run["segments"]])


def guarded(baseline, scenes):
    # An improvement in a single short manoeuvre cannot buy a failed landing,
    # significantly worse tracking, or a much larger attitude excursion.
    for old, new in zip(baseline, scenes):
        if not new["passed"]:
            return False
        if old["passed"] and (new["score"] > old["score"]*1.18 + .045
                              or new["peak_deg"] > old["peak_deg"] + 6.
                              or new["height_rms_m"] > old["height_rms_m"]*1.4 + .08
                              or new["impact_mps"] > old["impact_mps"] + .16
                              or new["energy_wh"] > old["energy_wh"]*1.10):
            return False
    return True


def search(d, options, simulate, examine, progress=None):
    started = perf_counter()
    group = []
    ranks, observations = [], []
    seconds = 0.
    for index in range(TRIALS):
        aircraft = _next(d, ranks)
        group.append(aircraft)
        scenes = []
        for scene in SCENES:
            run = simulate(aircraft, dict(options, case=scene, motor=1), targets=True)
            part = measure(run, d["cruise_mps"])
            scenes.append(part)
            seconds += part["duration_s"]
            if progress:
                progress(dict(candidate=index+1, candidates=TRIALS, case=scene,
                              completed=index*len(SCENES)+len(scenes), total=TRIALS*len(SCENES),
                              passed=part["passed"]))
        observations.append(scenes)
        costs = [part["score"] for part in scenes]
        score = .75*sum(costs)/len(costs)+.25*max(costs)
        ranks.append(dict(index=index, score=score, costs=costs, passed=sum(s["passed"] for s in scenes),
                          eligible=guarded(observations[0], scenes),
                          gains={k:aircraft[k] for k in PARAMETERS}))
    eligible = [r for r in ranks if r["eligible"]]
    if not eligible:
        raise ValueError("네 시험을 모두 통과한 제어기가 없습니다. 비행 시험에서 중량, 추력과 시험 조건을 확인하세요.")
    result = min(eligible, key=lambda r: r["score"])
    chosen = result["index"]
    winner = group[chosen]
    pairs = [dict(case=k, before=a, after=b)
             for k, a, b in zip(SCENES, observations[0], observations[chosen])]
    return dict(design=winner, before=ranks[0]["score"], after=result["score"],
                baseline=pairs[0]["before"]["plot"], trace=pairs[0]["after"]["plot"],
                evaluations=len(group), runs=len(group)*len(SCENES), selected=chosen, comparisons=pairs,
                candidates=ranks, simulated_s=round(seconds, 2), dt_s=ElectricFlight.DT,
                elapsed_s=round(perf_counter()-started, 3), gains=examine(winner, options)["gains"])
