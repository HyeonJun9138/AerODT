#include "aerodt/intelligence/prediction/landing_assist/observation_grid.hpp"

#include <memory>
#include <optional>
#include <tuple>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cell_arrays.hpp"
#include "aerodt/communication/python/landing_records.hpp"
#include "aerodt/intelligence/prediction/landing_assist/obstacle_cells.hpp"

namespace contracts = aerodt::engine::contracts;
namespace python = aerodt::communication::python;
using namespace aerodt::intelligence::prediction::landing_assist;

namespace {

using Bounds = std::tuple<double, double, double, double>;

[[nodiscard]] std::optional<contracts::LandingPose> PoseIf(const py::handle& pose) {
  return pose.is_none() ? std::nullopt : std::optional(python::PlaceOf(pose));
}

[[nodiscard]] py::array_t<double> RowsOfCentres(const std::vector<CellCentre>& centres) {
  return python::NewRows<2, double>(std::span<const CellCentre>(centres));
}

template <typename Value>
[[nodiscard]] py::tuple Places(const GridSpec& spec, const python::CellArray<Value>& x, const python::CellArray<Value>& y) {
  const auto count = static_cast<std::size_t>(x.size());
  const std::span<const Value> along = python::CellValues(x, count);
  const std::span<const Value> across = python::CellValues(y, count);
  py::array_t<std::int64_t> cells(static_cast<py::ssize_t>(count));
  py::array_t<bool> inside(static_cast<py::ssize_t>(count));
  for (std::size_t i = 0; i < count; ++i) {
    const GridSpec::Place place = spec.IndexOf(along[i], across[i]);
    cells.mutable_data()[i] = place.cell;
    inside.mutable_data()[i] = place.inside;
  }
  return py::make_tuple(cells, inside);
}

}  // namespace

AERODT_PYTHON_BINDING(observation_grid, "contracts_landing_assist") {
  py::tuple names(kCellFeatureNames.size());
  for (std::size_t k = 0; k < kCellFeatureNames.size(); ++k) names[k] = kCellFeatureNames[k];
  module.attr("FEATURES") = names;

  py::class_<GridSpec>(module, "GridSpec", "Square cells round the pad, row by row.")
      .def(py::init<int, double, double>(), py::arg("size") = GridSpec{}.size, py::arg("cell_m") = GridSpec{}.cell_m,
           py::arg("origin_m") = GridSpec{}.origin_m)
      .def_readonly("size", &GridSpec::size)
      .def_readonly("cell_m", &GridSpec::cell_m)
      .def_readonly("origin_m", &GridSpec::origin_m)
      .def_property_readonly("count", &GridSpec::Count)
      .def_property_readonly("centers", [](const GridSpec& self) { return RowsOfCentres(self.Centres()); })
      .def(
          "index",
          [](const GridSpec& self, const py::array& x, const py::array& y) {
            // Points in float32 are placed in float32, as the grid places the points of a sweep.
            return x.dtype().is(py::dtype::of<float>()) ? Places<float>(self, x, y) : Places<double>(self, x, y);
          },
          py::arg("x"), py::arg("y"), "The cell of each point, and whether it has one.");

  py::class_<ObservationGrid, std::shared_ptr<ObservationGrid>>(module, "ObservationGrid")
      .def(py::init([](const GridSpec& spec, int frames, const std::optional<Bounds>& deck_bounds) {
             if (!deck_bounds) return std::make_shared<ObservationGrid>(spec, frames);
             const auto deck = std::make_from_tuple<contracts::DeckBounds>(*deck_bounds);
             return std::make_shared<ObservationGrid>(spec, frames, &deck);
           }),
           py::arg("spec") = GridSpec{}, py::arg("frames") = 10, py::arg("deck_bounds") = py::none())
      .def_property_readonly("spec", &ObservationGrid::Spec)
      .def_property_readonly("frames", &ObservationGrid::Frames)
      .def_property_readonly("centers", [](const ObservationGrid& self) { return RowsOfCentres(self.Centres()); })
      .def_property_readonly("deck", [](const ObservationGrid& self) { return python::NewMask(self.Deck()); })
      .def_property_readonly("sources", [](const ObservationGrid& self) { return python::NewCells(self.Sources()); })
      .def_property_readonly("last_seen", [](const ObservationGrid& self) { return python::NewCells(self.LastSeen()); })
      .def("advance", &ObservationGrid::Advance, py::arg("t"), "Start a new frame at time `t` (the oldest is forgotten).")
      .def(
          "add",
          [](ObservationGrid& self, const contracts::SensorSweep& sweep, const py::object& pose, double envelope_m) {
            const auto where = PoseIf(pose);
            self.Add(sweep, where ? &*where : nullptr, envelope_m);
          },
          py::arg("sweep"), py::arg("pose") = py::none(), py::arg("envelope_m") = 6.2,
          "Fold one delivered sweep into the current frame.")
      .def(
          "age",
          [](const ObservationGrid& self, std::optional<double> t) { return python::NewCells(t ? self.Age(*t) : self.Age()); },
          py::arg("t") = py::none())
      .def("fresh", [](const ObservationGrid& self) { return python::NewMask(self.Fresh()); })
      .def("seen", [](const ObservationGrid& self) { return python::NewMask(self.Seen()); })
      .def(
          "features",
          [](const ObservationGrid& self, const py::object& pose) {
            const auto where = PoseIf(pose);
            const std::vector<CellFeatures> features = self.Features(where ? &*where : nullptr);
            return python::NewRows<kCellFeatureNames.size(), float>(std::span<const CellFeatures>(features));
          },
          py::arg("pose"), "The cell classifier's inputs, one row per cell (`FEATURES` in order).")
      .def(
          "recent_elevated",
          [](const ObservationGrid& self, int frames) { return python::NewMask(self.RecentElevated(frames)); },
          py::arg("frames") = 2, "Cells with an elevated return in the last `frames` frames.")
      .def(
          "dense",
          [](const ObservationGrid& self, int frames, int minimum) { return python::NewMask(self.Dense(frames, minimum)); },
          py::arg("frames") = 1, py::arg("minimum") = 3,
          "Cells that got at least `minimum` returns in one of the last `frames` frames.")
      .def("returns_now", [](const ObservationGrid& self) { return python::NewCells(self.ReturnsNow()); })
      .def("measured", [](const ObservationGrid& self) { return python::NewMask(self.Measured()); })
      .def("heights", [](const ObservationGrid& self) { return python::NewCells(self.Heights()); });

  py::class_<CellClassifier, std::shared_ptr<CellClassifier>>(module, "CellClassifier");
  py::class_<RuleCellModel, CellClassifier, std::shared_ptr<RuleCellModel>>(module, "RuleCellModel")
      .def(py::init<double, double, double>(), py::arg("height_m") = 0.3, py::arg("returns") = 2.0, py::arg("frames") = 2.0)
      .def_property_readonly_static("id", [](const py::object&) { return "rule"; })
      .def_property_readonly_static("label", [](const py::object&) { return "규칙"; })
      .def_property_readonly_static("kind", [](const py::object&) { return "rule"; })
      .def(
          "predict",
          [](RuleCellModel& self, const python::CellArray<float>& features) {
            return python::NewCells(self.Predict(python::RowsOf<kCellFeatureNames.size(), CellFeatures>(features)));
          },
          py::arg("features"));
}
