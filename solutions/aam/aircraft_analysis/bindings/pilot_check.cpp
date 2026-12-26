// The pilot's check as the flight laboratory's server knows it.

#include "aerodt/solutions/aam/aircraft_analysis/pilot_check.hpp"

#include <array>
#include <stdexcept>
#include <string>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"

using namespace aerodt::solutions::aam::aircraft_analysis;
using aerodt::communication::python::ReadDesign;
using aerodt::models::electric_lab::ElectricDesign;
using aerodt::solutions::aam::flight_simulation::FlightProfile;
using aerodt::solutions::aam::flight_simulation::PilotModeOf;

namespace {

[[nodiscard]] py::dict Limits(const py::dict& d, bool wing) {
  const FlightProfile limits = PilotLimitsOf(ReadDesign(d), wing);
  py::dict record;
  record["speed_mps"] = limits.speed_mps.Value();
  record["climb_mps"] = limits.climb_mps.Value();
  record["descent_mps"] = limits.descent_mps.Value();
  record["yaw_rate_deg_s"] = limits.yaw_rate_deg_s.Value();
  record["cruise_supported"] = limits.cruise_supported;
  record["rotor_span_m"] = limits.rotor_span_m.Value();
  return record;
}

[[nodiscard]] py::dict Check(const py::dict& d, double heading, const std::array<double, 3>& wind, const std::string& mode) {
  const ElectricDesign design = ReadDesign(d);
  const auto known = PilotModeOf(mode);
  if (!known) throw std::invalid_argument("비행 모드를 선택하세요.");
  const PilotConditions conditions{.heading_deg = heading, .wind_ned_mps = {wind[0], wind[1], wind[2]}, .mode = *known};
  const PilotCheck check = [&] {
    const py::gil_scoped_release unlocked;
    return CheckWithPilot(design, conditions);
  }();
  return py::cast(check.ToRecord());
}

}  // namespace

AERODT_PYTHON_BINDING(pilot_check, "design") {
  using py::arg;
  module.def("limits", &Limits, arg("d"), arg("wing"), "What a pilot may ask of the aircraft with the sticks at their ends.");
  module.def("check", &Check, arg("d"), py::kw_only(), arg("heading") = 35., arg("wind") = std::array<double, 3>{},
             arg("mode") = "normal", "The pilot's flight and how it went.");
}
