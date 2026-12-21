"""User-selected manoeuvres. Only the runtime advances aircraft state."""
from math import cos, hypot, isfinite, radians, sin, sqrt
from digital_twin.model_library.packages.electric_lab.design import design, report, air_density, family
from digital_twin.runtime.electric_lab.motion import ElectricFlight
from digital_twin.simulation.electric_loads import sweep


def numeric(options, key, default, lo, hi):
    value = options.get(key, default)
    if type(value) not in (int, float) or not lo <= value <= hi or not isfinite(value):
        raise ValueError(f"{key} · {lo} ~ {hi}")
    return value


def conditions(options):
    return air_density(numeric(options, "elevation", 0, 0, 4500), numeric(options, "temp", 15, -30, 50))


def examine(d, options):
    r = report(d, conditions(options))
    speed = numeric(options,"speed",d["cruise_mps"],0,125)
    alpha = numeric(options,"alpha",4,-12,22)
    r["tunnel"] = sweep(d,r,speed,alpha)
    from digital_twin.simulation.control.simple_flight.electric_design import tune
    import numpy as np
    r["gains"] = tune(d,np.array(r["geometry"]["inertia"]))
    return r


CASES = ("mission","takeoff","transition","cruise","reverse","landing","oei","gust","step")


def trial_wind(options):
    """Steady velocity and gust axis, in the test track's fixed north/east/down frame."""
    if not any(k in options for k in ("wind_speed_mps", "wind_azimuth_deg", "wind_elevation_deg")):
        return (0., numeric(options, "wind", 0, -14, 14), 0.), (0., 1., 0.)
    speed = numeric(options, "wind_speed_mps", 0, 0, 14)
    yaw = radians(numeric(options, "wind_azimuth_deg", -90, -180, 180))
    elevation = radians(numeric(options, "wind_elevation_deg", 0, -90, 90))
    # Angles name the source. Wind from the front blows south.
    axis = (-cos(yaw)*cos(elevation), -sin(yaw)*cos(elevation), sin(elevation))
    axis = tuple(0. if abs(x) < 1e-12 else x for x in axis)
    return tuple(speed*x for x in axis), axis


