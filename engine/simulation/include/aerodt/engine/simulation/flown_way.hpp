#pragma once

// The ways of several aircraft through the same air, second by second, and whether two of them come too close.
//
// Each way is the one its pilot says it will fly (contracts::PilotSeat::FlownWay). A forecast is never exact: the times of two
// ways may be shifted against each other by some seconds, and by more the farther ahead.

#include <array>
#include <cstddef>
#include <limits>
#include <memory>
#include <optional>
#include <span>
#include <vector>

#include "aerodt/engine/contracts/pilot_seat.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::engine::simulation {

struct AirLimits {
  double horizontal_m{};
  double vertical_m{};
  double slack_s{};         // by which the times of two ways may be wrong against each other
  double slack_growth{};    // and by how much more for every second ahead
  double horizon_s{600.0};  // most flights are at their destination by then
  double follows_on_s{};    // whoever is in the way at that time is followed on for so long, until it is out of it
};

// When the second of two movements may begin, counted from the beginning of the first, so that the two never come too close.
struct TurnGap {
  double until_s{std::numeric_limits<double>::infinity()};  // up to then: it is ahead of the first
  double from_s{-std::numeric_limits<double>::infinity()};  // or from then on: it follows the first
  double meets_s{std::numeric_limits<double>::infinity()};  // when they come too close first, if both begin now

  [[nodiscard]] bool InTheWay() const { return until_s < 0.0 && from_s > 0.0; }  // it may not begin now
};

// Where a place lies, seen from the beginning of a way.
struct OnTheWay {
  double ahead_m{};               // along the way
  double beside_m{};              // to its side
  std::array<double, 2> heads{};  // north and east: the direction of the way there
};

// A move to the right side of the corridor until then, and back again. It is `now_m` to the right already, and its way as
// foreseen leads back from there within `back_s`.
struct RightSide {
  double right_m{};
  double until_s{};
  double now_m{};
  double back_s{std::numeric_limits<double>::infinity()};
};
inline constexpr double kMovesOverMps = 2.0;  // as its pilot does (route_pilot.cpp)

class FlownWay {
 public:
  // `origin`: the same for all ways that are compared. `stays`: it is at the end of its way for as long as anybody looks ahead.
  FlownWay(std::span<const contracts::FlownPlace> path, const foundation::geodesy::Geodetic& origin, bool stays);

  [[nodiscard]] double LastsFor() const { return lasts_s_; }  // seconds until it is at the end
  [[nodiscard]] double FasterFor(double speed_mps) const;     // seconds until it is slower than that for the first time
  [[nodiscard]] double MeanSpeed(double seconds) const;       // over the ground, from now until then or until it is at the end
  [[nodiscard]] std::array<double, 2> VelocityAt(double at_s) const;  // north and east, 0 where it stands or has ended
  // North, east and up from the common origin. Nothing: it is gone by then.
  [[nodiscard]] std::optional<std::array<double, 3>> PlaceAt(double at_s) const;
  // The place so far on along the way, for somebody who has left its beginning a moment ago and is at `here` now.
  [[nodiscard]] foundation::geodesy::Geodetic PlaceAfter(double distance_m, const foundation::geodesy::Geodetic& here,
                                                         const foundation::geodesy::Geodetic& origin) const;
  // Where the way comes past a place first, no farther ahead and to its side than that. Nothing: it does not.
  [[nodiscard]] std::optional<OnTheWay> Passes(const foundation::geodesy::Geodetic& place,
                                               const foundation::geodesy::Geodetic& origin, double within_m,
                                               double beside_m) const;
  [[nodiscard]] FlownWay After(double seconds) const;  // the same way, when it stands where it is for so long before
  // The same way, flown so much more slowly at first that it is behind by `loses_s` from then on.
  [[nodiscard]] FlownWay Slower(double loses_s, double until_s) const;
  [[nodiscard]] FlownWay Until(double seconds) const;  // the same way up to then, and from then on it stays there
  [[nodiscard]] FlownWay ToTheRight(const RightSide& moves) const;  // the same way with such a move

 private:
  struct Place {
    double north_m{};
    double east_m{};
    double up_m{};
  };
  struct Stretch {  // of the way, to pass over those that are far apart
    Place low;
    Place high;
  };
  [[nodiscard]] static Place From(const foundation::geodesy::Geodetic& origin, const foundation::geodesy::Geodetic& at);
  [[nodiscard]] const Place* At(std::ptrdiff_t step) const;  // null: it is gone by then
  void MeasureStretches();

  std::vector<Place> places_;  // every other second; the last one is the end of the way
  std::vector<Stretch> stretches_;
  double lasts_s_{};
  bool stays_{};

  friend double MeetsIn(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
  friend double NearnessOf(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
  friend double ApartFrom(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
  friend double WayToLane(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
  friend TurnGap GapBetween(const FlownWay& first, const FlownWay& second, const AirLimits& limits, bool with_stays);
};
using FlownWayPtr = std::shared_ptr<const FlownWay>;

// The seconds until they come too close when both begin now; infinite: they never do.
[[nodiscard]] double MeetsIn(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
// How near they come to each other, and for how long, when both begin now: 0 as long as they keep the limits. A pass right
// through the place of the other counts as much as half a minute beside it at half the limits.
[[nodiscard]] double NearnessOf(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
// Whether the first can come past the other one beside it where they meet, and until it is that far past: the other one stands
// there or as good as, comes the other way or is slower on the same way. In a bend one of them would cut across.
[[nodiscard]] bool PassesAlong(const FlownWay& own, const FlownWay& other, double meets_s, double past_m);
// How far apart the two are where they pass each other at about the same height. Infinite: they do not.
[[nodiscard]] double ApartFrom(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
// How far it still is along its way to where the other one comes by, whenever that is. Infinite: their ways do not come together.
[[nodiscard]] double WayToLane(const FlownWay& own, const FlownWay& other, const AirLimits& limits);
// `with_stays`: false when nobody asks what they do at the end of their ways.
[[nodiscard]] TurnGap GapBetween(const FlownWay& first, const FlownWay& second, const AirLimits& limits, bool with_stays = true);

}  // namespace aerodt::engine::simulation
