#include "aerodt/engine/simulation/vertiport_capacity.hpp"

#include <string>
#include <utility>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/text_values.hpp"

namespace simulation = aerodt::engine::simulation;
namespace models = aerodt::models;
using aerodt::foundation::records::Json;

namespace {

template <typename Options>
[[nodiscard]] py::dict LabelsOf(const Options& options) {
  py::dict labels;
  for (const auto& option : options) labels[py::str(std::string(option.id))] = std::string(option.label);
  return labels;
}

// Python's whole numbers have no end, so an amount beyond 64 bits is one too.
void MakeWhole(py::dict record, const char* key) {
  const py::object amount = record[key];
  if (PyFloat_CheckExact(amount.ptr()))
    record[key] = py::reinterpret_steal<py::object>(PyLong_FromDouble(amount.cast<double>()));
}

}  // namespace

AERODT_PYTHON_BINDING(vertiport_capacity) {
  aerodt::communication::python::TranslateRefusals();
  module.attr("PRIORITIES") = LabelsOf(simulation::DeckPriorityOptions());
  module.attr("GROUND_RULES") = LabelsOf(simulation::GroundRuleOptions());
  module.attr("FATO_RULES") = LabelsOf(simulation::FatoRuleOptions());

  module.def(
      "validate_operations", [](const Json& raw) { return simulation::DeckOperations::Validated(raw).ToRecord(); },
      py::arg("raw") = Json());
  module.def(
      "validate_fees", [](const Json& raw) { return simulation::DeckFees::Validated(raw).ToRecord(); },
      py::arg("raw") = Json());
  module.def("describe", &simulation::CapacityOptions);
  module.def(
      "analyze",
      [](const Json& design, const Json& operations, const Json& fees) {
        Json report;
        {
          const py::gil_scoped_release release;
          const auto drawn = models::VertiportDesign::Validated(design);
          const auto procedure = simulation::DeckOperations::Validated(operations);
          report = simulation::AnalyzeCapacity(drawn, procedure, simulation::DeckFees::Validated(fees)).ToRecord();
        }
        auto record = py::cast(std::move(report)).cast<py::dict>();
        const py::dict charges = record["charges"];
        for (const py::handle item : charges["items"]) MakeWhole(item.cast<py::dict>(), "amount");
        for (const char* key : {"total", "per_hour", "per_turnaround", "per_passenger"}) MakeWhole(charges, key);
        return record;
      },
      py::arg("design"), py::arg("operations") = Json(), py::arg("fees") = Json());
}
