#pragma once

// A flight plan walked at the speeds it asks for: what the aircraft was at every instant of the flight.
//
// A plan says what a flight would be. Walking it gives the states an aircraft of its own would report, one every tick: where it
// is, how it is pointed, how fast it goes, what its rotors are doing, what is left in the battery. Whatever answers with the
// same states can take its place, as native_flight_engine.hpp does: it flies the air legs with the flight dynamics.
//
// The heights of a plan are designed against a datum, over the ground or over a deck, and only the display knows the terrain.
// So a state says which stretch of which leg it is on: the few points of the plan are placed once, thousands of states by them.

#include <cstddef>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string_view>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/models/flight_mode.hpp"
#include "aerodt/models/flight_plan.hpp"
#include "aerodt/models/ground_motion.hpp"

namespace aerodt::engine::simulation {

inline constexpr int kFlightRecordVersion = 1;
inline constexpr std::string_view kPlanWalkEngine = "kinematic-plan-integrator";

// States a second. Fast enough that a display never has to invent motion between two of them, slow enough that a ten-minute
// flight is a small file.
inline constexpr double kDefaultRateHz = 5.0;
inline constexpr double kLowestRateHz = 1.0;
inline constexpr double kHighestRateHz = 50.0;
void RequireRate(double rate_hz);  // throws std::invalid_argument outside of the two

// ------------------------------------------------------------------------------------------------ the way of a leg

struct LegPlace {
  foundation::geodesy::Geodetic point;  // the height over the datum of the point that the stretch begins with
  std::optional<double> heading_deg;    // nothing where no ground is covered
  std::size_t stretch{};                // from point `stretch` of the leg to the next one
};

// The points of one leg, measured once.
class LegWay {
 public:
  LegWay() = default;
  explicit LegWay(std::vector<foundation::geodesy::Geodetic> points);

  // Where the leg is a share of the way through, 0 to 1. One that covers no ground (a vertical climb, a charge) is walked from
  // point to point instead, so it still rises. Nothing for a leg without points.
  [[nodiscard]] std::optional<LegPlace> At(double share) const;

  // Which way its first stretch points that covers ground.
  [[nodiscard]] std::optional<double> FirstHeading() const;
  [[nodiscard]] double ClimbM() const;  // from its first point to its last

 private:
  std::vector<foundation::geodesy::Geodetic> points_;
  std::vector<double> marks_;  // how far along each point is, or its number when no ground is covered
};

// What the rotors are doing at this tilt. Only a rotor that has all but arrived counts as arrived: this names a measured or a
// planned instant, where models::ModeOf names the mode an aircraft is flown in.
[[nodiscard]] models::FlightMode ModeOfTilt(double tilt_deg);

// ------------------------------------------------------------------------------------------------ the legs of a plan

// What the place, the battery and the distance of a state are read off.
struct WalkedLeg {
  LegWay way;
  models::FlightStage stage{models::FlightStage::kOther};
  double start_s{};
  double end_s{};
  double duration_s{};
  double distance_m{};
  double flown_before_m{};  // by the legs before this one
  double battery_start_pct{};
  double battery_end_pct{};
  std::shared_ptr<const models::GroundMotionProfile> taxi;  // nothing: from one end to the other at one speed
};

// How the aircraft moves along a leg that nobody measures.
struct LegMotion {
  double speed_mps{};
  double pitch_deg{};
  double tilt_start_deg{};
  double tilt_end_deg{};
};

// The nose follows the path: a climbing leg is nose up, a descending one down.
[[nodiscard]] double NosePitch(double climb_m, double distance_m);

// The legs in their order, each one asked for when the flight gets to it: a plan that was stored, or written by hand, may lack
// what no part of this flight needs.
class WalkedLegs {
 public:
  virtual ~WalkedLegs() = default;
  [[nodiscard]] virtual std::size_t Count() const = 0;
  [[nodiscard]] virtual double EndOf(std::size_t leg) = 0;
  [[nodiscard]] virtual const WalkedLeg& At(std::size_t leg) = 0;
  [[nodiscard]] virtual const LegMotion& MotionOf(std::size_t leg) = 0;
};

// Those of a plan as models/flight_plan.hpp makes it. It keeps nothing of the plan but shares the motion of its taxis.
class PlannedLegs final : public WalkedLegs {
 public:
  explicit PlannedLegs(const models::FlightPlan& plan);

  [[nodiscard]] std::size_t Count() const override { return legs_.size(); }
  [[nodiscard]] double EndOf(std::size_t leg) override { return legs_[leg].end_s; }
  [[nodiscard]] const WalkedLeg& At(std::size_t leg) override { return legs_[leg]; }
  [[nodiscard]] const LegMotion& MotionOf(std::size_t leg) override { return motions_[leg]; }

 private:
  std::vector<WalkedLeg> legs_;
  std::vector<LegMotion> motions_;
};

// ------------------------------------------------------------------------------------------------ the states

// The aircraft at one instant, with the digits it is stored with. Its height is over the datum of point `stretch` of its leg.
struct FlightState {
  double time_s{};
  std::size_t leg{};
  double share{};  // how far through the way of the leg
  std::size_t stretch{};
  models::FlightMode mode{models::FlightMode::kMultirotor};
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
  double heading_deg{};
  double pitch_deg{};
  double tilt_deg{};
  double speed_mps{};
  double battery_pct{};
  double distance_done_m{};
};

// A leg without a single point: there is nowhere to be on it.
class LegWithoutWay : public std::invalid_argument {
 public:
  LegWithoutWay() : std::invalid_argument("path: a leg needs points") {}
};

// The aircraft at a second of the flight, which lasts `duration_s`. Where the leg points nowhere, it keeps the heading it had.
// There has to be a leg. Throws LegWithoutWay.
[[nodiscard]] FlightState StateAt(WalkedLegs& legs, double duration_s, double seconds, double last_heading_deg = 0.0);

// What a run amounted to.
struct FlightSummary {
  std::size_t states{};
  double duration_s{};
  double battery_start_pct{};
  double battery_end_pct{};
  double battery_min_pct{};
  double max_altitude_m{};
  double max_speed_mps{};
  double distance_m{};

  void Add(const FlightState& state);  // the next one of the flight; its duration is not touched
};

struct WalkedFlight {
  std::vector<FlightState> states;
  FlightSummary summary;
};

// The whole flight, a state every tick and one at the last instant exactly, so that it ends where it ends rather than a
// fraction of a second short of the stand. There has to be a leg. Throws LegWithoutWay and what RequireRate throws.
[[nodiscard]] WalkedFlight Walk(WalkedLegs& legs, double duration_s, double rate_hz = kDefaultRateHz);
[[nodiscard]] WalkedFlight Walk(const models::FlightPlan& plan, double rate_hz = kDefaultRateHz);

}  // namespace aerodt::engine::simulation
