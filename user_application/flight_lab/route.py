"""Fly a single saved design through the existing AAM corridor.

The corridor supplies *demands*. Only measured 6-DOF positions, attitudes, rotor speeds and
energy are written to airborne frames. Taxi and charge retain the deck's planned ground motion.
"""
from bisect import bisect_right
from collections import Counter
from math import atan2, cos, degrees, hypot, pi, radians, sin, sqrt
from digital_twin.model_library.packages.electric_lab.design import G, power_limits, report
from digital_twin.runtime.electric_lab.motion import ElectricFlight
from digital_twin.simulation import flight_simulation as playback


def _limit(a, low, high):
    return min(high,max(low,a))


def _turn(a):
    return (a+180.)%360.-180.


class Corridor:
    def __init__(self, legs, stall=None):
        self.start, self.end = legs[1], legs[-3]
        self.lon, self.lat = self.start["path"][0][:2]
        self.scale = 111320.*cos(radians(self.lat))
        self.nodes, self.marks, self.stations = [], [], {}
        self.corners = []
        station = 0.
        for j,leg in enumerate(legs):
            if leg["kind"] != "air":
                continue
            begin = station
            for lon,lat,h,datum in leg["path"]:
                n,e = 111320.*(lat-self.lat), self.scale*(lon-self.lon)
                if self.nodes:
                    dn = n-self.nodes[-1][0]
                    de = e-self.nodes[-1][1]
                    length = hypot(dn,de)
                    if length<.02:
                        continue
                    course = degrees(atan2(de,dn))
                    if len(self.nodes)>1:
                        angle = abs(_turn(course-self.nodes[-1][4]))
                        # Keep enough space to meet the next waypoint and limit bank demand.
                        if angle>3:
                            limit = sqrt(2.8 * min(1500.,100/max(.05,1-cos(radians(angle)))))
                            self.corners.append((station, min(limit,46.) if angle<90 else 8.))
                    self.nodes[-1][4:] = [course,j,leg["speed_mps"]]
                    station += length
                self.nodes.append([n,e,h,datum,0.,j,leg["speed_mps"]])
                self.marks.append(station)
            self.stations[j] = (begin,station)
        if len(self.nodes)<2:
            raise ValueError("route: 공중 경로가 너무 짧습니다.")
        for i,node in enumerate(self.nodes[:-1]):
            slope = (self.nodes[i+1][2]-node[2])/(self.marks[i+1]-self.marks[i])
            # A steep descent near stall can accelerate a gliding wing through the pad.
            # Brake on the preceding segment, then make the approach lift-borne.
            if slope < -.12 and stall:
                node[6] = min(node[6],.56*stall)
                self.corners.append((self.marks[i],node[6]))
        self.corners.sort()
        self.length = station
        self.segment = 0
        self.s = 0.
        self.cross = 0.
        self.index = 1
        self.legs = legs
        self.last = len(legs)-3
        # Station is measured in our local tangent plane. Playback and the ground
        # legs use the plan's geodesic metric. Keep a continuous odometer on both.
        self.air_distance = sum(leg["distance_m"] for leg in legs if leg["kind"]=="air")
        self.fraction = 0.

    def locate(self, n,e):
        k = self.segment
        # Restrict matching to the current and adjacent line to avoid jumping at crossings.
        best = None
        for i in range(k,min(len(self.nodes)-1,k+2)):
            a,b = self.nodes[i:i+2]
            length = self.marks[i+1]-self.marks[i]
            dn,de = (b[0]-a[0])/length, (b[1]-a[1])/length
            s = _limit((n-a[0])*dn+(e-a[1])*de,0.,length)
            err = hypot(n-a[0]-s*dn,e-a[1]-s*de)
            choice = (err,-i,self.marks[i]+s)
            if best is None or choice<best:
                best = choice
        err,negative,at = best
        self.s = max(self.s,at)
        self.segment = -negative
        self.cross = err

    def point(self, station):
        i = min(len(self.nodes)-2,bisect_right(self.marks,station)-1)
        a,b = self.nodes[i:i+2]
        pct = _limit((station-self.marks[i])/(self.marks[i+1]-self.marks[i]),0.,1.)
        return (a[0]+(b[0]-a[0])*pct, a[1]+(b[1]-a[1])*pct, a[2]+(b[2]-a[2])*pct, a[3])

    def guide(self, s):
        n,e,h,speed = s["north_m"],s["east_m"],s["altitude_m"],s["speed_mps"]
        goal_n,goal_e,final_h = self.nodes[-1][:3]
        remain = hypot(n-goal_n,e-goal_e)
        if self.index==1 and h>self.nodes[0][2]-.35:
            self.index = 2
        if self.index==1:
            target = self.nodes[0][2]
            self.fraction = _limit(h/max(.1,target),0.,1.)
            return (-.48*n,-.48*e,min(self.start["speed_mps"], max(.28,(target-h)*.85)),0.)
        if self.index == self.last or (self.s>=self.length-2 and remain<.8 and speed<.6 and abs(h-final_h)<.6):
            self.index = self.last
            self.fraction = _limit(1.-h/max(.1,final_h),0.,1.)
            return (.48*(goal_n-n),.48*(goal_e-e),-min(self.end["speed_mps"],.23+h*.7),0.)
        self.locate(n,e)
        a = self.nodes[self.segment]
        self.index = a[5]
        begin,end = self.stations[self.index]
        self.fraction = _limit((self.s-begin)/max(.01,end-begin),0.,1.)
        distance = self.length-self.s
        look = min(150.,max(18.,speed*3.5))
        target_n,target_e,_,_ = self.point(self.s+look)
        bearing = degrees(atan2(target_e-e,target_n-n))
        v = min(a[6],sqrt(max(0.,2.*1.36*max(0.,distance-12.))))
        for location,limit in self.corners:
            if location-self.s > 2500:
                break
            if location >= self.s-look:
                v = min(v,sqrt(limit**2 + 2*1.58*max(0.,location-self.s-look)))
        h0 = self.point(self.s)[2]
        slope = (self.point(self.s+max(speed,5.))[2]-h0)/max(speed,5.)
        if abs(slope)>.001:
            v = min(v,(4. if slope>0 else 3.5)/abs(slope))
        climb = _limit((h0-h)*.76+speed*slope,-4.,4.6)
        delta = _turn(bearing-s["heading_deg"])
        turn = min(14.,degrees(2.85/max(4.,speed)))
        yaw = _limit(delta*.95,-turn,turn)
        v *= max(.32,cos(radians(delta)))
        v = min(speed+1.65,v)
        if distance < 28.:
            crawl = min(.43, 5./max(1.,remain))
            return ((goal_n-n)*crawl,(goal_e-e)*crawl,_limit((final_h-h)*.8,-3.4,3.),0.)
        return v*cos(radians(bearing)),v*sin(radians(bearing)),climb,yaw

    def sample(self, s, at):
        leg = self.legs[self.index]
        f = self.fraction
        altitude = s["altitude_m"]
        target = (leg["path"][0][2]*(1.-f)+leg["path"][-1][2]*f if leg["kind"]=="vertical"
                  else self.point(self.s)[2])
        m = s["flight_regime"]
        rpm = s["rotors_rpm"]
        return dict(t=round(at,3),leg=self.index,f=round(f,6),stage=leg["stage"],kind=leg["kind"],
                    mode={"hover":"multirotor","cruise":"fixed_wing","transition":"transition"}[m],
                    latitude=round(self.lat+s["north_m"]/111320.,8),longitude=round(self.lon+s["east_m"]/self.scale,8),
                    altitude_m=round(altitude,3), physics_altitude_m=round(altitude,3), planned_altitude_m=round(target,3),
                    height_error_m=round(altitude-target,3),cross_track_m=round(self.cross,3),
                    datum=leg["path"][0][3] if leg["kind"]=="vertical" else self.point(self.s)[3],
                    heading_deg=round(s["heading_deg"],3), roll_deg=round(s["roll_deg"],3),
                    pitch_deg=round(s["pitch_deg"],3), tilt_deg=round(s["tilt_deg"],3),
                    speed_mps=round(hypot(s["speed_mps"],s["climb_mps"]),3),climb_mps=round(s["climb_mps"],3),
                    power_kw=round(s["power_kw"],5), battery_pct=round(s["battery_pct"],4),
                    rotor_radps=round(max(rpm)*pi/30.,3),rotors_rpm=[round(x,1) for x in rpm],
                    distance_done_m=round(self.legs[0]["distance_m"]+self.air_distance*(
                        1. if self.index==self.last else self.s/self.length),2),engine="electric_6dof")


