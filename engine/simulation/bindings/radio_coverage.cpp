// The radio study for the page: its dicts in, the dict it draws out.
#include "aerodt/engine/simulation/radio_coverage.hpp"

#include <array>
#include <optional>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "radio_records.hpp"

namespace simulation = aerodt::engine::simulation;
namespace records = aerodt::engine::simulation::radio_records;
using aerodt::communication::python::Key;
using aerodt::foundation::geodesy::LonLatBox;
using aerodt::foundation::records::Json;
using simulation::RadioReason;

namespace {

void Set(const py::dict& record, const Key& key, const py::object& value) {
  if (PyDict_SetItem(record.ptr(), key.ptr(), value.ptr()) != 0) throw py::error_already_set();
}
void Set(const py::dict& record, const Key& key, double value) { Set(record, key, py::float_(value)); }

// A study has thousands of points with the same few texts.
class Cells {
 public:
  explicit Cells(const std::vector<simulation::RadioSite>& sites) {
    for (const auto& site : sites) sites_.push_back(records::Text(site.id));
    for (std::size_t i = 0; i < reasons_.size(); ++i)
      reasons_[i] = records::Text(simulation::NameOf(static_cast<RadioReason>(i)));
  }

  [[nodiscard]] py::dict Record(const simulation::RadioCell& cell) const {
    static const Key kSite("site_id"), kReceived("rx_dbm"), kSinr("sinr_db"), kCovered("covered"), kLos("los"),
        kReason("reason");
    const bool served = cell.site >= 0;
    py::dict record;
    Set(record, kSite, served ? sites_[static_cast<std::size_t>(cell.site)] : py::none());
    Set(record, kReceived, served ? py::object(py::float_(cell.rx_dbm)) : py::none());
    Set(record, kSinr, served ? py::object(py::float_(cell.sinr_db)) : py::none());
    Set(record, kCovered, cell.Known() ? py::object(py::bool_(cell.Covered())) : py::none());
    Set(record, kLos, served ? py::object(py::bool_(cell.line_of_sight)) : py::none());
    Set(record, kReason, Reason(cell.reason));
    return record;
  }

  [[nodiscard]] const py::object& Reason(RadioReason reason) const { return reasons_[static_cast<std::size_t>(reason)]; }

