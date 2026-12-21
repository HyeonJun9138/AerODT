"""KP2 battery, inverter and motor. JSBSim integrates the propeller and its load."""

from math import exp, pi

from digital_twin.model_library.vdt_kp2 import Table, limit

W_PER_FTLB_S = 1.3558179483314


def rotor_axial_speed(air, rates, arm, forward, up):
    """Signed FRD air velocity at a KP-2 hub, along the actual thrust axis.

    Both front nacelles rotate in the x-z plane. The hub also moves with
    omega cross arm. The propeller table determines how to handle backflow.
    """
    u, _, w = air
    p, q, r = rates
    x, y, z = arm
    return (u + q * z - r * y) * forward - (w + p * y - q * x) * up


def discharge_current_a(cell_ocv, cell_r, parallel, max_a, cutoff, reserve_v):
    """Pack current that leaves the specified cell voltage above cutoff."""
    headroom = cell_ocv - cutoff - reserve_v
    return limit(headroom * parallel / cell_r, 0., max_a) if cell_r > 0. else max_a


def terminal_limit_w(cell_ocv, cell_r, series, parallel, current):
    """At the present cell state, power peaks at half the short-circuit current."""
    if cell_r > 0.:
        current = min(current, cell_ocv * parallel / (2. * cell_r))
    return series * current * (cell_ocv - current * cell_r / parallel)


class Battery:
    def __init__(self, element):
        f = lambda key: float(element.findtext(key))
        self.series = f("cell_series") * f("module_series") * f("pack_number")
        self.parallel = f("cell_parallel") * f("module_parallel")
        self.ocv = Table(element.find("cell/table"))
        self.capacity_ah = f("cell/capacity") * self.parallel
        self.max_a = f("cell/crate_max") * self.capacity_ah
        self.cutoff = f("cell/cutoffvoltage")
        self.cell_r = f("cell/resistance")
        self.heat_capacity = f("cell/heat_capacity")
        self.heat_transfer = f("cell/heat_transfer")
        self.soc = f("soc")
        self.temperature_c = 20.0
        self.energy_wh = 0.0
        self.advance(0.0, 0.0, 20.0)

    def advance(self, current, dt, ambient):
        self.current_a = limit(current, 0.0, self.max_a) if self.soc > 0 else 0.0
        self.soc = max(0.0, self.soc - self.current_a * dt / (3600 * self.capacity_ah))
        self.cell_ocv = self.ocv(self.soc)
        cell_a = self.current_a / self.parallel
        self.cell_v = self.cell_ocv - cell_a * self.cell_r
        self.voltage = max(0.0, self.cell_v * self.series)
        self.enabled = self.cell_v >= self.cutoff and self.soc > 0.0
        self.loss_w = cell_a**2 * self.cell_r * self.series * self.parallel
        self.temperature_c += (
            dt
            * (cell_a**2 * self.cell_r - self.heat_transfer * (self.temperature_c - ambient))
            / self.heat_capacity
        )
        self.power_w = self.voltage * self.current_a
        self.energy_wh += self.power_w * dt / 3600

    def discharge_budget(self, reserve_v):
        """Pack current that leaves the specified cell voltage above the hardware cutoff."""
        return discharge_current_a(self.cell_ocv, self.cell_r, self.parallel, self.max_a, self.cutoff, reserve_v)

    def discharge_limit_w(self, reserve_v):
        """Instantaneous electrical ceiling at the terminals, including pack sag."""
        if not self.enabled:
            return 0.
        return terminal_limit_w(self.cell_ocv, self.cell_r, self.series, self.parallel, self.discharge_budget(reserve_v))

    def telemetry(self):
        return dict(
            soc_pct=100 * self.soc,
            voltage_v=self.voltage,
            current_a=self.current_a,
            cell_v=self.cell_v,
            cell_ocv_v=self.cell_ocv,
            cutoff_v=self.cutoff,
            capacity_ah=self.capacity_ah,
            energy_wh=self.energy_wh,
            power_w=self.power_w,
            loss_w=self.loss_w,
            cell_temperature_c=self.temperature_c,
            enabled=self.enabled,
        )


