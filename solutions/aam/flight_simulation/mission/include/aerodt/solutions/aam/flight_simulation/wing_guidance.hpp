#pragma once

// What a flight asks of an air taxi that has a wing, beyond the slow velocities of its sticks: the way to the wing, the hand
// that steers it there, the way home on it, and the long climbs and descents in between. A command is a speed through the air
// along the nose, a climb and a turn; a command without speed holds the aircraft where it is (practice_aircraft.hpp).
//
//   rise    up over whatever stands ahead, before it moves off
//   away    on the wing, or on its way to it: the keys change the speed it holds, not the speed itself
//   lift    straight up or down in the hover, five times as fast as on the sticks. High above the ground only.

#include <array>
#include <memory>
#include <optional>
#include <utility>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/models/vehicle_flight_models.hpp"
#include "aerodt/solutions/aam/flight_simulation/flying_field.hpp"
#include "aerodt/solutions/aam/flight_simulation/mission_catalog.hpp"
#include "aerodt/solutions/aam/flight_simulation/piloted_flight.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// An aircraft slower than this over the ground stands still: a landing goes down.
inline constexpr double kStoppedMps = .35;
// Nearer than this an aircraft goes home on its rotors.
inline constexpr double kWingHomeM = 800.0;

class WingGuidance {
 public:
  using State = engine::contracts::VelocityState;
  using Command = engine::contracts::VelocityCommand;
  enum class Stage { kOff, kRise, kAway, kLift };

  WingGuidance(const models::HandCruise& figures, std::shared_ptr<engine::contracts::VelocityRuntime> aircraft, double reach_m,
               double ceiling_m)
      : figures_(figures), aircraft_(std::move(aircraft)), reach_m_(reach_m), ceiling_m_(ceiling_m) {}

  [[nodiscard]] Stage Now() const { return stage_; }
  // It climbs or sinks on upright rotors, or comes to rest after that: no change to the wing for whoever looks on.
  [[nodiscard]] bool Upright() const { return upright_; }
  // Something ahead stands so high that it climbs by itself to pass over it.
  [[nodiscard]] bool ClimbsOver() const { return climbs_over_; }
  // Something on its way stands higher than it may fly or can climb, so near that it has to come back to the rotors now.
  [[nodiscard]] bool ClosedAhead() const { return closed_ahead_; }
  // The gusts of this wind take more from its wing than it can fly ahead of them.
  [[nodiscard]] bool TooGusty() const { return LeastSpeedMps() > figures_.fastest_mps; }
  // Along the way the nose points. Throws std::invalid_argument when something there stands higher than the flight may go, and in
  // a wind that is too gusty.
  void Leave(const State& state, const FlyingField& field);
  // The highest thing, ground or roof, that it may meet on its way home from here.
  [[nodiscard]] double HighestOnTheWayHomeM(const State& state, const FlyingField& field) const;
  // Home from here, at this height or above.
  void LeaveForHome(const State& state, double altitude_m);
  // Back to the rotors. The aircraft needs some time and way for it.
  void Stop();
  // The climb with which it still passes over what stands on that way. Nothing when it is high enough, and at any other time.
  [[nodiscard]] std::optional<double> ClimbOnTheWayBack(const State& state, const FlyingField& field);

  // By hand.
  [[nodiscard]] Command Steer(const State& state, const PilotInput& input, const ModeLimits& limits, const FlyingField& field);
  // Towards the pad. True once it has to come back to the rotors to stop there.
  [[nodiscard]] bool NearHome(const State& state) const;
  [[nodiscard]] Command SteerHome(const State& state, const FlyingField& field);
  // How it turns its nose or its tail into a strong wind: its rotors have little to give against one from the side. 0 in others.
  [[nodiscard]] double TurnToTheWindDegS(const State& state);
  // The last metres to the middle of the pad, or of another place, on the rotors, at the height it has. Within this distance it
  // learns the wind.
  static constexpr double kOverThePadM = 12.0;
  [[nodiscard]] Command CloseIn(const State& state, const PlanPoint& place = {});
  // Straight down towards a landing. Nothing once the sticks do for the rest.
  [[nodiscard]] std::optional<Command> Sink(const State& state, const FlyingField& field);
  // The same for a hand that only climbs or sinks, and turns. Nothing while it does anything else.
  [[nodiscard]] std::optional<Command> Lift(const State& state, const PilotInput& input, const ModeLimits& limits,
                                            const FlyingField& field);

