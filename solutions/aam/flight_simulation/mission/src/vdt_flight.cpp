#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {

using engine::control::TransitionDirection;
using engine::control::TransitionMethod;
using engine::control::TuningPreset;
using engine::runtime::FlownKp2;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::records::Json;
using foundation::records::JsonWriter;
using foundation::records::MissingField;
using foundation::records::OrNull;
using foundation::records::RecordWriter;

namespace {

constexpr std::string_view kStageNames[]{
    "idle",         "manual",     "depart_wait",   "climb",        "hover",         "step",   "depart_hover",
    "rotor_climb",  "conversion", "cruise",        "route_cruise", "recover",       "rotor_descent",
    "pad_approach", "arrival_hover", "land",       "arrive_wait",  "complete",      "failed"};
constexpr std::string_view kFailureNames[]{"collision", "low_battery",       "attitude_limit", "departure_unstable",
                                           "pad_miss",  "unexpected_ground", "phase_timeout",  "insufficient_range"};

constexpr std::size_t kMostSignals = 32;
constexpr double kLowestHandoverM = 4.0;  // of a height a conversion scenario may lead to

[[nodiscard]] bool IsAtRest(const PilotInput& input) { return !input.Any(); }

// The remainder of a bearing in the kind of number it came in.
[[nodiscard]] Json BearingOf(const Json& from_deg) {
  if (from_deg.IsInteger() || from_deg.IsBool()) return FloorModulo(from_deg.AsInteger(), std::int64_t{360});
  return FloorModulo(from_deg.AsReal(), 360.0);
}

[[nodiscard]] FlightScenario ScenarioOf(const VdtMission& mission) {
  FlightScenario scenario;
  scenario.id = mission.id;
  for (const RouteWaypoint& point : mission.waypoints) {
    scenario.waypoints.push_back({point.north_m, point.east_m, point.altitude_m});
  }
  return scenario;
}

// The voltage of the pack, 0 when it does not say.
[[nodiscard]] double PackVoltageOf(const engine::runtime::Kp2Observation& seen) {
  struct Voltage {
    double operator()(const engine::simulation::PackTelemetry& pack) const { return pack.voltage_v; }
    double operator()(const engine::simulation::OriginalPackTelemetry& pack) const { return pack.voltage_v.value_or(0.0); }
  };
  return std::visit(Voltage{}, seen.battery);
}

}  // namespace

std::string_view NameOf(TestStage stage) { return kStageNames[static_cast<std::size_t>(stage)]; }

std::optional<TestStage> TestStageNamed(std::string_view name) {
  const auto found = std::find(std::begin(kStageNames), std::end(kStageNames), name);
  if (found == std::end(kStageNames)) return std::nullopt;
  return static_cast<TestStage>(found - std::begin(kStageNames));
}

std::string_view NameOf(TestFailure failure) { return kFailureNames[static_cast<std::size_t>(failure)]; }

void TestMetrics::SetRouteFigure(std::string_view name, double value) {
  const auto known = std::ranges::find(route_figures, name, &std::pair<std::string_view, double>::first);
  if (known == route_figures.end()) {
    route_figures.emplace_back(name, value);
  } else {
    known->second = value;
  }
}

std::optional<double> TestMetrics::RouteFigure(std::string_view name) const {
  const auto known = std::ranges::find(route_figures, name, &std::pair<std::string_view, double>::first);
  if (known == route_figures.end()) return std::nullopt;
  return known->second;
}

Json TestMetrics::ToRecord() const {
  Json::Record record;
  JsonWriter writer(record);
  WriteTo(writer);
  return Json(std::move(record));
}

void TestMetrics::WriteTo(RecordWriter& record) const {
  if (step) {
    record.Set("peak_climb_mps", step->peak_climb_mps);
    record.SetOrNull("rise_90_s", step->rise_90_s);
    record.Set("integrated_abs_error_m", step->integrated_abs_error_m);
  }
  if (cruise) {
    record.Set("cruise_airspeed_mps", cruise->airspeed_mps);
    record.Set("cruise_tilt_deg", cruise->tilt_deg);
    record.Set("wing_load_fraction", cruise->load_fraction);
  }
  for (const auto& [name, value] : route_figures) record.Set(name, value);
  if (landing_pad_error_m) record.Set("landing_pad_error_m", *landing_pad_error_m);
  if (parked_pad_error_m) record.Set("parked_pad_error_m", *parked_pad_error_m);
}

