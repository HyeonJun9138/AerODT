"""
Multicopter Flight Control System
=================================
Multi-rate cascaded controller for 6-DOF hover control.

Author: LV Thang Nguyen
Date: 2026-03-12
"""

from __future__ import annotations

import math
import os

import numpy as np

from kafc.mc.allocator_mc import ControlAllocatorMC
from kafc.controller_pid import PIDController
from kafc.parameter import ParameterStore

GRAVITY = 9.80665 # Gravitational acceleration [m/s^2]
DEG2RAD = math.pi / 180.0

class FCSMulticopter:
    """
    KAFC: Konkuk Advanced Flight Controller
    =======================================
    Cascaded Flight Control System (Position -> Velocity -> Attitude -> Rate).

    Public contract:
        - __init__(dt)
        - load_param(path) -> None
        - step(fdm_vars, setpoint, sim_time) -> controls dict
        - get_debug() -> dict
        - reset() -> None
    """

    def __init__(self, dt: float):
        if dt <= 0.0:
            raise ValueError("dt must be > 0.")
        
        self.params = ParameterStore()
        self.dt = float(dt)
        self.tick_hz = 1.0 / self.dt
        self._matrix_path = None

        # Load schema defaults as the absolute baseline
        self._schema_path = os.path.join(
            os.path.dirname(os.path.dirname(__file__)),
            "config",
            "param.schema.csv",
        )
        self.params.load_schema(self._schema_path)

        # Placeholders for fields set in _setup_orchestrator
        self.mass = 10.0
        self.hz_rate = 100.0
        self.hz_att = 50.0
        self.hz_vel = 25.0
        self.hz_pos = 10.0
        
        self._loop_acc = {"rate": 0.0, "att": 0.0, "vel": 0.0, "pos": 0.0}
        self._loop_count = {"rate": 0, "att": 0, "vel": 0, "pos": 0}

        # Initialize with default parameters
        self._setup_orchestrator()

        # Reusable status from previous allocator call to anti-windup the rate PID.
        self._motor_saturated_prev = False
        self.vars: dict = {} # FCS-owned telemetry Blackboard
        self.reset()

    def load_param(self, path: str) -> None:
        """Load parameters from CSV/JSON file and reconfigure controllers."""
        self.params.load(path)
        self._setup_orchestrator()
        self.reset()

    def reconfigure(self, reset: bool = True) -> None:
        """Rebuild controller internals from current in-memory parameters."""
        self._setup_orchestrator()
        if reset:
            self.reset()

    def load_allocator(self, matrix_path: str) -> None:
        """Explicitly load the control allocation matrix from CSV."""
        self._matrix_path = matrix_path
        self.allocator = ControlAllocatorMC(self.params, matrix_path=self._matrix_path)

    def _setup_orchestrator(self) -> None:
        """Refresh all gains, limits, and loop instances from current params."""
        self.mass = self._p("MC_MASS")
        
        # Scheduler targets
        self.hz_rate        = self._p("MC_RATE_HZ")
        self.hz_att         = self._p("MC_ATT_HZ")
        self.hz_vel         = self._p("MC_VEL_HZ")
        self.hz_pos         = self._p("MC_POS_HZ")

        # Loop gains and limits
        self.kp_att_roll    = self._p("MC_ROLL_P")
        self.kp_att_pitch   = self._p("MC_PITCH_P")
        self.kp_att_yaw     = self._p("MC_YAW_P")
        self.rate_sp_max    = self._p("MC_RATE_SP_MAX_DEG") * DEG2RAD
        self.yaw_ff_max     = self._p("MC_YAW_FF_MAX")

        self.kp_pos_xy      = self._p("MC_POS_XY_P")
        self.kp_pos_z       = self._p("MC_POS_Z_P")
        self.vel_xy_max     = self._p("MC_VEL_XY_MAX")
        self.vel_z_max      = self._p("MC_VEL_Z_MAX")

        self.tilt_max_rad   = self._p("MC_TILT_MAX_DEG") * DEG2RAD
        self.fz_min         = self._p("MC_FZ_MIN")
        self.fz_max         = self._p("MC_FZ_MAX")
        self.vel_z_ff       = self._p("MC_VEL_Z_FF")

        # Stick mapping limits
        self.stick_roll_deg     = self._p("MC_STICK_ROLL_DEG")
        self.stick_pitch_deg    = self._p("MC_STICK_PITCH_DEG")
        self.stick_yaw_rate_deg = self._p("MC_STICK_YAW_RATE_DEG")
        self.thr_max_mult       = self._p("MC_THR_MAX_MULT")
        
        self.takeoff_enable = bool(self.params.require("MC_TAKEOFF_ENABLE"))
        self.takeoff_ramp_s = self._p("MC_TAKEOFF_RAMP_S")
        self.takeoff_fz_mult = self._p("MC_TAKEOFF_FZ_MULT")
        self.takeoff_clearance_s = self._p("MC_TAKEOFF_CLEARANCE_S")
        self.takeoff_vz_trigger = self._p("MC_TAKEOFF_VZ_TRIGGER")

        self.land_enable = bool(self.params.require("MC_LAND_ENABLE"))
        self.land_vz_trigger = self._p("MC_LAND_VZ_TRIGGER")
        self.land_ramp_s = self._p("MC_LAND_RAMP_S")
        self.land_settle_s = self._p("MC_LAND_SETTLE_S")
        self.land_idle_fz = self._p("MC_LAND_IDLE_FZ")

        # --- PID Instances ---
        dt_rate = self._loop_dt(self.hz_rate)
        dt_vel  = self._loop_dt(self.hz_vel)

        i_max_rate   = self._p("MC_RATE_I_MAX_DEG") * DEG2RAD
        out_max_rate = self._p("MC_RATE_OUT_MAX")
        d_cutoff     = self._p("MC_DTERM_CUTOFF_HZ")

        self.pid_rate_p = PIDController(
            kp=self._p("MC_ROLLRATE_P"),
            ki=self._p("MC_ROLLRATE_I"),
            kd=self._p("MC_ROLLRATE_D"),
            dt=dt_rate,
            i_max=i_max_rate,
            out_min=-out_max_rate,
            out_max=out_max_rate,
            d_filter_cutoff_hz=d_cutoff,
        )
        self.pid_rate_q = PIDController(
            kp=self._p("MC_PITCHRATE_P"),
            ki=self._p("MC_PITCHRATE_I"),
            kd=self._p("MC_PITCHRATE_D"),
            dt=dt_rate,
            i_max=i_max_rate,
            out_min=-out_max_rate,
            out_max=out_max_rate,
            d_filter_cutoff_hz=d_cutoff,
        )
        self.pid_rate_r = PIDController(
            kp=self._p("MC_YAWRATE_P"),
            ki=self._p("MC_YAWRATE_I"),
            kd=self._p("MC_YAWRATE_D"),
            dt=dt_rate,
            i_max=i_max_rate,
            out_min=-out_max_rate,
            out_max=out_max_rate,
            d_filter_cutoff_hz=d_cutoff,
        )

        i_max_vel = self._p("MC_VEL_I_MAX")
        self.pid_vel_x = PIDController(
            kp=self._p("MC_VEL_XY_P"),
            ki=self._p("MC_VEL_XY_I"),
            kd=self._p("MC_VEL_XY_D"),
            dt=dt_vel,
            i_max=i_max_vel,
        )
        self.pid_vel_y = PIDController(
            kp=self._p("MC_VEL_XY_P"),
            ki=self._p("MC_VEL_XY_I"),
            kd=self._p("MC_VEL_XY_D"),
            dt=dt_vel,
            i_max=i_max_vel,
        )
        self.pid_vel_z = PIDController(
            kp=self._p("MC_VEL_Z_P"),
            ki=self._p("MC_VEL_Z_I"),
            kd=self._p("MC_VEL_Z_D"),
            dt=dt_vel,
            i_max=i_max_vel,
        )

        self.allocator = ControlAllocatorMC(self.params, matrix_path=self._matrix_path)

    def reset(self) -> None:
        """Reset PID states, loop caches, and scheduler memory."""
        self.pid_rate_p.reset()
        self.pid_rate_q.reset()
        self.pid_rate_r.reset()
        self.pid_vel_x.reset()
        self.pid_vel_y.reset()
        self.pid_vel_z.reset()

        self._loop_acc = {"rate": 0.0, "att": 0.0, "vel": 0.0, "pos": 0.0}
        self._loop_count = {"rate": 0, "att": 0, "vel": 0, "pos": 0}

        self.vel_sp_cache = np.zeros(3, dtype=float)
        self.att_sp_cache = np.zeros(3, dtype=float)
        self.rate_sp_cache = np.zeros(3, dtype=float)
        self.torque_sp_cache = np.zeros(3, dtype=float)
        self.fz_sp_cache = self.mass * GRAVITY
        self.psi_sp_internal: float | None = None # Heading tracker (None = sync on first step)
        self._att_err_cache = np.zeros(3, dtype=float)
        self._motor_saturated_prev = False
        
        # Universal State Machine
        self.state_machine = "GROUND"
        self.takeoff_active = False
        self.takeoff_fz_sp = 0.0
        self._takeoff_elapsed_s = 0.0
        self._takeoff_clear_elapsed_s = 0.0
        self._landing_active = False
        self._landing_fz_sp = 0.0
        self._landing_elapsed_s = 0.0
        self._landing_wow_stable_s = 0.0
        self._takeoff_prev_wow = True
        self._latest_wow = False
        
        self._vel_z_debug = {
            "fz_sp_raw": float(self.fz_sp_cache),
            "fz_sp_clamped": float(self.fz_sp_cache),
            "fz_saturated": False,
            "pid_error": 0.0,
            "pid_i_term": 0.0,
            "pid_integral": 0.0,
        }

        self.vars.clear()
        self.vars.update({
            "sim_time": 0.0,
            "rate_sp_p": 0.0, 
            "rate_sp_q": 0.0, 
            "rate_sp_r": 0.0,
            "att_sp_phi": 0.0, 
            "att_sp_theta": 0.0, 
            "att_sp_psi": 0.0,
            "pos_sp_x": 0.0, 
            "pos_sp_y": 0.0, 
            "pos_sp_z": 0.0,
            "vel_sp_x": 0.0, 
            "vel_sp_y": 0.0, 
            "vel_sp_z": 0.0,
            "torque_sp_L": 0.0, 
            "torque_sp_M": 0.0, 
            "torque_sp_N": 0.0,
            "fz_sp": float(self.fz_sp_cache),
            "fz_sp_raw": float(self.fz_sp_cache),
            "fz_sp_clamped": float(self.fz_sp_cache),
            "fz_saturated": False,
            "vel_z_pid_error": 0.0,
            "vel_z_pid_i_term": 0.0,
            "vel_z_pid_integral": 0.0,
            "state_machine": self._get_state_machine_id(),
            "takeoff_active": False,
            "takeoff_fz_sp": 0.0,
            "landing_active": False,
            "landing_fz_sp": 0.0,
            "wow": False,
            "throttle": float(self.fz_sp_cache / max(self.fz_max, 1e-6)),
            "updated_pos": False, 
            "updated_vel": False, 
            "updated_att": False, 
            "updated_rate": False,
            "count_pos": 0, 
            "count_vel": 0, 
            "count_att": 0, 
            "count_rate": 0,
            "att_err_phi": 0.0, 
            "att_err_theta": 0.0, 
            "att_err_psi": 0.0,
        })

    def step(self, fdm_vars: dict, setpoint: dict, sim_time: float) -> dict:
        """
        Run one FCS step and return FDM control command dictionary.

        Expected setpoint schema (existing commander contract):
            {'mode','armed','pos_sp','vel_sp','vel_z_sp','psi_sp','manual_axes'}
        """
        mode = str(setpoint.get("mode", "MC_POSITION")).upper()
        if mode not in {
            "MC_POSITION",
            "MC_VELOCITY",
            "MC_ATTITUDE",
            "MC_RATE",
            "MC_TUNING",
            "MC_ALTITUDE",
        }:
            mode = "MC_POSITION"
        armed = bool(setpoint.get("armed", True))
        alt_hold = bool(setpoint.get("alt_hold", False))

        updated_pos = False
        updated_vel = False
        updated_att = False
        updated_rate = False
        self._latest_wow = self._extract_wow(fdm_vars)

        if not armed:
            self._update_vars(
                sim_time=sim_time,
                updated_pos=False,
                updated_vel=False,
                updated_att=False,
                updated_rate=False,
                pos_sp=np.zeros(3, dtype=float),
            )
            return self._zero_controls()

        state = self._extract_state(fdm_vars)
        manual_axes = setpoint.get("manual_axes", {}) or {}
        
        # Internal Stick Mapping
        roll_manual = float(manual_axes.get("roll", 0.0))
        pitch_manual = float(manual_axes.get("pitch", 0.0))
        yaw_manual = float(manual_axes.get("yaw", 0.0))
        thr_manual = float(manual_axes.get("throttle", 0.5))

        # Scaling sticks to physical units
        roll_sp = roll_manual * math.radians(self.stick_roll_deg)
        pitch_sp = pitch_manual * math.radians(self.stick_pitch_deg)
        yaw_rate_sp = yaw_manual * math.radians(self.stick_yaw_rate_deg)
        fz_sp_manual = thr_manual * self.fz_max

        # Update internal heading setpoint from yaw rate
        if self.psi_sp_internal is None:
            self.psi_sp_internal = state["psi"]
        self.psi_sp_internal += yaw_rate_sp * self.dt

        # Base setpoints from command dictionary (if provided)
        psi_sp_target = float(setpoint.get("psi_sp", self.psi_sp_internal))
        pos_sp = np.asarray(setpoint.get("pos_sp", [state["x"], state["y"], state["z"]]), dtype=float)
        # Extract Trajectory Feed-Forward (if provided)
        v_ff = np.asarray(setpoint.get("v_ff", [0.0, 0.0, 0.0]), dtype=float)
        a_ff = np.asarray(setpoint.get("a_ff", [0.0, 0.0, 0.0]), dtype=float)

        # Loop 4: Position
        if mode == "MC_POSITION" and self._should_update("pos", self.hz_pos):
            self.vel_sp_cache = self._position_loop(pos_sp, state, v_ff)
            updated_pos = True

        # Loop 3: Velocity
        if mode == "MC_VELOCITY":
            self.vel_sp_cache = np.asarray(setpoint.get("vel_sp", [0.0, 0.0, 0.0]), dtype=float)
        elif mode == "MC_ALTITUDE" or (alt_hold and mode in {"MC_RATE", "MC_ATTITUDE", "MC_TUNING"}):
            vel_z_sp = float(setpoint.get("vel_z_sp", 0.0))
            # In manual/tuning modes with alt_hold, we only overwrite the Z channel
            self.vel_sp_cache[2] = vel_z_sp

        if (mode in {"MC_POSITION", "MC_VELOCITY", "MC_ALTITUDE"} or alt_hold) and self._should_update("vel", self.hz_vel):
            # Earth-frame velocities
            v_body = np.array([state["u"], state["v"], state["w"]], dtype=float)
            r_nb = self._rotation_matrix(state["phi"], state["theta"], state["psi"])
            v_earth = r_nb @ v_body

            # Vertical Pipeline (Z) - Handle Takeoff and Landing transitions
            fz_cmd_sm = self._apply_state_machine(self._latest_wow, self.vel_sp_cache[2])
            
            if fz_cmd_sm is None:
                self.fz_sp_cache = self._velocity_Z_loop(self.vel_sp_cache[2], v_earth[2], a_ff[2])
            else:
                self.fz_sp_cache = fz_cmd_sm
                self._publish_vel_z_debug(fz_cmd_sm, fz_cmd_sm, self.pid_vel_z.get_debug())
            
            # Horizontal Pipeline (XY)
            if mode == "MC_ALTITUDE":
                # Skip horizontal tilt calculation entirely for pure vertical tuning mode
                self.att_sp_cache = np.array([0.0, 0.0, psi_sp_target], dtype=float)
            else:
                self.att_sp_cache = self._velocity_XY_loop(
                    self.vel_sp_cache[:2], 
                    v_earth[:2], 
                    self.fz_sp_cache, 
                    psi_sp_target,
                    a_ff[:2]
                )
            
            updated_vel = True

        # Loop 2: Attitude
        if mode in {"MC_ATTITUDE", "MC_TUNING"}:
            att_sp_ext = setpoint.get("att_sp")
            if att_sp_ext is not None:
                self.att_sp_cache = np.asarray(att_sp_ext, dtype=float)
            else:
                self.att_sp_cache = np.array([roll_sp, pitch_sp, psi_sp_target], dtype=float)

            if not alt_hold:
                if "fz_sp" in setpoint:
                    self.fz_sp_cache = float(setpoint["fz_sp"])
                else:
                    self.fz_sp_cache = fz_sp_manual

        if mode in {"MC_POSITION", "MC_VELOCITY", "MC_ATTITUDE", "MC_TUNING", "MC_ALTITUDE"} and self._should_update("att", self.hz_att):
            if mode == "MC_ALTITUDE":
                # Clamp lateral attitude demand so only vertical channel is controlled.
                self.att_sp_cache[0] = 0.0
                self.att_sp_cache[1] = 0.0
            self.att_sp_cache[2] = psi_sp_target
            self.rate_sp_cache, self._att_err_cache = self._attitude_loop(
                self.att_sp_cache, state, yaw_rate_sp
            )
            updated_att = True

        # Loop 1: Rate
        if mode == "MC_RATE":
            self.rate_sp_cache = np.asarray(setpoint.get("rate_sp", [0.0, 0.0, 0.0]), dtype=float)
            if self.rate_sp_cache.size != 3:
                raise ValueError("rate_sp must have 3 elements [p, q, r].")
            if not alt_hold:
                if "fz_sp" in setpoint:
                    self.fz_sp_cache = float(setpoint["fz_sp"])
                else:
                    self.fz_sp_cache = fz_sp_manual

        if self._should_update("rate", self.hz_rate):
            self.torque_sp_cache = self._rate_loop(self.rate_sp_cache, state)
            updated_rate = True

        # Ground Idle Protection: Zero torques and reset I-terms when sitting idle on the ground.
        # This prevents differential motor spool-up and windup from tiny attitude errors on uneven ground.
        if self.state_machine in {"GROUND", "LANDED"}:
            self.torque_sp_cache = np.zeros(3, dtype=float)
            self.pid_rate_p.reset()
            self.pid_rate_q.reset()
            self.pid_rate_r.reset()

        # Normalize Force for the unit allocator (Fz_norm = 4.0 @ 100% collective throttle)
        fz_norm = self.fz_sp_cache * (4.0 / max(self.fz_max, 1e-6))
        controls = self.allocator.allocate(fz_norm, self.torque_sp_cache)
        
        # Inject pass-through tilt values if provided in setpoint
        if "tilt_L" in setpoint:
            controls["tilt_L"] = float(setpoint["tilt_L"])
        if "tilt_R" in setpoint:
            controls["tilt_R"] = float(setpoint["tilt_R"])
        sat = self.allocator.get_status()
        self._motor_saturated_prev = bool(sat["saturated_low"] or sat["saturated_high"])

        self._update_vars(
            sim_time=sim_time,
            updated_pos=updated_pos,
            updated_vel=updated_vel,
            updated_att=updated_att,
            updated_rate=updated_rate,
            pos_sp=pos_sp,
        )
        return controls

    def _update_vars(
        self,
        sim_time: float,
        updated_pos: bool,
        updated_vel: bool,
        updated_att: bool,
        updated_rate: bool,
        pos_sp: np.ndarray,
    ) -> None:
        """Write all FCS internal signals to self.vars (the FCS Blackboard)."""
        self.vars.clear()
        self.vars.update({
            # --- Setpoints (native SI) ---
            "rate_sp_p":   float(self.rate_sp_cache[0]),
            "rate_sp_q":   float(self.rate_sp_cache[1]),
            "rate_sp_r":   float(self.rate_sp_cache[2]),
            "att_sp_phi":  float(self.att_sp_cache[0]),
            "att_sp_theta":float(self.att_sp_cache[1]),
            "att_sp_psi":  float(self.att_sp_cache[2]),
            "pos_sp_x":    float(pos_sp[0]),
            "pos_sp_y":    float(pos_sp[1]),
            "pos_sp_z":    float(pos_sp[2]),
            "vel_sp_x":    float(self.vel_sp_cache[0]),
            "vel_sp_y":    float(self.vel_sp_cache[1]),
            "vel_sp_z":    float(self.vel_sp_cache[2]),
            # --- Outputs ---
            "torque_sp_L": float(self.torque_sp_cache[0]),
            "torque_sp_M": float(self.torque_sp_cache[1]),
            "torque_sp_N": float(self.torque_sp_cache[2]),
            "fz_sp":       float(self.fz_sp_cache),
            "fz_sp_raw": float(self._vel_z_debug["fz_sp_raw"]),
            "fz_sp_clamped": float(self._vel_z_debug["fz_sp_clamped"]),
            "fz_saturated": bool(self._vel_z_debug["fz_saturated"]),
            "vel_z_pid_error": float(self._vel_z_debug["pid_error"]),
            "vel_z_pid_i_term": float(self._vel_z_debug["pid_i_term"]),
            "vel_z_pid_integral": float(self._vel_z_debug["pid_integral"]),
            "state_machine": self._get_state_machine_id(),
            "takeoff_active": bool(self.takeoff_active),
            "takeoff_fz_sp": float(self.takeoff_fz_sp),
            "landing_active": bool(self._landing_active),
            "landing_fz_sp": float(self._landing_fz_sp),
            "wow": bool(self._latest_wow),
            "throttle":    float(self.fz_sp_cache / max(self.fz_max, 1e-6)),
            # --- Scheduler diagnostics ---
            "sim_time":    float(sim_time),
            "updated_pos": bool(updated_pos),
            "updated_vel": bool(updated_vel),
            "updated_att": bool(updated_att),
            "updated_rate": bool(updated_rate),
            "count_pos":   int(self._loop_count["pos"]),
            "count_vel":   int(self._loop_count["vel"]),
            "count_att":   int(self._loop_count["att"]),
            "count_rate":  int(self._loop_count["rate"]),
            "att_err_phi": float(self._att_err_cache[0]),
            "att_err_theta": float(self._att_err_cache[1]),
            "att_err_psi": float(self._att_err_cache[2]),
        })

    def get_debug(self) -> dict:
        """Backward-compatible view returning array-form aliases alongside flat keys."""
        c = self.vars
        return {
            **c,
            "rate_sp":   np.array([c["rate_sp_p"], c["rate_sp_q"], c["rate_sp_r"]]),
            "att_sp":    np.array([c["att_sp_phi"], c["att_sp_theta"], c["att_sp_psi"]]),
            "vel_sp":    np.array([c["vel_sp_x"], c["vel_sp_y"], c["vel_sp_z"]]),
            "torque_sp": np.array([c["torque_sp_L"], c["torque_sp_M"], c["torque_sp_N"]]),
            "pos_sp":    np.array([c["pos_sp_x"], c["pos_sp_y"], c["pos_sp_z"]]),
            "att_err_vec": np.array([c["att_err_phi"], c["att_err_theta"], c["att_err_psi"]]),
        }

    def _position_loop(self, pos_sp: np.ndarray, state: dict, v_ff: np.ndarray) -> np.ndarray:
        pos_err = pos_sp - np.array([state["x"], state["y"], state["z"]], dtype=float)
        vel_sp = np.array(
            [
                self.kp_pos_xy * pos_err[0],
                self.kp_pos_xy * pos_err[1],
                self.kp_pos_z * pos_err[2],
            ],
            dtype=float,
        )

        # Feed-forward injection (pre-saturation)
        vel_sp += v_ff

        xy_norm = float(np.linalg.norm(vel_sp[:2]))
        if xy_norm > self.vel_xy_max and xy_norm > 1e-9:
            vel_sp[0:2] *= self.vel_xy_max / xy_norm
        vel_sp[2] = self._clamp(vel_sp[2], -self.vel_z_max, self.vel_z_max)
        return vel_sp

    def _velocity_Z_loop(self, vel_z_sp: float, v_earth_z: float, a_ff_z: float) -> float:
        """
        Calculates collective thrust required to achieve vertical velocity command.
        Uses gravity feed-forward for zero tracking error in hover.
        """
        az_sp = self.pid_vel_z.update(vel_z_sp, v_earth_z, saturated=False)
        
        # Add acceleration feed-forward
        az_sp += a_ff_z

        pid_debug = self.pid_vel_z.get_debug()
        
        # NED frame gravity compensation: F_ext_z = m * (az_sp - g).
        # In NED, g is +9.81. Thrust operates in -Z (Upwwards), so we invert.
        f_sp_z = self.mass * (az_sp - (self.vel_z_ff * GRAVITY))
        fz_sp_raw = -f_sp_z
        fz_sp = self._clamp(fz_sp_raw, self.fz_min, self.fz_max)
        self._publish_vel_z_debug(fz_sp_raw, fz_sp, pid_debug)
        return fz_sp

    def _publish_vel_z_debug(
        self,
        fz_sp_raw: float,
        fz_sp: float,
        pid_debug: dict,
    ) -> None:
        """Publish vertical force and PID diagnostics in the FCS blackboard."""
        self._vel_z_debug = {
            "fz_sp_raw": float(fz_sp_raw),
            "fz_sp_clamped": float(fz_sp),
            "fz_saturated": bool(abs(fz_sp - fz_sp_raw) > 1e-9),
            "pid_error": float(pid_debug.get("error", 0.0)),
            "pid_i_term": float(pid_debug.get("i_term", 0.0)),
            "pid_integral": float(pid_debug.get("integral_state", 0.0)),
        }

    def _apply_state_machine(self, wow: bool, vel_z_sp: float) -> float | None:
        """
        Universal State Machine for Ground-to-Air and Air-to-Ground transitions.
        Returns a specific thrust command override, or None to use normal Vel-Z PID.
        """
        vel_dt = self._loop_dt(self.hz_vel)

        # --- Takeoff Logic ---
        if self.takeoff_enable:
            wants_takeoff = float(vel_z_sp) <= self.takeoff_vz_trigger
            if wow:
                self._takeoff_clear_elapsed_s = 0.0
                if wants_takeoff:
                    if self.state_machine != "TAKEOFF_RAMP":
                        self.state_machine = "TAKEOFF_RAMP"
                        self._takeoff_elapsed_s = 0.0
                        self.pid_vel_z.reset()

                    self._takeoff_elapsed_s += vel_dt
                    fz_sp = self._takeoff_ramp_force(vel_z_sp)
                    self.takeoff_active = True
                    self.takeoff_fz_sp = fz_sp
                    self._takeoff_prev_wow = True
                    return fz_sp
                else:
                    # On ground but no climb command: idle motors, do NOT run VelZ PID.
                    # This mirrors PX4 Altitude mode - motors stay at idle until pilot
                    # intentionally commands a climb (vel_z_sp < takeoff_vz_trigger).
                    if self.state_machine != "LANDED":
                        self.state_machine = "GROUND"
                    self.takeoff_active = False
                    self._takeoff_prev_wow = True
                    self.pid_vel_z.reset()
                    return self.fz_min

            elif self._takeoff_prev_wow:
                # First tick after WOW clears
                self.pid_vel_z.reset()
                self._takeoff_clear_elapsed_s = 0.0
                self._takeoff_prev_wow = False

            if self.state_machine == "TAKEOFF_RAMP":
                self._takeoff_clear_elapsed_s += vel_dt
                if self._takeoff_clear_elapsed_s < max(self.takeoff_clearance_s, 0.0):
                    fz_sp = self._takeoff_target_force(vel_z_sp)
                    self.takeoff_active = True
                    self.takeoff_fz_sp = fz_sp
                    return fz_sp

        # --- Landing Logic ---
        if self.land_enable:
            wants_landing = float(vel_z_sp) >= self.land_vz_trigger
            if wow and wants_landing:
                if self.state_machine == "AIRBORNE":
                    # Transition: AIRBORNE -> LANDING
                    self.state_machine = "LANDING"
                    self._landing_elapsed_s = 0.0
                    self._landing_wow_stable_s = 0.0
                    self.pid_vel_z.reset() # Prevent bounce spike

                if self.state_machine == "LANDING":
                    self._landing_elapsed_s += vel_dt
                    self._landing_wow_stable_s += vel_dt
                    fz_sp = self._landing_ramp_force()
                    self._landing_active = True
                    self._landing_fz_sp = fz_sp
                    
                    if self._landing_wow_stable_s >= self.land_settle_s and fz_sp <= self.land_idle_fz:
                        self.state_machine = "LANDED"
                        return self.fz_min
                    return fz_sp
            
            if self.state_machine == "LANDED":
                self._landing_active = False
                return self.fz_min

            if self.state_machine in {"LANDING", "LANDED"} and not wow:
                # WOW cleared during landing (bounce)
                self.state_machine = "AIRBORNE"
                self.pid_vel_z.reset()
                self._landing_active = False
                return None

        # --- Default: Airborne ---
        if not wow:
            self.state_machine = "AIRBORNE"
        
        self.takeoff_active = False
        self._landing_active = False
        return None

    def _takeoff_ramp_force(self, vel_z_sp: float) -> float:
        """
        Ramp thrust from zero (idle) up to takeoff target force.
        Mirrors PX4/ArduPilot behaviour: pilot raises throttle, motors spool up
        gradually from rest until the aircraft lifts off mid-ramp.
        """
        target = self._takeoff_target_force(vel_z_sp)
        ramp_s = max(self.takeoff_ramp_s, self._loop_dt(self.hz_vel))
        alpha = self._clamp(self._takeoff_elapsed_s / ramp_s, 0.0, 1.0)
        return self._clamp(self.fz_min + alpha * (target - self.fz_min), self.fz_min, self.fz_max)

    def _takeoff_target_force(self, vel_z_sp: float) -> float:
        """
        Calculates the target thrust for the takeoff ramp.
        If the pilot is pushing the stick to full throttle, the target
        scales up to MC_FZ_MAX to ensure positive liftoff.
        """
        # Calculate throttle intensity (0.0 at trigger, 1.0 at max stick)
        throttle_range = self.vel_z_max - abs(self.takeoff_vz_trigger)
        throttle_excess = max(0.0, abs(vel_z_sp) - abs(self.takeoff_vz_trigger))
        throttle_ratio = self._clamp(throttle_excess / max(throttle_range, 0.1), 0.0, 1.0)

        # Baseline target is the hover weight * mult
        min_target = self._hover_force_baseline() * max(self.takeoff_fz_mult, 1.0)
        # Max target is the absolute physical limit
        max_target = self.fz_max

        # Interpolate based on stick position
        target = min_target + throttle_ratio * (max_target - min_target)
        
        return self._clamp(target, self.fz_min, self.fz_max)

    def _landing_ramp_force(self) -> float:
        baseline = self._hover_force_baseline()
        ramp_s = max(self.land_ramp_s, self._loop_dt(self.hz_vel))
        alpha = self._clamp(self._landing_elapsed_s / ramp_s, 0.0, 1.0)
        return self._clamp(baseline * (1.0 - alpha), self.fz_min, self.fz_max)

    def _hover_force_baseline(self) -> float:
        hover_force = self._p("MC_THR_HOVER_EMPIRICAL")
        if hover_force <= 0.0:
            hover_force = self.mass * GRAVITY
        return self._clamp(hover_force, self.fz_min, self.fz_max)

    def _velocity_XY_loop(
        self, vel_xy_sp: np.ndarray, v_earth_xy: np.ndarray, fz_current: float, psi_sp: float, a_ff_xy: np.ndarray
    ) -> np.ndarray:
        """
        Calculates required roll/pitch tilt angles to achieve horizontal velocity command
        using the standard PX4/ArduPilot 3D Thrust Vector method.
        """
        # 1. Acceleration Demand (Earth Frame)
        ax_sp = self.pid_vel_x.update(vel_xy_sp[0], v_earth_xy[0], saturated=False) + a_ff_xy[0]
        ay_sp = self.pid_vel_y.update(vel_xy_sp[1], v_earth_xy[1], saturated=False) + a_ff_xy[1]
        
        # 2. 3D Thrust Vector Generation (Earth Frame)
        tx_earth = self.mass * ax_sp
        ty_earth = self.mass * ay_sp
        tz_earth = -fz_current  # Thrust is positive upwards, so -Fz is the Z-component in NED

        # 3. Attitude Conversion
        # Rotate thrust vector to heading-aligned frame
        cos_psi = math.cos(psi_sp)
        sin_psi = math.sin(psi_sp)
        tx_heading = tx_earth * cos_psi + ty_earth * sin_psi
        ty_heading = -tx_earth * sin_psi + ty_earth * cos_psi
        tz_heading = tz_earth

        # Calculate total thrust magnitude
        t_mag = math.sqrt(tx_heading**2 + ty_heading**2 + tz_heading**2)
        t_mag = max(t_mag, 1e-6)

        # Calculate target pitch and roll
        # Body Z-axis in heading frame = [-Tx/Tmag, -Ty/Tmag, -Tz/Tmag]
        # Which equals [sin(theta), -sin(phi)*cos(theta), cos(phi)*cos(theta)]
        theta_arg = self._clamp(-tx_heading / t_mag, -1.0, 1.0)
        theta_des = math.asin(theta_arg)

        cos_theta = max(abs(math.cos(theta_des)), 1e-6)
        phi_arg = self._clamp(ty_heading / (t_mag * cos_theta), -1.0, 1.0)
        phi_des = math.asin(phi_arg)

        # Enforce tilt limits
        phi_des = self._clamp(phi_des, -self.tilt_max_rad, self.tilt_max_rad)
        theta_des = self._clamp(theta_des, -self.tilt_max_rad, self.tilt_max_rad)
        
        return np.array([phi_des, theta_des, psi_sp], dtype=float)

    def _attitude_loop(
        self, att_sp: np.ndarray, state: dict, yaw_rate_sp: float
    ) -> tuple[np.ndarray, np.ndarray]:
        q_sp = self._euler_to_quat(att_sp[0], att_sp[1], att_sp[2])
        q_est = self._euler_to_quat(state["phi"], state["theta"], state["psi"])

        q_err = self._quat_mul(self._quat_conj(q_est), q_sp)
        if q_err[0] < 0.0:
            q_err = -q_err

        e_att = 2.0 * q_err[0] * q_err[1:4]
        rate_sp = np.array(
            [
                self.kp_att_roll * e_att[0],
                self.kp_att_pitch * e_att[1],
                self.kp_att_yaw * e_att[2] + self.yaw_ff_max * yaw_rate_sp,
            ],
            dtype=float,
        )
        rate_sp = np.clip(rate_sp, -self.rate_sp_max, self.rate_sp_max)
        return rate_sp, e_att

    def _rate_loop(self, rate_sp: np.ndarray, state: dict) -> np.ndarray:
        sat = self._motor_saturated_prev
        l_cmd = self.pid_rate_p.update(rate_sp[0], state["p"], saturated=sat)
        m_cmd = self.pid_rate_q.update(rate_sp[1], state["q"], saturated=sat)
        n_cmd = self.pid_rate_r.update(rate_sp[2], state["r"], saturated=sat)
        return np.array([l_cmd, m_cmd, n_cmd], dtype=float)

    def _extract_state(self, fdm_vars: dict) -> dict:
        raw = fdm_vars.get("state", {})
        return {
            "u": float(raw.get("u", 0.0)),
            "v": float(raw.get("v", 0.0)),
            "w": float(raw.get("w", 0.0)),
            "p": float(raw.get("p", 0.0)),
            "q": float(raw.get("q", 0.0)),
            "r": float(raw.get("r", 0.0)),
            "phi": float(raw.get("phi", 0.0)),
            "theta": float(raw.get("theta", 0.0)),
            "psi": float(raw.get("psi", 0.0)),
            "x": float(raw.get("x", 0.0)),
            "y": float(raw.get("y", 0.0)),
            "z": float(raw.get("z", 0.0)),
        }

    @staticmethod
    def _extract_wow(fdm_vars: dict) -> bool:
        """Return the latest weight-on-wheels state from FDM telemetry."""
        gear = fdm_vars.get("gear", {}) or {}
        return bool(gear.get("wow", False))

    def _should_update(self, loop_name: str, hz: float) -> bool:
        if hz <= 0.0:
            return False
        if hz >= self.tick_hz - 1e-9:
            self._loop_count[loop_name] += 1
            return True

        period = 1.0 / hz
        self._loop_acc[loop_name] += self.dt
        if self._loop_acc[loop_name] + 1e-12 >= period:
            self._loop_acc[loop_name] -= period
            self._loop_count[loop_name] += 1
            return True
        return False

    def _loop_dt(self, hz: float) -> float:
        if hz <= 0.0 or hz >= self.tick_hz - 1e-9:
            return self.dt
        return 1.0 / hz

    def _p(self, key: str) -> float:
        return float(self.params.require(key))

    @staticmethod
    def _clamp(value: float, lo: float, hi: float) -> float:
        return max(lo, min(hi, value))

    @staticmethod
    def _zero_controls() -> dict[str, float]:
        return {
            "throttle1": 0.0,
            "throttle2": 0.0,
            "throttle3": 0.0,
            "throttle4": 0.0,
            "lrv": 0.0,
            "rrv": 0.0,
            "ail": 0.0,
        }

    @staticmethod
    def _rotation_matrix(phi: float, theta: float, psi: float) -> np.ndarray:
        c_phi, s_phi = math.cos(phi), math.sin(phi)
        c_th, s_th = math.cos(theta), math.sin(theta)
        c_psi, s_psi = math.cos(psi), math.sin(psi)
        return np.array(
            [
                [
                    c_psi * c_th,
                    -s_psi * c_phi + c_psi * s_th * s_phi,
                    s_psi * s_phi + c_psi * s_th * c_phi,
                ],
                [
                    s_psi * c_th,
                    c_psi * c_phi + s_psi * s_th * s_phi,
                    -c_psi * s_phi + s_psi * s_th * c_phi,
                ],
                [-s_th, c_th * s_phi, c_th * c_phi],
            ],
            dtype=float,
        )

    @staticmethod
    def _euler_to_quat(phi: float, theta: float, psi: float) -> np.ndarray:
        c1 = math.cos(0.5 * psi)
        s1 = math.sin(0.5 * psi)
        c2 = math.cos(0.5 * theta)
        s2 = math.sin(0.5 * theta)
        c3 = math.cos(0.5 * phi)
        s3 = math.sin(0.5 * phi)

        # Quaternion format: [w, x, y, z]
        q = np.array(
            [
                c1 * c2 * c3 + s1 * s2 * s3,
                c1 * c2 * s3 - s1 * s2 * c3,
                c1 * s2 * c3 + s1 * c2 * s3,
                s1 * c2 * c3 - c1 * s2 * s3,
            ],
            dtype=float,
        )
        return q / max(np.linalg.norm(q), 1e-12)

    @staticmethod
    def _quat_conj(q: np.ndarray) -> np.ndarray:
        return np.array([q[0], -q[1], -q[2], -q[3]], dtype=float)

    @staticmethod
    def _quat_mul(q1: np.ndarray, q2: np.ndarray) -> np.ndarray:
        w1, x1, y1, z1 = q1
        w2, x2, y2, z2 = q2
        return np.array(
            [
                w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
                w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
                w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
            ],
            dtype=float,
        )
    def _get_state_machine_id(self) -> int:
        """Map state_machine string to integer ID for telemetry."""
        return {
            "GROUND": 0,
            "TAKEOFF_RAMP": 1,
            "AIRBORNE": 2,
            "LANDING": 3,
            "LANDED": 4,
        }.get(self.state_machine, -1)
