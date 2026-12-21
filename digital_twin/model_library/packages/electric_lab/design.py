"""Versioned parametric electric aircraft. SI units. Geometry in forward, right, up about the body midpoint."""
from __future__ import annotations

from functools import lru_cache
from itertools import combinations
import json
from math import cos, hypot, isfinite, pi, radians, sin, sqrt, tan
from pathlib import Path
import re

from .library_layout import CONFIG, JOINED, boom_fit, dimensions, stations

G = 9.80665
RHO = 1.225

# Optional visual donors for the editable model. Neither the motor layout
# nor a mesh path can be supplied through the component selectors.
VISUAL_PARTS = {
    "body_style": ("kp2a", "kp2a_skid", "urban", "cruise", "tilt"),
    "blade_set": ("kp2a", "kp2c", "urban", "tilt"),
}


@lru_cache(maxsize=1)
def family():
    return json.loads(Path(__file__).with_name("family.json").read_text(encoding="utf-8"))


def design(raw):
    if not isinstance(raw, dict):
        raise ValueError("기체 설계값을 확인하세요.")
    book = family()
    if set(raw).difference(book["limits"], VISUAL_PARTS, {"name", "airframe", "skin", "accent", "shell"}):
        raise ValueError("알 수 없는 설계 항목입니다.")
    supplied = {**book["defaults"], **raw}
    if not isinstance(raw.get("airframe"), str) or raw["airframe"] not in book["layouts"]:
        raise ValueError("비행 형태를 선택하세요.")
    if not isinstance(raw.get("name"), str) or not re.fullmatch(r"[\w .·+\-]{1,32}", raw["name"].strip()):
        raise ValueError("기체명은 한글, 영문, 숫자, 공백, . · + - _ 등 32자 이내로 입력하세요.")
    out = {"name": raw["name"].strip(), "airframe": raw["airframe"]}
    for k in ("skin", "accent"):
        c = supplied.get(k)
        if not isinstance(c, str) or not re.fullmatch("#[0-9a-fA-F]{6}", c):
            raise ValueError("도장 색상을 확인하세요.")
        out[k] = c.lower()
    for k, (lo, hi) in book["limits"].items():
        v = supplied.get(k)
        if type(v) not in (int, float) or not lo <= v <= hi or not isfinite(v) or (k == "seats" and int(v) != v):
            raise ValueError(f"{k} · {lo} ~ {hi}")
        out[k] = int(v) if k == "seats" else round(float(v), 6)
    if "shell" in raw:
        if not isinstance(raw["shell"], str) or CONFIG.get(raw["shell"]) != out["airframe"]:
            raise ValueError("외형과 추진 배치가 맞지 않습니다.")
        out["shell"] = raw["shell"]
    for key, available in VISUAL_PARTS.items():
        if key in raw:
            if raw[key] not in available:
                raise ValueError("기체 부품을 확인하세요.")
            out[key] = raw[key]
    if "body_style" in out and ("shell" in out or not out["seats"]):
        raise ValueError("객실 외형은 유인 맞춤형 기체에서 선택하세요.")
    if not out["airframe"].startswith("vtol-"):
        out["area_m2"] = 0.
    elif out["area_m2"] < .025:
        raise ValueError("주익 면적을 입력하세요.")
    return out


def presets():
    return [{**p, "design": design(p["design"])} for p in family()["presets"]]


def air_density(altitude_m=0, temperature_c=15):
    return RHO * (1. - 2.25577e-5 * altitude_m)**5.25588 * 288.15 / (273.15 + temperature_c)


