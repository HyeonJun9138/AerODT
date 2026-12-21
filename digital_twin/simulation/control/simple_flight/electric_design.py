"""Velocity/attitude cascade and geometry-dependent mixer for electric design studies.

Aircraft axes are forward, right, down. Mixer rows use forward force, upward force,
roll, pitch, yaw. The existing bounded SimpleFlight solver enforces a lost drive.
"""
import math
import numpy as np
from .wls_allocation import allocate


def clip(x, limit):
    return min(limit,max(-limit,x))


def wrap(x):
    return (x+math.pi)%(2*math.pi)-math.pi


def smooth(x):
    x = max(0., min(1.,x))
    return x*x*(3.-2.*x)


def tune(d, inertia):
    # Match a damped second order response. Inertia multiplies angular acceleration
    # before allocation. Keep crossover below the identified motor lag bandwidth.
    lag = min(.15, .027+.035*d["diameter_m"])
    omega = d["response"]*min(10., .72/lag)
    w = np.array([omega, .93*omega, .61*omega])
    return dict(kp=(inertia*w*w).tolist(), kd=(2*d["damping"]*inertia*w).tolist(),
                omega=omega, lag_s=lag, velocity_gain=d["velocity_gain"])


class DesignController:
    def __init__(self, d, report, heading):
        self.d, self.r = d,report
        g = report["geometry"]
        self.g, self.c = g, report["coefficients"]
        self.weight = 9.80665*d["mtow_kg"]
        self.yaw = heading
        self.trim = 0.
        self.command_roll = self.command_pitch = 0.
        self.gains = tune(d,np.array(g["inertia"]))
        self.kp = np.array(self.gains["kp"])
        self.kd = np.array(self.gains["kd"])
        self.n = len(g["motors"])
        self.axes = np.array([[p["x"]-g["cg_m"],p["y"],-p["z"],p["spin"]*.024*d["diameter_m"]]
                              for p in g["motors"]]).T
        self.up = np.ones(self.n)
        self.fwd = np.zeros(self.n)
        if g["pusher"]:
            self.fwd[-1],self.up[-1] = 1,0
        self.minimum = np.zeros(self.n)
        self.scale = np.array([1.,1.,2./d["span_m"],2./max(d["length_m"],.32*d["span_m"]),3./d["span_m"]])
        self.effect = np.zeros((5,self.n))
        self.weights = np.array([1.5,9.,10.,10.,2.])
        self.last = self.active = None

    def steer(self, dt, command, angles, rates, velocity, airspeed, rho, load, aero, tilt, *, wind_down=0.):
        roll,pitch,yaw = angles
        north,east,climb,yaw_command = command
        # Do not wind up a heading demand when the available reaction torque is exhausted.
        self.yaw = wrap(yaw+clip(wrap(self.yaw-yaw)+math.radians(yaw_command)*dt,.34))
        gain = self.gains["velocity_gain"]
        cy,sy = math.cos(yaw),math.sin(yaw)
        dvn,dve = north-velocity[0],east-velocity[1]
        ax = clip(gain*(cy*dvn+sy*dve), 3.8)
        ay = clip(gain*(cy*dve-sy*dvn), 4.1)
        dz = climb+velocity[2]
        self.trim = clip(self.trim+dz*dt*.62,1.6)
        az = clip(2.05*gain*dz+self.trim,5.2)
        g,d,c = self.g,self.d,self.c
        mass = d["mtow_kg"]
        up = self.weight+az*mass
        desired_roll = clip(math.atan2(ay-aero[1]/mass,9.81),.42)
        forward = ax*mass-aero[0]
        desired_pitch = clip(-math.atan2(forward, max(up,.5*self.weight)),.55)
        wing_mix = 0.
        if g["wing"]:
            qS = .5*rho*max(airspeed,0.)**2*d["area_m2"]
            # Keep vertical authority until the wing has a margin above stall.
            wing_mix = smooth((airspeed/self.r["stall_mps"]-.60)/.80)
            # Adjust AoA as the wing takes load, leaving the rest to the rotors.
            cl = min(.84*c["cl_max"],max(0.,up*wing_mix/max(qS,.01)/max(.82,math.cos(roll))))
            # Incidence follows the air mass. Altitude feedback above
            # stays ground-referenced, even in a sustained updraft.
            flight_angle = math.atan2(wind_down-velocity[2],max(5.,airspeed))
            pitch_trim = (cl-c["cl0"])/c["slope"]+flight_angle
            brake = min(.40,max(0.,-forward/self.weight))
            desired_pitch = (1-wing_mix)*brake+wing_mix*clip(pitch_trim,.25)
        slew = min(1.,dt/(self.gains["lag_s"]*1.35))
        self.command_roll += clip((desired_roll-self.command_roll)*slew,dt*1.15)
        self.command_pitch += clip((desired_pitch-self.command_pitch)*slew,dt*.94)
        pitch_err = self.command_pitch-pitch
        target_moment = self.kp*[self.command_roll-roll,pitch_err,wrap(self.yaw-yaw)]-self.kd*rates
        target_moment[2] += self.kd[2]*math.radians(yaw_command)
        torque = target_moment-load
        # aerodynamic servo limits are finite and scale with dynamic pressure
        authority = max(0.,airspeed)**2*.5*rho*d["area_m2"]
        limits = authority*np.array([.095*d["span_m"],1.04*d["tail_ratio"]*g["tail_arm_m"],.047*d["span_m"]])
        x = max(0.,forward*math.cos(pitch)+(up+aero[2])*math.sin(pitch))
        vertical = max(0.,((up+aero[2])*math.cos(pitch)-forward*math.sin(pitch))/max(.72,math.cos(roll)))
        if g["tilt_count"]:
            supported = max(vertical,up*(1-wing_mix))
            target = math.atan2(x, supported*(g["tilt_count"]/g["lift_count"]))
            target = min(target,math.radians(46.+44.*smooth((airspeed/self.r["stall_mps"]-.92)/.40)))
            if forward < 0:
                target = 0.
            tilt += clip(target-tilt,math.radians(d["tilt_rate"])*dt)
        self.servo_request, self.limits = torque,limits
        # Reserve elevator authority for the thrust line above the centre of mass.
        trim = np.array([0.,(self.axes[2,-1] if g["pusher"] else self.axes[2,0])*x,0.])
        residual = torque - np.clip(torque-trim,-limits,limits)
        return tilt, np.array([x,vertical,*residual])

    def mix(self, tilt, goal, upper):
        n = self.g["tilt_count"]
        if n:
            self.fwd[:n] = math.sin(tilt)
            self.up[:n] = math.cos(tilt)
        x,y,z,spin = self.axes
        forward,up = self.fwd,self.up
        b = self.effect
        b[0],b[1] = forward,up
        b[2] = -y*up+spin*forward
        b[3] = x*up+z*forward
        b[4] = -y*forward-spin*up
        target = goal*self.scale
        pref = goal[1]*up/self.g["lift_count"]+goal[0]*forward/max(n,1)
        u,active,ok = allocate(b*self.scale[:,None],target,self.minimum,upper,pref,
                               wrench_weights=self.weights,start=self.last,working=self.active,gamma=120.)
        self.last,self.active = (u,active) if ok else (None,None)
        return u
