"""The rotor drives between AeroDT's control law and the VDT plant: a thrust asked of a rotor, the throttle that
gives it.

The law asks each rotor for a thrust and needs to know the most a rotor can give; the plant takes a throttle (0..1)
for each motor. Each `RotorDrive` holds the steady-state relations of its own drive chain, read from the database
the plant loaded (motor kv, resistance, kt, limits; inverter or ESC; gear; propeller CT and CP), and the plant's
axial inflow at its hub. It answers the rotor speed that gives a thrust, the throttle that
holds a rotor speed (feedforward), the largest thrust within the drive's voltage and current, and, each plant step,
the throttle: the feedforward and a small correction on the measured rotor speed, so a mismatch between these
relations and the plant settles out. Run at the voltage a speed needs, a motor never sits on its current limit
(the plant books its power there as limit current times applied voltage).
"""

from math import isfinite, pi, sqrt

from . import fast

TWO_PI = 2.0 * pi


def _number(table, key, default=0.0):
    try:
        value = float(table.get(key, default))
    except (TypeError, ValueError):
        return default
    return value if value == value else default


class RotorDrive:
    # The correction on rotor speed: proportional and integral, on the error as a share of the speed asked. A
    # motor's speed follows its voltage within one plant step (back EMF), so the loop gain of the proportional term
    # is about SPEED_GAIN / throttle: at 0.6 it set the KP-2A front pair swinging +-25 % in thrust every other step
    # in the cruise (2026-12-09); the feedforward carries the speed and these only trim it.
    SPEED_GAIN = 0.1
    SPEED_INTEGRAL_PER_S = 4.0
    INTEGRAL_LIMIT = 0.25

    def __init__(self, eps):
        self.eps = eps
        self.kind = eps.motor_type
        motor, prop = eps.motor.db, eps.propeller.db
        self.kv, self.resistance, self.kt = _number(motor, "kv"), _number(motor, "resistance"), _number(motor, "kt")
        self.gear = _number(prop, "gear_ratio", 1.0) or 1.0
        self.diameter = _number(prop, "diameter")
        self.diameter4, self.diameter5 = self.diameter**4, self.diameter**5
        self.ct, self.cp = eps.propeller.CT_table.get_value, eps.propeller.CP_table.get_value
        peak = _number(motor, "current_peak") or float("inf")
        if self.kind == "PMSM":
            inverter = eps.inverter.db
            self.efficiency = _number(motor, "gear_efficiency", 1.0) or 1.0
            self.friction = _number(motor, "fric_coeff")
            self.idle = 0.0
            self.current_limit = min(peak, _number(inverter, "current_max") or float("inf"))
            caps = (_number(inverter, "voltage_nominal"), _number(motor, "voltage_max"))
            self.voltage_cap = min((v for v in caps if v > 0), default=float("inf"))
            self.esc_resistance, self.esc_voltage_max = 0.0, float("inf")
        elif self.kind == "BLDC":
            esc = eps.esc.db
            self.efficiency, self.friction = 1.0, 0.0
            self.idle = _number(motor, "current_idle")
            self.current_limit = peak
            self.voltage_cap = float("inf")
            self.esc_resistance = _number(esc, "resistance")
            self.esc_voltage_max = _number(esc, "voltage_max") or float("inf")
        else:
            raise ValueError(f"이 연결부는 {self.kind} 구동을 다루지 않습니다.")
        rpm_limits = [_number(prop, "max_rpm") * self.gear, _number(motor, "rpm_max")]
        self.motor_rpm_max = min([v for v in rpm_limits if v > 0] or [1e5])
        self.solver = None
        self._capacity_point = None
        self.integral = 0.0
        self.target_rps = 0.0
        self.target_thrust = 0.0
        self.throttle = 0.0
        self.limited = False

    def prepare(self, law):
        """Use native searches only on equivalent, matching variable-pitch maps."""
        self.solver = None
        factory = getattr(law, "variable_pitch_solver", None)
        if self.kind != "PMSM" or not callable(factory) or any(
                getattr(fn, "__func__", None) is not fast.FAST["table2D"] for fn in (self.ct, self.cp)):
            return
        ct, cp = self.ct.__self__, self.cp.__self__
        x, y = tuple(ct.x_list), tuple(ct.y_list)
        if (x != tuple(cp.x_list) or y != tuple(cp.y_list)
                or any(not isfinite(v) for axis in (x, y) for v in axis)
                or any(a >= b for axis in (x, y) for a, b in zip(axis, axis[1:]))):
            return
        solver = factory(x, y, ct.values, cp.values, diameter=self.diameter, diameter4=self.diameter4,
                         diameter5=self.diameter5, gear=self.gear, efficiency=self.efficiency,
                         rpm_limit=self.motor_rpm_max, kv=self.kv, kt=self.kt, resistance=self.resistance,
                         friction=self.friction, current_limit=self.current_limit)
        if solver is None:
            return
        # Probe the actual database, including low voltage and clamped endpoints.
        nominal = self.motor_rpm_max / self.kv
        for pitch in y:
            for fraction, speed in ((.2, 0.), (.8, self.diameter * 5.), (1.5, self.diameter * 50.)):
                point = speed, pitch, 1.225
                volts = self.supply(fraction * nominal)
                top = self.max_speed(*point, volts)
                demand = .57 * self.thrust(top, *point)
                if (top != solver.limit(*point, volts)
                        or self.speed_for(demand, *point, top) != solver.speed_for(demand, *point, top)):
                    return
        self.solver = solver

    # ---- steady relations, at a propeller speed n (rev/s) with the plant's inflow, blade pitch and air density

    def thrust(self, n, speed, pitch, rho):
        if n <= 0.0:
            return 0.0
        return self.ct(speed / (n * self.diameter), pitch) * rho * n * n * self.diameter4

    def load_torque(self, n, speed, pitch, rho):
        """The propeller's torque at the motor shaft."""
        if n <= 0.0:
            return 0.0
        prop = self.cp(speed / (n * self.diameter), pitch) * rho * n * n * self.diameter5 / TWO_PI
        return max(0.0, prop) / (self.gear * self.efficiency)

    def supply(self, bus_v):
        """The voltage a full throttle puts on the motor (PMSM: the bus capped by inverter and motor)."""
        return self.voltage_cap if self.voltage_cap < bus_v else bus_v

    def current_for(self, n, speed, pitch, rho):
        omega = n * self.gear * TWO_PI
        return (self.load_torque(n, speed, pitch, rho) + self.friction * omega) / self.kt + self.idle

    def feedforward(self, n, speed, pitch, rho, bus_v):
        """The throttle that holds the propeller at n."""
        if n <= 0.0 or bus_v <= 1e-6:
            return 0.0
        current = min(self.current_for(n, speed, pitch, rho), self.current_limit)
        motor_v = n * self.gear * 60.0 / self.kv + self.resistance * current
        if self.kind == "BLDC":
            motor_v += self.esc_resistance * current
        supply = self.supply(bus_v)
        return motor_v / supply if supply > 1e-6 else 0.0

    def available(self, n, speed, pitch, rho, bus_v, throttle):
        """Whether the motor can hold the propeller at n with this throttle."""
        motor_rpm = n * self.gear * 60.0
        if motor_rpm > self.motor_rpm_max:
            return False
        voltage = throttle * self.supply(bus_v)
        current = (voltage - motor_rpm / self.kv) / (self.resistance + self.esc_resistance)
        current = min(current, self.current_limit)
        return current >= self.current_for(n, speed, pitch, rho)

    def max_speed(self, speed, pitch, rho, bus_v, throttle=1.0):
        """The fastest propeller speed (rev/s) the drive holds at this throttle."""
        if self.solver is not None:
            return self.solver.limit(speed, pitch, rho, throttle * self.supply(bus_v)) if throttle > 0. else 0.
        top = self.motor_rpm_max / (60.0 * self.gear)
        if throttle <= 0.0 or not self.available(1e-3, speed, pitch, rho, bus_v, throttle):
            return 0.0
        low, high = 0.0, top
        if self.available(high, speed, pitch, rho, bus_v, throttle):
            return high
        for _ in range(22):
            mid = 0.5 * (low + high)
            if self.available(mid, speed, pitch, rho, bus_v, throttle):
                low = mid
            else:
                high = mid
        return low

    def capacity(self, speed, pitch, rho, bus_v, throttle=1.0):
        """The most thrust the rotor gives in this flight condition (N)."""
        top = self.max_speed(speed, pitch, rho, bus_v, throttle)
        self._capacity_point = (speed, pitch, rho, bus_v, throttle)
        self._capacity_rps = top
        return self.thrust(top, speed, pitch, rho)

    def speed_for(self, thrust, speed, pitch, rho, top):
        """The propeller speed (rev/s) that gives a thrust, up to `top`."""
        if self.solver is not None:
            return self.solver.speed_for(thrust, speed, pitch, rho, top)
        if thrust <= 0.0 or top <= 0.0:
            return 0.0
        if self.thrust(top, speed, pitch, rho) <= thrust:
            return top
        low, high = 0.0, top
        for _ in range(22):
            mid = 0.5 * (low + high)
            if self.thrust(mid, speed, pitch, rho) < thrust:
                low = mid
            else:
                high = mid
        return 0.5 * (low + high)

    # ---- each control tick and each plant step

    def demand(self, thrust, speed, pitch, rho, bus_v, throttle_limit=1.0):
        """Take a thrust from the law (N): the propeller speed to hold, within what the drive can give."""
        self.target_thrust = max(0.0, thrust)
        # Consume the allocator's bound once and only at the same operating point.
        point = (speed, pitch, rho, bus_v, throttle_limit)
        top = self._capacity_rps if self._capacity_point == point else self.max_speed(*point)
        self._capacity_point = None
        self.target_rps = self.speed_for(self.target_thrust, speed, pitch, rho, top)

    def advance(self, measured_rps, speed, pitch, rho, bus_v, throttle_limit, dt):
        """The throttle for this plant step."""
        if self.target_rps <= 0.0 or throttle_limit <= 0.0:
            self.integral *= 0.9
            self.throttle, self.limited = 0.0, False
            return 0.0
        base = self.feedforward(self.target_rps, speed, pitch, rho, bus_v)
        error = (self.target_rps - measured_rps) / max(self.target_rps, 1e-6)
        raw = base + self.SPEED_GAIN * error + self.integral
        top = min(1.0, throttle_limit)
        throttle = min(max(raw, 0.0), top)
        # Integrate only while the throttle can still move the way the error asks.
        if not ((raw >= top and error > 0) or (raw <= 0.0 and error < 0)):
            self.integral = min(max(self.integral + self.SPEED_INTEGRAL_PER_S * error * dt, -self.INTEGRAL_LIMIT),
                                self.INTEGRAL_LIMIT)
        self.throttle = throttle
        self.limited = raw >= top
        return throttle

    def reset(self):
        self._capacity_point = None
        self.integral = self.target_rps = self.target_thrust = self.throttle = 0.0
        self.limited = False


class PitchSchedule:
    """The blade pitch that gives a variable-pitch rotor the most thrust at each inflow speed, from its drive.

    Evaluate at each shaft's own advance speed during conversion. A fixed-pitch rotor has one angle."""

    STEP_MPS = 1.0

    def __init__(self, drive, low, high, bus_v, rho=1.225, top_mps=90.0):
        self.low, self.high = low, high
        self.pitches = []
        if high <= low:
            return
        grid = [low + k * 0.5 for k in range(int(round((high - low) / 0.5)) + 1)]
        speed = 0.0
        while speed <= top_mps + 1e-9:
            self.pitches.append(max(grid, key=lambda pitch: drive.capacity(speed, pitch, rho, bus_v)))
            speed += self.STEP_MPS

    def at(self, speed):
        if not self.pitches:
            return self.low
        position = min(max(speed / self.STEP_MPS, 0.0), len(self.pitches) - 1.0)
        i = int(position)
        if i >= len(self.pitches) - 1:
            return self.pitches[-1]
        f = position - i
        return self.pitches[i] + f * (self.pitches[i + 1] - self.pitches[i])
