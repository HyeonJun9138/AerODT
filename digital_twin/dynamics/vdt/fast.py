"""The delivery's slowest arithmetic done quicker, and only where it is proved to be the same arithmetic.

The plant spends most of a step looking values up in tables (ninety-odd lookups, each through NumPy calls made
for arrays but given one number) and crossing three-vectors the same way. `apply` gives one plant's tables a
lookup written for one number. A speed-up is taken only if it answers, to the last bit, what the delivery's own
code answers on that plant's own tables (`conforms`), so an accelerated flight is the same flight, and a later
delivery that changes a table's form simply flies unaccelerated. Each rotor's drive also keeps a history of every
value at every step. Live flights keep the instantaneous channels and leave history to the recorder.
Nothing in vendor/ is edited; the delivery's classes are left as they are and only this plant's objects change.
"""

from bisect import bisect_left, bisect_right
from copy import copy
from functools import lru_cache
from math import copysign, isfinite
import random
from types import FunctionType, MethodType, SimpleNamespace

import numpy as np


def cross3(a, b, *args, **kwargs):
    """Same multiply/subtract order as NumPy for two body-frame vectors."""
    if (args or kwargs or type(a) is not np.ndarray or type(b) is not np.ndarray
            or a.shape != (3,) or b.shape != (3,) or a.dtype != np.float64 or b.dtype != np.float64):
        return np.cross(a, b, *args, **kwargs)
    x, y, z = float(a[0]), float(a[1]), float(a[2])
    u, v, w = float(b[0]), float(b[1]), float(b[2])
    return np.array((y*w - z*v, z*u - x*w, x*v - y*u))


def _temperature_poly(coefficients, x):
    """Horner evaluation in the same order and precision as scalar np.polyval."""
    if (type(x) not in (float, np.float64) or type(coefficients) is not list
            or not coefficients or type(coefficients[0]) is not float):
        return np.polyval(coefficients, x)
    value, x = 0., float(x)
    for coefficient in coefficients:
        value = value * x + coefficient
    return np.float64(value)


def _thermal_log(ratio):
    # In the large pack exp(-k) can underflow to +0. Its log tends to
    # -infinity, making the delivery's cooling term zero. Preserve all
    # other floating-point diagnostics, including negative or NaN inputs.
    if type(ratio) is np.float64 and ratio == 0.:
        return np.float64(-np.inf)
    return np.log(ratio)


def scalar_finite(value):
    """Avoid dispatching the electric drives' scalar checks as array operations."""
    if type(value) is float or type(value) is np.float64:
        return isfinite(value)
    return np.isfinite(value)


def _axis_endpoints(operation, scalar, quarter_turn):
    """Reuse the delivery's exact axis values at the fixed and fully tilted stops."""
    zero, minus_zero = operation(scalar(0.)), operation(scalar(-0.))
    right = operation(scalar(quarter_turn))

    def evaluate(x, *args, **kwargs):
        if type(x) is scalar and not (args or kwargs):
            if x == 0.:
                return minus_zero if copysign(1., x) < 0 else zero
            if x == quarter_turn:
                return right
        return operation(x, *args, **kwargs)

    return evaluate


@lru_cache(maxsize=32)
def _numeric_method(original, operation):
    """Bind the existing equations to a private NumPy namespace, never patch NumPy or a vendor class."""
    if not isinstance(original, FunctionType) or original.__globals__.get("np") is not np:
        return None
    rng = np.random.default_rng(7)
    local = SimpleNamespace(**vars(np))
    names = original.__code__.co_names
    if operation == "cross3" and "cross" in names:
        for a, b in rng.normal(size=(32, 2, 3)):
            if cross3(a, b).tobytes() != np.cross(a, b).tobytes():
                return None
        local.cross = cross3
        if original.__name__ == "get_propulsion_forces" and {"radians", "sin", "cos"}.issubset(names):
            local.radians = _axis_endpoints(np.radians, float, 90.)
            local.sin = _axis_endpoints(np.sin, np.float64, np.radians(90.))
            local.cos = _axis_endpoints(np.cos, np.float64, np.radians(90.))
    elif operation == "thermal" and "polyval" in names and "log" in names:
        for x in rng.uniform(-80, 160, size=32):
            coefficients = rng.normal(size=7).tolist()
            if _temperature_poly(coefficients, x).tobytes() != np.polyval(coefficients, x).tobytes():
                return None
        local.polyval, local.log = _temperature_poly, _thermal_log
    elif operation == "finite" and "isfinite" in names:
        local.isfinite = scalar_finite
    else:
        return None
    namespace = dict(original.__globals__, np=local)
    method = FunctionType(original.__code__, namespace, original.__name__, original.__defaults__, original.__closure__)
    method.__kwdefaults__ = original.__kwdefaults__
    return method


