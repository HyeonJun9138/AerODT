#pragma once

// A flight of a KP-2: by hand with the tilt, the wind and the tuning of its controller, or by itself through a test procedure.
//
//   VdtFlight flight(kp2, site, profile, VdtMission::FromRecord(scenario, profile.id), {.flight = {.log = log}});
//   flight.Action("takeoff", {});        // starts the procedure, unless the mission is free flight
//   for (;;) flight.Step(0.04);
//
// The procedures: a conversion to the wing and back, a step of the climb rate, and the route to another pad
// (vdt_flight_route.cpp). Each goes through stages and ends "complete" or "failed" with a reason. A procedure of its own
// overrides RouteCommand and StageTimeoutS: `ProfileFlight` of the vehicle twin is one.

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_set>
#include <utility>
#include <vector>

#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/record_writer.hpp"
#include "aerodt/solutions/aam/flight_simulation/drone_flight.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_route_guidance.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_turn_course.hpp"

namespace aerodt::solutions::aam::flight_simulation {

struct VdtMission {
  std::string id;  // "free", "conversion", "step", "seoul_route"
  bool route{};    // flown from pad to pad
  std::vector<RouteWaypoint> waypoints;

  // The record of a mission may have a course for each aircraft (`aircraft_routes`); this is the one it flies.
  [[nodiscard]] static const foundation::records::Json& RecordFor(const foundation::records::Json& scenario,
                                                                  std::string_view aircraft);
  // Throws std::invalid_argument for a route without waypoints or with a straight leg without length.
  [[nodiscard]] static VdtMission FromRecord(const foundation::records::Json& scenario, std::string_view aircraft);

  [[nodiscard]] bool IsFree() const { return id == "free"; }
  [[nodiscard]] bool HasArcs() const;
};

enum class TestStage {
  kIdle,
  kManual,  // the pilot took over
  kDepartWait,
  kClimb,
  kHover,
  kStep,
  kDepartHover,
  kRotorClimb,
  kConversion,
  kCruise,
  kRouteCruise,
  kRecover,
  kRotorDescent,
  kPadApproach,
  kArrivalHover,
  kLand,
  kArriveWait,
  kComplete,
  kFailed,
};
[[nodiscard]] std::string_view NameOf(TestStage stage);  // "pad_approach"
[[nodiscard]] std::optional<TestStage> TestStageNamed(std::string_view name);

enum class TestFailure {
  kCollision,
  kLowBattery,
  kAttitudeLimit,
  kDepartureUnstable,
  kPadMiss,
  kUnexpectedGround,
  kPhaseTimeout,
  kInsufficientRange,
};
[[nodiscard]] std::string_view NameOf(TestFailure failure);  // "pad_miss"

// What a procedure measured, as far as it has come.
struct TestMetrics {
  struct StepResponse {
    double peak_climb_mps{};
    std::optional<double> rise_90_s;
    double integrated_abs_error_m{};
  };
  struct WingFlight {
    double airspeed_mps{};
    double tilt_deg{};
    double load_fraction{};  // of the weight, on the wing
  };
  std::optional<StepResponse> step;
  std::optional<WingFlight> cruise;
  std::vector<std::pair<std::string_view, double>> route_figures;  // of a procedure of its own, in the order first measured
  std::optional<double> landing_pad_error_m;
  std::optional<double> parked_pad_error_m;

  // The name has to outlive the metrics: a literal.
  void SetRouteFigure(std::string_view name, double value);
  [[nodiscard]] std::optional<double> RouteFigure(std::string_view name) const;

  void WriteTo(foundation::records::RecordWriter& record) const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

struct VdtFlightOptions {
  // What a wind setting of the pilot means for this flight, and how the screen shows it.
  struct ResolvedWind {
    foundation::records::Json shown;
    engine::runtime::Kp2Wind wind;
  };
  using WindResolver = std::function<ResolvedWind(const foundation::records::Json&)>;

