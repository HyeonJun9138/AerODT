"""Velocity references and measured control effectiveness for the VDT KP2 plant."""

from math import atan2, cos, degrees, exp, expm1, hypot, inf, pi, radians, remainder, sin, sqrt

from digital_twin.model_library.vdt_kp2 import limit, REAR_MOTOR_SCHEDULE
from digital_twin.simulation.vdt_electric import rotor_axial_speed
from .vdt_transition import Kp2Transition, NacellePair, smooth_progress


def approach(value, target, step):
    return value + limit(target - value, -step, step)


ROTOR_PAIRS = ((0, 2), (1, 3))  # forward pair, lift pair


def collective_pair(a, b, share):
    """Fade differential authority to zero while preserving the pair's collective."""
    transfer = 0.5 * share * (b - a)
    return a + transfer, b - transfer


def smooth(x):
    x = limit(x, 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


def det3(a, b, c):
    return a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])


def same_wrench_directions(cols, tolerance=1e-9):
    """Orthonormal directions of the actuators that change none of the six weighted forces and moments."""
    count = len(cols)
    rows = [[col[axis] for col in cols] for axis in range(6)]
    top = max(abs(v) for row in rows for v in row)
    pivots = []
    for c in range(count):
        r = len(pivots)
        if r == 6 or not top:
            break
        best = max(range(r, 6), key=lambda k: abs(rows[k][c]))
        if abs(rows[best][c]) <= tolerance * top:
            continue
        rows[r], rows[best] = rows[best], rows[r]
        d = rows[r][c]
        rows[r] = [v / d for v in rows[r]]
        for k in range(6):
            f = rows[k][c]
            if k != r and f:
                rows[k] = [a - f * v for a, v in zip(rows[k], rows[r])]
        pivots.append(c)
    basis = []
    for c in range(count):
        if c in pivots:
            continue
        z = [0.0] * count
        z[c] = 1.0
        for k, pivot in enumerate(pivots):
            z[pivot] = -rows[k][c]
        for other in basis:
            along = sum(a * v for a, v in zip(z, other))
            z = [a - along * v for a, v in zip(z, other)]
        norm = sqrt(sum(v * v for v in z))
        if norm > 1e-12:
            basis.append([v / norm for v in z])
    return basis


def smallest_within(start, basis, low, high, rounds=80):
    """The point nearest zero among those that differ from `start` only along `basis` and stay within the limits.

    Dykstra's alternating projections: onto the answers that make the same wrench, onto the box."""
    x, p, q = [0.0] * len(start), [0.0] * len(start), [0.0] * len(start)
    for _ in range(rounds):
        off = [a + c - s for a, c, s in zip(x, p, start)]
        y = list(start)
        for z in basis:
            along = sum(a * v for a, v in zip(z, off))
            y = [a + along * v for a, v in zip(y, z)]
        p = [a + c - v for a, c, v in zip(x, p, y)]
        wide = [a + c for a, c in zip(y, q)]
        new = [limit(v, lo, hi) for v, lo, hi in zip(wide, low, high)]
        q = [a - v for a, v in zip(wide, new)]
        moved = max(abs(a - v) for a, v in zip(new, x))
        x = new
        if moved < 1e-10:
            break
    return x


ACTUATOR_LOW = (0.0, 0.0, 0.0, 0.0, -1.0, -1.0, -1.0)
ACTUATOR_HIGH = (1.0,) * 7

# The yaw the rotors make with their diagonal pairs against each other, as a share of what their torque alone
# would give: 1 in the hover, 0 at the nacelle angle where the thrust of the tilted front pair cancels it (about
# 14 deg on KP-2A), negative beyond. Below the first number of a pair the split is damped in full (_yaw_split),
# from the second it is as the solver has it. Past the cancelling angle the thrust answers later than the torque,
# so the first answer to a split is the wrong way: the wider span there (measured 2026-11-30, see
# data/workspace/logs/runs/20261130-vdt-yaw-cycle).
YAW_SPLIT_NEAR = (0.15, 0.5)
YAW_SPLIT_FAR = (0.15, 0.9)
# Tail surfaces with this share of that yaw leave the solver as it is: it then turns the aircraft with them.
YAW_SPLIT_SURFACES = 0.5
# After a touchdown the rotors are not cut at once (2026-12-03 user request: the landing's rotor speeds and sound).
# The collective comes down onto the wheels over GROUND_LOWER_S from at most GROUND_LOAD_SHARE of the weight, the
# rotors run at ground idle (GROUND_IDLE_SHARE of the weight in thrust, about 35% of the hover speed) for
# GROUND_IDLE_S, and then the drives let them go and they wind down on their own drag, as they did at once before.
GROUND_LOWER_S, GROUND_IDLE_S = 1.5, 5.0
GROUND_LOAD_SHARE, GROUND_IDLE_SHARE = 0.85, 0.12


# The control law's fixed numbers that a tuning preset may change (profiles.json `tuning_presets`).
# Without a preset each keeps the value it was written with before 2026-11-27, so the default
# flight is unchanged.
LIMITS = dict(
    pitch_limit_rad=0.38,            # attitude reference limits (wing-borne; see HOVER_LIMITS)
    bank_limit_rad=0.48,
    pedal_sideslip_limit_rad=radians(9),  # full sport pedal at wing-borne speed
    lateral_accel_mps2=3.5,          # horizontal side-acceleration request
    climb_accel_mps2=4.0,            # vertical acceleration request, up / down
    sink_accel_mps2=3.0,
    altitude_hold_gain_per_s=0.65,   # captured-height hold
    altitude_hold_rate_mps=2.0,
    tilt_floor_deg=14.0,             # nacelle schedule: floor + span x conversion progress
    tilt_span_deg=76.0,
    lift_tilt_span_deg=100.0,        # ... and the wing-lift limit on it
    # Added 2026-11-28. Each default is the literal it replaces, or a value that turns it off.
    position_hold_gain_per_s=0.32,   # hands-off hover position hold
    wing_climb_slew_mps2=4.0,        # wing-borne manual climb reference slew, onset and level-off
    # Allocator weight on vertical force once wing-borne (per weight; forward force has 1 and
    # moments 15 per weight x half span), blended in with conversion progress x sin(tilt) while cruise
    # is requested (a hover-mode manual tilt keeps 3). The wing
    # trims the fixed lift rotors near zero thrust; a lower weight leaves a small lift excess to the
    # inverse lift law instead of cancelling it with ruddervator down-force and front thrust.
    wing_vertical_weight=3.0,
    blade_fraction_max=0.8,          # top of the variable-pitch blade schedule, share of the blade range
    # Automatic cruise only: a turn that needs more than this lateral acceleration lowers a speed
    # limit once the aircraft has reached 0.92 x cruise after the conversion. The limit drops at once
    # and recovers at the release rate. The speed reference follows it but never goes below
    # 1.2 x full_tilt_mps, so after a tight turn it stays at that floor until the limit climbs past
    # it. 100 never acts.
    turn_speed_accel_mps2=100.0,
    turn_speed_release_mps2=0.5,
    turn_margin_min_tilt_deg=65.0,   # above this tilt a turn relaxes on low airspeed or sink
    # Ride comfort, off at inf: slews of the horizontal acceleration request and of the attitude
    # references, above `shaping_min_airspeed_mps` forward airspeed (0: at every speed).
    accel_jerk_mps3=inf,
    pitch_rate_dps=inf,
    bank_rate_dps=inf,
    shaping_min_airspeed_mps=0.0,
    # Conversion paced by the measured acceleration, off at inf: above the acceleration limit plus
    # this margin the nacelles stop advancing and fold back by `conversion_fold_deg_per_mps2`.
    conversion_accel_margin_mps2=inf,
    conversion_fold_deg_per_mps2=20.0,
    conversion_accel_filter_s=0.5,
    tail_lift_compensation=1.0,      # share of the V-tail lift increment the inverse lift law asks of the wing
)
# Rotor-borne attitude limits, blended into the wing-borne ones with airspeed progress from the
# transition start to the full-tilt speed. Without a value each follows its wing-borne limit.
HOVER_LIMITS = dict(hover_pitch_limit_rad="pitch_limit_rad", hover_bank_limit_rad="bank_limit_rad")
# Profile values a preset may replace for its flight. `deceleration_limit_mps2`,
# `blade_reference_mps` and `conversion_tilt_rate_deg_s` default to the acceleration limit, the
# profile's own cruise speed and the default tilt slew. Added 2026-11-28, with their defaults:
# `hover_acceleration_limit_mps2` (translation without cruise, the acceleration limit),
# `cruise_acceleration_limit_mps2` (wing-borne speed hold, the acceleration limit),
# `auto_deceleration_limit_mps2` (automatic braking out of wing-borne speed, the deceleration
# limit), `braking_blend_start_mps` / `braking_blend_full_mps` (braking pitch from the rotors below
# the first speed to the wing's level pitch above the second, the transition start and full-tilt
# speeds), `auto_braking_blend` (share of that blend in automatic flight, 0) and
# `climb_release_gain_per_s` (wing-borne level-off taper, the profile's own value).
PROFILE_KEYS = ("cruise_mps", "transition_start_mps", "full_tilt_mps", "acceleration_limit_mps2",
                "deceleration_limit_mps2", "turn_jerk_mps3", "blade_reference_mps",
                "conversion_tilt_rate_deg_s", "hover_acceleration_limit_mps2",
                "cruise_acceleration_limit_mps2", "auto_deceleration_limit_mps2", "braking_blend_start_mps",
                "braking_blend_full_mps", "auto_braking_blend", "climb_release_gain_per_s")
# Return limits apply when the pilot asks to leave cruise. The nacelle rate factor defaults to 1.
HANDLING_KEYS = ("climb_angle_deg", "descent_angle_deg", "tilt_rate_factor", "speed_up_mps",
                 "speed_down_mps", "turn_accel_mps2", "return_tilt_rate_factor", "return_deceleration_mps2")
