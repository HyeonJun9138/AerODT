#include "aerodt/engine/live_twin/state_synchronization.hpp"

#include <cstddef>
#include <exception>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/view_box.hpp"

namespace aircraft = aerodt::engine::live_twin::aircraft;
namespace live_twin = aerodt::engine::live_twin;
namespace satellite = aerodt::engine::live_twin::satellite;
using aerodt::communication::python::Read;
using aerodt::communication::python::ReadFields;
using aerodt::communication::python::ToPython;
using aerodt::data::ingestion::AircraftPredictionHistory;
using aerodt::engine::contracts::Number;
using aerodt::engine::contracts::TwinEntity;
using aerodt::foundation::records::Json;
using live_twin::EntityPtr;
using live_twin::SatelliteCatalogue;
using live_twin::SatellitesDue;

namespace {

[[nodiscard]] std::string TextOf(py::handle value) {
  std::string text;
  Read(value, text);
  return text;
}

// What the motion of an entity depends on; an entity of the twin has many more fields.
[[nodiscard]] TwinEntity MotionOf(py::handle entity) {
  return ReadFields(entity, &TwinEntity::position_ecef_m, &TwinEntity::velocity_ecef_mps, &TwinEntity::latitude_deg,
                    &TwinEntity::longitude_deg, &TwinEntity::state_time, &TwinEntity::valid_until);
}

[[nodiscard]] live_twin::ReportedView ViewOf(const py::object& view) {
  live_twin::ReportedView reported;
  reported.scoped = !view.is_none();
  try {
    reported.box = satellite::ReadView(view);
  } catch (...) {
    reported.unreadable = std::current_exception();
  }
  return reported;
}

// The synchronizer, and the Python entities it handed out at the last tick beside their C++ halves. They come back as the
// entities before the next tick, thousands of them with forty fields each, and nobody can change them meanwhile. An entity from
// elsewhere is read field by field.
class PythonLiveSynchronizer final : public live_twin::LiveSynchronizer, public aerodt::communication::python::HoldsPython {
 public:
  using LiveSynchronizer::LiveSynchronizer;

  [[nodiscard]] std::vector<EntityPtr> EntitiesOf(const py::iterable& given) const {
    const py::tuple objects(given);  // first, for an iterator may run Python code and `handed_` must not change meanwhile
    std::vector<EntityPtr> entities;
    std::unordered_map<PyObject*, std::size_t> places;  // only when they come in another order
    std::size_t next = 0;
    for (const py::handle object : objects) {
      if (next < handed_.size() && handed_[next].first.is(object)) {
        entities.push_back(handed_[next++].second);
        continue;
      }
      if (places.empty()) {
        for (std::size_t place = 0; place < handed_.size(); ++place) places.emplace(handed_[place].first.ptr(), place);
      }
      if (const auto found = places.find(object.ptr()); found != places.end()) {
        entities.push_back(handed_[found->second].second);
        next = found->second + 1;
      } else {
        auto entity = std::make_shared<TwinEntity>();
        Read(object, *entity);
        entities.push_back(std::move(entity));
      }
    }
    return entities;
  }

  [[nodiscard]] py::tuple HandOut(std::vector<EntityPtr> entities) {
    py::tuple result(entities.size());
    std::vector<std::pair<py::object, EntityPtr>> handed;
    handed.reserve(entities.size());
    for (std::size_t i = 0; i < entities.size(); ++i) {
      py::object object = ToPython(*entities[i]);
      result[i] = object;
      handed.emplace_back(std::move(object), std::move(entities[i]));
    }
    handed_.swap(handed);  // the entities of the tick before go when nothing refers to them from here any more
    return result;
  }

  int VisitPython(visitproc visit, void* arg) const override {
    for (const auto& [object, entity] : handed_) Py_VISIT(object.ptr());
    return 0;
  }
  void ReleasePython() override { std::exchange(handed_, {}).clear(); }

 private:
  std::vector<std::pair<py::object, EntityPtr>> handed_;
};

// One source of a tick: (source, received time, provenance, observations) for aircraft,
// (source, received time, provenance, catalogue, due, view) for satellites.
[[nodiscard]] live_twin::ReportedSource SourceOf(const py::tuple& given) {
  const std::string source = TextOf(given[0]);
  const auto received_time = given[1].cast<Number>();
  const std::string provenance = TextOf(given[2]);
  if (given.size() == 4) {
    return live_twin::ReportedAircraft{source, received_time, provenance,
                                       given[3].cast<std::shared_ptr<aircraft::AircraftObservations>>()};
  }
  return live_twin::ReportedSatellites{source,
                                       received_time,
                                       provenance,
                                       given[3].cast<std::shared_ptr<SatelliteCatalogue>>(),
                                       given[4].cast<const SatellitesDue&>(),
                                       ViewOf(given[5])};
}

}  // namespace