  // What it flies over the ground until it hovers when it is called back now.
  [[nodiscard]] double StoppingWayM(const State& state) const;
  // The speed through the air it holds or is on its way to.
  [[nodiscard]] double SpeedGoalMps() const { return speed_goal_mps_; }

 private:
  void Begin(Stage stage);
  // How high it has to rise to pass over the ground and the roofs ahead, looked up again once the nose has turned.
  void LookAhead(const State& state, const FlyingField& field);
  // The least height from which it can still climb over the ground and the roofs on so many metres of its way, and whether
  // something there is higher than it may fly or too steep for it, so near that it has to stop now.
  struct Ahead {
    double least_height_m{};
    bool too_high{};
    bool too_steep{};
  };
  // On and on along its turn, in this turn until it points home, or where its nose points.
  enum class Way { kByHand, kHome, kNose };
  [[nodiscard]] Ahead Look(const State& state, double turn_rad_s, double as_far_as_m, const FlyingField& field,
                           Way way = Way::kByHand, double turned_deg = 0.0) const;
  [[nodiscard]] double LeastHeightM(const State& state, double turn_deg_s, const FlyingField& field);
  [[nodiscard]] double LeastHeightHomeM(const State& state, double turn_deg_s, const FlyingField& field);
  // Through the air, so that its wing still carries it when the strongest gust of this wind has come from behind.
  [[nodiscard]] double LeastSpeedMps() const;
  [[nodiscard]] double SlowestMps() const;
  // What it speeds up to by itself.
  [[nodiscard]] double UsualMps() const;
  [[nodiscard]] double Towards(double altitude_m, double wanted_m) const;
  [[nodiscard]] engine::contracts::WindVelocity Wind() const;
  [[nodiscard]] double AirSpeedOf(const State& state) const;
  [[nodiscard]] double MostTurnDegS(const State& state) const;
  [[nodiscard]] double GustMps() const;
  // Towards a heading that is so far off, and to a stop there: one that turns on for a while is asked to stop before.
  [[nodiscard]] double TurnTowardsDegS(const State& state, double error_deg, double most_deg_s);
  // High enough and with its nose so far off the way: it waits as long as that comes nearer.
  [[nodiscard]] bool ComesNearer(double off_deg, bool high_enough, double time_s);
  // This climb as far as the ceiling and the least height above the ground and the start allow.
  [[nodiscard]] double Within(double climb_mps, const State& state, const FlyingField& field) const;

  models::HandCruise figures_;
  std::shared_ptr<engine::contracts::VelocityRuntime> aircraft_;
  double reach_m_{};
  double ceiling_m_{};
  Stage stage_{Stage::kOff};
  bool upright_{};
  bool climbs_over_{};
  bool closed_ahead_{};
  bool turn_waits_{};  // the slope it would turn towards is too steep from this height
  double least_height_m_{};
  double looked_ahead_at_s_{};
  double rise_to_m_{};
  double looked_at_deg_{};
  double speed_goal_mps_{};
  double steered_at_s_{};
  bool risen_{};          // high enough to go
  double nearest_deg_{};  // that its nose has come to the way it is to go since then, and when
  double nearer_at_s_{};
  double turned_by_hand_at_s_{};
  double turning_deg_s_{};  // how fast its nose turns, as seen from this heading at this time
  double turning_from_deg_{};
  double turning_at_s_{};
  std::array<double, 2> against_wind_mps_{};  // north and east
};

}  // namespace aerodt::solutions::aam::flight_simulation
