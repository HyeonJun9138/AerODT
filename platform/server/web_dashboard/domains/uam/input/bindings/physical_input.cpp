#include "aerodt/platform/web_dashboard/physical_input.hpp"

#include <utility>
#include <vector>

#include "aerodt/communication/python/received_sensors.hpp"
#include "aerodt/data/ingestion/uam_sensor_records.hpp"

namespace contracts = aerodt::engine::contracts;
namespace dashboard = aerodt::platform::web_dashboard;
namespace python = aerodt::communication::python;
using aerodt::data::ingestion::UamSensorRecords;
using aerodt::data::simulation::ReceivedFlightHistory;
using aerodt::engine::live_twin::uam::SensorFusion;

namespace {

// The entities of the last snapshot that belong to `records`, in their order: of ten thousand satellites nothing but the name is
// looked at.
std::vector<py::object> EntitiesBefore(const std::vector<std::pair<std::string, UamSensorRecords::Record>>& records,
                                       const py::iterable& previous) {
  py::dict places;
  for (std::size_t i = 0; i < records.size(); ++i) places[py::str(records[i].first)] = i;
  std::vector<py::object> found(records.size());
  static const python::Key kEntityId("entity_id");
  for (const py::handle entity : previous) {
    const py::object name = python::Attribute(entity, kEntityId);
    PyObject* const place = PyDict_GetItemWithError(places.ptr(), name.ptr());
    if (place) {
      found[PyLong_AsSize_t(place)] = py::reinterpret_borrow<py::object>(entity);
    } else if (PyErr_Occurred()) {
      throw py::error_already_set();
    }
  }
  return found;
}

// `history` belongs to the caller's lock, like the settings.
py::tuple Entities(const SensorFusion& fusion, const UamSensorRecords& records, ReceivedFlightHistory& history,
                   const contracts::Number& target, const py::iterable& previous, py::handle settings) {
  const auto latest = records.Latest();
  if (latest.empty()) return py::tuple();
  const auto chosen = python::ChosenSettings(fusion.Filter().Model().defaults, settings);
  const auto before = EntitiesBefore(latest, previous);
  py::list entities;
  for (std::size_t i = 0; i < latest.size(); ++i) {
    const auto& [entity_id, record] = latest[i];
    contracts::TwinEntity last;
    if (before[i]) {
      last.entity_id = entity_id;
      python::ReadAttribute(before[i], "continuity_id", last.continuity_id);
      python::ReadAttribute(before[i], "estimation_state", last.estimation_state);
    }
    const auto entity =
        dashboard::StepAircraft(fusion, entity_id, *record, target, before[i] ? &last : nullptr, chosen, history);
    if (entity) entities.append(python::ToPython(*entity));
  }
  return py::tuple(entities);
}

// ([[longitude, latitude, altitude, time], ...], flight, flying)
py::tuple Track(const SensorFusion& fusion, const UamSensorRecords& records, const std::string& entity_id, py::handle settings) {
  const auto track = [&] {
    const auto chosen = python::ChosenSettings(fusion.Filter().Model().defaults, settings);
    const py::gil_scoped_release unlocked;
    return dashboard::TrackOf(fusion, records.Past(entity_id), chosen);
  }();
  py::list points;
  for (const auto& point : track.points) {
    py::list row;
    for (const double value : {point.longitude_deg, point.latitude_deg, point.altitude_m, point.time}) row.append(value);
    points.append(row);
  }
  return py::make_tuple(points, track.flight_id, track.flying);
}

}  // namespace

AERODT_PYTHON_BINDING(physical_input, "sensor_fusion", "uam_sensor_records", "prediction_history") {
  module.def("entities", &Entities, py::arg("fusion"), py::arg("records"), py::arg("history"), py::arg("target"),
             py::arg("previous"), py::arg("settings"));
  module.def("track", &Track, py::arg("fusion"), py::arg("records"), py::arg("entity_id"), py::arg("settings"));
}
