"""Local DESAIN adapter. Runs in the operator's isolated ML interpreter, never in the web process."""
import json
import math
from pathlib import Path
import re
import sys

# A cabin with a slim tail, as shares of its length and of its largest radius: the body of the KP-2A that DESAIN keeps.
BODY = ((0., 0.), (.05, .64), (.1, .84), (.15, .94), (.2, .985), (.25, 1.), (.5, 1.), (.55, .99), (.6, .955), (.65, .9),
        (.7, .79), (.75, .65), (.8, .49), (.85, .345), (.9, .25), (.95, .196), (1., .177))


def input_files(d, r, folder):
    n, b, s, L = d["mtow_kg"], d["span_m"], d["area_m2"], d["length_m"]
    g = r["geometry"]
    cg = L*d["cg_pct"]/100
    wing = L*d["wing_pct"]/100
    chord = s/b
    tail = d["tail_ratio"]*s
    hs = math.sqrt(tail*4.1)
    vs = math.sqrt(d["fin_ratio"]*s*1.5)
    cfg = dict(name="Electric", short="E", avl="study.avl", fuselage=[0.,L,d["width_m"]],
               mass=dict(total=n,cg=[cg,0.,0.],inertia=g["inertia"]),
               flight=dict(rho=r["rho"],a=340.,v_cruise=d["cruise_mps"],cd0=r["coefficients"]["cd0"]),
               pitch_control="elevator",stall=dict(surfaces=["Wing"],clmax_2d=1.56),
               control=dict(roll=dict(control="aileron",max_deg=20.,pb2v_min=.07),
                            yaw=dict(control="rudder",max_deg=25.,beta_deg=11.5),pitch=dict(max_deg=25.)),
               components=[],variables=[])
    lines = ["Electric","0.0","0 0 0.0",f"{s} {chord} {b}",f"{cg} 0 0",str(cfg["flight"]["cd0"])]
    def surface(name,span,mac,x,z,inc,sweep,control):
        vertical = name=="Vtail"
        lines.extend(["SURFACE",name,"8 1.0 16 -1.5"])
        if not vertical:
            lines.extend(["YDUPLICATE","0.0"])
        for f in ([0.,.55,1.] if name=="Wing" else [0.,1.]):
            c = mac*(1.28-.56*f)
            xle = x+f*span*math.tan(math.radians(sweep))-.25*c
            y = 0. if vertical else f*span
            height = z+(f*span if vertical else y*math.tan(math.radians(d["dihedral_deg"])) if name=="Wing" else 0.)
            lines.extend(["SECTION",f"{xle:.6f} {y:.6f} {height:.6f} {c:.6f} {inc:.4f}","NACA",
                          "2412" if name=="Wing" else "0012"])
            if f or name!="Wing":
                lines.extend(["CONTROL",f"{control} 1.0 0.7 0 0 0 {-1 if name=='Wing' else 1}"])
        frac = {"Wing":.11,"Htail":.02,"Vtail":.014}[name]
        cfg["components"].append(dict(name=name,surface=name,mass=frac*n,cg=[x,0,z],ar_exp=.5))
    surface("Wing", b/2,chord,wing,g["wing_z_m"],d["incidence_deg"],d["sweep_deg"],"aileron")
    surface("Htail",hs/2,tail/hs,.89*L,.21*g["height_m"],0.,8.,"elevator")
    surface("Vtail",vs,d["fin_ratio"]*s/vs,.82*L,.15*g["height_m"],0.,24.,"rudder")
    cfg["components"].append(dict(name="battery",mass=min(n*.36,d["battery_kwh"]/.245),cg=[cg,0.,0.]))
    # Policy ordering stays fixed. Freeze degrees of freedom that the studio cannot round-trip.
    var = {"wing_area":("Wing","scale_area",.13),"wing_ar":("Wing","scale_ar",.10),
           "wing_sweep":("Wing","sweep",4.),"wing_x":("Wing","translate_x",L*.05),
           "wing_inc":("Wing","incidence",2.),"ht_area":("Htail","scale_area",.19),
           "vt_area":("Vtail","scale_area",.24),"batt_x":(None,"move_mass",L*.05),
           "wing_dih":("Wing","dihedral",3.)}
    for key in ("wing_area wing_ar wing_taper wing_dih wing_sweep wing_x wing_inc wing_tw "
                "ht_area ht_ar ht_taper ht_sweep ht_inc ht_x ht_z vt_area vt_ar vt_taper vt_sweep vt_x "
                "vt_cant ail_cr elev_cr rud_cr batt_x").split():
        v = dict(name=key,type="none")
        if key in var:
            surf,kind,width = var[key]
            v.update(type=kind,min=-width,max=width)
            if surf:
                v.update(surface=surf,about=.25)
            else:
                v["component"]="battery"
        cfg["variables"].append(v)
    (folder/"study.avl").write_text("\n".join(lines)+"\n",encoding="ascii")
    (folder/"config.json").write_text(json.dumps(cfg),encoding="utf8")


def cross_flow(fineness):
    """What a body of this length to diameter keeps of the cross flow of an endless one: k2 - k1 of an ellipsoid, Munk 1924.
    A ball keeps nothing; a body as short as that counts as one a little longer."""
    e = math.sqrt(1-1/max(fineness,1.05)**2)
    log = math.log((1+e)/(1-e))
    along = 2*(1-e*e)/e**3*(log/2-e)
    across = 1/e**2-(1-e*e)/(2*e**3)*log
    return across/(2-across)-along/(2-along)