def _ground(plan,start,end,rate,heading=0.):
    rows = []
    t = start
    while t<end-.00051:
        state = playback.state_at(plan,t,heading)
        heading = state["heading_deg"]
        rows.append(dict(state,engine="kinematic"))
        t += 1./rate
    return rows


def _align_taxi(states, endpoint, direction):
    """Align the ground animation at the pad without altering the measured heading."""
    for row in states:
        dt = direction*(row["t"]-endpoint["t"])
        if dt>=6.:
            break
        f = _limit(dt/6.,0.,1.)
        fly = endpoint["heading_deg"]
        row["heading_deg"] = round((fly+_turn(row["heading_deg"]-fly)*f*f*(3.-2.*f))%360.,3)


def _retime(plan, measured, *, preview=False):
    legs = plan["legs"]
    total = plan["totals"]
    aircraft = plan["aircraft"]
    capacity = aircraft["battery_capacity_kwh"]
    elapsed = legs[0]["end_s"]
    battery = legs[0]["battery_end_pct"]
    for i,leg in enumerate(legs[1:],1):
        leg.update(start_s=elapsed,battery_start_pct=battery)
        if i in measured:
            end,charge = measured[i]
            leg.update(duration_s=round(end-elapsed,3),energy_kwh=round((battery-charge)*capacity/100.,6))
            battery,elapsed = charge,end
        elif leg["stage"]=="charge":
            wanted = max(battery,plan["request"]["charge_target_pct"])
            energy = (wanted-battery)*capacity/100.
            leg.update(charge_kwh=round(energy,5),energy_kwh=-round(energy,5),
                       duration_s=max(leg.get("passenger_hold_s",0.),round(3600.*energy/aircraft["charge_power_kw"],2)))
            total.update(battery_landing_pct=round(battery,3),flight_duration_s=elapsed)
            battery = wanted
            elapsed += leg["duration_s"]
        else:
            energy = aircraft["power_kw"].get(leg["stage"],0.)*leg["duration_s"]/3600.
            leg["energy_kwh"] = round(energy,6)
            battery -= energy*100./capacity
            if battery<0. and not preview:
                raise ValueError("battery: 지상 이동에 필요한 잔량이 부족합니다.")
            elapsed += leg["duration_s"]
        elapsed = round(elapsed,3)
        leg.update(battery_end_pct=round(battery,4),end_s=elapsed)
    total.update(battery_end_pct=round(battery,3),duration_s=elapsed,
                 energy_kwh=round(sum(max(0.,leg["energy_kwh"]) for leg in legs),5))