def _lookup_1d(table, x, y=None):
    """np.interp for one number, in NumPy's own order of operations: held at the ends, a slope between."""
    xs, values = table.x_list, table.values
    x = float(x)
    if x != x:
        return x
    last = len(xs) - 1
    if x > xs[last]:
        return float(values[last])
    if x < xs[0]:
        return float(values[0])
    j = bisect_right(xs, x) - 1
    if j == last or xs[j] == x:
        return float(values[j])
    slope = (values[j + 1] - values[j]) / (xs[j + 1] - xs[j])
    return float(slope * (x - xs[j]) + values[j])


def _lookup_2d(table, x, y=None):
    """The delivery's bilinear lookup with its own clamping, index rule and order of sums."""
    xs, ys, values = table.x_list, table.y_list, table.values
    x, y = float(x), 0.0 if y is None else float(y)
    # The original max(lower, min(value, upper)) also sends NaN to the lower bound.
    x = xs[0] if not x > xs[0] else xs[-1] if x > xs[-1] else x
    y = ys[0] if not y > ys[0] else ys[-1] if y > ys[-1] else y
    i = bisect_left(xs, x, 1)
    j = bisect_left(ys, y, 1)
    x0, x1, y0, y1 = xs[i - 1], xs[i], ys[j - 1], ys[j]
    low, high = values[i - 1], values[i]
    dx, dy = x1 - x0, y1 - y0
    t = (x - x0) / dx if dx else 0.0
    u = (y - y0) / dy if dy else 0.0
    return float((1 - t) * (1 - u) * low[j - 1] + t * (1 - u) * high[j - 1] + (1 - t) * u * low[j] + t * u * high[j])


FAST = {"table1D": _lookup_1d, "table2D": _lookup_2d}


def _prepare_cell(cell):
    """Use the same scalar interpolation on the five charge-dependent cell curves."""
    xs = getattr(cell, "soc_values", None)
    if not isinstance(xs, list) or len(xs) < 2 or not all(a < b for a, b in zip(xs, xs[1:])):
        return 0
    count = 0
    for key in ("ocv", "VocTb", "R0", "RTh", "CTh"):
        name = "get_" + key
        original = getattr(cell, name, None)
        values = getattr(cell, key + "_values", None)
        if (not callable(original) or name in vars(cell) or not isinstance(values, list)
                or len(values) != len(xs)):
            continue
        # Keep references to the plant's own curves, including a custom database.
        # Compare nodes, every interval and both ends before installing the lookup.
        curve = SimpleNamespace(x_list=xs, values=values)
        samples = [xs[0]-1, *xs, xs[-1]+1, *((a+b)*.5 for a, b in zip(xs, xs[1:]))]
        try:
            if all(_lookup_1d(curve, x) == original(x) for x in samples):
                setattr(cell, name, lambda soc, table=curve: _lookup_1d(table, soc))
                count += 1
        except (TypeError, ValueError, ArithmeticError):
            continue
    return count


def _prepare_motor_limits(motor):
    """Avoid sanitizing an unchanged scalar drive limit on every electrical substep."""
    read = getattr(type(motor), "_positive_db_value", None)
    if not callable(read) or not isinstance(getattr(motor, "db", None), dict) or "_positive_db_value" in vars(motor):
        return False
    limits = {key: value for key, value in motor.db.items()
              if type(value) is float and value > 0 and read(motor, key) == value}
    if not limits:
        return False

    def positive(drive, key):
        value = drive.db.get(key)
        return value if value is not None and value is limits.get(key) else read(drive, key)

    motor._positive_db_value = MethodType(positive, motor)
    return True


def _live_channels(drive, time):
    """Collect the current values even when an electrical component changes its output fields."""
    values = {"time": time}
    for name, component in drive._components.items():
        for key, value in component.vars.items():
            values[f"{name}_{key}"] = value
    for key, value in drive.channel_vars.items():
        values[f"eps_{key}"] = value
    drive.vars = values


