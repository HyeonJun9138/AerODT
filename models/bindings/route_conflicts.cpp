// Links and buildings are plain dicts in Python: a request of the display and the answers of the V-World relay. A link is
// small and read as a record; of a building, one of thousands, only the height and the outlines are read.

#include "aerodt/models/route_conflicts.hpp"

#include <array>
#include <optional>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/lon_lat_casters.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using aerodt::foundation::geodesy::LonLat;
using aerodt::foundation::geodesy::LonLatRing;
using aerodt::foundation::records::Json;
using namespace py::literals;

namespace {

using Outlines = std::vector<LonLatRing>;

[[nodiscard]] models::MapBuilding BuildingFrom(const py::handle& record) {
  static const python::Key kHeight("height_m"), kRings("rings"), kOuter("outer"), kBox("bbox");
  models::MapBuilding building;
  if (const py::object height = python::FieldIf(record, kHeight)) building.height_m = python::Real(height);
  const py::object rings = python::FieldIf(record, kRings);
  if (!rings) return building;
  const python::Items items(rings);
  building.outlines.reserve(items.Size());
  for (std::size_t i = 0; i < items.Size(); ++i) {
    const py::object outer = python::FieldIf(items[i], kOuter);
    building.outlines.push_back(outer ? outer.cast<LonLatRing>() : LonLatRing());
  }
  if (const py::object box = python::FieldIf(record, kBox)) {
    const auto [west, south, east, north] = box.cast<std::array<double, 4>>();
    building.box = {west, south, east, north};
  }
  return building;
}

[[nodiscard]] py::dict ReportOf(const models::ConflictReport& report, const python::Items& buildings) {
  py::list rows;
  for (const models::BuildingConflict& conflict : report.buildings) {
    const auto told = buildings[conflict.building].attr("get");
    rows.append(py::dict(
        "id"_a = told("id", ""), "name"_a = told("name", ""), "height_m"_a = conflict.height_m, "top_m"_a = conflict.top_m,
        "path_m"_a = conflict.path_m, "clearance_m"_a = conflict.clearance_m, "along_m"_a = conflict.along_m,
        "position"_a = py::dict("longitude"_a = conflict.position.longitude_deg, "latitude"_a = conflict.position.latitude_deg),
        "collision"_a = conflict.collision));
  }
  return py::dict("buildings"_a = rows, "checked"_a = report.checked, "terrain_collisions"_a = report.terrain.collisions,
                  "terrain_min_clearance_m"_a = report.terrain.min_clearance_m, "terrain_checked"_a = report.terrain.checked,
                  "min_clearance_m"_a = report.min_clearance_m, "collisions"_a = report.collisions, "tight"_a = report.tight);
}

[[nodiscard]] LonLat PlaceOf(const Json& record) { return {record.At("longitude").AsReal(), record.At("latitude").AsReal()}; }

}  // namespace

AERODT_PYTHON_BINDING(route_conflicts) {
  module.attr("TIGHT_CLEARANCE_M") = models::kTightClearanceM;
  module.attr("LINE_HALF_WIDTH_M") = models::kLineHalfWidthM;
  module.attr("MAX_LINKS_PER_REQUEST") = models::kMaxLinksPerRequest;
  module.attr("MAX_CLEARED_RINGS") = models::kMaxClearedOutlines;
  module.attr("MAX_CLEARED_POINTS") = models::kMaxClearedPoints;

  module.def("overlaps_cleared", [](std::optional<Outlines> cleared, const std::optional<LonLatRing>& outline) {
    return cleared && outline && models::ClearedGround(std::move(*cleared)).Takes(*outline);
  }, py::arg("cleared"), py::arg("outline"));
  module.def("height_profile", &models::HeightProfile, py::arg("u"));
  module.def("path_height", &models::PathHeight, py::arg("start_height"), py::arg("end_height"), py::arg("u"));
  module.def("ground_along", [](const std::vector<double>& grounds, double u) { return models::GroundAlong(grounds, u); },
             py::arg("grounds"), py::arg("u"));
  module.def("half_width_of", [](const Json& link) { return models::HalfWidthOf(link.Get("width_m")); }, py::arg("link"));

  py::class_<models::LinkFrame>(module, "LinkFrame")
      .def(py::init([](const Json& start, const Json& end) { return models::LinkFrame(PlaceOf(start), PlaceOf(end)); }),
           py::arg("start"), py::arg("end"))
      .def_property_readonly("length", &models::LinkFrame::LengthM);
  module.def("strip_hit", [](const models::LinkFrame& frame, const LonLatRing& ring, double half_width)
      -> std::optional<std::tuple<double, double>> {
    const auto hit = models::StripHit(frame, ring, half_width);
    if (!hit) return std::nullopt;
    return std::tuple(hit->along_m, hit->across_m);
  }, py::arg("frame"), py::arg("ring"), py::arg("half_width"));

  module.def("cells_for_link", [](const Json& link, double cell_degrees) {
    return models::CellsForLink(models::ConflictLink::FromRecord(link), cell_degrees);
  }, py::arg("link"), py::arg("cell_degrees") = 0.01);

  module.def("check_link", [](const Json& link, const py::object& buildings, std::optional<Outlines> cleared) {
    const auto checked = models::ConflictLink::FromRecord(link);
    const python::Items records(buildings);
    std::vector<models::MapBuilding> read;
    read.reserve(records.Size());
    for (std::size_t i = 0; i < records.Size(); ++i) read.push_back(BuildingFrom(records[i]));
    models::ConflictReport report;
    {
      const py::gil_scoped_release unlocked;
      report = models::CheckLink(checked, read, models::ClearedGround(std::move(cleared).value_or(Outlines())));
    }
    return ReportOf(report, records);
  }, py::arg("link"), py::arg("buildings"), py::arg("cleared") = py::none());

  module.def("validate_request", [](const py::object& body) {
    const py::object links = py::isinstance<py::dict>(body) ? py::object(body.attr("get")("links")) : py::none();
    py::list read;
    for (const Json& link : models::ReadLinks(python::ToJson(links))) {
      py::object record = python::FromJson(link);
      record["id"] = py::str(links[py::int_(read.size())]["id"]);  // the answer names a link by the text of its id
      read.append(record);
    }
    return read;
  }, py::arg("body"));
  module.def("validate_cleared", [](const py::object& body) {
    return models::ReadCleared(python::Truthy(body) ? python::ToJson(body.attr("get")("cleared")) : Json());
  }, py::arg("body"));
}
