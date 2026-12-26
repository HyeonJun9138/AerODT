#include "aerodt/models/vehicle_flight_models.hpp"

#include <cerrno>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace {

using aerodt::foundation::records::Json;
using aerodt::models::EtaPerformance;
using aerodt::models::FlightModel;
using aerodt::models::FlightModelCatalog;
using namespace aerodt::communication::python;
using Id = std::optional<std::string>;

// A file that is not there is a FileNotFoundError with its name, as when Python itself had opened it.
template <typename Ask>
auto Asked(const Ask& ask) -> decltype(ask()) {
  try {
    return ask();
  } catch (const std::filesystem::filesystem_error& problem) {
    const std::u8string path = problem.path1().u8string();
    errno = problem.code().value();
    PyErr_SetFromErrnoWithFilenameObject(PyExc_OSError, py::str(reinterpret_cast<const char*>(path.data()), path.size()).ptr());
    throw py::error_already_set();
  }
}

// Python knows a model as the one object there is.
std::shared_ptr<FlightModel> Face(const std::shared_ptr<const FlightModel>& model) {
  return std::const_pointer_cast<FlightModel>(model);
}

py::frozenset SetOf(const std::vector<std::string>& ids) { return py::frozenset(py::cast(ids)); }

}  // namespace

AERODT_PYTHON_BINDING(vehicle_flight_models) {
  py::class_<FlightModel, std::shared_ptr<FlightModel>>(module, "FlightModel")
      .def_readonly("id", &FlightModel::id)
      .def_readonly("package_id", &FlightModel::package_id)
      .def_readonly("package_version", &FlightModel::package_version)
      .def_readonly("airframe", &FlightModel::airframe)
      .def_readonly("controller_id", &FlightModel::controller_id)
      .def_readonly("mass_kg", &FlightModel::mass_kg)
      .def_readonly("rotor_count", &FlightModel::rotor_count)
      .def_readonly("tilt_count", &FlightModel::tilt_count)
      .def_readonly("tested_cruise_mps", &FlightModel::tested_cruise_mps)
      .def_readonly("label", &FlightModel::label)
      .def_property_readonly("hand_turn",
                             [](const FlightModel& self) -> std::optional<std::pair<double, double>> {
                               if (!self.hand_turn) return std::nullopt;
                               return std::pair(self.hand_turn->acceleration_mps2, self.hand_turn->slowest_mps);
                             })
      .def_property_readonly("hand_cruise",
                             [](const FlightModel& self) -> py::object {
                               if (!self.hand_cruise) return py::none();
                               const auto& hand = *self.hand_cruise;
                               py::dict figures;
                               figures["lowest_m"] = hand.lowest_m;
                               figures["usual_mps"] = hand.usual_mps;
                               figures["slowest_mps"] = hand.slowest_mps;
                               figures["fastest_mps"] = hand.fastest_mps;
                               figures["slowest_ground_mps"] = hand.slowest_ground_mps;
                               figures["turn_mps2"] = hand.turn_mps2;
                               figures["climb_mps"] = hand.climb_mps;
                               figures["stop_lag_s"] = hand.stop_lag_s;
                               figures["stop_lag_climbing_s"] = hand.stop_lag_climbing_s;
                               if (hand.turn_lag_s != 0) figures["turn_lag_s"] = hand.turn_lag_s;
                               if (hand.levels_off_m != hand.kLevelsOffM) figures["levels_off_m"] = hand.levels_off_m;
                               if (hand.in_gusts != hand.kInGusts) figures["in_gusts"] = hand.in_gusts;
                               if (hand.slow_brake) {
                                 figures["slow_brake"] = py::dict(py::arg("brake_mps2") = hand.slow_brake->brake_mps2,
                                                                  py::arg("until_mps") = hand.slow_brake->until_mps);
                               }
                               if (hand.battery) {
                                 figures["battery"] = py::dict(py::arg("rotors_pct") = hand.battery->rotors_pct,
                                                               py::arg("change_pct") = hand.battery->change_pct,
                                                               py::arg("hover_pct_per_s") = hand.battery->hover_pct_per_s);
                               }
                               return figures;
                             })
      .def_readonly("native_variant", &FlightModel::native_variant)
      .def_readonly("visual_asset_id", &FlightModel::visual_asset_id)
      .def_property_readonly("rotor_ids", [](const FlightModel& model) { return SetOf(model.rotor_ids); })
      .def_property_readonly("tilting_rotor_ids", [](const FlightModel& model) { return SetOf(model.tilting_rotor_ids); })
      .def_property_readonly("cache_key", [](const FlightModel& model) {
        return py::make_tuple(model.id, model.package_id, model.package_version, model.controller_id);
      })
      .def("reference", &FlightModel::Reference);

  py::class_<FlightModelCatalog, std::shared_ptr<FlightModelCatalog>>(module, "FlightModelCatalog")
      .def(py::init([](const std::string& packages) {
             const std::filesystem::path folder(std::u8string(packages.begin(), packages.end()));
             return Asked([&] { return std::make_shared<FlightModelCatalog>(folder); });
           }),
           py::arg("packages"))
      .def("model", [](const FlightModelCatalog& self, const Id& id) { return Asked([&] { return Face(self.Model(id)); }); },
           py::arg("identifier").none(true))
      .def("for_aircraft", [](const FlightModelCatalog& self, const Id& asset_id) {
        return Asked([&] { return Face(self.ForAircraft(asset_id)); });
      }, py::arg("asset_id") = py::none())
      .def("for_plan", [](const FlightModelCatalog& self, const py::object& plan) {
        static const Key kAircraft("aircraft"), kAsset("asset_id"), kModel("flight_model");
        const py::object aircraft = FieldIf(plan, kAircraft);
        if (!Truthy(aircraft)) return Asked([&] { return Face(self.ForAircraft()); });
        const py::object asset = FieldIf(aircraft, kAsset), saved = FieldIf(aircraft, kModel);
        const Id asset_id = asset ? asset.cast<Id>() : Id();
        return Asked([&] { return Face(self.ForPlan(asset_id, saved ? ToJson(saved) : Json())); });
      }, py::arg("plan"))
      .def("eta_performance", [](const FlightModelCatalog& self, const Id& id) {
        const EtaPerformance& timing = Asked([&]() -> const EtaPerformance& { return self.TimingOf(id); });
        py::dict record;
        record["acceleration_mps2"] = timing.acceleration_mps2;
        record["turn_acceleration_mps2"] = timing.turn_acceleration_mps2;
        record["turn_speed_mps"] = timing.turn_speed_mps;
        record["transition_s"] = timing.transition_s;
        return record;
      }, py::arg("identifier").none(true));
}