class ElectricDrive:
    def __init__(self, model):
        self.model = model
        f = lambda key, default=0.0: float(model.motor.findtext(key, str(default)))
        inv = lambda key, default=0.0: float(model.inverter.findtext(key, str(default)))
        self.kind = model.motor.findtext("motor_type")
        self.r, self.l, self.kv, self.kt = f("resistance"), f("inductance"), f("kv"), f("kt")
        self.r_inv = inv("Resistance")
        self.imax = min(f("current_peak"), inv("CurrentMax"))
        self.vmax = min(inv("VoltageMax"), f("voltage_max", inv("VoltageMax")))
        self.torque_peak = f("torque_peak", self.imax * self.kt)
        self.eff, self.friction, self.idle = f("gear_efficiency", 1), f("fric_coeff"), f("current_idle")
        self.power_scale, self.pmax = f("power"), f("power_peak", f("power"))
        self.pwm_limits = inv("MinPWM"), inv("MaxPWM")
        self.inertia = model.prop_inertia + f("inertia") * model.gear**2
        self.current = self.duty = self.power = self.torque = self.voltage = self.emf = 0.0
        self.bus_budget_a = float("inf")
        self.duty_limit = 1.0
        self.command_rpm = self.thrust_goal = self.shaft_w = self.bus_a = self.pwm = 0.0
        self.limited = False
        self.blade = model.blade_min

    def available_rps(self, axial_mps, density, blade, bus_v, duty_limit=1.0):
        m = self.model
        if duty_limit == 0:
            return 0.0
        voltage = min(bus_v, self.vmax) * duty_limit
        lo, hi = 0.0, m.motor_rpm_limit / (60 * m.gear)
        for _ in range(11):
            n = (lo + hi) * 0.5
            rpm = n * 60 * m.gear
            current = limit((voltage - rpm / self.kv) / (self.r + self.r_inv), 0.0, self.imax)
            torque = max(0.0, self.kt * (current - self.idle) - self.friction * rpm * 2 * pi / 60)
            torque = min(self.torque_peak, torque) * self.eff * m.gear
            load = density * n**3 * m.diameter**5 * m.cp(axial_mps / (max(0.01, n) * m.diameter), blade)
            if load <= min(self.pmax, torque * n * 2 * pi):
                lo = n
            else:
                hi = n
        return lo

    def demand(self, thrust, axial_mps, density, blade):
        m = self.model
        self.thrust_goal, self.blade = max(0.0, thrust), blade
        if thrust <= 0.0001:
            self.command_rpm = 0.0
            return
        lo, hi = 0.01, m.motor_rpm_limit / (60 * m.gear)
        for _ in range(13):
            n = (lo + hi) * 0.5
            estimated = m.ct(axial_mps / (m.diameter * n), blade) * density * n * n * m.diameter**4
            if estimated < thrust:
                lo = n
            else:
                hi = n
        self.command_rpm = 30 * (lo + hi)

    def advance(self, rpm, load_w, bus_v, dt):
        m = self.model
        shaft_speed = rpm * (2 * pi / 60)
        motor_speed = shaft_speed * m.gear
        self.emf = rpm * m.gear / self.kv
        # The speed loop requests torque from measured prop load and rotor inertia.
        load_torque = load_w / max(1.0, shaft_speed)
        accel_torque = (self.command_rpm - rpm) * (2 * pi / 60) * self.inertia * 12.0
        target = (load_torque + accel_torque) / (m.gear * self.eff) + self.friction * motor_speed
        current_goal = limit(target / self.kt + self.idle, 0.0, self.imax)
        supply = min(self.vmax, bus_v)
        self.duty = (
            limit((self.emf + current_goal * (self.r + self.r_inv)) / max(1.0, supply), 0.0, self.duty_limit)
            if self.command_rpm > 0 and supply > 0
            else 0.0
        )
        decay = exp(-dt * self.r / self.l)
        inverter_drop = self.current * self.r_inv
        def winding_current(duty):
            terminal = max(0., duty * supply - inverter_drop)
            steady = (terminal - self.emf) / self.r
            return limit(steady + (self.current - steady) * decay, 0., self.imax)

        current = winding_current(self.duty)
        bus_limited = self.duty * supply * current > self.bus_budget_a * max(1., bus_v)
        if bus_limited:
            # Limit the actual PWM command. Motor torque, pack sag and the cutoff
            # still follow the electrical model at the resulting operating point.
            low, high = 0., self.duty
            for _ in range(10):
                mid = (low + high) / 2
                if mid * supply * winding_current(mid) > self.bus_budget_a * max(1., bus_v):
                    high = mid
                else:
                    low = mid
            self.duty, current = low, winding_current(low)
        self.voltage = max(0.0, self.duty * supply - inverter_drop)
        self.current = current
        self.power = self.voltage * self.current
        self.bus_a = self.duty * supply * self.current / max(bus_v, 1.0)
        self.torque = limit(
            self.kt * (self.current - self.idle) - self.friction * motor_speed, 0.0, self.torque_peak
        )
        # JSBSim normally divides shaft power by omega. Its standstill branch uses 1 ft lb/s.
        # Start with the equivalent static torque and transfer to T*omega once spinning.
        torque_at_prop = self.torque * m.gear * self.eff
        # The native prop integrates its own inertia. Reflect motor inertia in its acceleration.
        inertia_ratio = m.prop_inertia / self.inertia
        delivered = load_torque + (torque_at_prop - load_torque) * inertia_ratio
        # At zero duty the reference feeds zero motor power to the propeller once current decays.
        # Let JSBSim integrate its inertia and aerodynamic load, including wind-driven rotation.
        self.shaft_w = (limit(delivered * (shaft_speed if shaft_speed > 0.01 else 1.0), 0.0, self.pmax)
                        if self.duty or self.torque else 0.0)
        self.pwm = self.pwm_limits[0] + self.duty * (self.pwm_limits[1] - self.pwm_limits[0])
        self.limited = (
            bus_limited or self.current >= 0.999 * self.imax or self.duty >= 0.999 or self.shaft_w >= 0.999 * self.pmax
        )
        return self.shaft_w / self.power_scale

    def telemetry(self):
        return dict(
            target_rpm=self.command_rpm,
            target_thrust_n=self.thrust_goal,
            duty=self.duty,
            voltage_v=self.voltage,
            current_a=self.current,
            back_emf_v=self.emf,
            torque_nm=self.torque,
            electrical_w=self.power,
            shaft_w=self.shaft_w,
            bus_current_a=self.bus_a,
            inverter_current_a=self.current,
            inverter_drop_v=self.current * self.r_inv,
            pwm_us=self.pwm if self.pwm_limits[1] else None,
            limited=self.limited,
        )