def body_outline(d, r):
    """AVL's BFIL: from the tail over the top to the nose and back below. AVL counts with slender bodies, so the cross section
    is reduced by what a short one loses."""
    length, diameter = d["length_m"], math.sqrt(d["width_m"]*r["geometry"]["height_m"])
    radius = diameter/2*math.sqrt(cross_flow(length/diameter))
    points = [(x*length, share*radius) for x,share in BODY]
    rows = [(x,z) for x,z in reversed(points)]+[(x,-z) for x,z in points[1:]]
    return "body\n"+"".join(f"{x:.6f} {z:.6f}\n" for x,z in rows)


def lattice(body, root, folder):
    """All AVL says about wing, tail and body in balance at the cruise speed. None when it finds no balance, or one whose
    numbers its table has no room for."""
    sys.path.insert(0,str(root))
    from acgen import Aircraft
    d,r = body["design"],body["report"]
    input_files(d,r,folder)
    text = (folder/"study.avl").read_text(encoding="ascii")
    (folder/"study.avl").write_text(text.replace("SURFACE\n","BODY\nBody\n28 1.0\nBFIL\nbody.dat\nSURFACE\n",1),encoding="ascii")
    aircraft = Aircraft(str(folder))
    sections,hinges,shift = aircraft.geometry([0.]*len(aircraft.names))
    mass = aircraft.mass_model(sections,shift)
    flight = folder/"flight"
    flight.mkdir()
    (flight/"body.dat").write_text(body_outline(d,r),encoding="ascii")
    found = aircraft.run_avl(str(flight),aircraft.avl_text(sections,hinges,mass["cg"]),mass,aircraft.v_cruise,False)
    if found is None:
        return None
    printed = (flight/"st.txt").read_text()
    def value(name):
        return float(re.search(rf"(?<![\w']){name}\s*=\s*(\S+)",printed)[1])
    try:
        terms = {name:value(name) for name in ("Alpha","CLtot","elevator","CLa","e","Cma","CYb","Clb","Cnb","Clp","Cnp","Cmq","Clr","Cnr")}
        terms.update(Cld_aileron=value("Cld01"),Cmd_elevator=value("Cmd02"),Cnd_rudder=value("Cnd03"))
    except ValueError:            # stars instead of a number: a body many times longer than the wing is deep
        return None
    def mode(name):
        # DESAIN writes a frequency of zero when a mode has fallen apart into two that do not swing.
        damping,frequency = float(found[name+"_z"]),float(found[name+"_w"])
        return dict(damping=damping,frequency_radps=frequency) if frequency else None
    modes = dict(short_period=mode("sp"),phugoid=mode("ph"),dutch_roll=mode("dr"),
                 roll_s=None if found["coupled"] else float(found["roll_tau"]),
                 spiral_per_s=None if found["coupled"] else float(found["spiral"]))
    return dict(terms=terms,modes=modes)


def mark(candidate):
    # Stream only the candidate and scalar scores. Solver logs and working files
    # never pass through the web connection.
    with Path("completed").open("ab") as record:
        record.write((json.dumps(candidate,allow_nan=False,default=float)+"\n").encode())


def run(body,root,folder):
    sys.path.insert(0,str(root))
    from uni_env import UniEnv, load_policy
    d,r = body["design"],body["report"]
    input_files(d,r,folder)
    env = UniEnv(str(folder),general=True,soft=True)
    try:
        obs,_ = env.reset()
        policy = load_policy(str(root/"final_model/desain_ai.zip")) if body["optimize"] else None
        candidates = []
        for step in range(11):
            a = env.res
            if "cruise" not in a:
                break
            cruise,low = a["cruise"],a["low"]
            record = dict(step=step,score=float(a["J"]),feasible=bool(a["feasible"]),
                          ld=float(cruise["ld"]), margin=float(cruise["sm"]),vs=float(a["vs"]),
                          alpha=float(cruise["alpha"]),elevator=float(low["de"]),
                          lon=float(cruise["lon_max"]),lat=float(cruise["lat_max"]),
                          unmet=[k for k,v in a["margins"].items() if v<0])
            surf,mm = env.ev.last
            from acgen import area_centroid
            sections = surf["Wing"]
            s = 2*area_centroid(sections)[0]
            b = 2*sections[-1,1]
            quarter = sections[:,0]+.25*sections[:,3]
            proposal = dict(d,area_m2=s,span_m=b,wing_pct=100*quarter[0]/d["length_m"],
                            cg_pct=100*mm["cg"][0]/d["length_m"],incidence_deg=sections[0,4],
                            tail_ratio=2*area_centroid(surf["Htail"])[0]/s,fin_ratio=area_centroid(surf["Vtail"])[0]/s,
                            dihedral_deg=math.degrees(math.atan2(sections[-1,2]-sections[0,2],b/2)),
                            sweep_deg=math.degrees(math.atan2(quarter[-1]-quarter[0],b/2)))
            candidates.append(dict(metrics=record,design=proposal))
            if body.get('report_progress'):
                mark(candidates[-1])
            if not policy or step==10:
                break
            action,_ = policy.predict(obs,deterministic=True)
            obs,_,_,_,_ = env.step(action)
        return candidates
    finally:
        env.close()


if __name__=="__main__":
    request=json.load(sys.stdin)
    root=Path(sys.argv[1])
    if request.get("lattice"):
        result=lattice(request,root,Path.cwd())
    elif "verify" in request:
        result=[]
        for j,case in enumerate(request["verify"]):
            work=Path.cwd()/("check_%02d"%j)
            work.mkdir()
            checked=run(case,root,work)
            result.append(checked[0]["metrics"] if checked else None)
            if request.get('report_progress'):
                mark(dict(design=case["design"],metrics=result[-1]))
    else:
        result=run(request,root,Path.cwd())
    Path("answer.json").write_text(json.dumps(result,allow_nan=False,default=float),encoding="utf8")
