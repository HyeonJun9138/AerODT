#include "aerodt/visualization/local_terrain.hpp"

#include <array>
#include <bit>
#include <cstdint>
#include <memory>
#include <optional>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/python_terrain.hpp"

using aerodt::foundation::geodesy::LonLatBox;
using aerodt::visualization::HanBankTerrain;
using aerodt::visualization::LocalTerrainTiles;
using aerodt::visualization::TileCell;

namespace {

using Bounds = std::array<double, 4>;  // west, south, east, north
using CellNumbers = std::array<std::int64_t, 4>;

[[nodiscard]] std::vector<LonLatBox> BoxesOf(const std::vector<Bounds>& sheets) {
  std::vector<LonLatBox> boxes;
  boxes.reserve(sheets.size());
  for (const auto& [west, south, east, north] : sheets) boxes.push_back({west, south, east, north});
  return boxes;
}

// The bytes a browser reads as a Float32Array.
[[nodiscard]] py::bytes Packed(const std::vector<float>& values) {
  static_assert(std::endian::native == std::endian::little);
  return {reinterpret_cast<const char*>(values.data()), values.size() * sizeof(float)};
}

// A whole number of a request. What 64 bits cannot hold names no tile either.
[[nodiscard]] std::int64_t TileNumber(const py::object& number) {
  const auto whole = py::reinterpret_steal<py::object>(PyNumber_Index(number.ptr()));
  if (!whole) throw py::error_already_set();
  int overflow = 0;
  const long long value = PyLong_AsLongLongAndOverflow(whole.ptr(), &overflow);
  return overflow == 0 ? value : -1;
}

[[nodiscard]] std::optional<py::bytes> Tile(const LocalTerrainTiles& tiles, const py::object& level, const py::object& x,
                                            const py::object& y) {
  const std::array numbers{TileNumber(level), TileNumber(x), TileNumber(y)};
  std::optional<std::vector<float>> values;
  {
    const py::gil_scoped_release unlocked;
    values = tiles.Tile(numbers[0], numbers[1], numbers[2]);
  }
  if (!values) return std::nullopt;
  return Packed(*values);
}

[[nodiscard]] py::bytes Square(const LocalTerrainTiles& tiles, double west, double north, double side) {
  std::vector<float> values;
  {
    const py::gil_scoped_release unlocked;
    values = tiles.Square(west, north, side);
  }
  return Packed(values);
}

[[nodiscard]] py::bytes Cells(const LocalTerrainTiles& tiles, const std::vector<CellNumbers>& requests) {
  std::vector<TileCell> cells;
  cells.reserve(requests.size());
  for (const auto& [x, y, column, row] : requests) cells.push_back({x, y, column, row});
  std::vector<float> values;
  {
    const py::gil_scoped_release unlocked;
    values = tiles.Cells(cells);
  }
  return Packed(values);
}

// The geoid as the map reads it. `grid` is the record of the raster in the manifest, `sample(grid, lon, lat)` reads the raster.
// The corner stays the number the manifest holds plus whole steps: a whole number stays a whole number.
[[nodiscard]] py::object GeoidOver(const std::vector<Bounds>& sheets, const py::dict& grid, const py::object& sample) {
  const py::object west = grid["west"];
  const py::object north = grid["north"];
  const py::object dx = grid["dx"];
  const py::object dy = grid["dy"];
  const auto window = aerodt::visualization::GeoidOver(
      BoxesOf(sheets),
      {west.cast<double>(), north.cast<double>(), dx.cast<double>(), dy.cast<double>(), grid["width"].cast<std::int64_t>(),
       grid["height"].cast<std::int64_t>()},
      [&](double longitude, double latitude) { return sample(grid, longitude, latitude).cast<std::optional<double>>(); });
  if (!window) return py::none();
  py::dict answer;
  answer["model"] = "EGM96";
  answer["west"] = west + py::int_(window->first_column) * dx;
  answer["north"] = north - py::int_(window->first_row) * dy;
  answer["dx"] = dx;
  answer["dy"] = dy;
  answer["width"] = window->width;
  answer["height"] = window->height;
  answer["values"] = window->height_m;
  return std::move(answer);
}

}  // namespace

AERODT_PYTHON_BINDING(local_terrain, "terrain_source", "han_bank_terrain") {
  module.attr("SIZE") = aerodt::visualization::kTilePosts;
  module.attr("MIN_LEVEL") = aerodt::visualization::kCoarsestLevel;
  module.attr("MAX_LEVEL") = aerodt::visualization::kFinestLevel;
  py::class_<LocalTerrainTiles>(module, "LocalTerrainTiles")
      .def(py::init([](const py::object& source, const std::vector<Bounds>& sheets, std::shared_ptr<HanBankTerrain> banks) {
             return LocalTerrainTiles(aerodt::communication::python::TerrainFrom(source), BoxesOf(sheets), std::move(banks));
           }),
           py::arg("dem"), py::arg("sheets"), py::arg("shore"))
      .def("tile", &Tile, py::arg("level"), py::arg("x"), py::arg("y"),
           "65 x 65 heights, then their weights, as float32 bytes from the north-west corner, or None without data.")
      .def("cells", &Cells, py::arg("requests"),
           "For every (x, y, col, row) four corner heights and four weights, the same numbers as in the finest tile.")
      .def("_payload", &Square, py::arg("west"), py::arg("north"), py::arg("step"));
  module.def("geoid_over", &GeoidOver, py::arg("sheets"), py::arg("grid"), py::arg("sample"));
}
