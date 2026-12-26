#pragma once

// One aircraft flown alone: what its flight program is asked, and what the program answers put back on the plan.
//
// flight_simulation.hpp walks a plan at the speeds it asks for. Here the air legs of the same plan are flown by a program of
// its own, with the flight dynamics and the controller of the aircraft. What comes back are the same states, so storage, the
// wire and the display do not change when the engine does. Starting the program is the caller's part.
//
// The two talk in plain numbers, in the north, east, down frame that the physics uses, anchored on the pad the flight leaves
// from. Three things are worth saying plainly about what this does and does not do.
//
// It flies the air, not the ground. Taxiing to a stand and charging at it are no flight dynamics, there are no wheels and there
// is no charger, so those legs stay a walk of the plan. Every state says which of the two it comes from.
//
// The physics decides the motion, the display places the height. The controller follows the points of the plan, and where it is
// along a leg at each instant is its own result. The physics runs over flat ground and cannot know that a hill is there, so its
// own height is kept beside the designed one, and the display adds their difference to the design it has placed on the terrain.
//
// A flown leg takes as long as it takes. The controller does not hit the plan's durations exactly, so the plan is timed again
// to what happened, and that plan is stored with the run. Its energy is the plan's power over the real durations.

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/flight_weather.hpp"
#include "aerodt/engine/simulation/flight_simulation.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_plan.hpp"

namespace aerodt::engine::simulation {

inline constexpr std::string_view kFlownEngine = "native-fastphysics-simpleflight";

inline constexpr double kPhysicsStepS = 0.004;
// How much simulated time a flight may take before it is called a failure rather than a slow flight.
inline constexpr double kTimeoutMargin = 3.0;
inline constexpr double kShortestTimeoutS = 600.0;

// ------------------------------------------------------------------------------------------------ the route that is asked for

// Metres from the pad the flight leaves from.
struct PadOffset {
  double north_m{};
  double east_m{};
  double down_m{};
};

// A point the program flies to, and where in the plan it is, so that a state flown near it can be put back on the right leg.
struct RouteGoal {
  PadOffset place;
  double speed_mps{};
  bool fixed_wing{};
  double capture_m{};        // how near counts as reached
  std::size_t leg{};         // of the plan
  double share_before{};     // how far through the leg the point before this one is
  double share{};            // how far through it this one is
};

// The run of legs that is flown: from the first one off the ground to the last. Everything before and after it is ground.
struct AirBlock {
  std::size_t first_leg{};
  std::size_t last_leg{};

  // Nothing for a plan that stays on the ground.
  [[nodiscard]] static std::optional<AirBlock> Of(std::size_t legs, const std::function<bool(std::size_t leg)>& off_the_ground);
};
[[nodiscard]] AirBlock RequireBlock(const std::optional<AirBlock>& block);  // throws std::invalid_argument for nothing

// The air legs as goals. The heights keep their numbers as designed. Their datums differ (a deck, a height over the ground),
// and only the display has the terrain that tells them apart, so to the physics they are all heights over the pad. That is
// exactly what a flat ground can represent; the difference is what the display puts back.
class AirRoute {
 public:
  AirRoute(const AirBlock& block, const foundation::geodesy::Geodetic& pad);

  // Adds the points of a leg, in the order of the plan. Its first one is the last of the leg before it, so it is not flown to:
  // the aircraft is already standing on it.
  void AddLeg(std::size_t leg, std::span<const foundation::geodesy::Geodetic> points, double speed_mps,
              models::FlightStage stage, bool vertical);

  [[nodiscard]] const AirBlock& Block() const { return block_; }
  [[nodiscard]] const foundation::geodesy::Geodetic& Pad() const { return pad_; }
  [[nodiscard]] double CosLatitude() const { return cos_latitude_; }
  [[nodiscard]] const std::vector<RouteGoal>& Goals() const { return goals_; }
  [[nodiscard]] foundation::geodesy::Geodetic PlaceOf(const PadOffset& offset) const;

