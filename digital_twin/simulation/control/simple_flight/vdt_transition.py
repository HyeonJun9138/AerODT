"""KP-2 conversion references. The controller still owns stability and allocation."""

from math import ceil, cos, degrees, hypot, isfinite, radians, sin, sqrt

from digital_twin.model_library.vdt_kp2 import TRANSITION_MODES, limit


def transition_options(direction):
    return [
        dict(id=key, name=item.get(f"{direction}_name", item["name"]),
             name_en=item.get(f"{direction}_name_en", item["name_en"]))
        for key, item in TRANSITION_MODES.items() if not (direction == "forward" and item.get("reverse_only"))
    ]


def smooth_progress(value):
    value = limit(value, 0., 1.)
    return value * value * (3. - 2. * value)


class NacellePair:
    """Left/right motion over one control interval, in degrees from vertical.

    Plan from measured angles. The allocator uses the endpoint. Both plants apply
    the individual intermediate commands at their own fixed physics frequency.
    """

    def __init__(self, acceleration, ticks):
        if not isfinite(acceleration) or acceleration <= 0 or ticks < 1:
            raise ValueError("틸트 가속도와 계산 주기를 확인하세요.")
        self.acceleration = acceleration
        self.angles = [(0., 0.)] * ticks
        self.rates = [(0., 0.)] * ticks
        self.target = (0., 0.)

    @staticmethod
    def _step(position, rate, target, maximum, increment, dt):
        # Same discrete stopping envelope as TiltActuator. A reversal
        # decelerates each hinge independently before it changes direction.
        error = target - position
        if rate == 0. and abs(error) < 1e-12:
            return target, 0.
        n = max(1, ceil((sqrt(1. + 8. * abs(error) / (increment * dt)) - 1.) / 2.))
        bound = min(maximum, abs(error) / (n * dt) + .5 * (n - 1) * increment)
        wanted = bound if error > 0 else -bound
        rate = limit(wanted, rate - increment, rate + increment)
        return limit(position + rate * dt, 0., 90.), rate

    def plan(self, measured, target, rate_limit, duration):
        dt = duration / len(self.angles)
        increment = self.acceleration * dt
        self.target = target
        left, right = measured
        vl, vr = self.rates[-1]
        for i in range(len(self.angles)):
            left, vl = self._step(left, vl, target[0], rate_limit, increment, dt)
            right, vr = self._step(right, vr, target[1], rate_limit, increment, dt)
            self.angles[i] = (left, right)
            self.rates[i] = (vl, vr)
        return self.angles[-1]


