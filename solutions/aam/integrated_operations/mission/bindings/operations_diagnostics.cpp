#include <cstdint>
#include <memory>
#include <string>
#include <utility>

#include "aerodt/solutions/aam/mission/operations_diagnostics.hpp"
#include "operations_records.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::solutions::aam::mission::python;
using aerodt::foundation::records::Json;

namespace {

// The evaluated flights inside the dict Python holds. Only C++ looks at them.
struct EvaluatedSorties {
  std::shared_ptr<const mission::Diagnostics> diagnostics;
};

// The whole evaluation of a busy day reads some 28 MB of records, so it is taken from the report when that was made of the same
// document.
[[nodiscard]] py::dict BuildDiagnostics(const py::dict& source, const py::dict& report) {
  std::shared_ptr<const mission::OperationsDay> day;
  if (report.contains("sorties") && py::isinstance<python::SortieRows>(report["sorties"]))
    day = report["sorties"].cast<const python::SortieRows&>().DayOf(source);
  mission::OperationsRecords records;
  if (!day) records = python::ReadDay(source).records;
  std::shared_ptr<const mission::Diagnostics> diagnostics;
  Json shown;
  {
    const py::gil_scoped_release others;
    if (!day) day = std::make_shared<const mission::OperationsDay>(std::move(records));
    diagnostics = python::FreedWithoutLock(mission::Diagnostics(std::move(day)));
    shown = diagnostics->ToRecord();
  }
  py::dict result = python::FromJson(shown);
  result["_sorties"] = EvaluatedSorties{std::move(diagnostics)};
  return result;
}

[[nodiscard]] std::shared_ptr<const mission::Diagnostics> Behind(const py::dict& result) {
  return result["_sorties"].cast<const EvaluatedSorties&>().diagnostics;
}

// A function `name(result, *, vertiport="", ...)` that answers what `answer` makes of the selected flights.
template <typename Answer>
void DefineSelection(py::module_& module, const char* name, Answer answer) {
  module.def(name, [answer](const py::dict& result, std::string vertiport, std::string aircraft, std::string origin,
                            std::string destination, const Json& seats, const py::int_& page, const py::int_& page_size) {
    mission::DiagnosticsFilter filter{std::move(vertiport), std::move(aircraft), std::move(origin), std::move(destination),
                                      std::nullopt, python::WholeOf(page), python::WholeOf(page_size)};
    if (!seats.IsNull()) filter.seats = seats.AsNumber();
    const auto diagnostics = Behind(result);
    const py::gil_scoped_release others;
    return answer(*diagnostics, filter);
  }, py::arg("result"), py::kw_only(), py::arg("vertiport") = "", py::arg("aircraft") = "", py::arg("origin") = "",
     py::arg("destination") = "", py::arg("seats") = Json(), py::arg("page") = 1, py::arg("page_size") = 25);
}

}  // namespace

AERODT_PYTHON_BINDING(operations_diagnostics, "operations_analysis") {
  py::class_<EvaluatedSorties>(module, "EvaluatedSorties")
      .def("__len__", [](const EvaluatedSorties& self) { return self.diagnostics->Fits().size(); });
  module.def("build_diagnostics", &BuildDiagnostics, py::arg("source"), py::arg("report"));
  DefineSelection(module, "select_diagnostics",
                  [](const mission::Diagnostics& diagnostics, const mission::DiagnosticsFilter& filter) {
                    return diagnostics.PageToRecord(filter);
                  });
  DefineSelection(module, "diagnostic_export",
                  [](const mission::Diagnostics& diagnostics, const mission::DiagnosticsFilter& filter) {
                    return diagnostics.ExportText(filter);
                  });
  module.def("diagnostic_sortie", [](const py::dict& result, const std::string& flight_id) {
    return Behind(result)->SortieToRecord(flight_id);
  }, py::arg("result"), py::arg("flight_id"));
}