// ---- the mission --------------------------------------------------------------------------------------------------------

const Json& VdtMission::RecordFor(const Json& scenario, std::string_view aircraft) {
  const Json* const courses = scenario.Find("aircraft_routes");
  const Json* const own = courses != nullptr ? courses->Find(aircraft) : nullptr;
  return own != nullptr ? *own : scenario;
}

VdtMission VdtMission::FromRecord(const Json& scenario, std::string_view aircraft) {
  const Json& record = RecordFor(scenario, aircraft);
  VdtMission mission;
  mission.id = record.At("id").AsText();
  mission.route = record.TextOr("procedure", mission.id) == "seoul_route";
  for (const Json& point : record.At("waypoints").AsList()) mission.waypoints.push_back(RouteWaypoint::FromRecord(point));
  if (!mission.route) return mission;
  if (mission.waypoints.empty()) throw std::invalid_argument("운항 경유점을 확인하세요.");
  double north = 0.0, east = 0.0;
  const bool arcs = mission.HasArcs();
  for (std::size_t i = 0; i < mission.waypoints.size(); ++i) {
    const RouteWaypoint& point = mission.waypoints[i];
    // The heading of the first leg also turns the aircraft over the pad; a course with arcs follows its own afterwards.
    if ((i == 0 || !arcs) && point.north_m == north && point.east_m == east) {
      throw std::invalid_argument("같은 위치의 경유점이 이어져 있습니다.");
    }
    north = point.north_m;
    east = point.east_m;
  }
  return mission;
}

bool VdtMission::HasArcs() const {
  return std::ranges::any_of(waypoints, [](const RouteWaypoint& point) { return point.arc.has_value(); });
}

// ---- the flight ---------------------------------------------------------------------------------------------------------

VdtFlight::VdtFlight(std::shared_ptr<FlownKp2> aircraft, FlightSite site, FlightProfile profile, VdtMission mission,
                     VdtFlightOptions options)
    : DroneFlight(aircraft, std::move(site), std::move(profile), ScenarioOf(mission),
                  WithinTheField(std::move(options.flight))),
      kp2_(std::move(aircraft)),
      mission_(std::move(mission)),
      handling_(RouteHandling::FromRecord(kp2_->Setup().profile)),
      turn_course_(mission_.HasArcs()),
      dynamics_(std::move(options.dynamics)),
      wind_resolver_(std::move(options.wind_resolver)),
      wind_target_(std::move(options.initial_wind)) {
  if (!wind_target_.Truthy()) {
    const auto& [base, kind, field] = kp2_->WindSetting();
    const double from_deg =
        base[0] != 0.0 || base[1] != 0.0 ? FloorModulo(Degrees(std::atan2(-base[1], -base[0])), 360.0) : 0.0;
    wind_target_ = Json::Object({{"speed_mps", Hypot(base[0], base[1])}, {"from_deg", from_deg}, {"kind", kind}});
  }
  for (const std::string& name : kp2_->Properties()) signals_.insert(name);
  ConsiderWind();
  auto& guidance = kp2_->Controller().Transition().guidance;
  guidance.lowest_height_m = kLowestHandoverM;
  guidance.highest_height_m = ceiling_m_;
}

double VdtFlight::CruiseMps() const { return kp2_->Controller().Pace().speeds.cruise_mps; }

double VdtFlight::BrakingMps2() const {
  const auto& controller = kp2_->Controller();
  const auto& transition = controller.Transition();
  const TransitionMethod method = transition.Selected(TransitionDirection::kReverse);
  if (method != TransitionMethod::kAuto) return transition.DecelerationMps2(method);
  return controller.Pace().deceleration_mps2;
}

LevelOffset VdtFlight::ToPad(const State& state) const {
  const RouteWaypoint& pad = mission_.waypoints.at(mission_.waypoints.size() - 1);
  return {pad.north_m - state.north_m, pad.east_m - state.east_m};
}