 private:
  std::vector<py::object> sites_;
  std::array<py::object, static_cast<std::size_t>(RadioReason::kNearField) + 1> reasons_;
};

[[nodiscard]] py::object Obstacle(const std::optional<simulation::RadioObstacle>& obstacle) {
  if (!obstacle) return py::none();
  py::dict record;
  record["kind"] = obstacle->building ? "building" : "terrain";
  record["distance_m"] = obstacle->distance_m;
  record["clearance_m"] = obstacle->clearance_m;
  return record;
}

[[nodiscard]] py::list Profile(const std::vector<simulation::RadioProfilePoint>& profile) {
  py::list points;
  for (const auto& point : profile) {
    py::dict record;
    record["distance_m"] = point.distance_m;
    record["terrain_m"] = point.terrain_m;
    record["roof_m"] = point.roof_m;
    record["ray_m"] = point.ray_m;
    points.append(record);
  }
  return points;
}

[[nodiscard]] py::object Probe(const std::optional<simulation::RadioProbe>& probe, const Cells& cells) {
  if (!probe) return py::none();
  py::dict record = cells.Record(probe->cell);
  if (probe->link) {
    const simulation::RadioLink& link = *probe->link;
    record["distance_m"] = link.distance_m;
    record["fspl_db"] = link.fspl_db;
    record["antenna_loss_db"] = link.antenna_loss_db;
    record["diffraction_db"] = link.diffraction_db;
    record["obstacle"] = Obstacle(link.obstacle);
    record["profile"] = Profile(link.profile);
    record["noise_dbm"] = link.noise_dbm;
    record["interference_dbm"] = link.interference_dbm;
  } else {
    for (const char* const name :
         {"distance_m", "fspl_db", "antenna_loss_db", "diffraction_db", "interference_dbm", "noise_dbm", "obstacle"}) {
      record[name] = py::none();
    }
    record["profile"] = py::list();
  }
  record["lon"] = probe->place.longitude_deg;
  record["lat"] = probe->place.latitude_deg;
  return record;
}

[[nodiscard]] py::dict Summary(const simulation::CoverageSummary& summary, const Cells& cells) {
  py::dict reasons;
  for (const auto& [reason, count] : summary.reasons) reasons[cells.Reason(reason)] = count;
  py::dict record;
  record["total"] = summary.total;
  record["known"] = summary.known;
  record["unknown"] = summary.total - summary.known;
  record["covered"] = summary.covered;
  record["coverage_pct"] = summary.coverage_pct;
  record["reasons"] = reasons;
  return record;
}

[[nodiscard]] py::dict Study(const simulation::RadioPlan& plan, const simulation::RadioStudy& study) {
  static const Key kLon("lon"), kLat("lat"), kDistance("distance_m");
  const Cells cells(plan.sites);
  py::list map(study.cells.size());
  for (std::size_t i = 0; i < study.cells.size(); ++i) {
    PyList_SET_ITEM(map.ptr(), static_cast<Py_ssize_t>(i), cells.Record(study.cells[i]).release().ptr());
  }
  py::list route;
  for (const auto& [cell, place, distance_m] : study.route) {
    const py::dict record = cells.Record(cell);
    Set(record, kLon, place.longitude_deg);
    Set(record, kLat, place.latitude_deg);
    Set(record, kDistance, distance_m);
    route.append(record);
  }
  const bool from_aircraft = plan.settings.service == simulation::RadioService::kAdsb;
  py::list bounds;
  for (const double side : {study.bounds.west_deg, study.bounds.south_deg, study.bounds.east_deg, study.bounds.north_deg}) {
    bounds.append(side);
  }
  py::dict record;
  record["bounds"] = bounds;
  record["rows"] = study.rows;
  record["cols"] = study.cols;
  record["service"] = records::Text(simulation::NameOf(plan.settings.service));
  record["altitude_m"] = plan.settings.altitude_m;
  record["cells"] = map;
  record["summary"] = Summary(study.summary, cells);
  record["probe"] = Probe(study.probe, cells);
  record["route"] = route;
  record["route_summary"] = study.route_summary ? py::object(Summary(*study.route_summary, cells)) : py::none();
  record["link_direction"] = from_aircraft ? "air_to_ground" : "ground_to_air";
  record["interference_model"] = from_aircraft ? "thermal_only" : "overlapping_channels";
  return record;
}

[[nodiscard]] py::dict Analyze(const py::object& area, const py::object& sites, const py::object& settings,
                               const py::object& view_bounds) {
  const Json area_record = records::Area(area);
  const Json site_records = records::Sites(sites);
  const Json settings_record = records::Settings(settings);
  const std::optional<Json> view_record = view_bounds.is_none() ? std::nullopt : std::optional(records::Plain(view_bounds));
  std::optional<simulation::RadioPlan> plan;
  simulation::RadioStudy study;
  {
    const py::gil_scoped_release unlocked;
    plan = simulation::ReadRadioPlan(area_record, site_records, settings_record);
    std::optional<LonLatBox> view;
    if (view_record) view = simulation::ReadRadioView(plan->grid, *view_record);
    study = simulation::StudyCoverage(*plan, view);
  }
  return Study(*plan, study);
}

void ValidateInputs(const py::object& area, const py::object& sites, const py::object& settings) {
  (void)simulation::ReadRadioPlan(records::Area(area), records::Sites(sites), records::Settings(settings));
}

}  // namespace

AERODT_PYTHON_BINDING(radio_coverage) {
  module.def("analyze", &Analyze, py::arg("area"), py::arg("sites"), py::arg("settings"), py::kw_only(),
             py::arg("view_bounds") = py::none(),
             "Channel power and SINR at grid nodes, along a route, and at an optional exact probe.");
  module.def("validate_inputs", &ValidateInputs, py::arg("area"), py::arg("sites"), py::arg("settings"),
             "Validate a draft, including its maximum work, without evaluating propagation.");
}
