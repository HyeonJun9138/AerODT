#include <optional>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/solutions/satellite/mission_simulation/verification.hpp"

namespace simulation = aerodt::solutions::satellite::mission_simulation;
using aerodt::foundation::records::Json;
using simulation::Figure;
using simulation::Requirement;
using simulation::RunFacts;
using simulation::Verdict;

namespace {

[[nodiscard]] std::string Judge(const Json& requirement, const std::optional<Json>& figure, bool has_targets) {
  std::optional<Figure> found;
  if (figure) found = Figure::FromRecord(*figure);
  return std::string(
      simulation::WordOf(simulation::Judge(Requirement::FromRecord(requirement), found ? &*found : nullptr, has_targets)));
}

[[nodiscard]] Json Evaluate(const Json& facts, const std::vector<Json>& requirements) {
  std::vector<Requirement> read;
  for (const Json& requirement : requirements) read.push_back(Requirement::FromRecord(requirement));
  return simulation::Evaluate(RunFacts::FromRecord(facts), read).ToRecord();
}

}  // namespace

AERODT_PYTHON_BINDING(satellite_verification) {
  module.attr("PASS") = simulation::WordOf(Verdict::kPass);
  module.attr("FAIL") = simulation::WordOf(Verdict::kFail);
  module.attr("INVALID") = simulation::WordOf(Verdict::kInvalid);
  module.attr("NOT_APPLICABLE") = simulation::WordOf(Verdict::kNotApplicable);
  const auto only_with_targets = simulation::TargetFigures();
  module.attr("TARGET_KPIS") =
      py::tuple(py::cast(std::vector<std::string>(only_with_targets.begin(), only_with_targets.end())));

  module.def(
      "figures",
      [](const Json& facts) {
        std::vector<Json> rows;
        for (const Figure& figure : simulation::FiguresOf(RunFacts::FromRecord(facts))) rows.push_back(figure.ToRecord());
        return rows;
      },
      py::arg("facts"));
  module.def("judge", &Judge, py::arg("requirement"), py::arg("figure").none(true), py::arg("has_targets"));
  module.def("evaluate", &Evaluate, py::arg("facts"), py::arg("requirements"));
}