  FlightOptions flight{};
  foundation::records::Json dynamics{};      // which engine flies, for the screen
  foundation::records::Json initial_wind{};  // as it is shown; made from the wind of the aircraft where it is null
  WindResolver wind_resolver{};              // none: the pilot sets speed, direction and one of the plain profiles
};

class VdtFlight : public DroneFlight {
 public:
  VdtFlight(std::shared_ptr<engine::runtime::FlownKp2> aircraft, FlightSite site, FlightProfile profile, VdtMission mission,
            VdtFlightOptions options = {});

  void SetInput(const foundation::records::Json& axes) override;
  void Action(std::string_view action, const foundation::records::Json& value) override;
  [[nodiscard]] bool CanChangeWind() const override;
  void ChangeWind(const foundation::records::Json& setting) override;
  State Step(double elapsed_s) override;
  void WriteSnapshot(const State& state, foundation::records::RecordWriter& record) const override;
  // The screen's record at the end of `Step`. In the step that ends a test it shows how the flight went until then, with the
  // verdict.
  void WriteStep(const State& state, foundation::records::RecordWriter& record) const override;

  // The airspeed the controller cruises at, and its deceleration on the way back to the hover, as the active preset sets them.
  [[nodiscard]] double CruiseMps() const;
  [[nodiscard]] double BrakingMps2() const;

  // Tuning presets this flight may fly with besides those of the package.
  void SetExtraPresets(foundation::records::Json::Record presets) { extra_presets_ = std::move(presets); }
  [[nodiscard]] const foundation::records::Json::Record& ExtraPresets() const { return extra_presets_; }
  // Null: no such preset.
  [[nodiscard]] const foundation::records::Json* PresetNamed(std::string_view name) const;
  // Flies with a preset; null goes back to the profile.
  void ApplyTuning(const std::optional<std::string>& name, const foundation::records::Json& preset);

  [[nodiscard]] engine::runtime::FlownKp2& Aircraft() const { return *kp2_; }
  [[nodiscard]] const VdtMission& Mission() const { return mission_; }
  [[nodiscard]] const foundation::records::Json& WindTarget() const { return wind_target_; }
  [[nodiscard]] bool CruiseRequested() const { return cruise_requested_; }
  [[nodiscard]] TestStage Stage() const { return stage_; }
  [[nodiscard]] bool TestRuns() const { return armed_test_; }
  [[nodiscard]] const TestMetrics& Metrics() const { return metrics_; }
  [[nodiscard]] std::optional<TestFailure> Failure() const { return failure_; }
  [[nodiscard]] std::optional<TestStage> FailedStage() const { return failed_stage_; }
  // Lets a procedure run from a later stage and leg, as if the flight had come that far.
  void ContinueAt(TestStage stage, std::size_t leg);

 protected:
  using Observation = engine::runtime::Kp2Observation;
  [[nodiscard]] static const Observation& SeenIn(const State& state) { return static_cast<const Observation&>(*state.report); }

  void RequestHover() override;
  [[nodiscard]] Command Guidance(const State& state) override;
  [[nodiscard]] Command PilotVelocity(const State& state) override;

  // The command of the procedure from pad to pad.
  [[nodiscard]] virtual Command RouteCommand(const State& state);
  // How long the present stage may last before the flight has failed.
  [[nodiscard]] virtual double StageTimeoutS() const { return stage_ == TestStage::kRouteCruise ? 700.0 : 180.0; }

  void Enter(TestStage stage, double time_s);
  // Whether a condition has held for this long.
  [[nodiscard]] bool Steady(bool condition, double now_s, double duration_s);
  [[nodiscard]] LevelOffset ToPad(const State& state) const;
  [[nodiscard]] LegGuidance Leg(const State& state) const;
  [[nodiscard]] double RouteTurn(const State& state, const LegGuidance& leg);

  // The trim of the roll-out as at the start of a test, and what a gust close to the deck changes about it.
  void ResetRollout();
  void WatchRolloutGust(double height_m, double down_mps);

