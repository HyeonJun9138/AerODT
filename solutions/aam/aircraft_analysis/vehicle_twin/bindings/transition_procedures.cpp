#include "aerodt/solutions/aam/aircraft_analysis/transition_procedures.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::foundation::records::Json;

namespace {

[[nodiscard]] const char* NameOf(analysis::Landmark landmark) {
  switch (landmark) {
    case analysis::Landmark::kLow: return "low";
    case analysis::Landmark::kRotor: return "rotor";
    case analysis::Landmark::kCruise: return "cruise";
    case analysis::Landmark::kAbove: return "above";
    case analysis::Landmark::kBelow: return "below";
  }
  return "";
}

}  // namespace

AERODT_PYTHON_BINDING(transition_procedures) {
  py::dict procedures;
  for (const auto& entry : analysis::Procedures()) {
    const auto levels = py::make_tuple(NameOf(entry.levels[0]), NameOf(entry.levels[1]), NameOf(entry.levels[2]));
    procedures[py::str(entry.id)] =
        py::make_tuple(entry.name, entry.name_en, entry.reverse_name, levels, entry.tip, entry.reverse_tip);
  }
  module.attr("PROCEDURES") = procedures;
  module.def("procedure_ids", [](const Json& plan) {
    return analysis::ProcedureIds(plan.TextOr("departure_procedure", "custom"), plan.TextOr("arrival_procedure", "mirror"));
  }, py::arg("plan"));
  module.def("procedure_levels", [](const std::string& procedure, double low, double cruise, double change)
      -> std::optional<std::tuple<double, double, double>> {
    const auto levels = analysis::LevelsOf(procedure, low, cruise, change);
    if (!levels) return std::nullopt;
    return std::tuple(levels->hover_m, levels->rotor_end_m, levels->wing_entry_m);
  }, py::arg("procedure"), py::arg("low"), py::arg("cruise"), py::arg("change"));
  module.def("tilt_height", &analysis::TiltHeight, py::arg("start"), py::arg("end"), py::arg("progress"));
}