AERODT_PYTHON_BINDING(state_synchronization, "aircraft_prediction_history", "satellite_trajectory", "state_estimation") {
  module.def("carry_seconds", [](py::handle entity, double target_time) {
    return live_twin::CarrySeconds(ReadFields(entity, &TwinEntity::state_time, &TwinEntity::valid_until), target_time);
  }, py::arg("entity"), py::arg("target_time"));
  module.def("predicted_state", [](py::handle entity, double target_time, std::optional<double> turn_rate_dps, bool extrapolate) {
    const auto moved = live_twin::PredictedState(MotionOf(entity), target_time, turn_rate_dps, extrapolate);
    return std::tuple(ToPython(moved.position_ecef_m), ToPython(moved.velocity_ecef_mps));
  }, py::arg("entity"), py::arg("target_time"), py::arg("turn_rate_dps") = py::none(), py::arg("extrapolate") = true);
  module.def("predicted_position", [](py::handle entity, double target_time, std::optional<double> turn_rate_dps, bool extrapolate) {
    return ToPython(live_twin::PredictedState(MotionOf(entity), target_time, turn_rate_dps, extrapolate).position_ecef_m);
  }, py::arg("entity"), py::arg("target_time"), py::arg("turn_rate_dps") = py::none(), py::arg("extrapolate") = true);
  module.def("advance_previous", &live_twin::AdvancePrevious, py::arg("entity"), py::arg("target_time"),
             py::arg("turn_rate_dps") = py::none(), py::arg("extrapolate") = true);
  module.def("blend_heading", &live_twin::BlendHeading, py::arg("previous").none(true), py::arg("candidate").none(true),
             py::arg("gain"));

  py::class_<SatelliteCatalogue, std::shared_ptr<SatelliteCatalogue>>(module, "SatelliteCatalogue")
      .def(py::init<>())
      .def("__len__", &SatelliteCatalogue::Size)
      .def("add", [](SatelliteCatalogue& self, const py::str& identifier, const py::str& name, const satellite::Sgp4Orbit& orbit,
                     const std::string& visual_asset_id, const std::string& visual_match) {
        self.Add({TextOf(identifier), TextOf(name), orbit, orbit.EpochUnixS(), visual_asset_id, visual_match});
      }, py::arg("identifier"), py::arg("name"), py::arg("orbit"), py::arg("visual_asset_id"), py::arg("visual_match"))
      // The path of one satellite around `target`; None when the catalogue does not have it or no point can be propagated.
      .def("trajectory", [](const SatelliteCatalogue& self, const std::string& identifier, double target, double max_epoch_age_s) {
        std::optional<satellite::SatellitePath> path;
        {
          const py::gil_scoped_release unlocked;
          if (const auto* const entry = self.Find(identifier)) {
            path = satellite::SatelliteTrajectory(entry->orbit, entry->epoch_s, target, entry->epoch_s + max_epoch_age_s);
          }
        }
        return path ? path->ToRecord() : Json();
      }, py::arg("identifier"), py::arg("target"), py::arg("max_epoch_age_s"));
  py::class_<SatellitesDue>(module, "SatellitesDue").def("__len__", [](const SatellitesDue& self) { return self.places.size(); });

  using Twin = PythonLiveSynchronizer;
  py::class_<Twin>(module, "LiveTick", aerodt::communication::python::CollectsCycles<Twin>())
      .def(py::init<std::shared_ptr<AircraftPredictionHistory>>(), py::arg("prediction_history").none(true))
      .def("due", [](Twin& self, const std::string& source, const std::shared_ptr<SatelliteCatalogue>& catalogue, double target,
                     bool scoped, double sweep_seconds) {
        const py::gil_scoped_release unlocked;
        return self.Due(source, catalogue, target, scoped, sweep_seconds);
      }, py::arg("source"), py::arg("catalogue"), py::arg("target"), py::arg("scoped"), py::arg("sweep_seconds"))
      .def("synchronize", [](Twin& self, const std::vector<py::tuple>& given, const Number& target_time, const py::iterable& previous,
                             const Json& definitions, const Json& model_id, bool estimating, double retention_seconds) {
        std::vector<live_twin::ReportedSource> sources;
        sources.reserve(given.size());
        live_twin::TickSettings settings;
        settings.retention_s = retention_seconds;
        settings.estimating = estimating;
        settings.aircraft = aircraft::AircraftModel::FromRecord(aircraft::AircraftModelRecord(definitions, model_id));
        settings.aircraft_asset_id = aircraft::SelectModel("aircraft", definitions).second;
        for (const py::tuple& source : given) {
          if (std::holds_alternative<live_twin::ReportedSatellites>(sources.emplace_back(SourceOf(source))) && !settings.satellite) {
            settings.satellite = live_twin::SatelliteModel::FromRecord(definitions.At("satellite"));
          }
        }
        const auto before = self.EntitiesOf(previous);
        std::vector<EntityPtr> entities;
        {
          const py::gil_scoped_release unlocked;
          entities = self.Synchronize(sources, target_time, before, settings);
        }
        return self.HandOut(std::move(entities));
      }, py::arg("sources"), py::arg("target_time"), py::arg("previous"), py::kw_only(), py::arg("definitions"),
         py::arg("model_id"), py::arg("estimating"), py::arg("retention_seconds"))
      .def("turn_rate", &Twin::TurnRate, py::arg("entity_id"))
      .def("turn_rates", &Twin::TurnRates)
      .def("overhead", [](const Twin& self) {
        std::map<std::string, std::vector<std::string>> overhead;
        {
          const py::gil_scoped_release unlocked;
          overhead = self.Overhead();
        }
        return overhead;
      });
}
