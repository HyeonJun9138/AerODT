#include "aerodt/models/rotation_estimate.hpp"

#include <tuple>

#include "aerodt/communication/python/python_record.hpp"
#include "rotation_values.hpp"

namespace python = aerodt::communication::python;
namespace models = aerodt::models;
using namespace aerodt::models::bindings;
using models::EnergyTable;

namespace {

using Shape = std::tuple<double, double, double, int, int>;

std::optional<Shape> Geometry(const py::handle& path, const py::dict& points) {
  const python::Items nodes(path);
  std::vector<std::string> names;
  models::WaypointPlaces places;
  for (std::size_t i = 0; i < nodes.Size(); ++i) {
    names.push_back(AnyText(nodes[i]));
    if (!points.contains(nodes[i])) continue;
    const python::Items place(points[nodes[i]]);
    places[names.back()] = {python::Real(place[0]), python::Real(place[1])};
  }
  const auto shape = models::ShapeOf(names, places);
  if (!shape) return std::nullopt;
  return Shape(shape->climb_km, shape->cruise_km, shape->descent_km, shape->corners, shape->tight_places);
}

models::LegEnergy EnergyFrom(const py::handle& leg) {
  static const python::Key kEnergy("energy_kwh"), kFixed("fixed_kwh"), kContingency("contingency_pct");
  models::LegEnergy energy;
  energy.kwh = python::Real(python::Field(leg, kEnergy));
  if (const py::object fixed = python::FieldIf(leg, kFixed)) energy.fixed_kwh = python::Real(fixed);
  if (const py::object contingency = python::FieldIf(leg, kContingency)) energy.contingency_pct = python::Real(contingency);
  return energy;
}

py::dict Estimate(const EnergyTable& packs, const py::dict& leg, const std::optional<Shape>& way, std::int64_t seats,
                  const std::optional<std::string>& flight_model) {
  static const python::Key kAirborne("airborne_reference_s");
  models::RotationOption option = ExtrasFrom(leg);
  std::optional<models::RouteShape> shape;
  if (way) {
    const auto& [climb_km, cruise_km, descent_km, corners, tight_places] = *way;
    shape = models::RouteShape{climb_km, cruise_km, descent_km, corners, tight_places};
    ReadPhases(leg, option);
  }
  const py::object airborne = way ? python::FieldIf(leg, kAirborne) : python::Field(leg, kAirborne);
  if (airborne) option.airborne_reference_s = python::Real(airborne);
  const models::FlownCabin cabin{seats, packs.ForSeats(static_cast<double>(seats)), flight_model.value_or("")};
  return PricedRecord(leg, models::PriceOption(option, shape, cabin));
}

// A phase that is not there takes no time.
double BlockSeconds(const py::handle& leg) {
  static const python::NumberField<models::LegOption> kPhases[] = {{python::Key("gate_out_s"), &models::LegOption::gate_out_s},
                                                                   {python::Key("takeoff_s"), &models::LegOption::takeoff_s},
                                                                   {python::Key("air_s"), &models::LegOption::air_s},
                                                                   {python::Key("landing_s"), &models::LegOption::landing_s},
                                                                   {python::Key("gate_in_s"), &models::LegOption::gate_in_s}};
  models::LegOption option;
  for (const auto& [name, member] : kPhases) {
    if (const py::object value = python::FieldIf(leg, name)) option.*member = python::Real(value);
  }
  return models::BlockSeconds(option);
}

}  // namespace

AERODT_PYTHON_BINDING(rotation_estimate, "models_uam_energy") {
  module.attr("CALIBRATION_ID") = models::kRotationCalibration;
  module.def("geometry", &Geometry, py::arg("path"), py::arg("points"),
             "Climb, cruise and descent in km, corners without a curve, other places outside the criteria.");
  module.attr("WAIT_ALLOWANCE_S") = models::kWaitAllowanceS;
  module.attr("WAIT_IN_PACK_S") = models::kWaitInPackS;
  module.def("load_factor", [](const EnergyTable& packs, std::int64_t seats, std::int64_t passengers) {
    return models::LoadFactor(*packs.ForSeats(static_cast<double>(seats)), seats, passengers);
  }, py::arg("packs"), py::arg("seats"), py::arg("passengers"));
  module.def("loaded_cost", [](const EnergyTable& packs, const py::dict& leg, std::int64_t seats, std::int64_t passengers) {
    const auto [required_pct, kwh] =
        models::LoadedCostOf(EnergyFrom(leg), *packs.ForSeats(static_cast<double>(seats)), seats, passengers);
    return std::tuple(required_pct, kwh);
  }, py::arg("packs"), py::arg("leg"), py::arg("seats"), py::arg("passengers"));
  module.def("estimate", &Estimate, py::arg("packs"), py::arg("leg"), py::arg("shape"), py::arg("seats"),
             py::arg("flight_model"));
  module.def("block_seconds", &BlockSeconds, py::arg("leg"));
}