void VdtFlight::Enter(TestStage stage, double time_s) {
  stage_ = stage;
  stage_start_s_ = time_s;
  stable_since_s_.reset();
  Event("test_phase", [&](RecordWriter& data) {
    data.Set("stage", NameOf(stage));
    data.Set("time_s", time_s);
  });
}

bool VdtFlight::Steady(bool condition, double now_s, double duration_s) {
  if (!condition) {
    stable_since_s_.reset();
    return false;
  }
  if (!stable_since_s_) stable_since_s_ = now_s;
  return now_s - *stable_since_s_ >= duration_s;
}

// ---- the wind -----------------------------------------------------------------------------------------------------------

void VdtFlight::ConsiderWind() {
  const auto& wind = kp2_->WindSetting();
  const auto& law = kp2_->Controller().Profile();
  const double speed_mps = Hypot(wind.base_mps[0], wind.base_mps[1]);
  const auto in_force = [&](const auto& part) { return mission_.route && part ? &*part : nullptr; };
  turbulence_flare_ = wind.profile == "turbulence" && speed_mps > .35 * law.values.cruise_mps.value()
                          ? in_force(handling_.turbulence_flare)
                          : nullptr;
  veering_approach_ = wind.profile == "veer" && speed_mps >= law.landing_alignment_wind_mps
                          ? in_force(handling_.veering_approach)
                          : nullptr;
  ResetRollout();
}

void VdtFlight::ResetRollout() {
  auto& controller = kp2_->Controller();
  rollout_gust_ = nullptr;
  controller.request.rollout_trim = controller.Profile().ground_wind_trim;
  if (turbulence_flare_ == nullptr || !turbulence_flare_->rollout) return;
  // Only this flight's controller uses the new schedule.
  const auto& rollout = *turbulence_flare_->rollout;
  controller.request.rollout_trim = rollout.trim;
  if (rollout.gust) rollout_gust_ = &*rollout.gust;
}

void VdtFlight::WatchRolloutGust(double height_m, double down_mps) {
  if (rollout_gust_ == nullptr || !(height_m < rollout_gust_->height_m) || !(std::fabs(down_mps) > rollout_gust_->speed_mps)) {
    return;
  }
  // Kept through spool-down and rebounds.
  kp2_->Controller().request.rollout_trim = rollout_gust_->steadied;
  rollout_gust_ = nullptr;
}

bool VdtFlight::CanChangeWind() const {
  return phase_ != FlightPhase::kCollision && stage_ != TestStage::kComplete && stage_ != TestStage::kFailed;
}

void VdtFlight::ChangeWind(const Json& setting) {
  if (!CanChangeWind()) throw std::invalid_argument("이미 종료된 시험입니다.");
  if (!setting.IsRecord() || !setting.Contains("speed_mps") || !setting.Contains("from_deg")) {
    throw std::invalid_argument("풍향과 풍속을 함께 지정하세요.");
  }
  VdtFlightOptions::ResolvedWind resolved;
  if (wind_resolver_) {
    resolved = wind_resolver_(setting);
  } else {
    const Json* const kind = setting.Find("profile");
    if (setting.Size() != (kind != nullptr ? 3U : 2U)) throw std::invalid_argument("이 비행의 바람 설정을 확인하세요.");
    resolved.wind.base_mps = WindFrom(setting);
    if (kind != nullptr && !kind->IsText()) throw std::invalid_argument("바람 종류를 확인하세요.");
    resolved.wind.profile = kind != nullptr ? kind->AsText() : "steady";
    resolved.shown = Json::Object({{"speed_mps", setting.At("speed_mps")},
                                   {"from_deg", BearingOf(setting.At("from_deg"))},
                                   {"kind", resolved.wind.profile}});
  }
  kp2_->SetWindSetting(std::move(resolved.wind));
  wind_target_ = std::move(resolved.shown);
  ConsiderWind();
  flare_wait_start_s_.reset();
  flare_saw_gust_ = false;
  Event("wind_change", [&](RecordWriter& data) {
    data.Set("time_s", kp2_->TimeS());
    for (const auto& [name, value] : wind_target_.AsRecord().Members()) data.Set(name, value);
  });
}