def surface_step(fdm, manifest):
    """Reuse only the deflection increments across the four RK stages.

    The verified model adds three separate terms in a fixed order. Air angles
    and rates change between stages. Tabulated surface increments depend only
    on deflection. Read those again at every step, even at constant trim.
    """
    verified = "e04b54defd141b039c62728e5b459cdbd559d897f5b0ec53e7d294d3e4bc82e8"
    if manifest.get("files", {}).get("dynamic/physic/aerodynamic.py") != verified:
        return None
    aero = fdm.aircraft.aero
    rows = tuple(aero.coeff[key] for key in aero.coeff_keys)
    if len(rows) != 6 or "get_coefficients" in vars(aero):
        return None
    clean = tuple(row.get("clean") for row in rows)
    surfaces = tuple(tuple((k, t) for k, t in row.items() if k != "clean") for row in rows)

    def integrate():
        if "get_coefficients" in vars(aero):
            return fdm.run()
        previous = increments = None

        def coefficients(alpha, beta, controls, rates_hat):
            nonlocal previous, increments
            steady = np.array([t.get_value(alpha, beta) if t is not None else 0. for t in clean], dtype=float)
            if previous != controls:
                increments = np.zeros(6)
                for i, terms in enumerate(surfaces):
                    for name, table in terms:
                        if name in controls:
                            increments[i] += table.get_value(controls[name])
                previous = controls.copy()
            return steady + increments + aero.dyn_matrix @ rates_hat

        aero.get_coefficients = coefficients
        try:
            return fdm.run()
        finally:
            del aero.get_coefficients

    return integrate


def supports_pmsm_bus(aircraft, manifest):
    """Only the validated shared-bus dispatch can omit intermediate airframe sums.

    An update of aircraft.py can change bus wiring or motor dispatch independently
    of the advertised version. Use the delivery's complete steps in that case.
    """
    verified = "ef071e5bf2be5d667cb8ca073cfe28cd25d8423d801772e06ce04a6b6330fb53"
    return (manifest.get("files", {}).get("dynamic/physic/aircraft.py") == verified
            and getattr(aircraft, "battery_bus_mode", None) == "PMSM"
            and aircraft.battery_bus is not None
            and all(r["eps"].motor_type == "PMSM" for r in aircraft.rotors.values()))


def pmsm_substep(aircraft, inflow, throttle=0., rotor_states=None, aux_current=None, env_state=None):
    """Advance the original drives and shared battery without rotating the unused thrusts.

    In this delivery aux_current is an input to the BLDC harness only. Check
    fallback conditions before advancing even one motor.
    """
    states = rotor_states or {}
    voltage = aircraft.get_battery_bus_voltage()
    if (voltage is None or aircraft.battery_bus_mode != "PMSM"
            or any(state.get("failed") for state in states.values())
            or any(r["eps"].motor_type != "PMSM" for r in aircraft.rotors.values())):
        return False
    ambient = aircraft._resolve_env_state(env_state)
    current = 0.
    for index, (name, rotor) in enumerate(aircraft.rotors.items()):
        drive = rotor["eps"]
        drive.run_control(throttle=aircraft._get_rotor_value(throttle, name, index))
        drive.run_pmsm_from_bus(
            V_bus=voltage, inflow=aircraft._get_rotor_value(inflow, name, index),
            pitch=aircraft._get_propeller_blade_pitch(drive, states.get(name, {})),
            rho=ambient["rho"], bemf_pole_factor=1., cap_voltage=True,
        )
        current += aircraft._get_pmsm_bus_current(drive)
    aircraft.battery_bus.run(current, env_state=ambient)
    return True


def _logging_conforms(drive):
    """Probe a detached log before replacing this instance's history writer."""
    try:
        probe = copy(drive)
        probe.log, probe.vars = {}, {}
        probe.logging(1.25)
        reference = probe.vars
        _live_channels(probe, 1.25)
        return reference == probe.vars
    except Exception:
        return False


class _NoHistory(dict):
    """Stands where a drive keeps its time history: has every column, and each column keeps nothing."""

    class _Column(list):
        def append(self, value):
            pass

    _column = _Column()

    def get(self, key, default=None):
        return default

    def __contains__(self, key):
        return True

    def __getitem__(self, key):
        return self._column


