"""The delivery's own flight controller (KAFC) flying its plant: a held position, or one of its missions.

KAFC and the plant do not own one another. Each step the controller reads the plant's blackboard and a setpoint
and answers the actuator commands the plant is then stepped with, which is how the delivery's runner joins them.
"""

from math import radians

from .loader import mission_runtime, vendor


class KafcController:
    name = "kafc"

    def __init__(self, plant):
        self.plant = plant
        self.reset()

    def reset(self):
        """A fresh control law for the plant's aircraft, its integrators and mode logic at their start."""
        plant, control = self.plant, self.plant.database / "control"
        law = self.law = vendor().FlightController(dt=plant.dt)
        law.load_param(str(control / "control_param.csv"))
        law.set_rotors_config(plant.fdm.aircraft.rotors)
        law.load_allocator(str(control / "allocation_matrix.csv"))
        plant.fdm.vars["control"] = law.vars

    def step(self, setpoint):
        """The actuator commands for one setpoint (the delivery's setpoint dictionary)."""
        fdm = self.plant.fdm
        controls = self.law.step(fdm.vars, setpoint, fdm.time)
        fdm.vars["control"] = self.law.vars
        return controls

    @staticmethod
    def hold(north_m=0.0, east_m=0.0, altitude_m=10.0, heading_deg=0.0):
        """The setpoint of a hover held on its rotors at a place."""
        return {"mode": "MC_POSITION", "vtol_mode": "VTOL_MC", "armed": True,
                "pos_sp": [float(north_m), float(east_m), -float(altitude_m)], "psi_sp": radians(heading_deg),
                "mission_phase": "HOLD"}

    def fly(self, setpoint, seconds):
        """Hold one setpoint for a while: controller and plant stepped together."""
        for _ in range(max(1, round(seconds / self.plant.dt))):
            self.plant.step(self.step(setpoint))


class VdtMission:
    """A mission of the delivery's format (vendor/missions) flown to its end by its mission executor."""

    def __init__(self, plant, controller=None):
        self.plant, self.controller = plant, controller or KafcController(plant)
        self.runtime = mission_runtime()(plant.fdm, self.controller.law, 1.0)

    def command(self, name, payload=None):
        answer = self.runtime.handle_command({"command": name, "payload": payload or {}})
        if not answer.get("ok", answer.get("success", True)):
            raise ValueError(str(answer.get("message", answer)))
        return answer

    def start(self, mission):
        self.command("upload_mission", mission)
        self.command("start_mission")

    def step(self):
        self.runtime.step()

    def status(self):
        return self.runtime.status()