// ---- the tuning ---------------------------------------------------------------------------------------------------------

const Json* VdtFlight::PresetNamed(std::string_view name) const {
  if (const Json* const own = extra_presets_.Find(name)) return own;
  const Json* const presets = kp2_->Setup().profile.Find("tuning_presets");
  return presets != nullptr ? presets->Find(name) : nullptr;
}

void VdtFlight::ApplyTuning(const std::optional<std::string>& name, const Json& preset) {
  auto& controller = kp2_->Controller();
  if (preset.IsNull()) {
    controller.ClearTuning();
  } else {
    controller.ApplyTuning(name, controller.CheckTuning(preset));
  }
  Event("tuning_preset", [&](RecordWriter& data) {
    data.Set("time_s", kp2_->TimeS());
    data.Set("preset", OrNull(name));
  });
}

// A new preset applies its limits at once, so it changes only on the ground or in settled manual flight with the sticks
// centred.
void VdtFlight::RequireSettledFor(const TuningPreset* preset) {
  const auto refuse = [](const char* reason) { throw std::invalid_argument(reason); };
  if (armed_test_) refuse("자동 시험 중에는 튜닝 프리셋을 바꿀 수 없습니다.");
  const State state = Observe();
  const Observation& seen = SeenIn(state);
  if (state.grounded) return;
  if (phase_ != FlightPhase::kFlying || paused_) refuse("튜닝 프리셋은 지상이나 수동 비행 중에 바꾸세요.");
  if (!IsAtRest(controls_) || std::fabs(seen.roll_deg) > 5 || std::fabs(state.climb_mps) > 1) {
    refuse("조종간을 놓고 수평으로 안정된 뒤 튜닝 프리셋을 바꾸세요.");
  }
  // The tilt is measured from horizontal: 90 in hover, 0 wing-borne.
  if (seen.front_tilt_deg >= 89.5) {
    if (!(Hypot(state.north_mps, state.east_mps) <= 1.0)) refuse("정지비행에서는 멈춘 뒤 튜닝 프리셋을 바꾸세요.");
    return;
  }
  if (!(seen.front_tilt_deg <= 0.5)) refuse("틸트가 끝까지 서거나 누운 뒤 튜닝 프리셋을 바꾸세요.");
  const auto& law = kp2_->Controller().Profile();
  const auto mode = static_cast<std::size_t>(mode_);
  const auto needed = [](const std::optional<double>& own, const std::optional<double>& changed, const char* name) {
    if (changed) return *changed;
    if (!own) throw MissingField(name);
    return *own;
  };
  static const TuningPreset kNone;
  const TuningPreset& next = preset != nullptr ? *preset : kNone;
  const std::optional<double> faster = next.handling[mode] ? next.handling[mode]->speed_up_mps : std::nullopt;
  const double lowest = 1.1 * needed(law.values.full_tilt_mps, next.profile.full_tilt_mps, "full_tilt_mps");
  const double highest = needed(law.values.cruise_mps, next.profile.cruise_mps, "cruise_mps") +
                         needed(law.handling[mode].speed_up_mps, faster, "speed_up_mps") + 2;
  const double speed = seen.aero.airspeed_mps;
  if (!(lowest <= speed && speed <= highest && std::fabs(speed - seen.control.report.speed_mps) <= 3)) {
    refuse("순항 속도가 안정되고 새 프리셋의 순항 범위 안일 때 바꾸세요.");
  }
}

void VdtFlight::ChoosePreset(const Json& value) {
  if (value.IsNull() || (value.IsText() && value.AsText() == "standard")) {
    RequireSettledFor(nullptr);
    ApplyTuning(std::nullopt, {});
    return;
  }
  const Json* const preset = value.IsText() ? PresetNamed(value.AsText()) : nullptr;
  if (preset == nullptr) throw std::invalid_argument("튜닝 프리셋을 확인하세요.");
  // A malformed entry of the package is refused with its own reason before the state of the flight is judged.
  const TuningPreset checked = kp2_->Controller().CheckTuning(*preset);
  RequireSettledFor(&checked);
  ApplyTuning(value.AsText(), *preset);
}