def geometry(d):
    n, tilt, pusher = family()["layouts"][d["airframe"]]
    l, w, b = d["length_m"], d["width_m"], d["span_m"]
    wing = d["area_m2"] > 0
    h = w * (.94 if d["seats"] else .79)
    clearance = .825*h
    if d.get("shell"):
        h, clearance = dimensions(d)
    xcg = (.5 - d["cg_pct"] / 100) * l if wing else (.43 - d["cg_pct"] / 100) * l
    z = (d["wing_height"] - .5) * h if wing else .14*h
    motors = []
    if d.get("shell"):
        motors.extend(stations(d,z))
    elif wing:
        # Two pairs in front on the six-rotor, a single pair on the aft booms.
        pairs = [(.23, .295), (-.23, .295)]
        if n == 6:
            # During conversion the rear propellers sweep aft and down.
            # Offset their stations laterally beyond the horizontal tail.
            half_tail = .5*sqrt(d["area_m2"]*d["tail_ratio"]*4.1)
            aft = min(.34,max(.202,(half_tail+.53*d["diameter_m"])/b))
            pairs = [(.24, .202), (.185, .43), (-.275, aft)]
        elif n == 8:
            pairs = [(.24, .185), (.24, .416), (-.24, .185), (-.24, .416)]
        for j, (x, y) in enumerate(pairs):
            radius = d["diameter_m"]*.5
            tilting = len(motors)<tilt
            # The forward pairs pull above the boom. A rear tilting pair
            # pushes from beneath the boom, keeping its disk clear through
            # conversion. Both thrust lines still pass through their pivots.
            scale, rail = boom_fit(d, y*b)
            ref = JOINED["kp2a"]
            # Retain the original end bearing and upper fixed motor seats.
            # A rear tilting drive hangs from the opposite face of the rail.
            drop = tilting and x<0
            seat = ref["forward_up" if tilting else "aft_up"]-ref["root"]
            mount = rail + (-seat if drop else seat)*scale
            offset = (.40 if tilting else .19)*scale
            local_chord = d["area_m2"]/b*(1.28-1.12*y)
            shoulder = min(.019*b,radius*.164)
            rise = y*b*tan(radians(d["dihedral_deg"]))
            drive_x = x*l
            if tilting:
                # Size the longitudinal boom against the swept planform over
                # the entire disk width, not just the wing at its centreline.
                edge = .25 if x>0 else -.75
                envelope = [(.5-.01*d["wing_pct"])*l - s*tan(radians(d["sweep_deg"]))
                            + edge*d["area_m2"]/b*(1.28-1.12*s/b)
                            for s in (max(0.,y*b-radius),min(.5*b,y*b+radius))]
                drive_x = (max(drive_x,max(envelope)+.05*radius) if x>0 else
                           min(drive_x,min(envelope)-.05*radius))
            if drop:
                underside = rise-max(.063*local_chord,1.04*shoulder)
                tail_span = sqrt(d["area_m2"]*d["tail_ratio"]*4.1)
                if y*b-radius<tail_span*.50:
                    underside = min(underside,.21*h-z-.063*tail_span/4.1)
                offset = min(-offset,-.29*radius, underside-mount-.057*radius)
            else:
                # Resolve any extra tip clearance on the shaft alone.
                top = rise + max(.08*local_chord,1.10*shoulder)
                offset = max(offset,top+.05*radius-mount)
            for side in (-1, 1):
                motors.append(dict(x=drive_x, y=side*y*b, z=z+mount, spin=side*(1 if j%2==0 else -1),
                                   tilt=tilting, pusher=False, disk_up_m=offset))
        if pusher:
            # A fixed tail propeller is aft of its mount, with tip clearance
            # above the skid/wheel contact plane even at full diameter.
            hub = max(.14*h, 1.09*radius-clearance)
            motors.append(dict(x=-.539*l, y=0., z=hub, spin=1, tilt=False, pusher=True,
                               disk_up_m=-.36*radius))
    else:
        for i in range(n):
            a = (i+.5)*2*pi/n
            motors.append(dict(x=.5*b*cos(a), y=.5*b*sin(a), z=z+.08*b, spin=1 if i%2==0 else -1,
                               tilt=False, pusher=False, disk_up_m=.055*d["diameter_m"]))
    area = d["area_m2"]
    chord = area / b
    wing_x = (.5-d["wing_pct"]/100)*l
    arm_x = wing_x - .215*b*tan(radians(d["sweep_deg"])) - xcg
    tail_arm = xcg + .39*l
    # Concentrated drive masses and a wing beam plus a uniform core, parallel axes about CG.
    m = d["mtow_kg"]
    fraction = .17 if wing else .24
    wing_fraction = .14 if wing else 0.
    core = m*(1-fraction-wing_fraction)/12
    ix, iy, iz = core*(w*w+h*h), core*(l*l+h*h), core*(l*l+w*w)
    ix += wing_fraction*m*b*b/12
    iy += wing_fraction*m*(arm_x*arm_x+chord*chord/12)
    iz += wing_fraction*m*(b*b/12+arm_x*arm_x)
    for p in motors:
        x, y, a = p["x"]-xcg, p["y"], p["z"]
        dm = fraction*m/len(motors)
        ix += dm*(y*y+a*a)
        iy += dm*(x*x+a*a)
        iz += dm*(x*x+y*y)
    return dict(motors=motors, lift_count=n, tilt_count=tilt, pusher=pusher, wing=wing, height_m=h,
                cg_m=xcg, wing_z_m=z, wing_x_m=wing_x, arm_m=arm_x, tail_arm_m=tail_arm,
                chord_m=chord, inertia=[ix,iy,iz], clearance_m=clearance, span_m=b,
                extent_m=max(max(abs(p["y"])*2+d["diameter_m"] for p in motors), b, l))


