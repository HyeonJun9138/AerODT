"""Assemble a single VehicleTwin flight from its chosen model configuration."""

from functools import cached_property
import json

from data.python.aerodt.data.run_logger import RunLogger
from user_application.drone_mission.catalog import select_flight, wind_ned


class VehicleVdtFlights:
    def __init__(self, root, workspace):
        self.root, self.workspace = root, workspace

    @cached_property
    def catalog(self):
        from communication.python.vdt_kfds import available
        from digital_twin.dynamics.vdt import available as vdt_available
        from user_application.drone_mission.vdt_flight import vdt_catalog

        return dict(vdt_catalog(self.root / "data/simulation/drone/gwangnaru_rotor.json",
                                self.root / "digital_twin/model_library/visual_assets/aircraft/civilian"),
                    kfds_available=available(), vdt_dynamic_available=vdt_available())

    def open(self, request):
        from digital_twin.model_library.vdt_configuration import materialize, resolve_setup
        from user_application.drone_mission.vdt_flight import VdtFlight, open_kp2, vdt_start_heading

        if request.get("family", "vdt") != "vdt":
            raise ValueError("VehicleTwin의 KP-2 기체를 선택하세요.")
        model, scenario, mode = select_flight(self.catalog, request)
        site = self.catalog["site"]
        home = site["origin"]
        wind = request.get("wind", False)
        velocity = wind_ned(wind)
        profile = wind.get("profile", "steady") if isinstance(wind, dict) else "steady"
        drive = request.get("powertrain", "python")
        log = RunLogger(self.workspace, "vehicle_twin_vdt", {
            "site": site["id"], "model": model["id"], "scenario": scenario["id"],
            "family": "vdt", "mode": mode, "wind_ned_mps": velocity})
        native = None
        try:
            resolved = resolve_setup(model["id"], request.get("setup"))
            recipe, _, receipt = resolved
            package = materialize(resolved, log.run_dir / "model_package")
            (log.run_dir / "model_setup.json").write_text(json.dumps(recipe, ensure_ascii=False), encoding="utf-8")
            native, heading = open_kp2(
                model["id"], package, origin=home,
                heading_for=lambda aircraft: vdt_start_heading(model, scenario, velocity, aircraft),
                powertrain=drive, aero_setup=request.get("aero_setup", "flight_trim"),
                kfds_available=self.catalog["kfds_available"], receipt=receipt,
                wind_ned_mps=velocity, wind_profile=profile)
            flight = VdtFlight(native, site, dict(model, mass_kg=native.model.mass), scenario,
                               mode=mode, logger=log, setup_receipt=receipt)
            log.log("model_setup", "model_setup", data=dict(receipt, powertrain=drive, dynamics=flight.dynamics.reference(), wind_profile=profile,
                    heading_deg=heading, reference_shift_chords=native.reference_shift, gains=dict(native.controller.gains)))
            return flight
        except Exception as error:
            if native is not None:
                native.close()
            log.finish("failed", str(error))
            raise
