#include "aerodt/solutions/aam/aircraft_analysis/controller_tuning.hpp"

#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "course_result.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::foundation::records::Json;
using analysis::ControllerSearch;
using analysis::TuningFactors;

namespace {

[[nodiscard]] std::vector<std::string_view> TunedNames() {
  std::vector<std::string_view> names(analysis::kTunedGains.begin(), analysis::kTunedGains.end());
  names.insert(names.end(), analysis::kTunedHolds.begin(), analysis::kTunedHolds.end());
  return names;
}
[[nodiscard]] py::dict DictOf(const TuningFactors& factors) {
  py::dict record;
  const auto names = TunedNames();
  for (std::size_t i = 0; i < factors.size(); ++i) record[py::str(std::string(names[i]))] = factors[i];
  return record;
}
[[nodiscard]] TuningFactors FactorsFrom(const py::dict& record) {
  TuningFactors factors{};
  const auto names = TunedNames();
  for (std::size_t i = 0; i < factors.size(); ++i) {
    factors[i] = aerodt::communication::python::Real(record[py::str(std::string(names[i]))]);
  }
  return factors;
}

}  // namespace

AERODT_PYTHON_BINDING(controller_tuning) {
  module.attr("GAINS") = py::tuple(py::cast(std::vector<std::string_view>(analysis::kTunedGains.begin(), analysis::kTunedGains.end())));
  module.attr("HOLDS") = py::tuple(py::cast(std::vector<std::string_view>(analysis::kTunedHolds.begin(), analysis::kTunedHolds.end())));
  module.def("tuning_record", [](const Json& profile, const py::dict& factors) {
    return analysis::TuningRecord(profile, FactorsFrom(factors));
  }, py::arg("profile"), py::arg("factors"));
  module.def("mean_course_cost", [](const py::list& results, const py::list& baseline) {
    std::vector<std::optional<analysis::CourseResult>> flown;
    for (const py::handle result : results) {
      flown.push_back(result.is_none() ? std::nullopt : std::optional(analysis::CourseResultFrom(result)));
    }
    std::vector<analysis::CourseResult> untuned;
    for (const py::handle reference : baseline) untuned.push_back(analysis::CourseResultFrom(reference));
    return analysis::MeanCourseCost(flown, untuned);
  }, py::arg("results"), py::arg("baseline"));

  py::class_<ControllerSearch>(module, "ControllerSearch", "The search around the best tuning so far (controller_tuning.hpp).")
      .def(py::init<double>(), py::arg("untuned_cost"))
      .def("candidates", [](ControllerSearch& self, std::size_t count) {
        py::list tried;
        for (const TuningFactors& factors : self.Candidates(count)) tried.append(DictOf(factors));
        return tried;
      }, py::arg("count"))
      .def("learn", [](ControllerSearch& self, const py::list& tried, const std::vector<double>& costs) {
        std::vector<TuningFactors> candidates;
        for (const py::handle factors : tried) candidates.push_back(FactorsFrom(factors.cast<py::dict>()));
        return self.Learn(candidates, costs);
      }, py::arg("tried"), py::arg("costs"), "The place of the new best; none if nothing was better.")
      .def_property_readonly("best", [](const ControllerSearch& self) { return DictOf(self.Best()); })
      .def_property_readonly("best_cost", &ControllerSearch::BestCost)
      .def_property_readonly("spread", &ControllerSearch::Spread)
      .def_property_readonly("untuned_flies", &ControllerSearch::UntunedFlies)
      .def_property_readonly("improved", &ControllerSearch::Improved)
      .def_property_readonly("improvement_pct", &ControllerSearch::ImprovementPct);
}
