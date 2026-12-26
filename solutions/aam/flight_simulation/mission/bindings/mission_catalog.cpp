#include <array>
#include <string>

#include "flight_binding.hpp"

#include "aerodt/solutions/aam/flight_simulation/mission_catalog.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::engine::contracts;
using namespace aerodt::solutions::aam::flight_simulation;

AERODT_PYTHON_BINDING(mission_catalog) {
  module.def("mode_limits", [](const std::string& mode) {
    const std::optional<PilotMode> known = PilotModeOf(mode);
    if (!known) throw std::invalid_argument("Unknown flight mode: " + mode);
    const ModeLimits limits = LimitsOf(*known);
    return py::dict(py::arg("horizontal") = limits.horizontal, py::arg("vertical") = limits.vertical,
                    py::arg("yaw") = limits.yaw);
  }, py::arg("mode"));
  module.attr("KP2C_PANEL_STOPS_DEG") =
      py::make_tuple(kPanelStopsDeg[0], kPanelStopsDeg[1], kPanelStopsDeg[2], kPanelStopsDeg[3]);
  module.def("kp2c_runway_panels", [](const py::object& loads) {
    static const Key kAileron("aileron_deg"), kElevator("elevator_deg"), kRudder("rudder_deg");
    return RunwayPanels({Real(Field(loads, kAileron)), Real(Field(loads, kElevator)), Real(Field(loads, kRudder))});
  }, py::arg("loads"));
  module.def("kp2c_field_panels", [](const py::object& surfaces, double airspeed_mps, double wing_speed_mps) {
    static const Key kLeft("WingL"), kRight("WingR"), kElevator("Elevator");
    return FieldPanels({Real(Field(surfaces, kLeft)), Real(Field(surfaces, kRight)), Real(Field(surfaces, kElevator))},
                       airspeed_mps, wing_speed_mps);
  }, py::arg("surfaces"), py::arg("airspeed_mps"), py::arg("wing_speed_mps"));
  module.def("wind_ned", [](const py::object& wind) {
    const WindVelocity velocity = WindFrom(PilotValue(wind));
    return py::make_tuple(velocity[0], velocity[1], velocity[2]);
  }, py::arg("wind"));
}