 private:
  AirBlock block_;
  foundation::geodesy::Geodetic pad_;
  double cos_latitude_;
  std::vector<RouteGoal> goals_;
};

void RequireGoals(const AirRoute& route);  // throws std::invalid_argument for a route without any

// Throws std::invalid_argument for a plan that has nothing to fly.
[[nodiscard]] AirRoute RouteOf(const models::FlightPlan& plan);

// Which way a taxi points where it ends and where it begins: the heading it is driven with, before any rounding of its points,
// and the direction of those points when it says none. Nothing for a leg that points nowhere.
[[nodiscard]] std::optional<double> HeadingAtEnd(const LegWay& way, std::span<const double> driven_headings_deg);
[[nodiscard]] std::optional<double> HeadingAtStart(const LegWay& way, std::span<const double> driven_headings_deg);

// ------------------------------------------------------------------------------------------------ the text of the request

// How long the program may fly before it is stopped. A steep or long arrival is flown at the bounded descent speed of a
// multirotor, not at the plan's speed on the wing: it gets the time for that, and a pilot that cannot capture its route is
// still found out.
[[nodiscard]] double TimeoutFor(std::span<const RouteGoal> goals, double planned_s);

struct FlightRequest {
  double step_s{kPhysicsStepS};
  double emit_s{1.0 / kDefaultRateHz};  // simulated time between two states of the answer
  double timeout_s{kShortestTimeoutS};
  double initial_yaw_deg{};
  std::optional<double> landing_yaw_deg;
  std::optional<contracts::FlightWeather> weather;

  // For a whole plan: from the heading its taxi ends with to the one the taxi in begins with.
  [[nodiscard]] static FlightRequest For(const models::FlightPlan& plan, const AirRoute& route, double rate_hz);
};

// What the program reads: its settings, the goals, then `run`. Throws std::invalid_argument for a heading that is no number.
[[nodiscard]] std::string RequestText(const FlightRequest& request, std::span<const RouteGoal> goals);

// ------------------------------------------------------------------------------------------------ the answer

// One state of the program.
struct FlownState {
  double time_s{};  // since it took off
  PadOffset place;
  double yaw_deg{};
  double pitch_deg{};
  double roll_deg{};
  double tilt_deg{};
  double wing_share{};  // 0 on the rotors, 1 on the wing
  double speed_mps{};
  bool grounded{};
  std::int64_t goal{};  // the one it is aiming at
  std::optional<double> rotor_radps{};  // a program from before it was reported does not say it
  std::optional<std::array<double, 4>> control_surface_deg{};
  std::shared_ptr<const foundation::records::Json> actuators{};  // measured (`actuator_observation`); most states have none
};

struct FlownRoute {
  struct Ending {
    std::int64_t reached{};  // goals
    std::int64_t total{};
    double elapsed_s{};
  };

  std::vector<FlownState> states;
  std::optional<Ending> ending;
  std::optional<std::string> problem;  // what the program says went wrong
  // Of the air that the weather makes over the pad. Nothing from a program that knows no weather.
  std::optional<double> departure_density_kgpm3;
};

// Refuses a measurement by throwing: communication::external::CheckActuatorObservation.
using ObservationCheck = std::function<void(const foundation::records::Json&)>;

// Reads what the program wrote, line by line. A line that is none of its own is passed over, and so is a state with a number
// nobody can read. Throws std::invalid_argument for an ending or a measurement that cannot be read, and what `check` throws.
[[nodiscard]] FlownRoute ReadAnswer(std::string_view text, const ObservationCheck& check);

// Throws std::invalid_argument, with the text for the user, for an answer that no flight can be made of.
void RequireFlight(const FlownRoute& flown, bool weather_asked);

// ---------------------------------------------------------------------------------------------- flown states, back on the plan

struct RouteStretch {
  std::size_t goal{};  // the goal it leads to
  double share{};      // how far along it, 0 to 1
};

// Which stretch of the planned path a place is on when the aircraft aims at `goal`: the one to that goal, unless it has not yet
// passed the goal before. A goal counts as reached from tens of metres away, so the moment the aircraft starts aiming at the
// next one it is still short of the last. Read from the new goal alone it would jump forward by the capture radius at every
// goal; read from the stretch it is actually on, it does not.
[[nodiscard]] RouteStretch StretchOf(std::span<const RouteGoal> goals, std::size_t goal, const PadOffset& place);

enum class MotorState { kIdle, kShutdown, kOff };
[[nodiscard]] std::string_view NameOf(MotorState state);  // "shutdown"

// What the motors look like on the ground after a flight. An indication for the eye, not a measurement of an actuator.
struct GroundMotors {
  double rotor_radps{};
  MotorState state{MotorState::kOff};
};

// They idle through the taxi in and stop over its last seconds, at the stand. Everywhere else on the ground they are off.
[[nodiscard]] GroundMotors MotorsOnGround(bool taxiing_in, double idle_radps, double leg_remaining_s);

// A state of the flight as it is stored, on the ground or in the air.
struct RecordedState {
  // What the dynamics measured of a state in the air.
  struct Flown {
    std::size_t source{};         // the state of the answer it was made of
    double physics_altitude_m{};  // over a flat ground as high as the pad
    double roll_deg{};
    double wing_share{};
    std::optional<double> rotor_radps{};  // what the propellers really turned at
    bool grounded{};
    double height_error_m{};      // its own height less the designed one
    double planned_altitude_m{};  // the designed height at this point of the leg
  };

