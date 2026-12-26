// The controller search as the flight laboratory's server knows it. `search` flies with functions it is given, `auto_tune` with
// the trials written in C++ and without Python's lock.

#include "aerodt/solutions/aam/aircraft_analysis/tuning.hpp"

#include <string_view>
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
  Key kind{"case"}, segments{"segments"}, frames{"frames"}, result{"result"}, stage{"stage"};
  // Of a frame.
  Key time_s{"time_s"}, grounded{"grounded"}, roll_deg{"roll_deg"}, tilt_deg{"tilt_deg"}, saturation{"saturation"};
  Key east_m{"east_m"}, east_mps{"east_mps"}, north_mps{"north_mps"}, climb_mps{"climb_mps"};
  Key target_east_mps{"target_east_mps"}, target_north_mps{"target_north_mps"}, target_climb_mps{"target_climb_mps"};
  // Of a result.
  Key passed{"passed"}, reason{"reason"}, duration_s{"duration_s"}, energy_wh{"energy_wh"}, max_deg{"max_deg"}, rms_m{"rms_m"};
  Key cruise_mps{"cruise_mps"}, impact_mps{"impact_mps"}, peak_cross_m{"peak_cross_m"}, pad_error_m{"pad_error_m"};
};
[[nodiscard]] const Names& Name() {
  static const Names names;
  return names;
}

[[nodiscard]] std::optional<double> RealIf(py::handle record, const Key& name) {
  const py::object value = Field(record, name);
  return value.is_none() ? std::nullopt : std::optional(Real(value));
}

// What Measure reads of a frame of trials.trial(..., targets=True), and nothing it does not read.
[[nodiscard]] TrialFrame FrameFrom(py::handle row, Manoeuvre scene) {
  const Names& name = Name();
  TrialFrame frame{.stage = TrialStageNamed(Text(Field(row, name.stage)))};
  frame.state.time_s = Real(Field(row, name.time_s));
  frame.state.grounded = Truthy(Field(row, name.grounded));
  frame.state.roll_deg = Real(Field(row, name.roll_deg));
  frame.state.tilt_deg = Real(Field(row, name.tilt_deg));
  frame.state.saturation = Real(Field(row, name.saturation));
  if (scene == Manoeuvre::kGust) {
    frame.state.east_m = Real(Field(row, name.east_m));
  } else if (scene == Manoeuvre::kStep) {
    frame.state.east_mps = Real(Field(row, name.east_mps));
    frame.demand.east_mps = Real(Field(row, name.target_east_mps));
  } else if (scene == Manoeuvre::kLanding) {
    frame.state.climb_mps = Real(Field(row, name.climb_mps));
    frame.demand.climb_mps = Real(Field(row, name.target_climb_mps));
  }
  const bool northbound = scene != Manoeuvre::kGust && scene != Manoeuvre::kStep && scene != Manoeuvre::kLanding;
  if (northbound || frame.stage == TrialStage::kCruise) {
    frame.state.north_mps = Real(Field(row, name.north_mps));
    frame.demand.north_mps = Real(Field(row, name.target_north_mps));
  }
  return frame;
}

[[nodiscard]] TrialRun RunFrom(py::handle record) {
  const Names& name = Name();
  TrialRun run{.manoeuvre = ManoeuvreNamed(Text(Field(record, name.kind)))};
  const Items rows(Field(record, name.frames)), segments(Field(record, name.segments));
  run.frames.reserve(rows.Size());
  for (std::size_t i = 0; i < rows.Size(); ++i) run.frames.push_back(FrameFrom(rows[i], run.manoeuvre));
  for (std::size_t i = 0; i < segments.Size(); ++i) {
    run.segments.push_back({TrialStageNamed(Text(Field(segments[i], name.stage)))});
  }
  const py::object result = Field(record, name.result);
  if (!Truthy(Field(result, name.passed))) run.result.failure = TrialFailureNamed(Text(Field(result, name.reason)));
  run.result.duration_s = Real(Field(result, name.duration_s));
  run.result.energy_wh = Real(Field(result, name.energy_wh));
  run.result.peak_deg = Real(Field(result, name.max_deg));
  run.result.height_rms_m = Real(Field(result, name.rms_m));
  run.result.cruise_mps = RealIf(result, name.cruise_mps);
  run.result.impact_mps = Real(Field(result, name.impact_mps));
  run.result.cross_m = Real(Field(result, name.peak_cross_m));
  run.result.pad_error_m = RealIf(result, name.pad_error_m);
  return run;
}