def coefficients(d, g):
    if not g["wing"]:
        return dict(ar=0., slope=0., cd0=0., k=0., sm=0., cl_max=0., cl0=0.)
    ar = d["span_m"]**2/d["area_m2"]
    co = cos(radians(d["sweep_deg"]))
    slope = 2*pi*ar/(2+sqrt(4+(ar/co)**2))
    cd0 = .018 + .008*(d["fin_ratio"]+d["tail_ratio"]) + .084*d["width_m"]*g["height_m"]/d["area_m2"] + .0015*g["lift_count"]
    sm = (.44*d["tail_ratio"]*g["tail_arm_m"] - g["arm_m"])/g["chord_m"] - .042
    return dict(ar=ar, slope=slope, cd0=cd0, k=1/(pi*.81*ar), sm=sm,
                cl_max=1.47*co, cl0=slope*radians(d["incidence_deg"]+1.6))


def power_limits(d, g, rho):
    area = pi*d["diameter_m"]**2/4
    fm = .67 if d["mtow_kg"]<50 else .74
    eff = .915
    watts = 1000*d["motor_kw"]
    thrust = (watts*eff*fm*sqrt(2*rho*area))**(2/3)
    return dict(area=area, figure=fm, efficiency=eff, thrust_n=thrust, watts=watts)


def report(d, rho=RHO):
    g = geometry(d)
    c = coefficients(d,g)
    p = power_limits(d,g,rho)
    weight = d["mtow_kg"]*G
    n = g["lift_count"]
    loading = weight/(n*p["area"])
    hover = weight*sqrt(loading/(2*rho))/(1000*p["figure"]*p["efficiency"])
    ratio = n*p["thrust_n"]/weight
    stall = sqrt(2*weight/(rho*d["area_m2"]*c["cl_max"])) if g["wing"] else None
    estimates = [d["battery_kwh"]/.245, d["seats"]*84, len(g["motors"])*d["motor_kw"]/5.4,
                 d["mtow_kg"]*(.30 if g["wing"] else .255)]
    headroom = d["mtow_kg"]-sum(estimates)
    reserve = d["battery_kwh"]*.85
    q = rho*d["cruise_mps"]**2/2
    wing = g["wing"]
    drag_area = d["width_m"]*g["height_m"]*.66 + .023*g["span_m"]**2
    cl = weight/(q*d["area_m2"]) if wing else 0.
    drag = q*d["area_m2"]*(c["cd0"]+c["k"]*cl*cl) if wing else q*drag_area
    forward = drag*d["cruise_mps"]/(1000*.79*p["efficiency"]) + (0 if wing else hover*.89)
    space = min(hypot(a["x"]-b["x"],a["y"]-b["y"]) for a,b in combinations(g["motors"][:n],2))
    warnings = []
    def warn(k, bad):
        if bad:
            warnings.append(k)
    warn("rotors", d["diameter_m"]*1.02>space)
    warn("body", d["width_m"]>.8*d["length_m"] or (wing and d["span_m"]<d["width_m"]*1.8))
    warn("loading", headroom<0)
    warn("seats", d["seats"]>0 and (d["width_m"]<.72 or d["length_m"]<1.45 + .74*((d["seats"]+1)//2)))
    warn("hover", ratio<1.12)
    warn("wing", wing and not 3 <= c["ar"] <= 22)
    warn("stall", wing and d["cruise_mps"] < 1.15*stall)
    warn("trim", wing and not .02 <= c["sm"] <= .40)
    warn("power", forward > d["motor_kw"]*(g["tilt_count"] or (1 if g["pusher"] else n)))
    return dict(geometry=g, coefficients=c, rho=rho, hover_kw=hover, hover_min=60*reserve/hover, thrust_weight=ratio,
                disk_loading=loading, cruise_kw=forward, range_km=reserve/forward*d["cruise_mps"]*3.6,
                stall_mps=stall, cruise_cl=cl if wing else None, glide=weight/drag if wing else None,
                trim_alpha_deg=((cl-c["cl0"])/c["slope"]*180/pi) if wing else None, mass_budget=estimates,
                headroom_kg=headroom, oei_ratio=ratio*(n-1)/n, drag_area_m2=drag_area, gap_m=space-d["diameter_m"],
                warnings=warnings, ready=not set(warnings).intersection({"rotors","body","seats","hover","wing","loading","stall","power"}))
