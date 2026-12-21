"""Governor and readouts for the DTHub binary's own electrical integrator."""

from math import isfinite, pi
from digital_twin.model_library.vdt_kp2 import limit
from .vdt_electric import ElectricDrive


class OriginalBattery:
    def __init__(self, fdm):
        self.fdm = fdm
        self.energy_wh = 0.0
        self.advance(0.0, 0.0, 0.0)

    def read(self, key):
        return self.fdm["propulsion/battery/" + key]

    def advance(self, unused_current, dt, unused_temperature):
        self.voltage, self.soc = self.read("voltage"), self.read("soc")
        # A cell cutoff in this integrator can open the bus with charge remaining.
        self.enabled = self.soc > 0.0 and self.voltage > 0.0
        self.energy_wh += self.read("power-out") * dt / 3600

    def telemetry(self):
        names = dict(
            voltage_v="voltage",
            cell_v="voltage-cell",
            cell_ocv_v="voltage-oc",
            current_a="current",
            cell_current_a="current-cell",
            module_v="voltage-module",
            pack_v="voltage-pack",
            power_w="power-out",
            loss_w="power-loss",
            electrochemical_w="power-elec",
            efficiency="efficiency",
        )
        data = {k: self.read(path) for k, path in names.items()}
        return dict(
            {k: v if isfinite(v) else None for k, v in data.items()},
            soc_pct=self.soc * 100,
            energy_wh=self.energy_wh,
            enabled=self.enabled,
        )


class OriginalDrive(ElectricDrive):
    def __init__(self, model, fdm, index):
        super().__init__(model)
        self.fdm = fdm
        suffix = f"[{index}]" if index else ""
        self.motor = "propulsion/motor" + suffix + "/"
        self.inverter = "propulsion/inverter" + suffix + "/"
        self.nominal = float(model.inverter.findtext("VoltageNominal"))
        self.is_esc = model.inverter.findtext("InverterType").strip() == "ESC"

    def advance(self, rpm, load_w, bus_v, dt):
        if not self.command_rpm:
            self.duty = 0.0
            return 0.0
        omega = rpm * 2 * pi / 60
        load = load_w / max(1.0, omega)
        desired = load + (self.command_rpm - rpm) * (2 * pi / 60) * self.inertia * 10.0
        amps = limit(
            (desired / (self.model.gear * self.eff) + self.friction * omega * self.model.gear) / self.kt
            + self.idle,
            0.0,
            self.imax,
        )
        volts = self.command_rpm * self.model.gear / self.kv + amps * (self.r + self.r_inv)
        self.duty = limit(volts / self.nominal, 0.0, self.duty_limit)
        return self.duty

    def telemetry(self):
        f, motor, inv = self.fdm, self.motor, self.inverter
        current = f[motor + "current"]
        return dict(
            target_rpm=self.command_rpm,
            target_thrust_n=self.thrust_goal,
            duty=f[inv + "duty"],
            current_a=current,
            voltage_v=f[motor + "voltage"],
            back_emf_v=f[motor + "V_emf"],
            torque_nm=f[motor + "torque"],
            electrical_w=f[motor + "power-elec"],
            shaft_w=f[motor + "power-mech"],
            # KFDS only writes the loss in RunESC. The AVG binding exposes uninitialized memory.
            inverter_drop_v=f[inv + "voltage-loss"] if self.is_esc else None,
            inverter_current_a=f[inv + "current"],
            bus_current_a=None,
            pwm_us=f[inv + "PWM"] if self.pwm_limits[1] else None,
            limited=self.duty >= 0.999 or current >= self.imax,
        )