// ---- the pilot ----------------------------------------------------------------------------------------------------------

void VdtFlight::SetInput(const Json& axes) {
  const PilotInput pilot = PilotInput::FromRecord(axes);
  if (phase_ == FlightPhase::kLanding && !paused_ && !armed_test_) {
    if (IsAtRest(pilot)) {
      landing_input_ready_ = true;
    } else if (landing_input_ready_ && CanResumeManual(Observe())) {
      Action("cancel_assist", {});
    }
  }
  controls_ = pilot;
}

void VdtFlight::Watch(const Json& names) {
  std::vector<std::string> chosen;
  bool known = names.IsList() && names.Size() <= kMostSignals;
  if (known) {
    for (const Json& name : names.AsList()) {
      known = known && name.IsText() && signals_.contains(name.AsText());
      if (!known) break;
      if (std::ranges::find(chosen, name.AsText()) == chosen.end()) chosen.push_back(name.AsText());
    }
  }
  if (!known) throw std::invalid_argument("목록에서 최대 32개 신호를 선택하세요.");
  kp2_->raw_keys = std::move(chosen);
}

void VdtFlight::ChooseTransition(const Json& value, double time_s) {
  const Json* const direction = value.Find("direction");
  const Json* const mode = value.Find("mode");
  const bool named = direction != nullptr && direction->IsText() && mode != nullptr && mode->IsText();
  const auto towards = named ? engine::control::TransitionDirectionNamed(direction->AsText()) : std::nullopt;
  const auto method = towards ? engine::control::TransitionMethodNamed(mode->AsText()) : std::nullopt;
  if (!method) throw std::invalid_argument("출발 또는 복귀 틸트 시나리오를 확인하세요.");
  kp2_->Controller().Transition().Select(*towards, *method);
  Event("transition_mode", [&](RecordWriter& data) {
    data.Set("time_s", time_s);
    data.Set("direction", direction->AsText());
    data.Set("mode", mode->AsText());
  });
}

void VdtFlight::SetTilt(const Json& value, double time_s) {
  if (!value.IsNull() && !(value.IsNumber() && 0 <= value.AsReal() && value.AsReal() <= 90)) {
    throw std::invalid_argument("수직 기준 0~90° 또는 자동 틸트를 선택하세요.");
  }
  if (phase_ != FlightPhase::kFlying || paused_ || armed_test_) {
    throw std::invalid_argument("수동 비행 중에 틸트 지령을 설정하세요.");
  }
  std::optional<double> tilt_deg;
  if (!value.IsNull()) tilt_deg = value.AsReal();
  if (tilt_deg && (*tilt_deg == 0.0 || *tilt_deg == 90.0) && cruise_requested_ != (*tilt_deg == 90.0)) {
    // The endpoints transfer the speed reference along with the hinge.
    DroneFlight::Action("cruise", *tilt_deg == 90.0);
  }
  kp2_->Controller().request.manual_tilt_deg = tilt_deg;
  Event("tilt_reference", [&](RecordWriter& data) {
    data.Set("time_s", time_s);
    data.Set("degrees", value);
  });
}

void VdtFlight::ArmTest(double time_s) {
  ResetRollout();
  armed_test_ = true;
  metrics_ = {};
  failure_.reset();
  failed_stage_.reset();
  flare_wait_start_s_.reset();
  flare_saw_gust_ = false;
  flare_released_ = false;
  mission_complete_ = false;
  mission_index_ = 0;
  Enter(mission_.route ? TestStage::kDepartWait : TestStage::kClimb, time_s);
}

void VdtFlight::ContinueAt(TestStage stage, std::size_t leg) {
  if (mission_.route && leg >= mission_.waypoints.size()) throw std::out_of_range("no such leg");
  armed_test_ = true;
  mission_index_ = leg;
  if (stage == TestStage::kStep && !metrics_.step) metrics_.step.emplace();
  arrival_transition_ = kp2_->Controller().Transition().Selected(engine::control::TransitionDirection::kReverse);
  Enter(stage, kp2_->TimeS());
}

