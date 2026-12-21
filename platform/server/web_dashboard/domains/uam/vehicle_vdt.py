"""Register the UAM VehicleTwin configuration, flight, flight test and controller endpoints."""


def vehicle_vdt_router(root, workspace, *, background_jobs=None):
    from communication.web.domains.uam.vehicle_vdt_routes import create_vehicle_vdt_router
    from models.vdt_configuration import describe_model, resolve_setup
    from solutions.aam.aircraft_analysis.vehicle_twin.controller_tuning import ControllerStore, ControllerTuning, tuning_options
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_tests import FlightTests
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import TwinFlights

    controllers = ControllerStore(workspace)
    flights = TwinFlights(root, workspace, controllers)
    flights.tests = tests = FlightTests(root, workspace, lambda: flights.catalog, controllers)
    tuning = ControllerTuning(root, workspace, controllers)
    if background_jobs is not None:
        def running():
            # A batch can outlive the HTTP request that submitted it.
            return bool(tests.live) or any(job["status"] == "running" for job in tuple(tuning.jobs.values()))
        background_jobs.append(running)
    return create_vehicle_vdt_router(lambda: flights.catalog, describe_model,
                                     lambda recipe: resolve_setup(recipe.get("model"), recipe)[2], flights.open_live,
                                     tests=tests, controllers=controllers, tuning=tuning, tuning_options=tuning_options,
                                     together=flights)