def estimate(plan, spec):
    """Fast plan-only pass using the same corner, climb and stopping limits as fly().

    Integrate the velocity demands with limited acceleration (not the rigid body) for
    a preview while editing. Reserve energy for rotor-borne portions of the corridor.
    """
    legs = plan["legs"]
    rho, wind = _atmosphere(plan)
    f = report(spec, rho)
    drive = power_limits(spec, f['geometry'], rho)
    air = Corridor(legs, f["stall_mps"])
    dt = .5
    s = dict(north_m=0., east_m=0., altitude_m=0., speed_mps=0., heading_deg=air.nodes[0][4])
    north = east = 0.
    elapsed = legs[0]["end_s"]
    energy = 0.
    soc = legs[0]["battery_end_pct"]
    mass = spec["mtow_kg"]
    capacity = spec["battery_kwh"]
    weight = mass*G
    times = {}
    for _ in range(6600):
        cn, ce, climb, yaw = air.guide(s)
        before = s["speed_mps"]
        factor = min(.65, 3.4*dt/max(.001,hypot(cn-north,ce-east)))
        north += (cn-north)*factor
        east += (ce-east)*factor
        s["north_m"] += north*dt
        s["east_m"] += east*dt
        s["speed_mps"] = hypot(north,east)
        s["heading_deg"] += yaw*dt
        s["altitude_m"] += climb*dt
        v = hypot(north-wind[0],east-wind[1])
        power = f["hover_kw"]
        if f["stall_mps"]:
            u = _limit((v/f["stall_mps"]-.58)/.65,0.,1.)
            carry = u*u*(3.-2.*u)
            qs = .5*rho*spec["area_m2"]*v*v
            cl = carry*weight/max(.01,qs)
            c = f["coefficients"]
            drag = qs*(c["cd0"]+c["k"]*cl*cl)
            power *= (1.-carry)**1.5
            work = (drag+mass*(s["speed_mps"]-before)/dt)*v
            power += max(0.,work)/710. + .0009*weight*climb
        else:
            drag = .5*rho*f["drag_area_m2"]*v*v
            forward = drag+mass*(s["speed_mps"]-before)/dt
            thrust = hypot(weight,forward)
            axial = max(0.,(v*forward+weight*climb)/thrust)
            induced = sqrt(f["disk_loading"]*thrust/(2*rho*weight)+.25*axial**2)-.5*axial
            power = thrust*(induced/drive["figure"]+axial/.82)/(1000.*drive["efficiency"])
        energy += max(0.,power)*dt/3600.
        elapsed += dt
        times[air.index] = (elapsed,soc-100.*energy/capacity)
        if air.index==air.last and s["altitude_m"]<=0:
            break
    else:
        return
    if len(times)==len(legs)-3:
        _retime(plan,times,preview=True)