void VdtFlight::Action(std::string_view action, const Json& value) {
  const double time_s = kp2_->TimeS();
  if (action == "takeoff" && mission_.route) {
    const auto away = [&] {
      const State state = Observe();
      return Hypot(state.north_m, state.east_m) > field_.Site().pad_radius_m.Value();
    };
    if (armed_test_ || away()) throw std::invalid_argument("운항은 출발 패드에서 시작하세요.");
  }
  if (action == "watch") return Watch(value);
  if (action == "tune") {
    kp2_->Controller().Tune(value);
    Event("controller_gains", [&](RecordWriter& data) {
      data.Set("time_s", time_s);
      data.Set("gains", kp2_->Controller().Tuning().gains.ToRecord());
    });
    return;
  }
  if (action == "preset") return ChoosePreset(value);
  if (action == "transition_mode") return ChooseTransition(value, time_s);
  if (action == "tilt") return SetTilt(value, time_s);

  const PilotInput previous_input = controls_;
  DroneFlight::Action(action, value);
  // A key held across the command keeps sending identical packets until release.
  if (action == "land") landing_input_ready_ = IsAtRest(previous_input);
  if (action == "takeoff" && !mission_.IsFree()) {
    ArmTest(time_s);
  } else if (armed_test_ && (action == "land" || action == "return" || action == "cancel_assist" || action == "cruise")) {
    armed_test_ = false;
    Enter(TestStage::kManual, time_s);
  }
}

// ---- a step -------------------------------------------------------------------------------------------------------------

VdtFlight::State VdtFlight::Step(double elapsed_s) {
  unjudged_.reset();
  // Start a scripted experiment from its settled initial condition when the pilot presses takeoff, independently of time
  // spent in the UI.
  if (!mission_.IsFree() && phase_ == FlightPhase::kReady && kp2_->Tick() == 0) return Observe();
  const TestStage stage = stage_;
  const State state = DroneFlight::Step(elapsed_s);
  if (armed_test_ && !paused_) {
    if (stage == TestStage::kStep && stage_ == TestStage::kStep) MeasureStep(state, elapsed_s);
    Judge(state);
  }
  return state;
}

void VdtFlight::MeasureStep(const State& state, double elapsed_s) {
  TestMetrics::StepResponse& response = metrics_.step.value();
  response.peak_climb_mps = MaxOf(response.peak_climb_mps, state.climb_mps);
  response.integrated_abs_error_m += std::fabs(1 - state.climb_mps) * elapsed_s;
  if (state.climb_mps >= 0.9 && !response.rise_90_s) response.rise_90_s = state.time_s - stage_start_s_;
}

