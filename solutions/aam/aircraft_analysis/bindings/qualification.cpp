// The study as the process of the controller server knows it. Its flights are those written in C++, without Python's lock,
// unless somebody hands in a function that flies the scenes.

#include "aerodt/solutions/aam/aircraft_analysis/qualification.hpp"

#include <cstddef>
#include <span>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "search_records.hpp"
#include "trial_options.hpp"

using namespace aerodt::communication::python;
using namespace aerodt::solutions::aam::aircraft_analysis;
using aerodt::models::electric_lab::ElectricDesign;

namespace {

struct Names {
  Key heading{"heading"}, wind{"wind"}, duration_s{"duration_s"};
  Key index{"index"}, gains{"gains"}, score{"score"}, passed{"passed"}, eligible{"eligible"};
  Key response{"response"}, damping{"damping"}, velocity_gain{"velocity_gain"};
};
[[nodiscard]] const Names& Name() {
  static const Names names;
  return names;
}

// ------------------------------------------------------------------------------------------------ scenes

// (name, conditions); of the pilot's flight only those that are not the usual ones.
[[nodiscard]] py::tuple RowOf(const StudyScene& scene) {
  if (scene.trial) return py::make_tuple(scene.Name(), RecordOf(scene.options));
  py::dict conditions;
  if (const auto& [heading_deg, wind, mode] = scene.pilot; heading_deg != PilotConditions().heading_deg) {
    conditions["heading"] = heading_deg;
    conditions["wind"] = py::make_tuple(wind.x, wind.y, wind.z);
  }
  return py::make_tuple(scene.Name(), conditions);
}

[[nodiscard]] py::tuple TableOf(std::span<const StudyScene> scenes) {
  py::tuple table(scenes.size());
  for (std::size_t i = 0; i < scenes.size(); ++i) table[i] = RowOf(scenes[i]);
  return table;
}

[[nodiscard]] StudyScene SceneFrom(const std::string& name, const py::dict& conditions) {
  if (name != "pilot") return {.trial = ManoeuvreNamed(name), .options = OptionsFrom(conditions)};
  StudyScene scene;
  if (const py::object heading = FieldIf(conditions, Name().heading)) scene.pilot.heading_deg = Real(heading);
  if (const py::object wind = FieldIf(conditions, Name().wind)) {
    const std::vector<double> ned = Reals(wind);
    scene.pilot.wind_ned_mps = {ned.at(0), ned.at(1), ned.at(2)};
  }
  return scene;
}

[[nodiscard]] py::object Evaluate(const py::dict& d, const std::string& name, const py::dict& params) {
  const ElectricDesign design = ReadDesign(d);
  const StudyScene scene = SceneFrom(name, params);
  const StudyFlight flight = [&] {
    const py::gil_scoped_release unlocked;
    return FlyThrough(design, scene);
  }();
  return py::cast(flight.record);
}

// ------------------------------------------------------------------------------------------------ the study

[[nodiscard]] CandidateRank RankFrom(py::handle row) {
  const py::object gains = Field(row, Name().gains);
  return {.index = py::cast<std::size_t>(Field(row, Name().index)),
          .setting = {.response = Real(Field(gains, Name().response)),
                      .damping = Real(Field(gains, Name().damping)),
                      .velocity_gain = Real(Field(gains, Name().velocity_gain))},
          .score = Real(Field(row, Name().score)),
          .passed = py::cast<int>(Field(row, Name().passed)),
          .eligible = Truthy(Field(row, Name().eligible))};
}

[[nodiscard]] py::object Proposal(const py::dict& d, const py::list& ranks) {
  std::vector<CandidateRank> flown;
  for (const py::handle row : ranks) flown.push_back(RankFrom(row));
  if (flown.empty()) return d;
  return py::cast(NextStudyCandidate(ReadDesign(d), flown, DesignRules()));
}

[[nodiscard]] py::dict Study(const py::dict& d, const py::object& progress, const py::object& evaluate_case) {
  const ElectricDesign design = ReadDesign(d);
  const auto& family = DesignRules();
  const ReportStudy report = [&](const StudyProgress& flown) {
    const py::gil_scoped_acquire lock;
    py::dict event;
    event["completed"] = flown.completed;
    event["total"] = kStudyFlights;
    event["candidate"] = flown.candidate;
    event["case"] = flown.scene->Name();
    event["passed"] = flown.passed;
    event["holdout"] = flown.holdout;
    CallPython<void>("progress", progress, event);
  };
  CandidateRecords aircraft(d);
  const auto fly = [&](std::size_t candidate, const ElectricDesign& drawn, const StudyScene& scene) {
    const py::tuple row = RowOf(scene);
    const py::object flight = evaluate_case(aircraft.Of(candidate, drawn), row[0], row[1]);
    FlightGrade grade = GradeFrom(flight);
    grade.duration_s = Real(Field(flight, Name().duration_s));
    return StudyFlight{grade, ToJson(flight)};
  };
  const ControllerStudy study = [&] {
    if (!evaluate_case.is_none()) return StudyController(design, family, report, fly);
    const py::gil_scoped_release unlocked;
    return StudyController(design, family, report);
  }();
  py::dict record = py::cast(study.ToRecord());
  if (study.selected) record["design"] = AnsweredDesign(aircraft.Of(*study.selected, study.candidates[*study.selected].aircraft));
  return record;
}

}  // namespace

AERODT_PYTHON_BINDING(qualification, "design") {
  using py::arg;
  module.attr("COUNT") = kStudyCandidates;
  module.attr("FINALISTS") = kStudyFinalists;
  module.attr("RUNS") = kStudyFlights;
  module.attr("SEARCH") = TableOf(kSearchScenes);
  module.attr("HOLDOUT") = TableOf(kHoldoutScenes);

  module.def("proposal", &Proposal, arg("d"), arg("ranks"), "The aircraft with the next setting to try.");
  module.def("evaluate", &Evaluate, arg("d"), arg("case"), arg("params"), "One scene flown and graded.");
  module.def(
      "study", &Study, arg("d"), arg("progress"), arg("evaluate_case") = py::none(),
      "The whole study. `progress` hears of every flight; `evaluate_case(design, case, params)` flies in place of evaluate().");
}
