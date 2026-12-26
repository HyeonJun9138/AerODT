#pragma once

// A flight over the campus that lands on a mark its own camera has found.
//
//   CampusLandingFlight flight(drone, site, profile, scenario, {.course = course, .response = response}, landing_traffic);
//   flight.Action("departure_scan", {});          // the camera looks around
//   flight.Action("visual_landing", observation);  // what it saw, again and again: from here on it decides everything
//   flight.Action("takeoff", {});
//
// The detector behind the camera says what it sees in "visual_landing" records:
//   {armed, hold, time_s, target?: {source: "H" | "V" | "point", north_m, east_m}, target_time_s?}
// `hold` stands for somebody in the way. The flight moves only while the last look is fresh and clear, and comes down only on a
// target that is as fresh. Whatever is missing, late or malformed takes the target away, and a flight without a target climbs
// back to where it last had one and waits.

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/simulation/campus_street_traffic.hpp"
#include "aerodt/solutions/aam/flight_simulation/campus_observation_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// A look older than this no longer counts.
inline constexpr double kObservationMaxAgeS = .55;
// Below this height the mark has left the picture: the descent goes on without it.
inline constexpr double kFinalVisualHeightM = .95;

struct LandingTarget {
  double north_m{};
  double east_m{};
  std::string source;  // the mark it was read from

  [[nodiscard]] double DistanceFrom(double north, double east) const;
};

class CampusLandingFlight : public CampusObservationFlight {
 public:
  enum class VisualPhase {
    kDeparture,
    kCruise,        // along the course, of a flight that comes in high
    kApproachHigh,  // its glide to the look at the marks
    kApproach,
    kReady,  // over the marks, waiting for a target
    kHolding,
    kAligning,
    kDescending,
    kLanded,
    kAborted,
  };

  // The course has a landing. `landing_traffic` are the people around it; the traffic of the options is not asked.
  CampusLandingFlight(std::shared_ptr<engine::contracts::CameraDroneRuntime> runtime, FlightSite site, FlightProfile profile,
                      FlightScenario scenario, CampusFlightOptions options,
                      std::shared_ptr<engine::simulation::CampusLandingTraffic> landing_traffic);

  // There is nothing to fly by hand.
  void SetInput(const foundation::records::Json& axes) override;
  void Action(std::string_view action, const foundation::records::Json& value) override;
  void Close(const std::optional<std::string>& error = std::nullopt, std::string_view status = "completed") override;

 protected:
  [[nodiscard]] Command Guidance(const State& state) override;
  [[nodiscard]] Command PilotVelocity(const State& state) override;
  // The landing moves through its phases as it is asked: its forecast holds the command in hand.
  [[nodiscard]] Command ForecastCommand(const engine::contracts::AircraftState&, ForecastPlace&) const override { return command_; }
  void CheckMission(const State& state) override;
  [[nodiscard]] bool HasActors() const override { return true; }
  void SampleActors(const State& state, std::vector<engine::simulation::StreetActor>& actors) const override;
  void WriteProcedure(const State& state, foundation::records::RecordWriter& record) const override;

 private:
  struct ClimbLimits {
    double climb_mps{1.65};
    double descent_mps{1.0};
  };

  void AcceptVisualLanding(const foundation::records::Json& value);
  // The part after the form was found right: what it throws takes the target away.
  void TakeObservation(const foundation::records::Json& value, bool armed, bool hold);
  void ClearTarget();
  [[nodiscard]] bool OnTheWay() const;  // before the marks are reached
  [[nodiscard]] bool Over() const { return visual_phase_ == VisualPhase::kLanded || visual_phase_ == VisualPhase::kAborted; }
  [[nodiscard]] bool TrafficClear(double time_s) const;
  // Right over the aimed target and too low to see it.
  [[nodiscard]] bool FinalWithoutTarget(const State& state) const;
  [[nodiscard]] const LandingTarget* QualifiedTarget(const State& state) const;

  [[nodiscard]] Command VelocityTo(const State& state, const FieldPoint& place, double speed_mps, ClimbLimits limits,
                                   double heading_deg) const;
  [[nodiscard]] Command VelocityTo(const State& state, const FieldPoint& place, double speed_mps) const {
    return VelocityTo(state, place, speed_mps, ClimbLimits{}, visual_heading_deg_);
  }
  // Nothing once the look at the marks is reached.
  [[nodiscard]] std::optional<Command> HighApproachVelocity(const State& state);
  [[nodiscard]] Command DescendingVelocity(const State& state, const LandingTarget& target) const;

  std::shared_ptr<engine::simulation::CampusLandingTraffic> landing_traffic_;
  CampusLandingSite landing_;
  double visual_height_m_{};
  double visual_heading_deg_{};

  std::optional<double> departure_scan_s_;
  std::optional<double> departure_s_;
  std::optional<double> approach_traffic_s_;
  bool was_airborne_{};
  VisualPhase visual_phase_{VisualPhase::kDeparture};
  bool landing_armed_{};
  bool traffic_hold_{true};
  std::optional<double> observed_s_;
  std::optional<double> target_observed_s_;
  std::optional<LandingTarget> landing_target_;  // the last one seen
  std::optional<LandingTarget> descent_target_;  // the one it comes down on
  std::optional<FieldPoint> hold_reference_;
};

[[nodiscard]] std::string_view NameOf(CampusLandingFlight::VisualPhase phase);  // "approach_high"

}  // namespace aerodt::solutions::aam::flight_simulation
