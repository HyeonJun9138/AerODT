"""KP2 battery, inverter and motor. JSBSim integrates the propeller and its load.

Calculated in C++: include/aerodt/engine/simulation/vdt_electric.hpp. Here only the elements of the aircraft's files are read.
"""
from foundation.native import load
from models.vdt_kp2 import Table

_native = load("vdt_electric")
W_PER_FTLB_S = _native.W_PER_FTLB_S
rotor_axial_speed = _native.rotor_axial_speed
discharge_current_a = _native.discharge_current_a
terminal_limit_w = _native.terminal_limit_w


class Battery(_native.Battery):
    """The pack a `batt` element describes."""

    def __init__(self, element):
        f = lambda key: float(element.findtext(key))
        super().__init__(
            cell_series=f("cell_series"), module_series=f("module_series"), pack_number=f("pack_number"),
            cell_parallel=f("cell_parallel"), module_parallel=f("module_parallel"), ocv=Table(element.find("cell/table")),
            capacity=f("cell/capacity"), crate_max=f("cell/crate_max"), cutoff_voltage=f("cell/cutoffvoltage"),
            resistance=f("cell/resistance"), heat_capacity=f("cell/heat_capacity"), heat_transfer=f("cell/heat_transfer"),
            soc=f("soc"))


class ElectricDrive(_native.ElectricDrive):
    """The motor and the inverter of one rotor of an aircraft."""

    def __init__(self, model):
        super().__init__(model, drive_definition(model))


def drive_definition(model):
    """The numbers of a drive. One that a file leaves out is zero; None says that another number takes its place."""
    motor = lambda key, default="0": float(model.motor.findtext(key, default))
    inverter = lambda key: float(model.inverter.findtext(key, "0"))
    given = lambda key: None if model.motor.find(key) is None else motor(key)
    return _native.DriveDefinition(
        resistance=motor("resistance"), inductance=motor("inductance"), kv=motor("kv"), kt=motor("kt"),
        inverter_resistance=inverter("Resistance"), current_peak=motor("current_peak"),
        inverter_current_max=inverter("CurrentMax"), inverter_voltage_max=inverter("VoltageMax"),
        voltage_max=given("voltage_max"), torque_peak=given("torque_peak"), gear_efficiency=motor("gear_efficiency", "1"),
        friction=motor("fric_coeff"), current_idle=motor("current_idle"), power=motor("power"), power_peak=given("power_peak"),
        min_pwm=inverter("MinPWM"), max_pwm=inverter("MaxPWM"), inertia=motor("inertia"))
