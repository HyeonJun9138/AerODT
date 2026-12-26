// The trials as the flight laboratory's server knows them: options and results are dicts for the screen.

#include "aerodt/solutions/aam/aircraft_analysis/trials.hpp"

#include <string_view>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"
#include "trial_options.hpp"

using namespace aerodt::solutions::aam::aircraft_analysis;
using aerodt::communication::python::DesignRules;
using aerodt::communication::python::Field;
using aerodt::communication::python::Key;
using aerodt::communication::python::ReadDesign;
using aerodt::communication::python::Text;
using aerodt::foundation::math::Vector3;
using aerodt::models::electric_lab::DesignReport;
using aerodt::models::electric_lab::ElectricDesign;

namespace {

[[nodiscard]] py::tuple TupleOf(const Vector3& vector) { return py::make_tuple(vector.x, vector.y, vector.z); }

[[nodiscard]] py::dict RowOf(const TrialFrame& frame, bool targets) {
  py::dict row = py::cast(frame.state.ToRecord());
  row["stage"] = NameOf(frame.stage);
  row["target_m"] = frame.target_height_m;
  row["target_mps"] = frame.TargetSpeedMps();
  if (targets) {
    row["target_east_mps"] = frame.demand.east_mps;
    row["target_north_mps"] = frame.demand.north_mps;
    row["target_climb_mps"] = frame.demand.climb_mps;
  } else {
    row["wind_ned_mps"] = TupleOf(frame.wind_ned_mps);
    row["rotor_thrust_n"] = frame.thrust_n;
    row["rotor_induced_mps"] = frame.induced_mps;
    row["airspeed_mps"] = frame.AirspeedMps();
  }
  return row;
}

[[nodiscard]] py::dict RecordOf(const TrialResult& result) {
  py::dict record;
  record["passed"] = !result.failure;
  record["reason"] = result.failure ? py::object(py::cast(NameOf(*result.failure))) : py::none();
  record["duration_s"] = result.duration_s;
  record["energy_wh"] = result.energy_wh;
  record["max_deg"] = result.peak_deg;
  record["rms_m"] = result.height_rms_m;
  record["max_mps"] = result.max_speed_mps;
  record["cruise_mps"] = result.cruise_mps;
  record["min_soc"] = result.battery_pct;
  record["max_kw"] = result.max_power_kw;
  record["impact_mps"] = result.impact_mps;
  record["drift_m"] = result.drift_m;
  record["peak_cross_m"] = result.cross_m;
  record["pad_error_m"] = result.pad_error_m;
  record["peak_load"] = result.peak_load;
  return record;
}

// The frames say what was asked for (`targets`), or what the wind and the drives did.
[[nodiscard]] py::dict RecordOf(const TrialRun& run, bool targets) {
  py::list segments, frames;
  for (const auto& [stage, start_s, end_s] : run.segments) {
    py::dict segment;
    segment["stage"] = NameOf(stage);
    segment["start_s"] = start_s;
    segment["end_s"] = end_s;
    segments.append(segment);
  }
  for (const TrialFrame& frame : run.frames) frames.append(RowOf(frame, targets));
  py::dict record;
  record["case"] = NameOf(run.manoeuvre);
  record["segments"] = segments;
  record["frames"] = frames;
  record["result"] = RecordOf(run.result);
  return record;
}

// `options.get(name, fallback)`, where only a text can be one of the words that are known.
[[nodiscard]] std::string_view WordOf(const py::dict& options, const Key& name, std::string_view fallback) {
  const py::handle word = MemberOf(options, name);
  if (!word) return fallback;
  return PyUnicode_Check(word.ptr()) ? Text(word) : std::string_view();
}

// What the screen compares before and after.
[[nodiscard]] py::dict ViewOf(const DesignReport& report) {
  py::list warnings, stations;
  for (const auto warning : report.warnings) warnings.append(NameOf(warning));
  for (const auto& motor : report.geometry.motors) {
    if (motor.pusher) continue;
    py::list station;
    station.append(motor.x_m);
    station.append(motor.y_m);
    stations.append(station);
  }
  py::dict view;
  view["range_km"] = report.range_km;
  view["hover_min"] = report.hover_min;
  view["oei_ratio"] = report.oei_ratio;
  view["thrust_weight"] = report.thrust_weight;
  view["warnings"] = warnings;
  view["stations"] = stations;
  return view;
}

}  // namespace

AERODT_PYTHON_BINDING(trials, "design") {
  using py::arg;
  py::tuple cases(kManoeuvres.size());
  for (std::size_t i = 0; i < kManoeuvres.size(); ++i) cases[i] = NameOf(kManoeuvres[i]);
  module.attr("CASES") = cases;

  module.def("conditions", [](const py::dict& options) { return DensityOf(OptionsFrom(options)); }, arg("options"),
             "The density of the air over the pad.");
  module.def("trial_wind", [](const py::dict& options) {
    const TrialWind wind = WindOf(OptionsFrom(options));
    return py::make_tuple(TupleOf(wind.steady_ned_mps), TupleOf(wind.gust_axis));
  }, arg("options"), "Steady velocity and gust axis, in the test track's fixed north/east/down frame.");

  module.def("examine", [](const py::dict& d, const py::dict& options) {
    py::dict record = py::cast(Examine(ReadDesign(d), OptionsFrom(options)).ToRecord());
    // The screen gets back the numbers it asked for: 61 stays 61.
    static const Key speed("speed"), alpha("alpha"), cruise("cruise_mps");
    const py::handle speed_asked = MemberOf(options, speed), alpha_asked = MemberOf(options, alpha);
    const py::object tunnel = record["tunnel"];
    tunnel["speed"] = speed_asked ? py::reinterpret_borrow<py::object>(speed_asked) : Field(d, cruise);
    tunnel["alpha"] = alpha_asked ? py::reinterpret_borrow<py::object>(alpha_asked) : py::int_(4);
    return record;
  }, arg("d"), arg("options"));

  module.def("trial", [](const py::dict& d, const py::dict& options, bool targets) {
    static const Key kCase("case");
    const Manoeuvre manoeuvre = ManoeuvreNamed(WordOf(options, kCase, "mission"));
    const TrialOptions chosen = OptionsFrom(options);
    const ElectricDesign design = ReadDesign(d);
    const TrialRun run = [&] {
      const py::gil_scoped_release unlocked;
      return FlyTrial(design, manoeuvre, chosen);
    }();
    return RecordOf(run, targets);
  }, arg("d"), arg("options"), py::kw_only(), arg("targets") = false);

  module.def("recommend", [](const py::dict& d, const py::dict& options) {
    static const Key kGoal("goal");
    const double rho = DensityOf(OptionsFrom(options));
    const DesignGoal goal = DesignGoalNamed(WordOf(options, kGoal, "range"));
    const Recommendation best = Recommend(ReadDesign(d), goal, rho, DesignRules());
    py::dict record;
    record["design"] = best.changed ? py::object(py::cast(best.design)) : py::object(d);
    record["evaluations"] = best.evaluations;
    record["goal"] = NameOf(goal);
    record["before"] = ViewOf(best.before);
    record["after"] = ViewOf(best.after);
    return record;
  }, arg("d"), arg("options"), "Discrete propeller, power and wing trades. Separate from the optional learned policy.");
}
