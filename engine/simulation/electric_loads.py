"""Low order force model for pre-flight comparisons. Not a rotor wake CFD solver."""
from math import atan2, pi, sin, cos, sqrt
import numpy as np


def polar(c, alpha):
    linear = c["cl0"]+c["slope"]*alpha
    limit = c["cl_max"]
    if abs(linear)<=limit:
        cl = linear
    else:
        # separated flow after the linear range
        excess = min(1., (abs(linear)-limit)/2.)
        cl = np.copysign(limit*(1-excess),linear)+excess*.75*sin(2*alpha)
    return cl,c["cd0"]+c["k"]*cl*cl+1.08*sin(alpha)**2*min(1.,max(0.,abs(linear)-limit))


def aero_loads(d, report, relative, rates, brake):
    u,v,w = relative
    g,c = report["geometry"],report["coefficients"]
    alpha = atan2(w,max(.01,u))
    density = report["rho"]
    force = -.5*density*report["drag_area_m2"]*relative*np.abs(relative)
    moment = np.zeros(3)
    lift = drag = 0.
    if g["wing"] and u>0:
        cl,cd = polar(c,alpha)
        qS = .5*density*(u*u+w*w)*d["area_m2"]
        lift = cl*qS
        drag = (cd+.18*brake)*qS
        ca,sa = cos(alpha),sin(alpha)
        force[0], force[2] = lift*sa-drag*ca,-lift*ca-drag*sa
        # A vertical climb over a nearly stationary wing does not energise the fin.
        # Use chordwise dynamic pressure for sideslip, roll and yaw derivatives.
        q_forward = .5*density*u*u*d["area_m2"]
        force[1] -= .30*q_forward*atan2(v,max(u,1.))
        # Pitch stability derivative and yaw/roll damping from the wing and tail
        span,chord = d["span_m"],g["chord_m"]
        reduced = .5/max(3.,u)
        moment[0] = -q_forward*span*(.26*rates[0]*span*reduced+.012*d["dihedral_deg"]*atan2(v,u))
        moment[1] = qS*chord*(-.018-c["sm"]*cl-3.7*rates[1]*chord*reduced)
        moment[2] = q_forward*span*d["fin_ratio"]*(.54*atan2(v,u)-1.1*rates[2]*span*reduced)
    return force,moment,lift,drag,alpha


def power(d, rho, spec, thrust, axial):
    # Positive axial speed reduces induced velocity, adds work against the freestream.
    induced = np.sqrt(thrust/(2*rho*spec["area"])+.25*axial**2)-.5*axial
    shaft = thrust*(induced/spec["figure"]+axial/.82)
    electric = shaft/spec["efficiency"]
    return electric,induced


def available(spec, axial, rho):
    # Two Newton corrections to the inverse actuator disk power relation.
    a = 1/(2*rho*spec["area"])
    t = np.full_like(axial,spec["thrust_n"])
    for _ in range(3):
        root = np.sqrt(a*t+.25*axial*axial)
        v = (root-.5*axial)/spec["figure"]+axial/.82
        t -= (v*t-spec["watts"]*spec["efficiency"])/(v+.5*t*a/(root*spec["figure"]))
    return np.maximum(0.,t)


def sweep(d, report, speed, alpha):
    c = report["coefficients"]
    area = d["area_m2"]
    pressure = .5*report["rho"]*speed**2
    def at(a):
        cl,cd = polar(c,a*pi/180) if area else (0.,0.)
        return dict(alpha=a,cl=cl,cd=cd,lift_n=pressure*area*cl,
                    drag_n=pressure*(area*cd if area else report["drag_area_m2"]))
    section = at(alpha)
    # Elliptic spanload normalized by the integral of sqrt(1-x²) on [-1,1].
    return dict(speed=speed, dynamic_pa=pressure, **section, polar=[at(a) for a in range(-12,23)],
                spanload=[dict(y=d["span_m"]*i/40, newton_m=4*section["lift_n"]/(pi*d["span_m"])*sqrt(1-(i/20)**2))
                          for i in range(-20,21)] if area else [],
                induced_mps=sqrt(report["disk_loading"]/(2*report["rho"])))