def tables_of(root, seen=None, depth=0):
    """Every lookup table reachable from an object of the delivery (its attributes, dictionaries and lists)."""
    seen = set() if seen is None else seen
    if id(root) in seen or depth > 7:
        return []
    seen.add(id(root))
    if type(root).__name__ == "LookupTable":
        return [root]
    if isinstance(root, dict):
        children = root.values()
    elif isinstance(root, (list, tuple)):
        children = root
    elif type(root).__module__.split(".")[0] == "dynamic":
        children = vars(root).values()
    else:
        return []
    return [table for child in list(children) for table in tables_of(child, seen, depth + 1)]


def conforms(table, quick, samples=96, seed=7, *, candidate=None):
    """Whether `quick` answers this table as the delivery's lookup does: at its nodes, between them, past its ends."""
    slow = type(table).get_value
    xs, ys = list(table.x_list), list(table.y_list)
    if len(xs) < 2 or sorted(xs) != xs or (ys and (len(ys) < 2 or sorted(ys) != ys)):
        return False
    pick = random.Random(seed)
    span = lambda axis: (axis[0] - 0.1 * (axis[-1] - axis[0] or 1.0), axis[-1] + 0.1 * (axis[-1] - axis[0] or 1.0))
    points = [(x, ys[0] if ys else None) for x in xs] + [(xs[0], y) for y in ys]
    points += [(pick.uniform(*span(xs)), pick.uniform(*span(ys)) if ys else None) for _ in range(samples)]
    try:
        probe = table if candidate is None else candidate
        return all(quick(probe, x, y) == slow(table, x, y) for x, y in points)
    except Exception:
        return False


def apply(fdm):
    """Activate equivalent fast paths for one plant and report which ones were taken."""
    taken = {}

    def bind(owner, name, operation):
        if owner is not None and hasattr(owner, "__dict__") and name not in vars(owner):
            method = _numeric_method(getattr(type(owner), name, None), operation)
            if method is not None:
                bound = MethodType(method, owner) if isinstance(getattr(owner, name), MethodType) else method
                setattr(owner, name, bound)
                taken[operation] = taken.get(operation, 0) + 1

    bind(fdm, "run_dynamic", "cross3")
    bind(fdm.aircraft, "get_propulsion_forces", "cross3")
    bind(getattr(fdm.aircraft, "aero", None), "get_forces_and_moments", "cross3")
    for gear in getattr(fdm.aircraft, "gears", ()):
        bind(gear, "get_reaction_force_and_moment", "cross3")
    battery = getattr(fdm.aircraft, "battery_bus", None)
    bind(battery, "_compute_temperature", "thermal")
    if count := _prepare_cell(getattr(battery, "cell", None)):
        taken["cell"] = count
    for rotor in fdm.aircraft.rotors.values():
        drive = rotor.get("eps")
        bind(getattr(drive, "battery", None), "_compute_temperature", "thermal")
        motor = getattr(drive, "motor", None)
        for name in ("_sanitize_positive", "run_motor", "run_mechanical_dynamic"):
            bind(motor, name, "finite")
        if _prepare_motor_limits(motor):
            taken["motor_limits"] = taken.get("motor_limits", 0) + 1
        bind(getattr(drive, "inverter", None), "run", "finite")
        bind(getattr(drive, "propeller", None), "run", "finite")
        if isinstance(getattr(drive, "log", None), dict):
            if "logging" not in vars(drive) and _logging_conforms(drive):
                drive.logging = MethodType(_live_channels, drive)
                taken["channels"] = taken.get("channels", 0) + 1
            drive.log = _NoHistory()
            taken["history"] = taken.get("history", 0) + 1
    for table in tables_of(fdm.aircraft):
        quick = FAST.get(table.table_type)
        if quick is None or "get_value" in vars(table):
            continue
        candidate = table
        if quick is _lookup_1d:
            # Some axes contain NumPy integers, which dispatch every comparison
            # in bisect to NumPy. Check Python scalars against the original data.
            candidate = copy(table)
            candidate.x_list = list(map(float, table.x_list))
            candidate.values = list(map(float, table.values))
        if conforms(table, quick, candidate=candidate):
            if candidate is not table:
                table.x_list, table.values = candidate.x_list, candidate.values
            table.get_value = MethodType(quick, table)
            taken[table.table_type] = taken.get(table.table_type, 0) + 1
    return tuple(sorted(taken.items()))
