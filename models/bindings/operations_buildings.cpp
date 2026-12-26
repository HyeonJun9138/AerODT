// The file of a survey is opened in Python and comes tile by tile. Of a vertiport only the deck and its place are read: a
// layout is a large dict.

#include "aerodt/models/operations_buildings.hpp"

#include <cstdint>
#include <memory>
#include <span>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/lon_lat_casters.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using aerodt::engine::contracts::ObstacleSource;
using aerodt::foundation::geodesy::LonLatRing;
using models::BuildingSurvey;
using models::OperationsBuildings;

namespace {

// `record.get(key) or None`.
[[nodiscard]] py::object FilledField(const py::handle& record, const python::Key& key) {
  py::object value = python::FieldIf(record, key);
  return python::Truthy(value) ? value : py::object();
}

// The outlines of the decks on the map; a vertiport without one is passed over.
[[nodiscard]] std::vector<LonLatRing> DeckRings(const py::iterable& ports) {
  static const python::Key kLayout("layout"), kPlatform("platform"), kOutline("outline_m"), kCorners("corners_m"), kFrame("frame");
  static const python::Key kLatitude("latitude"), kLongitude("longitude");
  std::vector<LonLatRing> rings;
  for (const py::handle port : ports) {
    const py::object layout = FilledField(port, kLayout);
    const py::object platform = layout ? FilledField(layout, kPlatform) : py::object();
    if (!platform) continue;
    py::object outline = FilledField(platform, kOutline);
    if (!outline) outline = FilledField(platform, kCorners);
    if (!outline || py::len(outline) < 3) continue;
    const py::object frame = FilledField(layout, kFrame);
    const py::handle place = frame ? py::handle(frame) : port;
    const double latitude = python::Real(python::Field(place, kLatitude));
    const double longitude = python::Real(python::Field(place, kLongitude));
    std::vector<models::DeckCorner> corners;
    for (const auto& [east, north] : outline.cast<std::vector<std::pair<double, double>>>()) corners.push_back({east, north});
    rings.push_back(models::DeckOutline({longitude, latitude}, corners));
  }
  return rings;
}

}  // namespace

AERODT_PYTHON_BINDING(operations_buildings, "obstacle_source") {
  module.attr("TILE_SIZE") = BuildingSurvey::kTileSize;
  module.def("deck_rings", &DeckRings, py::arg("ports"));

  py::class_<BuildingSurvey>(module, "BuildingSurvey")
      .def(py::init<>())
      .def("add_tile", [](BuildingSurvey& self, std::int64_t column, std::int64_t row, const py::bytes& heights) {
        const std::string_view bytes = heights;
        self.AddTile({column, row}, std::as_bytes(std::span(bytes)));
      }, py::arg("column"), py::arg("row"), py::arg("heights"))
      .def("add_host", [](BuildingSurvey& self, std::int64_t column, std::int64_t row, std::uint16_t height_dm, LonLatRing outline,
                          std::vector<std::uint16_t> bins) {
        self.AddHost({{column, row}, height_dm, std::move(outline), std::move(bins)});
      }, py::arg("column"), py::arg("row"), py::arg("height_dm"), py::arg("outline"), py::arg("bins"));

  py::class_<OperationsBuildings, ObstacleSource, std::shared_ptr<OperationsBuildings>>(module, "OperationsBuildings")
      .def(py::init([](const BuildingSurvey& survey, const py::iterable& ports) {
        return std::make_shared<OperationsBuildings>(survey, models::ClearedGround(DeckRings(ports)));
      }), py::arg("survey"), py::arg("ports"));
}
