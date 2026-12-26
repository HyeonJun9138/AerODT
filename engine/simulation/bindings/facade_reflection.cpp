// Reflections on walls for the page: the dicts of a study in, the dict it lists out.
#include "aerodt/engine/simulation/facade_reflection.hpp"

#include <limits>
#include <optional>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "radio_records.hpp"

namespace simulation = aerodt::engine::simulation;
namespace records = aerodt::engine::simulation::radio_records;
using aerodt::communication::python::Field;
using aerodt::communication::python::FieldIf;
using aerodt::communication::python::Items;
using aerodt::communication::python::Key;
using aerodt::communication::python::Real;
using aerodt::communication::python::Truthy;
using aerodt::foundation::geodesy::LonLat;
using aerodt::foundation::records::Json;

namespace {

// A corner that is no pair of numbers lies nowhere, and so outside every area.
[[nodiscard]] LonLat Corner(py::handle corner) {
  constexpr double kNowhere = std::numeric_limits<double>::quiet_NaN();
  if ((!PyList_Check(corner.ptr()) && !PyTuple_Check(corner.ptr())) || PySequence_Fast_GET_SIZE(corner.ptr()) != 2) {
    return {kNowhere, kNowhere};
  }
  const auto number = [&](Py_ssize_t index) {
    PyObject* const value = PySequence_Fast_GET_ITEM(corner.ptr(), index);
    if (PyFloat_Check(value)) return PyFloat_AS_DOUBLE(value);
    return PyLong_Check(value) && !PyBool_Check(value) ? records::WholeNumber(value).AsReal() : kNowhere;
  };
  return {number(0), number(1)};
}

// A roof is a plain number or None; anything else is no height.
[[nodiscard]] std::optional<double> Height(py::handle height) {
  if (height.is_none()) return std::nullopt;
  if (PyFloat_CheckExact(height.ptr())) return PyFloat_AS_DOUBLE(height.ptr());
  return PyLong_CheckExact(height.ptr()) ? records::WholeNumber(height.ptr()).AsReal()
                                         : std::numeric_limits<double>::quiet_NaN();
}

[[nodiscard]] std::vector<simulation::BuildingOutline> Outlines(const py::object& source) {
  static const Key kId("id"), kRings("rings"), kHeight("height_m");
  std::vector<simulation::BuildingOutline> outlines;
  const Items items(source);
  outlines.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) {
    simulation::BuildingOutline& outline = outlines.emplace_back();
    const Items rings(Field(items[i], kRings));
    for (std::size_t j = 0; j < rings.Size(); ++j) {
      const Items corners(rings[j]);
      auto& ring = outline.rings.emplace_back();
      ring.reserve(corners.Size());
      for (std::size_t k = 0; k < corners.Size(); ++k) ring.push_back(Corner(corners[k]));
    }
    outline.height_m = Height(Field(items[i], kHeight));
    outline.id = records::Utf8(py::str(Field(items[i], kId)));
  }
  return outlines;
}

// Nothing when an outline is malformed, in its kind as in its numbers.
[[nodiscard]] std::optional<std::vector<simulation::SolidBuilding>> Buildings(const simulation::RadioGrid& grid,
                                                                              const py::object& outlines) {
  try {
    return simulation::PlaceBuildings(grid, Outlines(outlines));
  } catch (const py::error_already_set& error) {
    if (error.matches(PyExc_TypeError) || error.matches(PyExc_ValueError) || error.matches(PyExc_KeyError)) return std::nullopt;
    throw;
  }
}

[[nodiscard]] py::dict Answer(const simulation::ReflectionStudy& study, double loss_db, const char* status) {
  py::list paths;
  for (const auto& path : study.paths) {
    py::list point;
    point.append(path.point.longitude_deg);
    point.append(path.point.latitude_deg);
    py::dict record;
    record["building_id"] = records::Text(path.building_id);
    record["point"] = point;
    record["distance_m"] = path.distance_m;
    record["excess_delay_ns"] = path.excess_delay_ns;
    record["height_agl_m"] = path.height_agl_m;
    record["relative_db"] = path.relative_db;
    paths.append(record);
  }
  py::dict record;
  record["paths"] = paths;
  record["loss_db"] = loss_db;
  record["checked_facades"] = study.checked_facades;
  record["clipped_facades"] = study.clipped_facades;
  record["candidate_paths"] = study.candidate_paths;
  record["visibility_checks"] = study.visibility_checks;
  record["truncated"] = study.truncated;
  record["reference"] = "selected_direct_rx_dbm";
  record["status"] = status;
  return record;
}

[[nodiscard]] py::dict ReflectedPaths(const py::object& area, const py::object& site, const py::object& settings,
                                      const py::object& probe) {
  static const Key kOutlines("outlines"), kReceived("rx_dbm"), kLon("lon"), kLat("lat");
  const auto setting = [&](const char* name, double otherwise) { return settings.attr("get")(name, otherwise); };
  const double loss_db = py::float_(setting("reflection_loss_db", 10.0));
  const py::object outlines = FieldIf(area, kOutlines);
  if (!Truthy(outlines)) return Answer({}, loss_db, "no_outlines");
  const py::object received = FieldIf(probe, kReceived);
  if (!received) return Answer({}, loss_db, "direct_unknown");
  const simulation::RadioGrid grid = simulation::ReadRadioGrid(records::Area(area));
  const auto station = simulation::ReadRadioSites(grid, Json(Json::List{records::Site(site)})).front();
  const auto buildings = Buildings(grid, outlines);
  if (!buildings) return Answer({}, loss_db, "invalid_or_oversize_geometry");
  simulation::DirectLink link;
  link.aircraft = {Real(Field(probe, kLon)), Real(Field(probe, kLat))};
  link.altitude_m = Real(setting("altitude_m", 120.0));
  if (station.service == simulation::RadioService::kAdsb) link.aircraft_eirp_dbm = Real(setting("aircraft_eirp_dbm", 51.0));
  link.rx_dbm = Real(received);
  simulation::ReflectionStudy study;
  {
    const py::gil_scoped_release unlocked;
    study = simulation::ReflectedPaths(grid, station, *buildings, link, loss_db);
  }
  return Answer(study, loss_db, "ok");
}

}  // namespace

AERODT_PYTHON_BINDING(facade_reflection) {
  module.def("reflected_paths", &ReflectedPaths, py::arg("area"), py::arg("site"), py::arg("settings"), py::arg("probe"),
             "Estimate individually visible reflected rays relative to the selected direct-link power.");
}