[[nodiscard]] ReportTuning ReportTo(const py::object& progress) {
  if (!Truthy(progress)) return {};
  return [&progress](const TuningProgress& flown) {
    const py::gil_scoped_acquire lock;
    py::dict event;
    event["candidate"] = flown.candidate;
    event["candidates"] = kTuningCandidates;
    event["case"] = NameOf(flown.scene);
    event["completed"] = flown.completed;
    event["total"] = kTuningCandidates * kTuningScenes.size();
    event["passed"] = flown.passed;
    CallPython<void>("progress", progress, event);
  };
}

}  // namespace

AERODT_PYTHON_BINDING(tuning, "design") {
  using py::arg;
  py::tuple scenes(kTuningScenes.size()), seeds(kSettingSeeds.size());
  for (std::size_t i = 0; i < kTuningScenes.size(); ++i) scenes[i] = NameOf(kTuningScenes[i]);
  for (std::size_t i = 0; i < kSettingSeeds.size(); ++i) {
    const auto& [response, damping, velocity_gain] = kSettingSeeds[i];
    seeds[i] = py::make_tuple(response, damping, velocity_gain);
  }
  module.attr("SCENES") = scenes;
  module.attr("PARAMETERS") = py::make_tuple("response", "damping", "velocity_gain");
  module.attr("TRIALS") = kTuningCandidates;
  module.attr("SEEDS") = seeds;

  module.def("measure", [](const py::dict& run, double target_speed) { return Measure(RunFrom(run), target_speed).ToRecord(); },
             arg("run"), arg("target_speed"), "Dimensionless scores. The raw quantities stand beside them.");
  module.def("guarded", [](const py::object& baseline, const py::object& scenes) {
    const std::vector<FlightGrade> before = GradesFrom(baseline), after = GradesFrom(scenes);
    return Guarded(before, after);
  }, arg("baseline"), arg("scenes"));

  module.def("search", [](const py::dict& d, const py::dict& options, const py::object& simulate, const py::object& examine,
                          const py::object& progress) {
    const ElectricDesign design = ReadDesign(d);
    CandidateRecords aircraft(d);
    const FlyTuningScene fly = [&](std::size_t candidate, const ElectricDesign& drawn, Manoeuvre scene) {
      auto conditions = py::reinterpret_steal<py::dict>(PyDict_Copy(options.ptr()));
      conditions["case"] = NameOf(scene);
      conditions["motor"] = 1;
      return Measure(RunFrom(simulate(aircraft.Of(candidate, drawn), conditions, arg("targets") = true)), design.cruise_mps);
    };
    const TuningStudy study = SearchSetting(design, DesignRules(), fly, ReportTo(progress));
    py::dict record = py::cast(study.ToRecord());
    const py::object winner = aircraft.Of(study.selected, study.Chosen().aircraft);
    record["design"] = AnsweredDesign(winner);
    record["gains"] = examine(winner, options)["gains"];
    return record;
  }, arg("d"), arg("options"), arg("simulate"), arg("examine"), arg("progress") = py::none());

  module.def("auto_tune", [](const py::dict& d, const py::dict& options, const py::object& progress) {
    const ElectricDesign design = ReadDesign(d);
    const TrialOptions chosen = OptionsFrom(options);
    const ReportTuning report = ReportTo(progress);
    const auto& family = DesignRules();
    const auto [study, gains] = [&] {
      const py::gil_scoped_release unlocked;
      TuningStudy found = Tune(design, chosen, family, report);
      auto its_gains = Examine(found.Chosen().aircraft, chosen).gains;
      return std::pair(std::move(found), its_gains);
    }();
    py::dict record = py::cast(study.ToRecord());
    if (study.selected == 0) record["design"] = AnsweredDesign(d);
    record["gains"] = gains.ToRecord();
    return record;
  }, arg("d"), arg("options"), arg("progress") = py::none(), "The search with the trials of this laboratory.");
}