def _atmosphere(plan):
    station = plan["request"].get("flight_weather") or {}
    rho = station.get("pressure_hpa",1013.25)*100/(287.05*(station.get("temperature_c",15)+273.15))
    wind = station.get("wind_north_mps",0.),station.get("wind_east_mps",0.),0.
    return rho,wind


def fly(plan, spec, rate_hz=5.):
    try:
        rate = float(rate_hz)
    except (TypeError,ValueError):
        raise ValueError("rate_hz: number expected") from None
    if not playback.RATE_RANGE_HZ[0]<=rate<=playback.RATE_RANGE_HZ[1]:
        raise ValueError("rate_hz: 1 ~ 50")
    legs = plan["legs"]
    duration = sum(l["duration_s"] for l in legs[1:-2])
    if duration>2700.:
        raise ValueError("range: 항속 거리와 배터리를 확인하거나 더 가까운 도착지를 선택하세요.")
    rho, wind = _atmosphere(plan)
    air = Corridor(legs,report(spec,rho)["stall_mps"])
    sim = ElectricFlight(spec,heading_deg=air.nodes[0][4],rho=rho,wind_ned_mps=wind,
                         battery_pct=legs[0]["battery_end_pct"])
    start = legs[0]["end_s"]
    s = sim.observe()
    next_sample = 1./rate
    rows = [air.sample(s,start)]
    measured = {}
    cutoff = min(3300.,max(duration*2.+180.,duration+500.))
    n = 0
    command = None
    while sim.time < cutoff:
        if n%5==0:
            command = air.guide(s)
        n += 1
        s = sim.step(*command,.02)
        if sim.aborted or (air.index!=1 and s["grounded"] and air.index!=air.last):
            reason = "비행 중 배터리 소진" if sim.aborted=="battery" else "자세 또는 고도 유지 실패"
            raise ValueError(f"electric_design: {reason} ({s['time_s']:.1f} s)")
        at = round(start+sim.time,3)
        measured[air.index] = (at,s["battery_pct"])
        touchdown = air.index==air.last and s["grounded"]
        if sim.time>=next_sample-1e-8 or touchdown:
            rows.append(air.sample(s,at))
            next_sample += 1./rate
        if touchdown:
            break
    else:
        raise ValueError(f"route: 경유점 도달 시간 초과 ({air.s:.1f}/{air.length:.1f} m)")
    if s["impact_mps"]>1.5:
        raise ValueError("electric_design: 접지 속도가 시험 한계를 넘었습니다.")
    _retime(plan,measured)
    before = _ground(plan,0.,start,rate)
    total = plan["totals"]["duration_s"]
    after = _ground(plan, at+1./rate,total,rate,s["heading_deg"])
    after.append(dict(playback.state_at(plan,total,s["heading_deg"]),engine="kinematic"))
    _align_taxi(reversed(before),rows[0],-1)
    _align_taxi(after,rows[-1],1)
    states = before+rows+after
    summary = dict(engine="electric_6dof",ground_engine="kinematic",rate_hz=rate,states=len(states),
                   dynamics=plan["aircraft"]["flight_model"],physics_step_s=sim.DT,physics_elapsed_s=s["time_s"],
                   planned_flight_duration_s=duration,duration_s=total,airborne_states=len(rows),
                   kinematic_states=len(before)+len(after),waypoints=plan["totals"]["waypoints"],
                   battery_start_pct=states[0]["battery_pct"],battery_end_pct=states[-1]["battery_pct"],
                   battery_min_pct=min(v["battery_pct"] for v in states),distance_m=states[-1]["distance_done_m"],
                   max_altitude_m=max(v["altitude_m"] for v in rows),max_speed_mps=max(v["speed_mps"] for v in rows),
                   max_bank_deg=max(abs(v["roll_deg"]) for v in rows),max_tilt_deg=max(v["tilt_deg"] for v in rows),
                   max_cross_track_m=max(v["cross_track_m"] for v in rows),impact_mps=s["impact_mps"],
                   touchdown_error_m=hypot(s["north_m"]-air.nodes[-1][0],s["east_m"]-air.nodes[-1][1]),
                   stage_states=dict(Counter(v["stage"] for v in states)),departure_density_kgpm3=rho)
    return dict(schema_version=1,states=states,plan=plan,summary=summary)

