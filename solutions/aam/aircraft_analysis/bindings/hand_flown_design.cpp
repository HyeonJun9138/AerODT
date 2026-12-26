// A drawn aircraft in the hands of a pilot, for the flight room of the server.

#include "aerodt/solutions/aam/aircraft_analysis/hand_flown_design.hpp"

#include <memory>

#include "aerodt/communication/python/aircraft_binding.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"

using namespace aerodt::solutions::aam::aircraft_analysis;
using aerodt::communication::python::ReadDesign;
using aerodt::engine::contracts::VelocityRuntime;
using aerodt::engine::contracts::WindVelocity;
using aerodt::engine::runtime::ElectricFlight;

namespace {

[[nodiscard]] std::shared_ptr<HandFlownDesign> Aircraft(const py::dict& d, double heading_deg, const WindVelocity& wind) {
  return std::make_shared<HandFlownDesign>(
      ElectricFlight(ReadDesign(d), {.heading_deg = heading_deg, .wind_ned_mps = {wind[0], wind[1], wind[2]}}));
}

[[nodiscard]] py::object HandCruise(const py::dict& d) {
  const auto hand = HandCruiseOf(ReadDesign(d));
  if (!hand) return py::none();
  py::dict record, brake;
  record["lowest_m"] = hand->lowest_m;
  record["usual_mps"] = hand->usual_mps;
  record["slowest_mps"] = hand->slowest_mps;
  record["fastest_mps"] = hand->fastest_mps;
  record["slowest_ground_mps"] = hand->slowest_ground_mps;
  record["turn_mps2"] = hand->turn_mps2;
  record["climb_mps"] = hand->climb_mps;
  record["stop_lag_s"] = hand->stop_lag_s;
  record["stop_lag_climbing_s"] = hand->stop_lag_climbing_s;
  record["turn_lag_s"] = hand->turn_lag_s;
  brake["brake_mps2"] = hand->slow_brake->brake_mps2;
  brake["until_mps"] = hand->slow_brake->until_mps;
  record["slow_brake"] = brake;
  return std::move(record);
}

}  // namespace

AERODT_PYTHON_BINDING(hand_flown_design, "velocity_runtime", "design") {
  using py::arg;
  py::class_<HandFlownDesign, VelocityRuntime, std::shared_ptr<HandFlownDesign>> type(module, "HandFlownDesign");
  type.def(py::init(&Aircraft), arg("d"), py::kw_only(), arg("heading_deg") = 0., arg("wind_ned_mps") = WindVelocity{});
  aerodt::communication::python::DefineAircraft(type);
  aerodt::communication::python::DefineVelocityCommands(type);
  module.def("hand_cruise", &HandCruise, arg("d"),
             "The figures by which a hand flies it on its wing, as in flight_model_bindings.json. None without a wing.");
}