void VdtFlight::Judge(const State& state) {
  const Observation& seen = SeenIn(state);
  const bool route = mission_.route;
  const bool cruise_requested = cruise_requested_, live_wind = CanChangeWind();
  // A tripped pack may retain charge. A powerless touchdown within the pad boundary does not complete a powered flight test.
  const bool powered = PackVoltageOf(seen) > 0.0;
  const bool upright = std::fabs(seen.roll_deg) < 90.0 && std::fabs(seen.pitch_deg) < 90.0;
  bool stopped = state.grounded && std::fabs(state.climb_mps) < .25 && Hypot(state.north_mps, state.east_mps) < .4;
  if (route) {
    stopped = stopped && std::ranges::all_of(seen.rates_deg_s, [](double rate) { return std::fabs(rate) < 1.0; });
  }
  const double pad_error_m = route ? ToPad(state).DistanceM() : 0.0;
  const bool at_pad = !route || pad_error_m < 1.0;
  if (upright && powered && route && stage_ == TestStage::kLand && stopped && at_pad) {
    metrics_.landing_pad_error_m = pad_error_m;
    Enter(TestStage::kArriveWait, state.time_s);
  }
  const auto result = [&](const char* outcome, const Fill& details) {
    Event("test_result", [&](RecordWriter& data) {
      data.Set("outcome", outcome);
      if (details) details(data);
      data.Set("time_s", state.time_s);
      data.Set("metrics", metrics_.ToRecord());
    });
  };
  const TestStage last_stage = route ? TestStage::kArriveWait : TestStage::kLand;
  if (upright && powered && stage_ == last_stage && Steady(stopped && at_pad, state.time_s, route ? 10.0 : 1.0)) {
    unjudged_ = {stage_, cruise_requested, live_wind};
    if (route) metrics_.parked_pad_error_m = pad_error_m;
    armed_test_ = false;
    Complete();
    Enter(TestStage::kComplete, state.time_s);
    result("passed", {});
    return;
  }
  const auto in = [this](std::initializer_list<TestStage> stages) { return std::ranges::find(stages, stage_) != stages.end(); };
  const bool failed =
      obstacle_ || !powered || !upright ||
      (state.grounded && !in({TestStage::kDepartWait, TestStage::kClimb, TestStage::kLand, TestStage::kArriveWait})) ||
      (route && state.grounded && in({TestStage::kLand, TestStage::kArriveWait}) && !at_pad) ||
      (stage_ == TestStage::kDepartWait && Hypot(state.north_m, state.east_m) > field_.Site().pad_radius_m.Value()) ||
      (route && phase_ == FlightPhase::kLanding && !in({TestStage::kLand, TestStage::kArriveWait})) ||
      state.time_s - stage_start_s_ > StageTimeoutS();
  if (!failed) return;
  unjudged_ = {stage_, cruise_requested, live_wind};
  armed_test_ = false;
  RequestHover();
  failure_ = FailureOf(state, powered, upright, at_pad);
  failed_stage_ = stage_;
  result("failed", [&](RecordWriter& data) {
    data.Set("reason", NameOf(*failure_));
    data.Set("stage", NameOf(stage_));
  });
  Enter(TestStage::kFailed, state.time_s);
}

// Why the test ends, and how its aircraft goes on.
TestFailure VdtFlight::FailureOf(const State& state, bool powered, bool upright, bool at_pad) {
  const bool route = mission_.route;
  const FlightPhase let_down = state.grounded ? FlightPhase::kReady : FlightPhase::kLanding;
  if (obstacle_) {
    phase_ = FlightPhase::kCollision;
    return TestFailure::kCollision;
  }
  if (!powered || !upright || stage_ == TestStage::kDepartWait) {
    phase_ = let_down;
    if (!powered) return TestFailure::kLowBattery;
    return !upright ? TestFailure::kAttitudeLimit : TestFailure::kDepartureUnstable;
  }
  if (route && (stage_ == TestStage::kLand || stage_ == TestStage::kArriveWait) && state.grounded && !at_pad) {
    phase_ = FlightPhase::kReady;
    return TestFailure::kPadMiss;
  }
  if (route && phase_ == FlightPhase::kLanding && battery_pct_ <= 4) return TestFailure::kLowBattery;
  phase_ = let_down;
  return state.grounded ? TestFailure::kUnexpectedGround : TestFailure::kPhaseTimeout;
}

// ---- the screen ---------------------------------------------------------------------------------------------------------

void VdtFlight::WriteTestState(RecordWriter& mission) const {
  mission.Set("test_phase", NameOf(stage_));
  mission.Set("metrics", metrics_.ToRecord());
  mission.Set("failure_reason", failure_ ? Json(NameOf(*failure_)) : Json());
  mission.Set("failed_stage", failed_stage_ ? Json(NameOf(*failed_stage_)) : Json());
}

void VdtFlight::WriteSnapshot(const State& state, RecordWriter& record) const {
  DroneFlight::WriteSnapshot(state, record);
  record.Open("vdt")->Set("dynamics", dynamics_);
  record.Set("live_wind", CanChangeWind());
  record.Set("wind_target", wind_target_);
  record.Set("wind_turbulence", static_cast<bool>(wind_resolver_));
  WriteTestState(*record.Open("mission"));
}

void VdtFlight::WriteStep(const State& state, RecordWriter& record) const {
  WriteSnapshot(state, record);
  if (!unjudged_) return;
  record.Set("cruise_requested", unjudged_->cruise_requested);
  record.Set("live_wind", unjudged_->live_wind);
}

}  // namespace aerodt::solutions::aam::flight_simulation