def trial(d, options, *, targets=False):
    case = options.get("case","mission")
    if case not in CASES:
        raise ValueError("시험 항목을 선택하세요.")
    h = numeric(options,"height",20,5,90)
    wind, gust_axis = trial_wind(options)
    v = d["cruise_mps"]
    sim = ElectricFlight(d, rho=conditions(options), wind_ned_mps=wind)
    if case in ("transition","reverse") and not sim.g["tilt_count"]:
        raise ValueError("틸트가 있는 형상에서 선택할 수 있습니다.")
    failed = numeric(options,"motor",1,1,len(sim.thrust))
    if int(failed)!=failed:
        raise ValueError("모터 번호를 확인하세요.")
    scenarios = {
        "mission": ["takeoff","transition","cruise","reverse","landing"],
        "takeoff": ["takeoff"], "landing":["takeoff","landing"],
        "transition":["takeoff","transition"], "cruise":["takeoff","transition","cruise"],
        "reverse":["takeoff","transition","cruise","reverse"],
        "oei":["takeoff","oei"],"gust":["takeoff","gust"], "step":["takeoff","step"],
    }
    # A dedicated pusher produces no thrust in hover. Fail it under load and
    # grade the interval after the fault, not the healthy approach to cruise.
    pusher_oei = case == "oei" and sim.g["motors"][int(failed)-1]["pusher"]
    phases = [*scenarios["cruise"],"oei"] if pusher_oei else scenarios[case]
    schedule = dict(takeoff=5+h/3, transition=9+v/2.25, cruise=10, reverse=9+v/1.95,
                    landing=7+h/2, gust=13, oei=12, step=14)
    s = sim.observe()
    frames, segments = [], []
    airborne = False
    failure = None
    for stage in phases:
        label = stage
        if not sim.g["tilt_count"]:
            label = {"transition":"accelerate","reverse":"decelerate"}.get(stage,stage)
        start = sim.time
        if stage=="oei":
            sim.lost = int(failed)-1
        pad_north = s["north_m"] if stage=="landing" and "reverse" in phases else 0.
        for k in range(round(schedule[stage]*10)):
            if stage == "gust":
                sim.set_wind(tuple(v+7.*x for v,x in zip(wind,gust_axis)) if 20<=k<65 else wind)
            forward = v if stage in ("transition","cruise") or (stage=="oei" and pusher_oei) else 0.
            # The test track follows a northbound centreline. Hold position during
            # vertical phases. A lateral velocity step intentionally leaves the line.
            right = max(-4.,min(4.,-.40*s["east_m"]))
            if stage in ("takeoff","landing","gust") or (stage=="oei" and not pusher_oei):
                forward = max(-3.,min(3.,.42*(pad_north-s["north_m"])))
            if stage=="step":
                right = 3. if 15<=k<55 else -3. if 55<=k<95 else 0.
            down = stage=="landing"
            height_ref = 0. if down else h
            climb = -min(2.,.24+.75*s["altitude_m"]) if down else min(3.,max(-2.,(h-s["altitude_m"])*.78))
            s = sim.step(forward,right,climb,0.,.1)
            airborne |= s["altitude_m"]>1.
            failure = (sim.aborted or ("impact" if s["impact_mps"]>1.5 else
                       "touch" if s["grounded"] and airborne and not down else None))
            frames.append(dict(s,stage=label,target_m=height_ref,target_mps=hypot(forward,right)))
            if not targets:
                # Capture the actual controller allocation and inflow with the sample.
                # This is independent of the manual motor power in the steady tunnel.
                wn,we,wd = sim.wind_ned_mps
                frames[-1].update(wind_ned_mps=sim.wind_ned_mps, rotor_thrust_n=sim.thrust.tolist(),
                                  rotor_induced_mps=sim.induced.tolist(),
                                  airspeed_mps=hypot(s["north_mps"]-wn,s["east_mps"]-we,s["climb_mps"]+wd))
            if targets:
                frames[-1].update(target_east_mps=right, target_north_mps=forward, target_climb_mps=climb)
            if failure or (down and s["grounded"]):
                break
        segments.append(dict(stage=label,start_s=round(start,2),end_s=round(sim.time,2)))
        if stage=="takeoff" and not airborne and not failure:
            failure="lift"
        if failure:
            break
    # Grade height while holding the requested altitude. For the stand-alone landing
    # the hover datum is the last second *before* the descent, never the touchdown.
    hold = [a for a in frames if a["stage"] not in ("takeoff","landing")]
    if not hold:
        hold = [a for a in frames if a["stage"]=="takeoff"][-10:]
    rms = sqrt(sum((a["altitude_m"]-h)**2 for a in hold)/len(hold))
    speed_stage = "oei" if pusher_oei else "cruise"
    cruise = [a["north_mps"] for a in frames if a["stage"]==speed_stage][-30:]
    sustained = sum(cruise)/len(cruise) if cruise else None
    peak = max(max(abs(f["pitch_deg"]),abs(f["roll_deg"])) for f in frames)
    cross = max(abs(f["east_m"]) for f in frames)
    pad_error = hypot(s["north_m"]-pad_north,s["east_m"]) if s["grounded"] and stage=="landing" else None
    reached = max(f["speed_mps"] for f in frames)
    if not failure:
        if phases[-1]=="landing" and not s["grounded"]:
            failure="settling"
        elif sustained is not None and not .90*v <= sustained <= 1.10*v:
            failure="speed"
        elif rms>max(1.,h*.1):
            failure="height"
        elif case=="oei" and (peak>25 or max(abs((f["heading_deg"]+180)%360-180) for f in hold)>35):
            failure="control"
        elif (pad_error is not None and pad_error>1.) or (case!="step" and cross>5.):
            failure="position"
    return dict(case=case, segments=segments, frames=frames, result=dict(
        passed=not failure,reason=failure,duration_s=s["time_s"],energy_wh=s["energy_wh"],max_deg=peak,
        rms_m=rms, max_mps=reached, cruise_mps=sustained, min_soc=s["battery_pct"],max_kw=max(f["power_kw"] for f in frames),
        impact_mps=s["impact_mps"],drift_m=s["east_m"],peak_cross_m=cross,pad_error_m=pad_error,
        peak_load=max(f["saturation"] for f in frames)))


def auto_tune(d, options, progress=None):
    from .tuning import search
    return search(d, options, trial, examine, progress)


def recommend(d, options):
    """Discrete propeller, power and wing trades. Separate from the optional learned policy."""
    rho = conditions(options)
    r = report(d,rho)
    plan = options.get("goal","range")
    if plan not in ("range","hover","reserve"):
        raise ValueError("설계 목표를 선택하세요.")
    def score(s):
        v = {"range":s["range_km"],"hover":s["hover_min"],"reserve":s["oei_ratio"]}[plan]
        return v/(1+len(s["warnings"])*3+max(0.,1.4-s["thrust_weight"])*3)
    pool = [(score(r),d,r)]
    for dia in (.92,1.,1.06,1.13):
        for motor in (.88,1.,1.18):
            for span in ((.96,1.,1.08) if r["geometry"]["wing"] else (1.,)):
                for a in ((.9,1.,1.1) if r["geometry"]["wing"] else (1.,)):
                    try:
                        x=design(dict(d,span_m=d["span_m"]*span,area_m2=d["area_m2"]*a,
                                      diameter_m=d["diameter_m"]*dia,motor_kw=d["motor_kw"]*motor))
                    except ValueError:
                        continue
                    y=report(x,rho)
                    pool.append((score(y),x,y))
    _,winner,stats = max(pool,key=lambda item:item[0])
    keys=("range_km","hover_min","oei_ratio","thrust_weight","warnings")
    def view(s):
        return dict(**{k:s[k] for k in keys}, stations=[
            [m["x"],m["y"]] for m in s["geometry"]["motors"] if not m["pusher"]])
    return dict(design=winner,evaluations=len(pool),goal=plan,before=view(r),after=view(stats))