  std::shared_ptr<engine::runtime::FlownKp2> kp2_;
  VdtMission mission_;
  RouteHandling handling_;
  bool turn_course_{};

  // The test that runs or was the last.
  bool armed_test_{};
  TestStage stage_{TestStage::kIdle};
  double stage_start_s_{};
  std::optional<double> stable_since_s_;
  TestMetrics metrics_;
  std::optional<TestFailure> failure_;
  std::optional<TestStage> failed_stage_;
  // Before the verdict of the last step.
  struct Unjudged {
    TestStage stage{};
    bool cruise_requested{};
    bool live_wind{};
  };
  std::optional<Unjudged> unjudged_;

  // The parts of `handling_` that count in the present wind.
  const RouteHandling::TurbulenceFlare* turbulence_flare_{};
  const RouteHandling::VeeringApproach* veering_approach_{};

  // Planned for this arrival when the recovery begins.
  engine::control::TransitionMethod arrival_transition_{engine::control::TransitionMethod::kAuto};
  std::optional<double> arrival_height_m_;
  std::optional<double> arrival_hover_height_m_;
  PacedVelocity route_velocity_;
  PacedTurn route_turn_;

 private:
  // What one command of the route reads again and again.
  struct RouteLook;

  void WriteTestState(foundation::records::RecordWriter& mission) const;
  void ConsiderWind();  // after a change
  void ArmTest(double time_s);

  void Watch(const foundation::records::Json& names);
  void ChoosePreset(const foundation::records::Json& value);
  void RequireSettledFor(const engine::control::TuningPreset* preset);
  void ChooseTransition(const foundation::records::Json& value, double time_s);
  void SetTilt(const foundation::records::Json& value, double time_s);

  [[nodiscard]] Command ProcedureCommand(const State& state);
  // Turned into the wind and held above gusts where the flight does that by itself.
  [[nodiscard]] Command AlignedInWind(const State& state, const Command& command);
  [[nodiscard]] Command FlareInGusts(const State& state, const Command& command, double heading_error_deg);

  void MeasureStep(const State& state, double elapsed_s);
  void Judge(const State& state);
  [[nodiscard]] TestFailure FailureOf(const State& state, bool powered, bool upright, bool at_pad);

  // vdt_flight_route.cpp
  [[nodiscard]] RouteLook LookAlongRoute(const State& state) const;
  [[nodiscard]] double HoverHeading(double heading_deg) const;
  [[nodiscard]] Command Depart(const State& state, const RouteLook& route);
  [[nodiscard]] Command FlyLegs(const State& state, const RouteLook& route);
  [[nodiscard]] std::optional<Command> RunUp(const State& state, const RouteLook& route, const LegGuidance& leg);
  [[nodiscard]] double BrakingDistanceM(const State& state, const RouteLook& route) const;
  void BeginRecovery(const State& state, const RouteLook& route, double height_m);
  struct Arrival;
  [[nodiscard]] Arrival ArrivalAt(const State& state, const RouteLook& route) const;
  [[nodiscard]] Command Recover(const State& state, const RouteLook& route, const Arrival& arrival);
  [[nodiscard]] Command ApproachPad(const State& state, const RouteLook& route, const Arrival& arrival);
  [[nodiscard]] Command Land(const State& state, const RouteLook& route, const Arrival& arrival);

  foundation::records::Json dynamics_;
  VdtFlightOptions::WindResolver wind_resolver_;
  foundation::records::Json wind_target_;
  foundation::records::Json::Record extra_presets_;
  std::unordered_set<std::string_view> signals_;  // names in kp2_->Properties()

  const RouteHandling::TurbulenceFlare::VerticalGust* rollout_gust_{};
  bool landing_input_ready_{};

  // The flare in a veering wind waits for the start of a lull.
  std::optional<double> flare_wait_start_s_;
  bool flare_saw_gust_{};
  bool flare_released_{};
};

}  // namespace aerodt::solutions::aam::flight_simulation