# Accepted values of the keys added on 2026-11-28, inclusive; inf only where it is the default.
# The earlier keys keep their rules: limits 0 < value <= 20 x default, profile values above 0,
# handling values from 0, gains 0.4-2 x default.
RANGES = dict(
    pedal_sideslip_limit_rad=(0.0, radians(15)),
    position_hold_gain_per_s=(0.05, 2.0), wing_climb_slew_mps2=(0.5, 20.0), wing_vertical_weight=(0.1, 6.0),
    blade_fraction_max=(0.1, 1.0), turn_speed_accel_mps2=(1.0, 100.0), turn_speed_release_mps2=(0.05, 5.0),
    turn_margin_min_tilt_deg=(0.0, 85.0), accel_jerk_mps3=(0.1, 50.0), pitch_rate_dps=(2.0, 120.0),
    bank_rate_dps=(2.0, 120.0), shaping_min_airspeed_mps=(0.0, 100.0), conversion_accel_margin_mps2=(0.0, 5.0),
    conversion_fold_deg_per_mps2=(1.0, 100.0), conversion_accel_filter_s=(0.05, 5.0),
    tail_lift_compensation=(0.0, 1.0), hover_pitch_limit_rad=(0.1, 0.7), hover_bank_limit_rad=(0.1, 0.8),
    hover_acceleration_limit_mps2=(0.1, 6.0), cruise_acceleration_limit_mps2=(0.1, 6.0),
    auto_deceleration_limit_mps2=(0.1, 6.0), braking_blend_start_mps=(0.5, 120.0),
    braking_blend_full_mps=(0.5, 120.0), auto_braking_blend=(0.0, 1.0), climb_release_gain_per_s=(0.1, 40.0),
    return_tilt_rate_factor=(0.1, 3.0), return_deceleration_mps2=(0.1, 6.0),
)


