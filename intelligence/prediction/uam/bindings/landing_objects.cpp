#include <memory>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cell_arrays.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/map_structure_casters.hpp"
#include "aerodt/intelligence/prediction/landing_assist/deck_objects.hpp"

namespace python = aerodt::communication::python;
using namespace aerodt::intelligence::prediction::landing_assist;

namespace {

[[nodiscard]] std::span<const CellCentre> CentresOf(const python::CellArray<double>& centres) {
  return python::RowsOf<2, CellCentre>(centres);
}

[[nodiscard]] py::tuple Measured(const CellGroup& group, const python::CellArray<double>& centers,
                                 const python::CellArray<float>& heights, const python::CellArray<bool>& fresh, double cell_m,
                                 const py::handle& structures) {
  const std::span<const CellCentre> cells = CentresOf(centers);
  if (group.empty()) throw std::invalid_argument("a group needs a cell");
  for (const std::int32_t cell : group) {
    if (cell < 0 || static_cast<std::size_t>(cell) >= cells.size()) throw py::index_error("a cell outside of the grid");
  }
  const auto [features, shape] = Measure(group, cells, python::CellValues(heights, cells.size()),
                                         python::CellValues(fresh, cells.size()), cell_m, python::MapStructuresOf(structures));
  return py::make_tuple(python::NewCells(std::span<const float>(features)), python::ToDict(shape));
}

// Reads what the tracker needs out of each record and writes its answers into it.
[[nodiscard]] py::list Tracked(ObjectTracker& tracker, double t, const py::list& found) {
  static const python::Key kX("x"), kY("y"), kLength("length_m"), kClass("class"), kConfidence("confidence");
  std::vector<DeckObject> objects;
  for (const py::handle item : found) {
    DeckObject& object = objects.emplace_back();
    object.shape.x = python::Real(python::Field(item, kX));
    object.shape.y = python::Real(python::Field(item, kY));
    object.shape.length_m = python::Real(python::Field(item, kLength));
    object.kind = DeckObjectClassOf(python::Field(item, kClass).cast<std::string>());
    object.confidence = python::Real(python::Field(item, kConfidence));
  }
  tracker.Update(t, objects);
  for (std::size_t k = 0; k < objects.size(); ++k) {
    const DeckObject& object = objects[k];
    const py::object item = found[k];
    item["class"] = NameOf(object.kind);
    item["track"] = object.track;
    item["vx"] = object.vx;
    item["vy"] = object.vy;
    item["since_s"] = object.since_s;
    item["speed_mps"] = object.speed_mps;
  }
  return found;
}

}  // namespace

AERODT_PYTHON_BINDING(landing_objects) {
  module.def(
      "clusters",
      [](const python::CellArray<bool>& mask, int size) {
        if (size < 1) throw std::invalid_argument("a grid needs a width");
        return Clusters(python::CellValues(mask, static_cast<std::size_t>(mask.size())), size);
      },
      py::arg("mask"), py::arg("size"), "Connected groups (eight neighbours) of the cells in `mask`: lists of flat indices.");
  module.def("measure", &Measured, py::arg("group"), py::arg("centers"), py::arg("heights"), py::arg("fresh"),
             py::arg("cell_m"), py::arg("structures"),
             "The shape of one group: a row of features and the plain figures the display shows.");
  module.def(
      "known_cell_mask",
      [](const python::CellArray<double>& centers, const py::handle& structures, double margin) {
        return python::NewMask(KnownCellMask(CentresOf(centers), python::MapStructuresOf(structures), margin));
      },
      py::arg("centers"), py::arg("structures"), py::arg("margin") = 1.6,
      "Cells on or within `margin` of a structure the vertiport's own map knows.");
  module.def(
      "structure_height_map",
      [](const python::CellArray<double>& centers, const py::handle& structures, double cell_m) {
        return python::NewCells(StructureHeightMap(CentresOf(centers), python::MapStructuresOf(structures), cell_m));
      },
      py::arg("centers"), py::arg("structures"), py::arg("cell_m") = 1.0,
      "The height (m) the vertiport's own map gives each cell.");

  py::class_<ObjectClassifier, std::shared_ptr<ObjectClassifier>>(module, "ObjectClassifier");
  py::class_<RuleObjectModel, ObjectClassifier, std::shared_ptr<RuleObjectModel>>(module, "RuleObjectModel")
      .def(py::init<>())
      .def_property_readonly_static("id", [](const py::object&) { return "rule"; })
      .def_property_readonly_static("label", [](const py::object&) { return "규칙"; })
      .def_property_readonly_static("kind", [](const py::object&) { return "rule"; })
      .def(
          "predict",
          [](RuleObjectModel& self, const python::CellArray<float>& rows) {
            const auto scores = self.Predict(python::RowsOf<kObjectFeatureNames.size(), ObjectFeatures>(rows));
            return python::NewRows<kDeckObjectClassNames.size(), float>(std::span<const ClassScores>(scores));
          },
          py::arg("rows"));

  py::class_<ObjectTracker>(module, "ObjectTracker",
                            "Keeps a number on each object across frames and estimates how it moves.")
      .def(py::init<double>(), py::arg("gate_m") = 2.5)
      .def("update", &Tracked, py::arg("t"), py::arg("found"),
           "`found` is a list of dicts with x, y, length_m, class and confidence; each gets `track`, `vx`, `vy`, `speed_mps`,\n"
           "`since_s` and the steadier class.");
}