  FlightState state;  // in the air its height is the measured one
  // The leg whose stage it goes by. A touchdown that was measured short of the last leg ends that leg all the same.
  std::size_t stage_leg{};
  std::optional<Flown> flown{};  // nothing: the plan was walked
  std::optional<GroundMotors> motors{};
};

// The air legs as they were flown. Battery, distance and height are still open: they are read off the plan that is timed again.
struct FlownAir {
  std::vector<RecordedState> states;    // at least one; the last one is the touchdown
  std::vector<double> leg_durations_s;  // from the first leg of the block to its last
  double duration_s{};
};

// No more states a second than were asked for, and always the last one. The first leg starts at `start_s` of the plan. There
// has to be a state and an ending. Throws std::invalid_argument when the flight did not reach every goal or did not touch down.
[[nodiscard]] FlownAir PlaceOnPlan(const AirRoute& route, const FlownRoute& flown, double start_s, double rate_hz);

// ------------------------------------------------------------------------------------------------ the plan, timed again

// What the clock and the battery need of a leg.
struct LegBudget {
  double duration_s{};
  double power_kw{};  // what the aircraft draws in its stage
  // The last leg: how long a charger is plugged in depends on what the flight really spent.
  bool charge{};
  double passenger_hold_s{};  // the stand is needed at least this long: people get off
};

struct BatteryBudget {
  double capacity_kwh{};
  double charge_power_kw{};
  double start_pct{100.0};
  double target_pct{100.0};  // of the charge
};

struct LegClock {
  double duration_s{};
  double start_s{};
  double end_s{};
  double energy_kwh{};  // below zero: charged
  double battery_start_pct{};
  double battery_end_pct{};
};

struct PlanClock {
  std::vector<LegClock> legs;
  double duration_s{};
  double flight_duration_s{};  // to the start of the charge
  double energy_kwh{};         // without the charge
};

// Time, energy and battery run through the legs from the start of the plan.
[[nodiscard]] PlanClock TimeLegs(std::span<const LegBudget> legs, const BatteryBudget& battery);

// The motors stop over the last seconds of the taxi in.
inline constexpr double kShutdownS = 6.0;

// Before it taxis in, the aircraft turns from the heading it landed with to that of its way, and the motors want their time at
// the end of it. Answers how long the leg takes now.
double AlignTaxiIn(models::GroundMotionProfile& motion, double leg_duration_s, double landed_heading_deg);

// ------------------------------------------------------------------------------------------------ the whole flight

// The states of the whole flight: the taxi out by the plan's clock, the air legs, then the ground from the instant the aircraft
// really got down. `legs` and `duration_s` are those of the plan that was timed again.
[[nodiscard]] std::vector<RecordedState> JoinGround(WalkedLegs& legs, double duration_s, const AirBlock& block, FlownAir air,
                                                    double rate_hz);

struct FlownSummary {
  FlightSummary whole;
  std::size_t flown_states{};
  // Of the air legs.
  double max_physics_altitude_m{};
  double max_rotor_radps{};
  double max_bank_deg{};
  // Of the whole flight.
  double max_tilt_deg{};
};
[[nodiscard]] FlownSummary SummaryOf(std::span<const RecordedState> states);

struct FlownPlan {
  models::FlightPlan plan;  // timed again, because it is the one the states belong to
  std::vector<RecordedState> states{};
  FlownSummary summary{};
};

// Everything after the program has answered, for a plan as models/flight_plan.hpp makes it.
[[nodiscard]] FlownPlan RecordFlight(const models::FlightPlan& plan, const AirRoute& route, const FlownRoute& flown,
                                     double rate_hz = kDefaultRateHz);

}  // namespace aerodt::engine::simulation