class Kp2Controller:
    def __init__(self, model, law, heading, *, control_ticks=1):
        self.model, self.law = model, law
        self.profile = model.profile
        self.defaults = {
            k: self.profile[k]
            for k in (
                "attitude_radps",
                "yaw_radps",
                "damping",
                "velocity_gain",
                "vertical_gain",
                "tilt_rate_deg_s",
            )
        }
        self.gains = dict(self.defaults)
        # The active tuning preset: its name, limits and profile values (apply_tuning).
        self.preset, self.limits, self.tuning, self.handling_tuning = None, dict(LIMITS), {}, {}
        self.heading, self.tilt, self.manual_tilt = heading, 0.0, None
        self.wind_tilt_deg = 0.0
        self.front_tilts = (0., 0.)  # Left, right, measured from vertical.
        self.nacelles = NacellePair(self.profile["nacelle_acceleration_deg_s2"], control_ticks)
        self.rear_duty_limit = 1.
        self.rear_restart_s = None
        self.altitude_goal = None
        self.handling_mode = None
        self.pilot_pedal = None  # signed manual cruise pedal, None for coordinated guidance
        self.wing_climb_ref = None
        self.track_wind = None
        self.turn_accel_mps2 = 0.0
        self.hold_position = None
        self.cruise = False
        # A route's own ceiling on the wing-borne speed (an approach speed before the last bend), or None.
        self.route_speed_limit_mps = None
        self.returning_to_hover = False
        self.post_conversion_hover = False
        self.transition = Kp2Transition(self.profile["transition_tuning"])
        self.slopes = model.surface_slopes()
        self.surfaces = (0.0, 0.0, 0.0)
        self.targets = [0.0] * 4
        self.ground_spool = None  # after a touchdown: {"t": seconds on the wheels, "start": thrusts then}
        self.rollout_trim = self.profile.get("ground_wind_trim")
        self.diagnostics = {}
        self.blade = model.blade_min
        self._reset_shaping()

    def _schedule_rear_motors(self, dt):
        """KP-2 channels 2 and 4 share the final forward-tilt ramp and the reverse throttle ramp."""
        schedule = REAR_MOTOR_SCHEDULE
        if self.cruise:
            self.rear_restart_s = None
            # In the reference P2 both tilt and maximum PWM follow the same linear progress.
            # Using hinge travel preserves that relation with VDT's different conversion rates.
            remaining = 90. - min(self.front_tilts)
            self.rear_duty_limit = limit(remaining / (90. - schedule["forward_ramp_start_deg"]), 0., 1.)
        elif self.rear_restart_s is not None or self.rear_duty_limit == 0.:
            elapsed = self.rear_restart_s or 0.
            self.rear_duty_limit = limit((elapsed - schedule["reverse_throttle_start_s"]) /
                                         schedule["reverse_throttle_ramp_s"], 0., 1.)
            self.rear_restart_s = elapsed + dt if self.rear_duty_limit < 1. else None
        else:
            # Returning before fixed-wing cutoff keeps the lift pair available.
            self.rear_duty_limit = 1.

    def _ground_thrusts(self, dt, state):
        """Rotor thrusts on the wheels (GROUND_*): none where the flight began, and after a touchdown the collective
        lowered onto the gear, a spell at ground idle, then none. `self.targets` still holds the last thrusts flown."""
        spool = self.ground_spool
        if spool is None:
            weight = self.model.mass * 9.80665
            total = sum(self.targets)
            if total <= 0:
                return [0.0] * 4
            ceiling = GROUND_LOAD_SHARE * weight
            friction = getattr(self.model, "gear_friction", 0.)
            down = 0.
            if friction > 0.:
                # Leave the gear enough normal load for wind drag and the
                # remaining ground speed. The contact model supplies the actual
                # forces, including any slip, as the drives spool down.
                roll, pitch, _ = state["angles"]
                x, y, z = state["aero_force"]
                down = cos(pitch) * (y * sin(roll) + z * cos(roll)) - x * sin(pitch)
                drag = sqrt(max(0., x * x + y * y + z * z - down * down))
                rolling = hypot(*state["velocity"][:2])
                load = (drag + self.model.mass * rolling / GROUND_LOWER_S) / friction
                ceiling = min(ceiling, max(GROUND_IDLE_SHARE * weight, weight + down - load))
            share = min(1.0, ceiling / total)
            spool = self.ground_spool = dict(t=0.0, lift_share=-down / weight,
                                             start=[thrust * share for thrust in self.targets],
                                             idle=GROUND_IDLE_SHARE * weight / 4)
        else:
            spool["t"] += dt
        t, idle = spool["t"], spool["idle"]
        if t >= GROUND_LOWER_S + GROUND_IDLE_S:
            return [0.] * 4
        k = smooth_progress(t / GROUND_LOWER_S)
        target = [thrust + (idle - thrust) * k for thrust in spool["start"]] if t < GROUND_LOWER_S else [idle] * 4
        floor = (self.rollout_trim or {}).get("idle_floor_ratio")
        if floor is None or self.model.gear_friction <= 0.:
            return target
        # For a near-level rollout, reserve normal load for aerodynamic drag
        # and slowing the aircraft. Keep the lowest idle request until the
        # next takeoff so a lull cannot spool the rotors back up.
        weight = self.model.mass * 9.80665
        x, y, z = state["aero_force"]
        drag = hypot(x, y) + self.model.mass * hypot(*state["velocity"][:2]) / GROUND_LOWER_S
        available = weight + z - drag / self.model.gear_friction
        ratio = limit(available / (4. * idle), floor, spool.get("idle_ratio", 1.))
        spool["idle_ratio"] = ratio
        scale = 1. - (1. - ratio) * k
        return [thrust * scale for thrust in target]

    def _reset_shaping(self):
        """Forget the reference-shaping and turn speed states: they restart from the present flight."""
        self.along_ref = self.pitch_ref_state = self.bank_ref_state = self.wing_pitch_ref = None
        self.accel_measured, self.last_along_speed = 0.0, None
        self.climb_accel, self.last_climb_speed = 0., None
        self.turn_speed_cap, self.turn_speed_armed = None, False

    def cfg(self, key, default=None):
        """A profile value, as the active preset sets it."""
        if key in self.tuning:
            return self.tuning[key]
        return self.profile.get(key, default)

    def handling(self, mode):
        """A manual mode's handling limits, as the active preset sets them."""
        return {**self.profile["handling"][mode], **self.handling_tuning.get(mode, {})}

    def apply_tuning(self, name, preset):
        """Fly with a tuning preset: limits, profile values, mode handling and gains, all checked.

        `preset` None returns to the profile and its default gains. Either way the reference
        shaping and the turn speed limit start again from the present flight."""
        if preset is None:
            self.preset, self.limits, self.tuning, self.handling_tuning = None, dict(LIMITS), {}, {}
            self.gains = dict(self.defaults)
            self._reset_shaping()
            return
        limits, tuning, handling, gains = self.check_tuning(preset)
        self.preset, self.limits, self.tuning, self.handling_tuning, self.gains = name, limits, tuning, handling, gains
        self._reset_shaping()

    def check_tuning(self, preset):
        """The limits, profile values, mode handling and gains a tuning preset flies with.

        Raises ValueError with the reason when anything in it is malformed or out of range. Nothing
        changes here, so a caller can check a preset before deciding to apply it."""
        sections = ("limits", "profile", "handling", "gains")
        # A section may be absent or null; one that is present must be a mapping.
        if (not isinstance(preset, dict) or preset.keys() - {"name", "name_en", "summary", "summary_en", *sections}
                or any(preset.get(key) is not None and not isinstance(preset[key], dict) for key in sections)):
            raise ValueError("튜닝 프리셋 형식을 확인하세요.")
        # Finite and small enough for float(): a huge integer would overflow instead of being refused.
        number = lambda v: type(v) in (int, float) and v == v and abs(v) < 1e308
        ranged = lambda key, v: (
            number(v) and RANGES[key][0] <= v <= RANGES[key][1] or v == inf and LIMITS.get(key) == inf
        )
        limits = dict(LIMITS)
        for key, value in (preset.get("limits") or {}).items():
            if key in RANGES:
                checked = (key in LIMITS or key in HOVER_LIMITS) and ranged(key, value)
            else:
                checked = key in LIMITS and number(value) and 0 < value <= 20 * LIMITS[key]
            if not checked:
                raise ValueError(f"튜닝 한계값을 확인하세요: {key}")
            limits[key] = float(value)
        tuning = {}
        for key, value in (preset.get("profile") or {}).items():
            checked = ranged(key, value) if key in RANGES else number(value) and value > 0
            if key not in PROFILE_KEYS or not checked:
                raise ValueError(f"튜닝 기체값을 확인하세요: {key}")
            tuning[key] = float(value)
        start = tuning.get("transition_start_mps", self.profile["transition_start_mps"])
        end = tuning.get("full_tilt_mps", self.profile["full_tilt_mps"])
        if end <= start:
            raise ValueError("완전 틸트 속도는 천이 시작 속도보다 커야 합니다.")
        if tuning.get("braking_blend_full_mps", end) <= tuning.get("braking_blend_start_mps", start):
            raise ValueError("제동 피치 전환 속도는 시작 속도보다 커야 합니다.")
        handling = {}
        for mode, values in (preset.get("handling") or {}).items():
            if mode not in self.profile["handling"] or not isinstance(values, dict):
                raise ValueError(f"조종 모드를 확인하세요: {mode}")
            for key, value in values.items():
                checked = ranged(key, value) if key in RANGES else number(value) and value >= 0
                if key not in HANDLING_KEYS or not checked:
                    raise ValueError(f"조종 한계를 확인하세요: {mode}.{key}")
            handling[mode] = {k: float(v) for k, v in values.items()}
        gains = dict(self.defaults)
        for key, value in (preset.get("gains") or {}).items():
            d = self.defaults.get(key)
            if d is None or not number(value) or not 0.4 * d <= value <= 2 * d:
                raise ValueError(f"프리셋 이득을 확인하세요: {key}")
            gains[key] = float(value)
        return limits, tuning, handling, gains

    def tune(self, changes):
        if not isinstance(changes, dict) or not changes or not changes.keys() <= self.defaults.keys():
            raise ValueError("제어기 파라미터 이름을 확인하세요.")
        for key, value in changes.items():
            d = self.defaults[key]
            if type(value) not in (float, int) or not 0.4 * d <= value <= 2 * d:
                raise ValueError("이득은 기체 기본값의 40~200% 안에서 설정하세요.")
        self.gains.update(changes)

    def _conversion_sink_limit(self, tuning, vertical_speed, climb, dt):
        """Nacelle travel that preserves vertical support over the drive response time."""
        if self.last_climb_speed is not None:
            accel = (vertical_speed - self.last_climb_speed) / dt
            self.climb_accel += min(1., dt / tuning["accel_filter_s"]) * (accel - self.climb_accel)
        self.last_climb_speed = vertical_speed
        deficit = climb - vertical_speed - tuning["lookahead_s"] * self.climb_accel
        if deficit <= 0.:
            return inf
        # Hold at the design deficit and reverse progressively as lift falls
        # further behind. The hinge acceleration and speed limits still apply.
        pace = max(-1., 1. - deficit / tuning["hold_deficit_mps"])
        return max(8., self.tilt + self.gains["tilt_rate_deg_s"] * dt * pace)

    def _tilt_reference(self, fraction, forward, vertical_speed, climb, aero_z, sink_limit=None):
        manual = self.manual_tilt is not None
        assisted = self.wind_tilt_deg > 0. and not manual and not self.cruise
        requested = self.manual_tilt if manual else (90.0 if self.cruise else limit(self.wind_tilt_deg, 0., 16.))
        # Leave enough thrust near vertical to support the aircraft until the
        # wing is carrying the load. Small manual trim remains available in hover.
        trim = min(requested, 16.0) if (manual or assisted) and not self.cruise else 0.0
        lim = self.limits
        speed_limit = max(trim, lim["tilt_floor_deg"] + lim["tilt_span_deg"] * fraction)
        target, reason = min(requested, speed_limit), "airspeed" if requested > speed_limit else "none"
        wing_borne = (
            self.handling_mode is not None and self.tilt >= 85 and forward >= self.cfg("full_tilt_mps")
        )
        if not wing_borne and (self.model.blade_max != self.model.blade_min or manual or assisted):
            wing_share = limit(-aero_z / (self.model.mass * 9.80665), 0.0, 1.0)
            lift_limit = max(trim, lim["tilt_floor_deg"] + lim["lift_tilt_span_deg"] * wing_share)
            if target > lift_limit:
                target, reason = lift_limit, "wing_lift"
            # During conversion use measured sink to recover vertical support.
            # An established wing-borne climb uses pitch and retains forward thrust.
            if sink_limit is None:
                sink_limit = max(8.0, self.tilt - 3.0) if vertical_speed < climb - 0.25 else inf
            if target > sink_limit:
                target, reason = sink_limit, "sink_rate"
        return target, reason

    def _hover_heading_rate(self, state, requested):
        """Limit broadside flow as the wing unloads, leaving manual yaw and tilt in command."""
        trim = self.profile.get("rotor_crossflow")
        if (not trim or self.cruise or not (self.returning_to_hover or self.post_conversion_hover)
                or self.handling_mode or self.pilot_pedal is not None
                or self.manual_tilt is not None):
            return requested
        full, end = trim["tilt_fade_deg"]
        tilt = state["tilt_deg"]
        if tilt >= end:
            return requested
        u, v, _ = state["body_air"]
        slip = atan2(v, max(trim["forward_floor_mps"], u))
        start, maximum = trim["return_slip_deg" if self.returning_to_hover else "hover_slip_deg"]
        low, high = trim["flow_mps"]
        share = (smooth_progress((abs(degrees(slip)) - start) / (maximum - start))
                 * smooth_progress((hypot(u, v) - low) / (high - low))
                 * smooth_progress((end - tilt) / (end - full)))
        cap = trim["rate_limit_radps"]
        return requested + share * (limit(trim["turn_gain_per_s"] * slip, -cap, cap) - requested)

    def _allocation_slopes(self, state):
        """Resolve the delivered surface authority as the wing hands lift back to the rotors."""
        if self.cruise:
            return self.slopes
        if self.returning_to_hover and self.profile.get("conversion_support"):
            # The heavy airframe still carries most of its weight on the wing
            # with both hinges upright. Even at nominal incidence the projected
            # V-tail lift changes axial force while the aircraft is braking.
            m = self.model
            idle = self.profile["surface_motion"]["load_ratio"][0]
            if state["qbar"] * m.area > idle * m.mass * 9.80665:
                return m.body_surface_slopes(state["body_air"], self.slopes)
            return self.slopes
        trim = self.profile.get("rotor_crossflow")
        if not trim:
            return self.slopes
        air = state["body_air"]
        u, v, w = air
        # Near a standstill a tiny reversal can turn the reported incidence
        # through 180 degrees in one tick. Fade the rotation with flow speed.
        low, high = trim["flow_mps"]
        speed = hypot(u, v, w)
        if speed <= low:
            return self.slopes
        start, full = self.model.incidence_blend_deg
        incidence = abs(degrees(atan2(w, u)))
        if incidence <= start:
            return self.slopes
        projected = self.model.body_surface_slopes(air, self.slopes)
        if incidence >= full and speed >= high:
            return projected
        share = (smooth_progress((incidence - start) / (full - start))
                 * smooth_progress((speed - low) / (high - low)))
        return [tuple(a + share * (b - a) for a, b in zip(neutral, actual))
                for neutral, actual in zip(self.slopes, projected)]

    def _front_tilt_targets(self, state, yaw_torque, tilt_rate, dt):
        # At low collective tilt a diagonal thrust split can lose its yaw leverage.
        # Advancing the left front rotor and retarding the right generates positive yaw.
        assist = self.transition.tuning.get("yaw_assist")
        # In reverse flow the fin can hold a light airframe tail to wind even
        # at the limit of its diagonal split. From the vertical stop there is
        # room to advance only one side. Use the same hinge and allocator as
        # in conversion, fading to neutral before the wheels take the load.
        trim = self.profile.get("rotor_crossflow")
        if (trim and (hover := trim.get("hover_yaw")) and not self.cruise and self.tilt == 0.
                and self.manual_tilt is None and self.pilot_pedal is None and not self.handling_mode
                and not state["grounded"] and state["body_air"][0] < -trim["forward_floor_mps"]):
            error = degrees(remainder(self.heading - state["angles"][2], 2. * pi))
            start, full = hover["heading_error_deg"]
            low, high = hover["clearance_m"]
            floor = trim["forward_floor_mps"]
            demand = (smooth_progress((abs(error) - start) / (full - start))
                      * smooth_progress((state["height"] - low) / (high - low))
                      * smooth_progress((-state["body_air"][0] - floor) / (trim["flow_mps"][0] - floor)))
            angle = hover["max_tilt_deg"] * demand
            target = (angle, 0.) if error > 0. else (0., angle)
            return self.nacelles.plan(state["front_tilts"], target, tilt_rate, dt)
        offset = 0.
        if assist and self.cruise and self.manual_tilt is None and self.tilt < assist["fade_end_deg"]:
            m = self.model
            leverage = cos(radians(self.tilt)) * sum(
                abs(m.arms[i][1]) * max(0., state["thrust"][i]) for i in (0, 2)
            )
            if leverage > 0.:
                surface_yaw = sum(slope[5] * pos for slope, pos in zip(self.slopes, state["surfaces"]))
                neutral_yaw = state["aero_moment"][2] - surface_yaw * state["qbar"] * m.area * m.span
                fade = 1. - smooth_progress((self.tilt - assist["fade_start_deg"]) /
                                            (assist["fade_end_deg"] - assist["fade_start_deg"]))
                start, full = assist["crossflow_mps"]
                crossflow = smooth_progress((abs(state["body_air"][1]) - start) / (full - start))
                room = min(self.tilt, 90. - self.tilt, assist["max_offset_deg"])
                offset = limit(degrees((yaw_torque - neutral_yaw) / leverage) * fade * crossflow, -room, room)
        return self.nacelles.plan(state["front_tilts"], (self.tilt + offset, self.tilt - offset), tilt_rate, dt)

    def update(self, s, command, dt):
        m, g = self.model, self.gains
        north, east, climb, turn = command
        roll, pitch, yaw = s["angles"]
        cr, sr, cp, sp = cos(roll), sin(roll), cos(pitch), sin(pitch)
        cy, sy = cos(yaw), sin(yaw)
        vn, ve, vz = s["velocity"]
        forward = s["forward"]
        lim = self.limits
        transition = self.transition
        start, end = self.cfg("transition_start_mps"), self.cfg("full_tilt_mps")
        cruise_speed = self.cfg("cruise_mps")
        if self.route_speed_limit_mps is not None:
            # A route's approach speed is the cruise for everything that reads it: the speed held, and the margins
            # that otherwise take a wing below 0.82 of cruise for a reconversion and stand the nacelles up.
            cruise_speed = min(cruise_speed, self.route_speed_limit_mps)
        handling = self.handling(self.handling_mode) if self.handling_mode else None
        manual_wing = bool(handling and self.cruise and forward >= self.cfg("full_tilt_mps"))
        wing_control = self.profile.get("wing_control")
        guided_climb = wing_control and not handling and self.cruise and self.tilt > 50.
        wind_n, wind_e = s["wind"][:2]
        if wing_control:
            # The ground-track reference follows prevailing wind. The plant, speed and slip loops
            # still see each gust. Track the wind through hover to enter conversion without a step.
            if self.track_wind is not None:
                share = -expm1(-dt / wing_control["track_wind_filter_s"])
                prev_n, prev_e = self.track_wind
                wind_n, wind_e = prev_n + share * (wind_n - prev_n), prev_e + share * (wind_e - prev_e)
            self.track_wind = wind_n, wind_e
        if not (manual_wing or guided_climb):
            self.wing_climb_ref = None
        # Once down it stays down until a climb is asked for: a light aircraft in a strong gust can be lifted off its
        # wheels for a moment by the gust and the lowering collective, and the flight counts it landed at the first
        # contact (as the cut to no thrust held it down before, the lowering collective now sets it back).
        if climb > 0:
            self.ground_spool = None
        if (s["grounded"] or self.ground_spool is not None) and climb <= 0:
            self.heading, self.altitude_goal, self.hold_position = yaw, None, None
            self.tilt, self.cruise, self.manual_tilt = 0.0, False, None
            self.wind_tilt_deg = 0.0
            self.front_tilts = self.nacelles.plan(s["front_tilts"], (0., 0.), g["tilt_rate_deg_s"], dt)
            self.rear_duty_limit, self.rear_restart_s = 1., None
            self.returning_to_hover = False
            self.post_conversion_hover = False
            transition.update(s, False, None, (start, end, cruise_speed), dt)
            self.turn_accel_mps2 = 0.0
            self.targets, self.surfaces = self._ground_thrusts(dt, s), (0.0, 0.0, 0.0)
            self._reset_shaping()
            ground_damping = self.profile.get("ground_roll_rate_gain_s")
            if ground_damping and s["qbar"] > 1.0:
                # The unbraked gear supports the weight. Dampen wheel-load transfer
                # and use aerodynamic yaw authority to face a strong changing wind.
                qs = s["qbar"] * m.area
                aileron, left, right = s["surfaces"]
                aileron -= s["aero_moment"][0] / (qs * m.span * self.slopes[0][3])
                # Bound the feedback moment as the aileron gains authority in wind.
                reference_q = self.profile.get("ground_roll_gain_qbar_pa")
                if reference_q and s["qbar"] > reference_q:
                    ground_damping *= reference_q / s["qbar"]
                aileron += ground_damping * s["rates"][0]
                tail = (left - right) / 2
                pitch_trim = 0.
                wn, we, down = s["wind"]
                wind_speed = hypot(wn, we)
                align_speed = self.profile["landing_alignment_wind_mps"]
                trim = self.rollout_trim if self.ground_spool else self.profile.get("ground_wind_trim")
                fade = trim.get("side_trim_fade_mps", 0.) if trim and self.ground_spool else 0.
                if wind_speed >= align_speed:
                    yaw_slope = self.slopes[1][5] - self.slopes[2][5]
                    tail -= s["aero_moment"][2] / (qs * m.span * yaw_slope)
                    wind_error = remainder(atan2(-we, -wn) - yaw, 2 * pi)
                    heading_gain = self.profile["ground_wind_heading_gain"]
                    pitch_schedule = trim if self.ground_spool else (trim or {}).get("preflight")
                    if pitch_schedule:
                        # Before launch, lower the nose as a strong headwind
                        # unloads the mains. During spool-down use the plant's
                        # separate trim, applied only in a measured updraft.
                        onset = pitch_schedule["start_mps"]
                        pitch_trim = pitch_schedule["tail_norm"] * smooth_progress(
                            (forward - onset) / (pitch_schedule["full_mps"] - onset))
                        if self.ground_spool:
                            pitch_trim *= smooth_progress(-down / trim["full_updraft_mps"])
                    if trim and self.ground_spool:
                        # Keep the departure's full steering authority. As the
                        # rotors spool down after landing, chasing each gust
                        # with full tail travel rocks the wheels.
                        share = smooth_progress((hypot(wind_n, wind_e) - trim["start_mps"])
                                                / (trim["full_mps"] - trim["start_mps"]))
                        heading_gain = trim["low_gain"] + share * (heading_gain - trim["low_gain"])
                        # A wing still carrying weight at touchdown leaves less
                        # friction for a crosswind. Hold that load estimate as
                        # the gear settles so each bounce cannot switch gains.
                        lift = self.ground_spool["lift_share"]
                        unload = smooth_progress((lift - trim["unload_start"])
                                                 / (trim["unload_full"] - trim["unload_start"]))
                        correction = (1. - share) * unload
                        heading_gain += correction * (trim["unloaded_gain"] - trim["low_gain"])
                        wind_error -= correction * trim["yaw_damping_s"] * s["rates"][2]
                        # After spool-down a crosswind can still exhaust the
                        # lateral grip. Blend in steering with speed so small
                        # gusts at the alignment threshold do not rock the gear.
                        if window := trim.get("realign_deg"):
                            start_angle, full_angle = window
                            turn_in = smooth_progress((abs(degrees(wind_error)) - start_angle)
                                                      / (full_angle - start_angle))
                            authority = smooth_progress((wind_speed - align_speed)
                                                        / (trim["realign_full_mps"] - align_speed))
                            heading_gain = max(heading_gain, trim["unloaded_gain"] * turn_in * authority)
                        if (steer := trim.get("crossload")) and m.gear_friction > 0.:
                            # On a near-level rollout, drag and side force draw
                            # on the same tire grip. Wing lift reduces its normal
                            # load. Actual contact forces still come from the plant.
                            weight = m.mass * 9.80665
                            fx, fy, fz = s["aero_force"]
                            normal = max(.1 * weight, weight + fz)
                            # With full headwind steering, drag alone must
                            # not engage the crosswind damper as well. The
                            # normal-load budget in _ground_thrusts still
                            # includes all drag, even with lateral trim.
                            force = abs(fy) if steer.get("lateral_only") else hypot((1. - share) * fx, fy)
                            demand = force / (m.gear_friction * normal)
                            low, high = steer["friction_share"]
                            assist = smooth_progress((demand - low) / (high - low))
                            heading_gain = max(heading_gain, steer["heading_gain"] * assist)
                            wind_error -= steer["yaw_damping_s"] * assist * s["rates"][2]
                    tail -= heading_gain * wind_error
                if wind_speed < align_speed + fade:
                    # The opposing side-force and yaw corrections can each
                    # saturate. Blend their attainable commands at handover.
                    side_slope = self.slopes[1][1] - self.slopes[2][1]
                    side = (left - right) / 2 - s["aero_force"][1] / (qs * side_slope)
                    if wind_speed < align_speed:
                        tail = side
                    else:
                        blend = smooth_progress((wind_speed - align_speed) / fade)
                        tail = (1. - blend) * limit(side, -1., 1.) + blend * limit(tail, -1., 1.)
                tail = limit(tail, -1., 1.)
                self.surfaces = (limit(aileron, -1., 1.), limit(pitch_trim + tail, -1., 1.),
                                 limit(pitch_trim - tail, -1., 1.))
            self.diagnostics = dict(
                roll_ref_deg=0.0,
                sideslip_ref_deg=None,
                pitch_ref_deg=0.0,
                heading_ref_deg=degrees(yaw) % 360,
                climb_ref_mps=0.0,
                speed_ref_mps=0.0,
                tilt_ref_deg=0.0,
                tilt_limit="none",
                preset=self.preset,
                solved=True,
                residual=0.0,
                rotor_yaw_share=1.0,
            )
            return
        if self.cruise != transition.cruise:
            self.returning_to_hover = not self.cruise
            self.post_conversion_hover = False
        if self.returning_to_hover and s["tilt_deg"] <= .01 and hypot(vn, ve) < .5 * start:
            self.returning_to_hover = False
            # Keep crosswind assistance available through final descent only.
            # An initial hover must still be able to align to its departure leg.
            self.post_conversion_hover = True
        was_transition = transition.mode
        transition.update(s, self.cruise, self.manual_tilt, (start, end, cruise_speed), dt)
        transitioning = transition.mode is not None
        if was_transition and not transitioning and self.manual_tilt in (None, 0, 90):
            self.altitude_goal = transition.height_goal if was_transition in ("climb", "path") else self.altitude_goal
        if abs(climb) > 0.001:
            self.altitude_goal = None
        else:
            # Finish levelling off before capturing altitude. An immediate altitude
            # hold would command a dive back to the point where the stick was released.
            capturing = manual_wing and (abs(self.wing_climb_ref or 0.0) > 0.05 or abs(vz) > 0.35)
            if self.altitude_goal is None and not capturing:
                self.altitude_goal = s["height"]
            if self.altitude_goal is not None:
                hold_rate = lim["altitude_hold_rate_mps"]
                climb = limit(lim["altitude_hold_gain_per_s"] * (self.altitude_goal - s["height"]), -hold_rate, hold_rate)
        if transitioning:
            climb = transition.vertical_goal(s, climb)
            if transition.vertical_overridden or transition.mode not in ("climb", "path"):
                held_height = self.altitude_goal if self.altitude_goal is not None else s["height"]
                transition.height_goal = transition.route_height if transition.route_height is not None else held_height
        if manual_wing or guided_climb:
            if self.wing_climb_ref is None:
                self.wing_climb_ref = vz
            # Ramp the level-to-climb handover before the inverse lift law asks for pitch.
            rate = lim["wing_climb_slew_mps2"] if manual_wing else wing_control["climb_slew_mps2"]
            release_gain = self.cfg("climb_release_gain_per_s")
            error = climb - self.wing_climb_ref
            if release_gain is not None and self.altitude_goal is None and self.wing_climb_ref > 0 and climb == 0:
                # Taper the last part of level-off on the full-size aircraft. This
                # avoids a sharp load reversal before the wing regains trim speed.
                rate = limit(release_gain * abs(error), 0.1, rate)
            self.wing_climb_ref = approach(self.wing_climb_ref, climb, rate * dt)
            climb = self.wing_climb_ref
        desired_speed = 0.0
        turn_margin = 1.0
        fraction = limit((forward - start) / (end - start), 0.0, 1.0)
        # Transfer the pedals from rotor yaw rate to aerodynamic sideslip as the
        # nacelles move forward. Automatic guidance still commands coordinated turns.
        pedal_rate = 0.0
        surface_share = 0.0
        pedal_share = 0.0
        if self.cruise:
            speed_offset = north * cy + east * sy
            # The route turn's lateral acceleration, as the route guidance allows it (a plant's profile may raise it).
            slower, faster, turn_accel = 3.0, 6.0, self.profile.get("route_turn_accel_mps2", 3.2)
            if handling:
                slower, faster = handling["speed_down_mps"], handling["speed_up_mps"]
                turn_accel = handling["turn_accel_mps2"]
            desired_speed = cruise_speed + limit(speed_offset, -slower, faster)
            if transitioning and transition.intermediate:
                desired_speed = transition.stage_speed
            # The automatic turn speed limit waits until the conversion has first reached 0.92 x
            # cruise, the speed at which the automatic procedures count it complete.
            self.turn_speed_armed = self.turn_speed_armed or forward >= 0.92 * cruise_speed
            if handling or not self.turn_speed_armed:
                self.turn_speed_cap = None
            else:
                cap = lim["turn_speed_accel_mps2"] / abs(radians(turn)) if abs(turn) > 1e-6 else inf
                if self.turn_speed_cap is not None:
                    cap = min(cap, self.turn_speed_cap + lim["turn_speed_release_mps2"] * dt)
                self.turn_speed_cap = cap if cap < desired_speed else None
                if self.turn_speed_cap is not None:
                    desired_speed = max(min(desired_speed, 1.2 * self.cfg("full_tilt_mps")), self.turn_speed_cap)
            turn_speed = max(4.0, forward)
            if self.tilt > lim["turn_margin_min_tilt_deg"]:
                # A sharp loss of airspeed or height leaves less lift for a turn.
                # Relax the turn until the wing regains vertical support.
                speed_margin = limit((forward / desired_speed - 0.68) / 0.20, 0, 1)
                sink_margin = limit(1 - max(0.0, -vz - 0.9) / 2.4, 0, 1) if climb >= 0 else 1.0
                turn_margin = min(speed_margin, sink_margin)
                turn_accel *= turn_margin
            if wing_control or self.pilot_pedal is not None:
                surface_share = fraction * limit((self.tilt - 55.0) / 30.0, 0.0, 1.0)
            if self.pilot_pedal is not None:
                pedal_rate = self.pilot_pedal * self.profile["yaw_rate_deg_s"]
                pedal_share = surface_share
            accel_goal = limit(radians(turn) * turn_speed, -turn_accel, turn_accel)
            self.turn_accel_mps2 = approach(
                self.turn_accel_mps2, accel_goal, self.cfg("turn_jerk_mps3") * dt
            )
            turn = degrees(self.turn_accel_mps2 / turn_speed)
        else:
            self.turn_accel_mps2 = 0.0
            self.turn_speed_cap, self.turn_speed_armed = None, False
        heading_rate = radians(turn + (1.0 - pedal_share) * pedal_rate)
        heading_rate = self._hover_heading_rate(s, heading_rate)
        heading_error = remainder(self.heading + heading_rate * dt - yaw, 2 * pi)
        self.heading = yaw + (1.0 - pedal_share) * limit(heading_error, -0.5, 0.5)
        if self.cruise:
            north = desired_speed * cos(self.heading) + s["wind"][0]
            east = desired_speed * sin(self.heading) + s["wind"][1]
        elif transitioning and transition.intermediate and hypot(north, east) < .01:
            desired_speed = transition.stage_speed
            north = desired_speed * cos(self.heading) + s["wind"][0]
            east = desired_speed * sin(self.heading) + s["wind"][1]
        if abs(north) + abs(east) < 0.001:
            if self.hold_position is None and hypot(vn, ve) < 0.5:
                self.hold_position = s["position"]
            if self.hold_position is not None:
                hold_gain = lim["position_hold_gain_per_s"]
                north, east = [
                    limit(hold_gain * (goal - p), -4.0, 4.0) for goal, p in zip(self.hold_position, s["position"])
                ]
        else:
            self.hold_position = None
        acceleration_limit = self.cfg("acceleration_limit_mps2", 2.0)
        deceleration_limit = self.cfg("deceleration_limit_mps2", acceleration_limit)
        if self.cruise:
            if self.tilt >= 90.0 and forward >= end:
                # Wing-borne speed hold: a preset may chase gusts less hard than it converts.
                acceleration_limit = self.cfg("cruise_acceleration_limit_mps2", acceleration_limit)
            braking_limit = deceleration_limit
        else:
            if self.returning_to_hover and handling and not transitioning and self.manual_tilt in (None, 0.):
                # Standard pilot return can have its own braking cap. Preserve a preset's
                # longitudinal limits unless it explicitly tunes this mode's return.
                mode_limits = handling
                if "deceleration_limit_mps2" in self.tuning or "acceleration_limit_mps2" in self.tuning:
                    mode_limits = self.handling_tuning.get(self.handling_mode, {})
                deceleration_limit = mode_limits.get("return_deceleration_mps2", deceleration_limit)
            auto_deceleration = self.cfg("auto_deceleration_limit_mps2")
            if auto_deceleration is not None and not handling:
                # Automatic braking out of wing-borne speed may brake harder while the wing still
                # carries load; the extra limit fades out between twice the transition start and it.
                fade = limit((forward - start) / start, 0.0, 1.0)
                deceleration_limit += fade * (auto_deceleration - deceleration_limit)
            # Translation on the rotors pitches them by atan(acceleration / g): its own limit, and
            # the deceleration limit only while braking a forward ground track (blended in by the
            # ground speed along the heading from half the transition start speed to that speed, so a
            # headwind's airspeed does not give a backward translation that limit).
            acceleration_limit = self.cfg("hover_acceleration_limit_mps2", acceleration_limit)
            forward_ground = vn * cy + ve * sy
            forward_flight = limit((forward_ground - 0.5 * start) / (0.5 * start), 0.0, 1.0)
            braking_limit = acceleration_limit + forward_flight * (deceleration_limit - acceleration_limit)
        if transitioning:
            if self.cruise:
                acceleration_limit *= transition.response_factor
            else:
                braking_limit += forward_flight * (transition.deceleration - braking_limit)
        along = limit(
            g["velocity_gain"] * ((north - vn) * cy + (east - ve) * sy),
            -braking_limit,
            acceleration_limit,
        )
        return_support = 0.
        thrust_share = transition.tuning.get("return_sink_thrust_share")
        if thrust_share and not self.cruise and self.manual_tilt is None:
            # The full-size front motors take time to recover after braking. If the wing
            # loses lift in a fading gust, ease the brake while turning the hinges upright.
            return_support = (smooth_progress((s["tilt_deg"] - 40.) / 28.) *
                              smooth_progress((min(climb, 0.) - vz - .05) / .60))
            along += return_support * thrust_share * (acceleration_limit - along)
        vertical_gain = g["vertical_gain"]
        schedule = self.profile.get("hover_vertical_trim")
        if schedule and not self.cruise:
            strength = smooth_progress((hypot(*s["wind"][:2]) - schedule["start_mps"])
                                       / (schedule["full_mps"] - schedule["start_mps"]))
            vertical_gain *= 1. + schedule["gain_boost"] * strength
        up = limit(vertical_gain * (climb - vz), -lim["sink_accel_mps2"], lim["climb_accel_mps2"])
        # Ride-comfort slews act above the shaping airspeed; below it they follow the live request.
        shaping = lim["shaping_min_airspeed_mps"] <= 0 or forward > lim["shaping_min_airspeed_mps"]
        if lim["accel_jerk_mps3"] < inf:
            # Ride comfort: ramp the horizontal acceleration request instead of stepping it.
            if shaping:
                self.along_ref = approach(along if self.along_ref is None else self.along_ref, along,
                                          lim["accel_jerk_mps3"] * dt)
            else:
                self.along_ref = along
            along = self.along_ref
        support = (self.profile.get("conversion_support") if self.cruise and not self.turn_speed_armed
                   and self.manual_tilt is None and not handling else None)
        sink_limit = None
        if support:
            sink_limit = self._conversion_sink_limit(support, vz, climb, dt)
        elif self.last_climb_speed is not None:
            self.climb_accel, self.last_climb_speed = 0., None
        target_tilt, tilt_limit = self._tilt_reference(fraction, forward, vz, climb, s["aero_force"][2], sink_limit)
        if transitioning:
            scenario_tilt = transition.tilt_target(s, target_tilt, fraction)
            if not self.cruise:
                # A delayed reconversion can retain wing-borne thrust, but the
                # conversion corridor and unexpected sink both demand vertical support.
                corridor = lim["tilt_floor_deg"] + lim["tilt_span_deg"] * fraction
                scenario_tilt = min(scenario_tilt, corridor)
                if vz < climb - .65:
                    scenario_tilt = min(scenario_tilt, max(0., s["tilt_deg"] - 8.))
                if not transition.intermediate:
                    scenario_tilt = min(self.tilt, scenario_tilt)
            if scenario_tilt != target_tilt:
                target_tilt = scenario_tilt
                if tilt_limit == "none":
                    tilt_limit = "transition_profile"
        if self.cruise and self.manual_tilt is None and vz < -1.0 and climb >= 0 and self.tilt > 55:
            sink_tilt = 90.0 - 12.0 * min(3.0, -vz - 1.0)
            if target_tilt > sink_tilt:
                target_tilt, tilt_limit = sink_tilt, "sink_rate"
        reserve = transition.tuning.get("sink_tilt_reserve_deg")
        if reserve and self.cruise and self.manual_tilt is None and self.tilt > 55.:
            # As the gust falls away at conversion speed, the heavy aircraft needs
            # vertical thrust before the two V-tails run out of pitch authority.
            speed_margin = 1. - smooth_progress((forward / cruise_speed - .82) / .12)
            sinking = smooth_progress((min(climb, 0.) - vz - .08) / .65)
            limit_for_sink = 90. - reserve * speed_margin * sinking
            if limit_for_sink < target_tilt:
                target_tilt, tilt_limit = limit_for_sink, "sink_rate"
        margin = lim["conversion_accel_margin_mps2"]
        if margin < inf:
            # Pace the conversion by the measured acceleration along the heading. Tilted rotors that
            # also hold the pitch moment push the aircraft faster than requested; fold them back.
            along_speed = vn * cy + ve * sy
            if self.last_along_speed is not None:
                raw = (along_speed - self.last_along_speed) / dt
                self.accel_measured += (raw - self.accel_measured) * min(1.0, dt / lim["conversion_accel_filter_s"])
            self.last_along_speed = along_speed
            excess = self.accel_measured - acceleration_limit - margin
            # Below a sixth of the conversion the attitude, not the nacelles, sets the acceleration.
            if self.cruise and self.manual_tilt is None and excess > 0 and 0.15 < fraction and forward < end:
                paced = max(0.0, self.tilt - lim["conversion_fold_deg_per_mps2"] * excess)
                if paced < target_tilt:
                    target_tilt, tilt_limit = paced, "acceleration"
        tilt_rate = g["tilt_rate_deg_s"]
        if transitioning and not handling:
            tilt_rate *= transition.response_factor
        if self.handling_mode is not None:
            tilt_rate *= handling["tilt_rate_factor"]
            if not self.cruise and target_tilt < self.tilt:
                # A manual mode may return the nacelles to vertical at its own rate.
                tilt_rate *= handling.get("return_tilt_rate_factor", 1.0)
        if transitioning and transition.mode == "short_stop":
            tilt_rate *= transition.tuning["short_stop_tilt_factor"]
        if m.blade_max != m.blade_min and target_tilt > self.tilt and forward < end:
            # The full-size plant builds rotor thrust slowly. Advancing the
            # hinges faster than its tested conversion rate can outrun lift.
            tilt_rate = min(tilt_rate, self.cfg("conversion_tilt_rate_deg_s", self.defaults["tilt_rate_deg_s"]))
        if self.cruise and transition.forward_rate_limit_deg_s is not None and target_tilt > self.tilt:
            tilt_rate = min(tilt_rate, transition.forward_rate_limit_deg_s)
        if return_support and target_tilt < self.tilt:
            recovery_rate = g["tilt_rate_deg_s"] * self.handling("sport")["tilt_rate_factor"]
            tilt_rate += return_support * max(0., recovery_rate - tilt_rate)
        self.tilt = approach(self.tilt, target_tilt, tilt_rate * dt)
        tilt = radians(self.tilt)
        wing_blend = fraction * sin(tilt)
        # Hover tracks ground velocity. Introduce the cruise crosswind drift as
        # airspeed and nacelle angle increase, and remove it on the return to hover.
        if self.cruise:
            track_cos, track_sin = cos(self.heading), sin(self.heading)
            cross_speed_error = vn * track_sin - ve * track_cos
        else:
            track_cos, track_sin = cy, sy
            cross_speed_error = (east - ve) * cy - (north - vn) * sy
        crosswind = wind_e * track_cos - wind_n * track_sin
        side = limit(g["velocity_gain"] * (cross_speed_error + wing_blend * crosswind),
                     -lim["lateral_accel_mps2"], lim["lateral_accel_mps2"])
        # Inverse attached-flow CL at the desired vertical load, including bank.
        cl = m.mass * (9.80665 + up) / (max(1.0, s["qbar"]) * m.area * max(0.7, cr))
        if self.cruise and self.tilt > 65:
            # The clean-wing table excludes the lift increments of the deflected V-tail.
            # Request that missing lift from incidence as the nacelles move forward.
            left, right = s["surfaces"][1:]
            tail_cl = (m.tables["CL_lrv"](m.surface_limits_deg[1] * left)
                       + m.tables["CL_rrv"](m.surface_limits_deg[2] * right))
            if lim["tail_lift_compensation"] != 1.0:
                # A tail pushing down only because the wing over-lifts would otherwise ask the
                # wing for still more lift; a preset may weaken that loop.
                tail_cl *= lim["tail_lift_compensation"]
            cl -= fraction * limit((self.tilt - 65.) / 20., 0., 1.) * tail_cl
        lo, hi = -8.0, 10.0
        for _ in range(9):
            mid = (lo + hi) * 0.5
            if m.tables["CL"](mid, 0) < cl:
                lo = mid
            else:
                hi = mid
        alpha = radians(0.5 * (lo + hi))
        if support:
            # The inverse lift law assumes a wing carrying the full weight.
            # Leave the V-tail pitch authority while the rotors still carry a
            # share, and release this demand limit as airspeed builds.
            cap = support["wing_incidence_deg"]
            release = smooth_progress((forward / end - 1.) / (support["release_speed_ratio"] - 1.))
            alpha = min(alpha, radians(cap + (10. - cap) * release))
        # A slip generated with the pedals must not become a bank demand through
        # the track-hold loop. In manual wing-borne flight only the roll stick sets bank.
        bank_accel = side * (1.0 - pedal_share)
        pitch_accel = 0.50 * 9.80665 * sin(tilt) - along
        pitch_blend = fraction
        if self.cruise:
            bank_accel += radians(turn) * max(0.0, forward)
            bank_accel *= turn_margin
        else:
            # Tilt the rotor lift against measured aerodynamic drift at low
            # ground speed. A headwind alone must not select cruise pitch in hover.
            ground_speed = hypot(vn, ve)
            trim = (1 - sin(tilt)) * limit(1 - ground_speed / self.profile["hover_trim_groundspeed_mps"], 0, 1)
            fx, fy, fz_aero = s["aero_force"]
            bank_accel -= trim * (cr * fy - sr * fz_aero) / m.mass
            pitch_accel += trim * (cp * fx + sp * (sr * fy + cr * fz_aero)) / m.mass
            pitch_blend = wing_blend
        bank_ref = atan2(bank_accel, 9.80665)
        rotor_pitch = atan2(pitch_accel, 9.80665 + up)
        # Attitude limits: rotor-borne ones blend into the wing-borne ones with airspeed progress.
        hover_pitch = lim.get("hover_pitch_limit_rad", lim["pitch_limit_rad"])
        hover_bank = lim.get("hover_bank_limit_rad", lim["bank_limit_rad"])
        pitch_limit = hover_pitch + fraction * (lim["pitch_limit_rad"] - hover_pitch)
        bank_limit = hover_bank + fraction * (lim["bank_limit_rad"] - hover_bank)
        if (transitioning and transition.mode == "short_stop" and self.preset is None
                and s["height"] > 8. and abs(roll) < radians(8)):
            brake_pitch = radians(transition.tuning.get("short_stop_low_speed_pitch_deg", 0.))
            pitch_limit += max(0., brake_pitch - pitch_limit) * (1. - smooth_progress((forward / end - .62) / .22))
        if not self.cruise and forward > start:
            # With upright rotors a nose-down gust correction can make the wing
            # push down harder than the rotors can lift. Retain incidence when
            # headwind dynamic pressure approaches the aircraft's wing loading.
            protection = self.profile["hover_wind"]
            pressure_ratio = s["qbar"] * m.area / (m.mass * 9.80665)
            start_ratio, full_ratio = protection["pressure_ratio_start"], protection["pressure_ratio_full"]
            support = (1 - sin(tilt)) * limit((pressure_ratio - start_ratio) / (full_ratio - start_ratio), 0, 1)
            support *= limit(1 - ground_speed / self.profile["hover_trim_groundspeed_mps"], 0, 1)
            incidence = atan2(s["body_air"][2], forward)
            pitch_floor = pitch + radians(protection["minimum_incidence_deg"]) - incidence
            rotor_pitch += support * max(0.0, pitch_floor - rotor_pitch)
            wind_bank = bank_limit + support * (protection["maximum_bank_rad"] - bank_limit)
            bank_ref = limit(bank_ref, -wind_bank, wind_bank)
        wing_pitch = alpha + atan2(climb + s["wind"][2] + 0.6 * (climb - vz), max(5.0, forward))
        if manual_wing:
            # The inverse lift law above already asks for vertical acceleration. Blend
            # in the desired path instead of applying the same speed error a second time.
            wn, we, wd = s["wind"]
            horizontal_air = hypot(vn - wn, ve - we)
            path_angle = atan2(vz + wd, horizontal_air)
            demand_path = atan2(climb + wd, horizontal_air)
            incidence = alpha + 0.6 * (demand_path - path_angle)
            wing_pitch = path_angle + limit(incidence, radians(-8.0), radians(10.0))
        # Manual modes, and automatic flight by its `auto_braking_blend` share, keep the wing pitch
        # while braking where the wing can still carry the load (the braking blend speeds).
        braking_blend = 1.0 if handling or transitioning else self.cfg("auto_braking_blend", 0.0)
        if braking_blend > 0 and not self.cruise and along < 0 and rotor_pitch > wing_pitch:
            # While decelerating, the wing can still carry the vertical load after
            # the nacelles rotate upright. Pitching up to brake then adds excess lift.
            braking = -along / braking_limit * limit(ground_speed / self.profile["hover_trim_groundspeed_mps"], 0, 1)
            brake_start = self.cfg("braking_blend_start_mps", start)
            brake_full = self.cfg("braking_blend_full_mps", end)
            window = limit((forward - brake_start) / (brake_full - brake_start), 0.0, 1.0)
            pitch_blend = max(pitch_blend, braking_blend * window * braking)
        if transitioning and not self.cruise:
            # In a rising gust the rotors cannot pull down. Give the wing
            # pitch loop enough authority to unload lift while airspeed allows it.
            pitch_blend = max(pitch_blend, fraction * smooth_progress((vz - climb - .20) / .65))
        if wing_control and self.cruise and self.tilt > 65.:
            # Smooth the wing incidence/path demand upstream of the fast body-rate feedback.
            if self.wing_pitch_ref is None:
                self.wing_pitch_ref = wing_pitch
            else:
                self.wing_pitch_ref += -expm1(-dt / wing_control["pitch_filter_s"]) * (wing_pitch - self.wing_pitch_ref)
            wing_pitch = self.wing_pitch_ref
        else:
            self.wing_pitch_ref = None
        pitch_ref = limit((1 - pitch_blend) * rotor_pitch + pitch_blend * wing_pitch,
                          -pitch_limit, pitch_limit)
        bank_ref = limit(bank_ref, -bank_limit, bank_limit)
        if transitioning:
            pitch_ref, bank_ref = transition.shape_attitude(pitch_ref, bank_ref, rotor_pitch, s,
                                                            climb, abs(turn) > .05, dt)
        if transitioning or transition.handover_left_s:
            pitch_ref, bank_ref = transition.handover_attitude(pitch_ref, bank_ref)
            pitch_ref = limit(pitch_ref, -pitch_limit, pitch_limit)
            bank_ref = limit(bank_ref, -bank_limit, bank_limit)
        if lim["pitch_rate_dps"] < inf:
            # Ride comfort: slew the attitude references; disturbance rejection keeps its bandwidth.
            if shaping:
                self.pitch_ref_state = approach(pitch if self.pitch_ref_state is None else self.pitch_ref_state,
                                                pitch_ref, radians(lim["pitch_rate_dps"]) * dt)
            else:
                self.pitch_ref_state = pitch_ref
            pitch_ref = self.pitch_ref_state
        previous_bank = self.bank_ref_state
        if shaping and lim["bank_rate_dps"] < inf:
            bank_ref = approach(roll if previous_bank is None else previous_bank,
                                bank_ref, radians(lim["bank_rate_dps"]) * dt)
        self.bank_ref_state = bank_ref
        bank_rate = pedal_share * (bank_ref - previous_bank) / dt if previous_bank is not None else 0.0
        yaw_rate = heading_rate
        sideslip_ref = 0.0
        if pedal_share:
            # Let a bank already flown turn the aircraft. The pedals independently
            # select slip, with right pedal yawing the nose right (negative beta).
            bank_turn_rate = 9.80665 * sr / (max(0.7, cr) * max(4.0, forward))
            yaw_rate = (1.0 - pedal_share) * radians(turn + pedal_rate) + pedal_share * bank_turn_rate
            sideslip_ref = -pedal_share * lim["pedal_sideslip_limit_rad"] * self.pilot_pedal
        body_yaw_rate_ref = yaw_rate * cr * cp
        if self.cruise:
            u, v, w = s["body_air"]
            sideslip = atan2(v, hypot(u, w))
            # Damp departures from the commanded turn while the wing takes load.
            body_yaw_rate_ref += fraction * (
                self.profile["sideslip_gain_per_s"] * (sideslip - sideslip_ref)
                + self.profile["yaw_rate_damping_gain"] * (body_yaw_rate_ref - s["rates"][2])
            )
        if transitioning:
            # Extra damping as the control surfaces and rotor yaw have overlapping authority.
            body_yaw_rate_ref += .28 * (1. - pedal_share) * (body_yaw_rate_ref - s["rates"][2])
        yaw_bandwidth = g["yaw_radps"]
        schedule = transition.tuning.get("yaw_bandwidth")
        if self.cruise and schedule:
            # Through the torque / tilted-thrust cancellation the thrust response
            # lags the motor torque. Slow only the yaw loop during this handover.
            a, b, c, d = schedule["tilt_deg"]
            blend = smooth((self.tilt - a) / (b - a)) * smooth((d - self.tilt) / (d - c))
            yaw_bandwidth *= 1. - (1. - schedule["scale"]) * blend
        torque = self.law.torque(
            (bank_ref - roll, pitch_ref - pitch, self.heading - yaw),
            (bank_rate - yaw_rate * sp, yaw_rate * sr * cp, body_yaw_rate_ref),
            s["rates"],
            (g["attitude_radps"], yaw_bandwidth, g["damping"]),
        )
        self.front_tilts = self._front_tilt_targets(s, torque[2], tilt_rate, dt)
        self._schedule_rear_motors(dt)
        weight = m.mass * 9.80665
        fz = -(9.80665 + up)
        # In a coordinated turn, banked lift supplies the centripetal acceleration.
        # Solve for the horizontal acceleration that gives zero body side force
        # at the current bank, while preserving the requested vertical acceleration.
        coordinated_side = -(sp * along + cp * fz) * sr / max(0.7, cr)
        side += wing_blend * (coordinated_side - side)
        # Heading frame to body FRD. Weights prioritize vertical load and moments.
        request = [
            m.mass * (cp * along - sp * fz),
            m.mass * (sp * sr * along + cr * side + sr * cp * fz),
            m.mass * (sp * cr * along - sr * side + cr * cp * fz),
            *torque,
        ]
        # Only with cruise requested; rotor-borne flight with a manual tilt keeps 3.
        vertical_weight = 3.0 + (lim["wing_vertical_weight"] - 3.0) * wing_blend if self.cruise else 3.0
        # As the lift pair powers down, incidence supplies normal load. Asking the
        # V-tail for direct lift here would oppose its pitch command in a bank.
        # Restore direct lift authority as the rear pair and upright front pair return.
        vertical_weight *= 1. - (1. - self.rear_duty_limit) * sin(tilt)
        # The wing-borne front pair controls airspeed. Keep forward force as high
        # a priority as the baseline vertical force when rolling out of a bank.
        forward_weight = 1.0 + 2.0 * surface_share
        scale = [forward_weight / weight, 0.45 / weight, vertical_weight / weight] + [15 / (weight * m.span * 0.5)] * 3
        base = [*s["aero_force"], *s["aero_moment"]]
        columns, max_thrust, torque_yaw = [], [], []
        # The variable-pitch blade schedule keeps the airframe's own speed scale: a preset
        # that flies faster keeps the blade angle each speed had.
        blade_speed = self.cfg("blade_reference_mps", self.profile["cruise_mps"])
        pitch_fraction = limit((forward * sin(tilt) / blade_speed - 0.5) * 1.7, 0.0, lim["blade_fraction_max"])
        self.blade = m.blade_min + (m.blade_max - m.blade_min) * pitch_fraction
        capacity = s.get("thrust_capacity")
        for i, ((x, y, z), sense) in enumerate(zip(m.arms, m.senses)):
            # Engines 0 and 2 are front right and front left in the aircraft package.
            angle = radians(self.front_tilts[1 if i == 0 else 0]) if i in (0, 2) else 0.
            sn, cs = sin(angle), cos(angle)
            axial = rotor_axial_speed(s["body_air"], s["rates"], (x, y, z), sn, cs)
            blade = self.blade
            if "rotor_blade" in s:
                axial = max(0., axial)
                blade = s["rotor_blade"](i, axial, blade)
            duty_limit = self.rear_duty_limit if i in ROTOR_PAIRS[1] else 1.
            max_t = 0.
            if duty_limit > 0.:
                if capacity is not None:
                    # A runtime that knows its plant's rotors says what each can give (digital_twin/dynamics/vdt).
                    max_t = max(weight * .01 * duty_limit**2, capacity(i, axial, s["rho"], self.blade, s["bus_v"], duty_limit))
                else:
                    max_n = max(.01, s["available_rps"](axial, s["rho"], self.blade, s["bus_v"], duty_limit))
                    max_t = max(weight * .01 * duty_limit**2,
                                s["rho"] * max_n**2 * m.diameter**4 * m.ct(axial / (max_n * m.diameter), self.blade))
            max_thrust.append(max_t)
            # Measured prop torque per thrust with a static table estimate at low thrust.
            ratio = m.diameter * m.cp(0, blade) / (2 * pi * max(0.01, m.ct(0, blade)))
            reference_n = max(m.hover_rps * 0.6, s["rpm"][i] / 60)
            j = axial / (reference_n * m.diameter)
            ct = m.ct(j, blade)
            if ct > 0.03:
                ratio = limit(m.diameter * m.cp(j, blade) / (2 * pi * ct), 0.0, m.diameter)
            torque_yaw.append(sense * ratio * cs * max_t)
            columns.append(
                [
                    v * max_t
                    for v in (
                        sn,
                        0.0,
                        -cs,
                        -y * cs - sense * ratio * sn,
                        z * sn + x * cs,
                        -y * sn + sense * ratio * cs,
                    )
                ]
            )
        # Use the same mixing in the solver and at the actuators. At full wing
        # authority each rotor pair supplies collective, leaving lateral moments
        # to the aileron and differential V-tail while preserving their pitch trim.
        if surface_share:
            for a, b in ROTOR_PAIRS:
                first, second = columns[a], columns[b]
                for axis in range(6):
                    first[axis], second[axis] = collective_pair(first[axis], second[axis], surface_share)
        qs = s["qbar"] * m.area
        # At low dynamic pressure, a large surface deflection barely affects
        # the wrench. Keep travel for the handover when the tail has authority.
        surface_range = .24 + .76 * smooth_progress((forward / end - .26) / .60) if transitioning else 1.
        if transitioning and not self.cruise and transition.mode in ("attitude", "climb"):
            reserve = .09 * (1. - smooth_progress((abs(vz - climb) - .3) / .4))
            surface_range = min(1. - reserve, surface_range)
        if transitioning:
            yaw_error = abs(s["rates"][2] - body_yaw_rate_ref)
            surface_range += (1. - surface_range) * smooth_progress((yaw_error - radians(4.)) / radians(12.))
        # The allocator can trade surface motion for rotor thrust while the hinges rotate.
        # Solve over travel reachable in this tick so a tail reversal cannot precede the rotor response.
        converting = (s["tilt_deg"] < 88. if self.cruise else s["tilt_deg"] > .01 or self.returning_to_hover)
        slew = transition.tuning["surface_slew_deg_s"] if converting else inf
        motion = self.profile.get("surface_motion")
        if motion:
            slew = min(slew, motion["rate_deg_s"])
            # Below useful dynamic pressure let the rotors do the work. Otherwise
            # the inverse solve can cycle the tail for negligible pitch authority.
            idle, full = motion["load_ratio"]
            authority = smooth_progress((qs / (m.mass * 9.80665) - idle) / (full - idle))
            surface_range = min(surface_range, authority)
        surface_windows = []
        for slope, deflection, stop_deg in zip(self._allocation_slopes(s), s["surfaces"], m.surface_limits_deg):
            cd, cy_force, cl_surface, roll_c, pitch_c, yaw_c = slope
            # Outside the cruise the side force is the bank's: surfaces asked for it deflect for a few newtons
            # and the rotors, near zero thrust once the wing carries the weight, cancel their moments one at a
            # time (KP-2A spun single rotors up to 800 rpm in turn through the return to the hover until
            # 2026-11-30).
            col = [
                qs * v
                for v in (-cd, cy_force if self.cruise else 0.0, -cl_surface, roll_c * m.span, pitch_c * m.chord, yaw_c * m.span)
            ]
            step = min(2., slew * dt / stop_deg)
            low = limit(-surface_range, deflection - step, deflection + step)
            high = limit(surface_range, deflection - step, deflection + step)
            centre, half_range = .5 * (high + low), .5 * (high - low)
            surface_windows.append((centre, half_range))
            columns.append([v * half_range for v in col])
            base = [v + b * (centre - deflection) for v, b in zip(base, col)]
        target = [(v - b) * k for v, b, k in zip(request, base, scale)]
        cols = [[v * k for v, k in zip(col, scale)] for col in columns]
        # During conversion the pilot's slew schedule deliberately favours
        # small increments. In hover a finite servo speed is only a bound.
        trim_windows = surface_windows if motion and not converting else None
        result, solved = self._allocate(cols, target, trim_windows)
        yaw_share = 1.0
        if not surface_share:
            result, solved, yaw_share = self._yaw_split(
                cols, target, result, solved, [v * scale[5] for v in torque_yaw], trim_windows)
        rotor_fraction = list(result[:4])
        if surface_share:
            for a, b in ROTOR_PAIRS:
                rotor_fraction[a], rotor_fraction[b] = collective_pair(rotor_fraction[a], rotor_fraction[b], surface_share)
        elif self.returning_to_hover:
            # In fast inflow even a tiny positive thrust asks for the zero-thrust advance RPM.
            # Keep the unloaded front pair on a common command as it coasts through that point.
            a, b = ROTOR_PAIRS[0]
            peak = max(rotor_fraction[a], rotor_fraction[b])
            share = fraction * (1. - smooth_progress(peak / .01))
            rotor_fraction[a], rotor_fraction[b] = collective_pair(rotor_fraction[a], rotor_fraction[b], share)
        if wing_control and self.cruise and wing_blend > .65 and self.rear_duty_limit > 0.:
            # The V-tail corrects pitch directly. Once the wing carries the load, keep the slower
            # lift pair from chasing the same corrections and drawing current on each reversal.
            hold = smooth_progress((wing_blend - .65) / .35) * exp(-dt / wing_control["rear_collective_filter_s"])
            for i in ROTOR_PAIRS[1]:
                previous = limit(self.targets[i] / max_thrust[i], 0., 1.)
                rotor_fraction[i] += hold * (previous - rotor_fraction[i])
        self.targets = [v * t for v, t in zip(rotor_fraction, max_thrust)]
        self.surfaces = tuple(centre + half_range * v for (centre, half_range), v in zip(surface_windows, result[4:]))
        # Report the residual of the bounded solve; rotor_fraction is the command sent to the drives.
        residual = (
            sum((sum(col[j] * v for col, v in zip(cols, result)) - t) ** 2 for j, t in enumerate(target))
            ** 0.5
        )
        self.diagnostics = dict(
            roll_ref_deg=degrees(bank_ref),
            sideslip_ref_deg=degrees(sideslip_ref) if self.cruise and fraction > 0 else None,
            pitch_ref_deg=degrees(pitch_ref),
            heading_ref_deg=degrees(self.heading) % 360,
            climb_ref_mps=climb,
            speed_ref_mps=desired_speed,
            tilt_ref_deg=target_tilt,
            tilt_limit=tilt_limit,
            preset=self.preset,
            solved=solved,
            residual=residual,
            torque_ref_nm=torque,
            # The body forces asked of the actuators (FRD), with the moments the wrench the allocation solves for.
            force_ref_n=list(request[:3]),
            thrust_limit_n=max_thrust,
            rotor_fraction=rotor_fraction,
            rotor_yaw_share=yaw_share,
            surface_cmd_norm=self.surfaces,
        )

    def _allocate(self, cols, target, trim_windows=None):
        """The bounded solve, and outside the cruise the smallest of the answers that make the same wrench.

        Seven actuators answer six rows, fewer where an actuator has no effect, so many answers make the same
        forces and moments. The solver's ridge is too small to choose among them once an actuator is at a limit:
        from a symmetric request it gave one rotor nothing, the other three more and the aileron the difference,
        and a different such answer a tick later (KP-2C rocked its rotor pairs by 60 to 90 % through the return to
        the hover until 2026-11-30). The cruise keeps the solver's own answer, as flown and tested."""
        result, solved = self.law.allocate(cols, target)
        if self.cruise:
            return result, solved
        effect, effort = cols, result
        low, high = ACTUATOR_LOW, ACTUATOR_HIGH
        if trim_windows:
            # The bounded solve uses [-1, 1] inside each reachable window.
            # Zero in that coordinate is the moving midpoint. Minimising it
            # repeatedly can hold 15 degrees of tail trim in a steady hover.
            # Choose among equivalent wrenches in physical stop fractions.
            effect = list(cols[:4])
            effort = list(result[:4])
            low, high = list(ACTUATOR_LOW[:4]), list(ACTUATOR_HIGH[:4])
            for (centre, half), col, value in zip(trim_windows, cols[4:], result[4:]):
                effect.append([x / half for x in col] if half > 1.e-8 else [0.] * 6)
                effort.append(centre + half * value)
                low.append(centre - half)
                high.append(centre + half)
        basis = same_wrench_directions(effect)
        if not basis or max(abs(sum(a * v for a, v in zip(z, effort))) for z in basis) < 1e-9:
            return result, solved
        small = smallest_within(effort, basis, low, high)
        if trim_windows:
            for i, (centre, half) in enumerate(trim_windows, 4):
                small[i] = limit((small[i] - centre) / half, -1., 1.) if half > 1.e-8 else result[i]
        # Dykstra ends inside the limits; it is taken only if it ended on the same wrench as well.
        drift = max(abs(sum(col[axis] * (a - v) for col, a, v in zip(cols, small, result))) for axis in range(6))
        return (tuple(small), solved) if drift < 1e-6 else (result, solved)

    def _yaw_split(self, cols, target, result, solved, torque_yaw, trim_windows=None):
        """Where the rotors alone cannot turn the aircraft, their turning split is set here, not by the solver.

        One direction of the four rotor thrusts changes neither the vertical force nor the roll and pitch moments:
        the diagonal pairs against each other. The solver takes whatever it needs of it for the yaw moment, which
        costs it nothing else. Where that direction makes almost no yaw, it drove the pairs to their limits for a
        few newton metres and swapped them with every change of sign (KP-2A hunted through the first eleven
        seconds of every conversion until 2026-11-30). There the split is damped by the yaw it can make, kept within
        the room the rotors have, and the rest is solved again without it. The damping is a share of the demand: a
        small one hunting about zero hardly moves the split, a held pedal still gets what the rotors have room for.
        Returns the solution, whether it was solved, and that share (1: the solution as it came)."""
        rows = [[cols[i][axis] for i in range(4)] for axis in (2, 3, 4)]
        split = [(-1) ** i * det3(*[[row[j] for j in range(4) if j != i] for row in rows]) for i in range(4)]
        top = max(map(abs, split))
        if top < 1e-12:
            return result, solved, 1.0
        if sum(a * b for a, b in zip(split, self.model.senses)) < 0:
            top = -top
        split = [v / top for v in split]
        effect = [sum(split[i] * cols[i][axis] for i in range(4)) for axis in range(6)]
        gain = effect[5]
        by_torque = sum(a * b for a, b in zip(split, torque_yaw))
        if by_torque <= 0:
            return result, solved, 1.0
        measure = gain / by_torque
        lo, hi = YAW_SPLIT_NEAR if measure >= 0 else YAW_SPLIT_FAR
        schedule = self.transition.tuning.get("yaw_bandwidth")
        if measure < 0 and self.cruise and schedule:
            hi = schedule["full_reverse_authority"]
        surfaces = (abs(cols[5][5]) + abs(cols[6][5])) / by_torque
        share = max(smooth((abs(measure) - lo) / (hi - lo)), smooth(surfaces / YAW_SPLIT_SURFACES))
        if share >= 1.0:
            return result, solved, 1.0
        norm = sum(v * v for v in split)
        given = sum(a * b for a, b in zip(split, result[:4])) / norm
        rest = sum(col[5] * v for col, v in zip(cols, result)) - gain * given
        price = (1.0 - share) * by_torque
        damping = gain * gain / (gain * gain + price * price)
        wanted = (target[5] - rest) * damping / gain if gain else 0.0
        held = [[c - split[i] * effect[axis] / norm for axis, c in enumerate(cols[i])] for i in range(4)]
        again, solved = self._allocate(held + [list(c) for c in cols[4:]],
                                       [v - wanted * e for v, e in zip(target, effect)], trim_windows)
        drift = sum(a * b for a, b in zip(split, again[:4])) / norm
        level = [v - drift * a for v, a in zip(again[:4], split)]
        # A rotor pushed to its limit would drop the lift or the roll the others were solved for.
        room = min(
            ((1.0 - v) / abs(a) if (a > 0) == (wanted > 0) else v / abs(a)) if a else 1.0
            for v, a in zip(level, split)
        )
        room = max(0.0, room)
        wanted = limit(wanted, -room, room)
        rotors = [limit(v + wanted * a, 0.0, 1.0) for v, a in zip(level, split)]
        return (*rotors, *again[4:]), solved, damping