class Kp2Transition:
    def __init__(self, tuning):
        self.tuning = tuning
        self.selected = {"forward": "auto", "reverse": "auto"}
        self.mode = None
        self.cruise = False
        self.handling = "normal"
        self.height_bounds = (4., float("inf"))
        self.route_height = None
        self.follow_route_height = False
        self.forward_rate_limit_deg_s = None
        self.height_goal = None
        self.pilot_vertical = False
        self.pilot_lateral = False
        self.pilot_forward = 0.
        self.pitch_ref = None
        self.bank_ref = None
        self.handover_left_s = 0.

    @property
    def direction(self):
        return "forward" if self.cruise else "reverse"

    def select(self, direction, mode):
        if direction not in self.selected or mode not in TRANSITION_MODES or (
            direction == "forward" and TRANSITION_MODES[mode].get("reverse_only")
        ):
            raise ValueError("출발 또는 복귀 틸트 시나리오를 확인하세요.")
        self.selected[direction] = mode

    def update(self, state, cruise, manual, speeds, dt):
        if state["grounded"] or manual not in (None, 0, 90):
            self.cruise, self.mode = cruise, None
            self.handover_left_s = 0.
            return
        if cruise != self.cruise:
            self.entry_roll, self.entry_pitch, _ = state["angles"]
            self.handover_duration_s = self.tuning["attitude_handover_s"] / self.response_factor
            self.handover_left_s = self.handover_duration_s
            self.hold_pitch = self.hold_bank = True
        self.handover_left_s = max(0., self.handover_left_s - dt)
        if self.handover_left_s:
            self.hold_pitch &= not self.pilot_vertical and abs(self.pilot_forward) < .01
            self.hold_bank &= not self.pilot_lateral
        if cruise == self.cruise and self.mode is None:
            return
        tilt, forward = state["tilt_deg"], state["forward"]
        start, self.full_speed, cruise_speed = speeds
        north, east, climb = state["velocity"]
        self.groundspeed = hypot(north, east)
        if cruise != self.cruise:
            self.cruise = cruise
            selected = self.selected[self.direction]
            self.mode = selected if selected != "auto" else None
            if self.mode is not None:
                self.age, self.stable, self.dwell = 0., 0., 0.
                self.entry_tilt, self.entry_speed, self.entry_height = tilt, forward, state["height"]
                heading = state["angles"][2]
                self.entry_position = state["position"]
                self.track = (north / self.groundspeed, east / self.groundspeed) if (
                    not cruise and self.groundspeed > 2.
                ) else (cos(heading), sin(heading))
                self.pitch_ref, self.bank_ref = self.entry_pitch, self.entry_roll
                self.height_goal = self.entry_height
                self.vertical_overridden = False
                self.pitch_lead = self.mode == "pitch" and (tilt < 3. if cruise else tilt > 75.)
                handover_tilt = self.tuning.get("yaw_handover_tilt_deg")
                self.yaw_handover = handover_tilt is None or tilt >= handover_tilt
                self.stage_speed = start + self.tuning["staged_fraction"] * (self.full_speed - start)
                self.stage_tilt = self.tuning["staged_forward_tilt_deg" if cruise else "staged_return_tilt_deg"]
                between_modes = (tilt < self.stage_tilt + 8. and forward < self.stage_speed + 1.) if cruise else (
                    tilt > self.stage_tilt - 8. and forward > self.stage_speed + 1.
                )
                self.intermediate = self.mode == "staged" and between_modes
        if self.mode is None:
            return
        self.age += dt
        if not self.yaw_handover and self.groundspeed >= self.tuning["yaw_handover_ground_mps"]:
            self.yaw_handover = abs(state["rates"][2]) < radians(15.) or self.age > 16.
        if self.pitch_lead:
            if cruise:
                self.pitch_lead = (forward < self.tuning["pitch_lead_mps"]
                                   or self.groundspeed < 0.45 * self.tuning["pitch_lead_mps"]) and self.age < 12.
            else:
                self.pitch_lead = forward > 1.05 * self.full_speed and self.age < 1.6
        if self.intermediate:
            steady = abs(forward - self.stage_speed) < max(1.2, 0.12 * self.stage_speed) and (
                abs(tilt - self.stage_tilt) < 8. and abs(climb) < 0.8
            )
            self.dwell = self.dwell + dt if steady else 0.
            continue_input = self.pilot_forward * (1 if cruise else -1) > .8
            self.intermediate = self.dwell < self.tuning["staged_dwell_s"] and self.age < 50. and not continue_input
        self.stage = ("hold" if self.dwell > 0. else "capture") if self.intermediate else (
            "pitch_lead" if self.pitch_lead else "tilt_lead" if self.mode == "nacelle" and self.age < 1.8 else "handover"
        )
        translating = (self.pilot_lateral or abs(self.pilot_forward) > .01) and forward <= self.full_speed * .67
        settled = (tilt > 88. and forward >= max(self.full_speed, 0.88 * cruise_speed)) if cruise else (
            tilt < 1. and (self.groundspeed < .65 or translating) and (abs(climb) < .9 or self.pilot_vertical)
        )
        self.stable = self.stable + dt if settled else 0.
        if self.stable >= .6:
            self.mode = None

    def vertical_goal(self, state, climb):
        self.vertical_overridden |= self.pilot_vertical
        if self.mode not in ("climb", "path") or self.vertical_overridden:
            return climb
        if self.route_height is not None and (self.follow_route_height or self.mode == "path"):
            target = self.route_height
        elif self.mode == "climb":
            share = 1. if self.cruise else smooth_progress((70. - state["tilt_deg"]) / 52.)
            target = self.entry_height + share * self.tuning["climb_height_m"]
        else:
            traveled = sum((p - start) * v for p, start, v in zip(state["position"], self.entry_position, self.track))
            increment = limit(traveled * self.tuning["path_slope"], 0., self.tuning["path_height_m"])
            target = self.entry_height + (increment if self.cruise else -increment)
        self.height_goal = limit(target, *self.height_bounds)
        # Taper before capture and carry the same height reference through to ordinary flight.
        return limit(.63 * (self.height_goal - state["height"]), -self.tuning["vertical_rate_mps"], self.tuning["vertical_rate_mps"])

    def tilt_target(self, state, target, fraction):
        if self.cruise and self.pitch_lead:
            return 0.
        if self.cruise:
            lead = self.tuning["tilt_lead_deg"]
            if self.entry_tilt < 3.:
                # A headwind raises airspeed before the vehicle moves. Keep the
                # initial tilt small while the low-speed rotors still own yaw.
                fraction *= smooth_progress(self.groundspeed / (0.5 * self.tuning["pitch_lead_mps"]))
            goal = lead + (90. - lead) * fraction
            if handover_tilt := self.tuning.get("yaw_handover_tilt_deg"):
                goal = max(handover_tilt, goal) if self.yaw_handover else lead
            return min(target, goal, self.stage_tilt) if self.intermediate else min(target, goal)
        if self.intermediate:
            return min(self.entry_tilt, self.stage_tilt)
        if self.mode == "pitch" and self.pitch_lead:
            return self.entry_tilt - 4. * self.age
        if self.mode in ("attitude", "climb", "path"):
            # Retain some forward thrust while the wing still carries the load.
            # A headwind cannot hold the nacelles forward once ground motion has stopped.
            minimum_speed = .58 * self.full_speed
            authority = min((state["forward"] - minimum_speed) / max(1., self.entry_speed - minimum_speed),
                            self.groundspeed / max(2., minimum_speed))
            cap = min(self.entry_tilt, self.tuning["attitude_return_tilt_deg"])
            # The small aircraft must finish rotating upright even if a headwind
            # keeps its indicated progress through the speed corridor unchanged.
            if hold_s := self.tuning.get("attitude_return_limit_s"):
                cap *= 1. - smooth_progress((self.age - hold_s) / 4.)
            return cap * limit(authority, 0., 1.)
        return target

    def shape_attitude(self, pitch, bank, rotor_pitch, state, climb, pilot_turn, dt):
        mode, tilt, forward = self.mode, state["tilt_deg"], state["forward"]
        vertical_error = abs(state["velocity"][2] - climb)
        tracking = 1. - smooth_progress((vertical_error - .18) / .65)
        if self.cruise:
            if self.pitch_lead:
                pitch = rotor_pitch
            elif mode in ("nacelle", "attitude", "climb") and not self.pilot_vertical:
                start = .55 if mode == "nacelle" else .70
                release = smooth_progress((forward / self.full_speed - start) / (1. - start))
                if not self.yaw_handover:
                    release = max(release, .20 * smooth_progress((self.age - 5.) / 4.))
                # Keep the captured pitch near the horizontal reference at low airspeed.
                capture = limit(self.entry_pitch, radians(-3.), radians(3.))
                pitch += tracking * (1. - release) * (capture - pitch)
        elif mode == "pitch" and self.pitch_lead:
            pitch += radians(.7) * sin(1.96 * self.age)
        elif mode in ("attitude", "climb") and not self.pilot_vertical:
            weight = .83 * smooth_progress((tilt - 4.) / 45.)
            pitch += tracking * weight * (self.entry_pitch - pitch)
        if mode in ("attitude", "climb") and not (pilot_turn or self.pilot_lateral):
            # Recede as hover position hold needs to make lateral corrections.
            weight = .6 * (1. - smooth_progress((forward / self.full_speed - .8) / .35) if self.cruise else
                           smooth_progress(tilt / 50.))
            bank += weight * (limit(self.entry_roll, radians(-2.), radians(2.)) - bank)
        rate = self.tuning["pitch_slew_deg_s"]
        if mode == "short_stop":
            rate = self.tuning.get("short_stop_pitch_slew_deg_s", rate)
        rate = radians(rate * self.response_factor)
        self.pitch_ref += limit(pitch - self.pitch_ref, -rate * dt, rate * dt)
        bank_step = 2.5 * rate * dt
        self.bank_ref += limit(bank - self.bank_ref, -bank_step, bank_step)
        return self.pitch_ref, self.bank_ref

    def handover_attitude(self, pitch, bank):
        """Start the new references at the attitude actually flown, including a mid-tilt reversal."""
        if self.handover_left_s:
            # A smoothstep starts and ends with zero slope. A pilot input releases its axis
            # for the rest of this handover, including after the stick returns to centre.
            held = smooth_progress(self.handover_left_s / self.handover_duration_s)
            if self.hold_pitch:
                pitch += held * (self.entry_pitch - pitch)
            if self.hold_bank:
                bank += held * (self.entry_roll - bank)
        return pitch, bank

    @property
    def response_factor(self):
        return {"cinema": .78, "normal": 1., "sport": 1.18}[self.handling]

    @property
    def deceleration(self):
        return self.deceleration_for(self.mode)

    def deceleration_for(self, mode):
        key = "short_stop_mps2" if mode == "short_stop" else "return_deceleration_mps2"
        factors = {"nacelle": 1., "pitch": 1.05, "attitude": .76, "climb": .85, "path": .93, "staged": .92}
        return self.tuning[key] * factors.get(mode, 1.) * self.response_factor

    def snapshot(self):
        return dict(self.selected, active=self.mode, direction=self.direction if self.mode else None,
                    stage=self.stage if self.mode else None, height_goal_m=self.height_goal if self.mode else None)
