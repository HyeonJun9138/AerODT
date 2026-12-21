"""Fixed-pitch rotors and their motors, every rotor of the aircraft in one numpy call.

A rotor is a uniform-inflow blade element with axial momentum theory. What changes its thrust at a given speed is
the air coming through the disc along its axis (climb, descent, the tilt of the disc in forward flight, the hub's
motion as the body turns): air from above lowers the blade angle of attack, air from below raises it. Air sliding
across the disc only adds the classical edgewise terms, small at these advance ratios: the blade sees a little more
dynamic pressure (thrust term 1/3 + mu^2/2) and a little more profile drag (power term 1 + 4.65 mu^2). Translational
lift, edgewise air lowering the induced inflow, is left out: the rotors of a dense array ingest each other's wakes in
forward flight and keep little of it, and leaving it out errs toward more power.

Dimensional form, per rotor (A disc area, V_t tip speed, V_a axial speed of the hub through the air along the thrust
axis, V_e edgewise speed, s = solidity * lift slope / 2, theta the blade angle at 75 % radius):

    T / (rho A) = 2 v (V_a + v)                                 axial momentum, v the induced velocity
    T / (rho A) = s theta (V_t^2 / 3 + V_e^2 / 2) - s/2 V_t (V_a + v)   blade element
    P = kappa v T + V_a T + rho A sigma Cd0 / 8 V_t (V_t^2 + 4.65 V_e^2)

Both thrust relations together are one quadratic in v, so thrust follows from the speed and the speed for a thrust
in closed form, with no iteration. Deep descent (the vortex ring) is outside the model: the axial speed is held
above `descent_limit_mps` (below the hover induced velocity) before the inflow is solved.
"""

from math import pi

import numpy as np

EDGEWISE_MU_CAP = 0.4  # The edgewise terms assume a turning rotor; a stopped one gets none of them.


class RotorSet:
    """Identical fixed-pitch rotors. All inputs and outputs are arrays over the rotors (or broadcast scalars)."""

    def __init__(self, *, diameter_m, solidity, lift_slope_per_rad, pitch_75_rad, profile_drag, induced_factor,
                 descent_limit_mps):
        self.radius = 0.5 * diameter_m
        self.area = pi * self.radius**2
        self.s = 0.5 * solidity * lift_slope_per_rad
        self.theta = pitch_75_rad
        self.kappa = induced_factor
        self.profile = solidity * profile_drag / 8.0
        self.descent_limit = descent_limit_mps

    def _inflow(self, tip, v_axial, v_edge):
        """K and b of the blade element relation, the axial speed it is solved with, and the induced velocity."""
        axial = np.maximum(v_axial, -self.descent_limit)
        edge2 = np.minimum(v_edge * v_edge, (EDGEWISE_MU_CAP * tip) ** 2)
        k = self.s * self.theta * (tip * tip / 3.0 + 0.5 * edge2)
        b = 0.5 * self.s * tip
        # 2 v^2 + (2 V_a + b) v + (b V_a - K) = 0; its discriminant is (2 V_a - b)^2 + 8 K >= 0.
        induced = np.maximum(0.0, 0.25 * (np.sqrt((2.0 * axial - b) ** 2 + 8.0 * k) - 2.0 * axial - b))
        return k, b, axial, edge2, induced

    def loads(self, omega, v_axial, v_edge, rho):
        """Thrust (N), shaft torque (N m), shaft power (W) and induced velocity (m/s) at rotor speeds `omega` (rad/s)."""
        tip = omega * self.radius
        k, b, axial, edge2, induced = self._inflow(tip, v_axial, v_edge)
        thrust = rho * self.area * np.maximum(0.0, k - b * (axial + induced))
        power = (self.kappa * induced + axial) * thrust + rho * self.area * self.profile * tip * (tip * tip + 4.65 * edge2)
        torque = power / np.maximum(omega, 1.0)
        return thrust, torque, power, induced

    def speed_for(self, thrust, v_axial, v_edge, rho):
        """The rotor speed (rad/s) that gives `thrust` (N) in this flow: the same two relations, solved for the speed."""
        thrust = np.maximum(thrust, 0.0)
        axial = np.maximum(v_axial, -self.descent_limit)
        loading = thrust / (rho * self.area)
        induced = np.sqrt(0.25 * axial * axial + 0.5 * loading) - 0.5 * axial
        # a V_t^2 - b V_t + c = 0, first with the edgewise term as it is, then (where the rotor would turn so slowly
        # that the edgewise flow passes the cap) with the capped term, which scales with V_t^2.
        b = 0.5 * self.s * (axial + induced)
        a = self.s * self.theta / 3.0
        c = np.minimum(0.5 * self.s * self.theta * v_edge * v_edge - loading, 0.0)
        tip = (b + np.sqrt(b * b - 4.0 * a * c)) / (2.0 * a)
        capped = v_edge > EDGEWISE_MU_CAP * tip
        if np.any(capped):
            a = self.s * self.theta * (1.0 / 3.0 + 0.5 * EDGEWISE_MU_CAP**2)
            tip = np.where(capped, (b + np.sqrt(b * b + 4.0 * a * loading)) / (2.0 * a), tip)
        return tip / self.radius


