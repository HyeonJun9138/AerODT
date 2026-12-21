"""Deterministic six-degree-of-freedom design runtime, quaternion body to NED.

Independent of the compiled aircraft. Receives velocity demands, no geographic state
or stored plans. Mass and the diagonal inertia stay constant within a test.
"""
from math import asin, atan2, cos, degrees, exp, hypot, radians, sin, sqrt
import numpy as np
from digital_twin.model_library.packages.electric_lab.design import G, RHO, power_limits, report
from digital_twin.simulation.electric_loads import aero_loads, available, power
from digital_twin.simulation.control.simple_flight.electric_design import DesignController


def attitude(q):
    w,x,y,z = q
    return np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+w*y)],
                     [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],
                     [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])


def euler(r):
    return atan2(r[2,1],r[2,2]),asin(min(1.,max(-1.,-r[2,0]))),atan2(r[1,0],r[0,0])


class ElectricFlight:
    DT = .02

    def __init__(self, d, *, heading_deg=0., wind_ned_mps=(0.,0.,0.), rho=RHO, battery_pct=100., altitude=0.):
        self.d = d
        self.r = report(d,rho)
        self.g = self.r["geometry"]
        self.spec = power_limits(d,self.g,rho)
        self.mass = d["mtow_kg"]
        self.inertia = np.array(self.g["inertia"])
        angle = radians(heading_deg)
        self.q = np.array([cos(angle/2),0.,0.,sin(angle/2)])
        self.rates = np.zeros(3)
        self.position = np.array([0.,0.,-float(altitude)])
        self.velocity = np.zeros(3)
        self.force = np.zeros(3)
        self.torque = np.zeros(3)
        self.rotation = attitude(self.q)
        self.heading = angle
        self.controller = DesignController(d,self.r,angle)
        self.thrust = np.zeros(self.controller.n)
        self.induced = np.zeros_like(self.thrust)
        self.set_wind(wind_ned_mps)
        self.tilt = self.time = self.carry = 0.
        self.soc = battery_pct
        self.kw = self.wh = self.lift = self.alpha = self.wake = self.drag = self.saturation = 0.
        self.grounded = altitude<=0.
        self.cruise = False
        self.lost = None
        self.impact = 0.
        self.aborted = None
        self.closed = False
        self.brake = 0.

    def set_cruise(self, enabled):
        self.cruise = enabled

    def set_wind(self, velocity):
        self.wind_ned_mps = tuple(float(v) for v in velocity)

    def _integrate(self, dt):
        # Translate the previous actuator wrench into earth axes. Euler rigid-body
        # equations include the gyroscopic term w x Iw. Update quaternion at mid-rate.
        a = self.rotation @ self.force/self.mass
        a[2] += G
        old_n, old_e = self.position[:2]
        self.position += (self.velocity+.5*dt*a)*dt
        self.velocity += a*dt
        ix,iy,iz = self.inertia
        p,r,s = self.rates
        gyro = ((iz-iy)*r*s,(ix-iz)*s*p,(iy-ix)*p*r)
        dr = (self.torque-gyro)/self.inertia*dt
        p,r,s = (self.rates+.5*dr)*(.5*dt)
        self.rates += dr
        w,x,y,z = self.q
        self.q += (-x*p-y*r-z*s,w*p+y*s-z*r,w*r+z*p-x*s,w*s+x*r-y*p)
        self.q /= sqrt(self.q@self.q)
        self.rotation = attitude(self.q)
        self.heading = atan2(self.rotation[1,0],self.rotation[0,0])
        if self.position[2]>=0.:
            if not self.grounded:
                self.impact = max(0.,self.velocity[2])
            else:
                self.position[:2] = old_n,old_e
            self.position[2] = 0.
            self.velocity.fill(0)
            self.rates.fill(0)
            self.q[:] = cos(self.heading/2),0.,0.,sin(self.heading/2)
            self.rotation = attitude(self.q)
            self.controller.yaw = self.heading
            self.grounded = True
        else:
            self.grounded = False

    def advance(self, dt, command):
        self.time += dt
        self._integrate(dt)
        angles = euler(self.rotation)
        if max(abs(angles[0]),abs(angles[1]))>radians(70.) or self.rates@self.rates>18**2 or not np.isfinite(self.q).all():
            self.aborted = "attitude"
            return
        if self.grounded and command[2]<=0:
            self.force.fill(0)
            self.torque.fill(0)
            self.thrust.fill(0)
            self.induced.fill(0)
            self.controller.trim = self.kw = self.wake = 0.
            self.lift = self.drag = self.alpha = self.saturation = 0.
            self.tilt = max(0.,self.tilt-dt*radians(self.d["tilt_rate"]))
            return
        rho = self.r["rho"]
        air = self.rotation.T@(self.velocity-self.wind_ned_mps)
        u = air[0]
        # Horizontal velocity commands are ground-referenced. Headwind
        # raises dynamic pressure, but does not count as overspeed.
        excess = ((self.velocity[0]-command[0])*cos(self.heading)
                  +(self.velocity[1]-command[1])*sin(self.heading))
        self.brake += (min(1.,max(0.,(excess-1.)/6.))-self.brake)*min(1.,dt*3.)
        aero,moment,self.lift,self.drag,self.alpha = aero_loads(self.d,self.r,air,self.rates,self.brake)
        ctrl = self.controller
        # Remove body pitch/roll from force feedback to get a horizontal heading frame.
        f = self.rotation@aero
        ax = cos(self.heading)*f[0]+sin(self.heading)*f[1]
        # Banking turns both the wing lift and propulsive lift. Feed forward the
        # sideslip force only. Subtracting banked lift again halves roll authority.
        ay = cos(angles[0])*aero[1]
        self.tilt,goal = ctrl.steer(dt,command,angles,self.rates,self.velocity,u,rho,moment,
                                   (ax,ay,f[2]),self.tilt,wind_down=self.wind_ned_mps[2])
        axial = np.maximum(0.,u*ctrl.fwd-air[2]*ctrl.up)
        upper = available(self.spec,axial,rho)
        if self.lost is not None:
            upper[self.lost] = 0.
            self.thrust[self.lost] = 0.
        if self.soc<=0:
            upper.fill(0.)
            self.thrust.fill(0.)
            self.induced.fill(0.)
            self.aborted = "battery"
            return
        req = ctrl.mix(self.tilt, goal, upper)
        self.thrust += (req-self.thrust)*(1-exp(-dt/ctrl.gains["lag_s"]))
        self.thrust = np.minimum(self.thrust,upper)
        wrench = ctrl.effect@self.thrust
        surfaces = np.clip(ctrl.servo_request-wrench[2:],-ctrl.limits,ctrl.limits)
        self.force = aero+[wrench[0],0.,-wrench[1]]
        self.torque = moment+surfaces+wrench[2:]
        watts,induced = power(self.d,rho,self.spec,self.thrust,axial)
        self.induced = induced
        self.kw = float(watts.sum()*.001)
        self.saturation = float(max(watts)/self.spec["watts"])
        self.wake = float(induced[:self.g["lift_count"]].mean())
        self.wh += self.kw*dt/3.6
        self.soc = max(0.,self.soc-self.kw*dt/(36*self.d["battery_kwh"]))

    def step(self, north_mps, east_mps, climb_mps, yaw_rate_deg_s, elapsed_s):
        if self.closed:
            raise ValueError("종료한 시험입니다.")
        if not 0<=elapsed_s<=2:
            raise ValueError("시간 간격이 올바르지 않습니다.")
        self.carry += elapsed_s
        command = (north_mps,east_mps,climb_mps,yaw_rate_deg_s)
        while self.carry+1e-10>=self.DT and not self.aborted:
            if self.cruise:
                v = self.d["cruise_mps"]
                command = (v*cos(self.heading),v*sin(self.heading),climb_mps,yaw_rate_deg_s)
            self.advance(self.DT,command)
            self.carry -= self.DT
        return self.observe()

    def observe(self):
        roll,pitch,yaw = euler(self.rotation)
        n,e,h = self.position.tolist()
        u,v,w = self.velocity.tolist()
        tip = min(192.,122.+2*self.d["diameter_m"])
        rpm = (np.sqrt(self.thrust/self.spec["thrust_n"])*(60*tip/(3.141593*self.d["diameter_m"]))).tolist()
        regime = "hover"
        if self.g["wing"] and (self.tilt>.05 or hypot(u,v)>self.r["stall_mps"]*.65):
            regime = "cruise" if self.lift>.85*self.mass*G else "transition"
        return dict(time_s=round(self.time,5),north_m=n,east_m=e,altitude_m=-h,north_mps=u,east_mps=v,climb_mps=-w,
                    speed_mps=hypot(u,v),roll_deg=degrees(roll),pitch_deg=degrees(pitch),heading_deg=degrees(yaw)%360,
                    grounded=bool(self.grounded),front_tilt_deg=90-degrees(self.tilt),tilt_deg=degrees(self.tilt),
                    rotors_rpm=rpm,flight_regime=regime,wing_lift_n=float(self.lift),drag_n=float(self.drag),
                    alpha_deg=degrees(self.alpha) if hypot(u,v)>2. else 0.,battery_pct=float(self.soc),power_kw=self.kw,energy_wh=self.wh,
                    downwash_mps=self.wake,saturation=self.saturation,failed_motor=self.lost,aborted=self.aborted,
                    impact_mps=float(self.impact),sensors={})

    def close(self):
        self.closed = True
