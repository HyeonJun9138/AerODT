#include "aerodt/solutions/aam/mission/manual_reference.hpp"

#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::communication::python;
using aerodt::engine::contracts::TwinEntity;
using aerodt::engine::contracts::UamPredictionIntent;
using aerodt::foundation::geodesy::Geodetic;

namespace {

// [[longitude, latitude, altitude, ...], ...]
[[nodiscard]] std::vector<Geodetic> PointsOf(const py::object& path) {
  if (!path) return {};
  const python::Items points(path);
  std::vector<Geodetic> places;
  places.reserve(points.Size());
  for (std::size_t i = 0; i < points.Size(); ++i) {
    const python::Items point(points[i]);
    if (point.Size() < 3) throw py::index_error("list index out of range");
    places.push_back({.latitude_deg = python::Real(point[1]),
                      .longitude_deg = python::Real(point[0]),
                      .altitude_m = python::Real(point[2])});
  }
  return places;
}

// The legs of a plan as a dict. Their stages point into the dict, which outlives the call.
class PlanOfDict {
 public:
  explicit PlanOfDict(const py::handle plan) {
    static const python::Key kLegs("legs");
    static const python::Key kStage("stage");
    static const python::Key kSpeed("speed_mps");
    static const python::Key kPath("path");
    const py::object given = python::FieldIf(plan, kLegs);
    if (!given) return;
    const python::Items legs(given);
    paths_.reserve(legs.Size());
    legs_.reserve(legs.Size());
    for (std::size_t i = 0; i < legs.Size(); ++i) {
      const py::object stage = python::FieldIf(legs[i], kStage);
      const py::object speed = python::FieldIf(legs[i], kSpeed);
      paths_.push_back(PointsOf(python::FieldIf(legs[i], kPath)));
      legs_.push_back({stage ? python::Text(stage) : "cruise", speed ? python::Real(speed) : 0.0, paths_.back()});
    }
  }
  [[nodiscard]] const std::vector<mission::PlannedLeg>& Legs() const { return legs_; }

 private:
  std::vector<std::vector<Geodetic>> paths_;
  std::vector<mission::PlannedLeg> legs_;
};

[[nodiscard]] UamPredictionIntent ManualReference(const py::handle entity, const py::handle plan, const py::handle previous) {
  UamPredictionIntent last;
  if (!previous.is_none()) {  // a route has a hundred waypoints; only its first counts
    const py::object waypoints = previous.attr("waypoints");
    if (python::Truthy(waypoints)) python::Read(waypoints[py::int_(0)], last.waypoints.emplace_back());
  }
  return mission::ManualReference(
      python::ReadFields(entity, &TwinEntity::entity_id, &TwinEntity::state_time, &TwinEntity::flight_phase,
                         &TwinEntity::latitude_deg, &TwinEntity::longitude_deg, &TwinEntity::altitude_m,
                         &TwinEntity::heading_deg, &TwinEntity::velocity_ecef_mps),
      PlanOfDict(plan).Legs(), &last);
}

}  // namespace

AERODT_PYTHON_BINDING(manual_reference) {
  module.def("manual_reference", &ManualReference, "A geometric reference for a conditional forecast, NOT pilot active intent.",
             py::arg("entity"), py::arg("plan"), py::arg("previous") = py::none());
}