class MotorSet:
    """Direct-drive motors with their controllers, holding each rotor at a commanded speed.

    The controller's speed loop is a first-order lag (`time_constant_s`) as long as the torque it asks for is
    within what the motor can give: the peak torque (the controller's current limit), and at high speed what the
    bus voltage leaves past the back EMF. A motor never brakes: below its target a rotor slows on its own drag.
    """

    def __init__(self, *, rotor_inertia_kgm2, time_constant_s, torque_constant_nm_per_a, resistance_ohm,
                 peak_torque_nm, modulation, drag_nm_per_radps, controller_efficiency):
        self.inertia = rotor_inertia_kgm2
        self.tau = time_constant_s
        self.kt = torque_constant_nm_per_a
        self.resistance = resistance_ohm
        self.peak = peak_torque_nm
        self.modulation = modulation
        self.drag = drag_nm_per_radps
        self.controller_efficiency = controller_efficiency

    def available(self, omega, bus_v):
        """The most torque each motor can give at its speed and the bus voltage."""
        voltage = self.kt * (self.modulation * bus_v - self.kt * omega) / self.resistance
        return np.clip(voltage, 0.0, self.peak)

    def top_speed(self, bus_v, aero_coefficient):
        """The highest steady speed: where the aerodynamic torque (`aero_coefficient` * omega^2 in still air) and
        the motor's own drag meet the motor's torque (current limit or bus voltage, whichever binds)."""
        # Torque limit: c w^2 + d w = peak.
        c, d = aero_coefficient, self.drag
        by_current = (np.sqrt(d * d + 4.0 * c * self.peak) - d) / (2.0 * c)
        # Voltage limit: c w^2 + d w = kt (m V - kt w) / R.
        g = self.kt * self.kt / self.resistance
        by_voltage = (np.sqrt((d + g) ** 2 + 4.0 * c * self.kt * self.modulation * bus_v / self.resistance)
                      - (d + g)) / (2.0 * c)
        return np.minimum(by_current, by_voltage)

    def torque(self, omega, target, aero_torque, bus_v, powered):
        """Motor torque for each rotor: the speed loop's demand within what the motor can give, none if unpowered."""
        demand = aero_torque + self.drag * omega + self.inertia * (target - omega) / self.tau
        return np.where(powered, np.clip(demand, 0.0, self.available(omega, bus_v)), 0.0)

    def bus_power(self, omega, torque):
        """Electrical power each motor draws from the bus (W): shaft power, copper loss, controller loss."""
        current = torque / self.kt
        return (torque * omega + current * current * self.resistance) / self.controller_efficiency
