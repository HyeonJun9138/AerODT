#pragma once

// What a way through the air has to look like for every aircraft of the fleet to fly it on its wing.
//
// A tiltrotor turns its rotors forward while it climbs away from the pad and back again before it comes to the next one.
// Between the two it turns only as tightly as its wing carries it. So every place where the way turns is flown along a curve
// that touches the leg before it and the leg after it, and both legs have to be long enough for that. The numbers are set by
// the aircraft that needs most room (KP-2A: 46.8 m/s and 2.0 m/s² sideways) with 12 m/s of wind from behind;
// docs/adr/20261229_route_criteria.md has the flights they were found with.
//
// The same rules choose the way over a network (RouteNetwork::AirPath), lay the curves of a flight plan (flight_plan.hpp) and
// check a drawn network (route_design.hpp). The maps draw the same curves (visualization/web/route_curves.js).

#include <cstddef>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::models {

inline constexpr double kClimbEndM = 800.0;        // from the takeoff pad: the climb is over, the aircraft is on its wing
inline constexpr double kCruiseEndM = 800.0;       // before the landing pad: the rotors begin to turn up again
inline constexpr double kShortestRestM = 200.0;    // of a leg that is cut there; a shorter one is climbed to its end
inline constexpr double kBesidePadM = 2500.0;      // from a corner so near a pad nobody gets onto its wing and off again in time
inline constexpr double kTurnRadiusM = 2000.0;     // of the curve that is flown at a place
inline constexpr double kSharpestTurnDeg = 120.0;  // of one curve; a sharper one would begin many kilometres before its place
inline constexpr double kCornerDeg = 40.0;         // so much the pilot rounds off by itself; along a larger curve lie places

// How much the curve at a place takes of the leg before it and of the leg after it.
[[nodiscard]] double CurveReachM(double turn_deg);
// The turn from one leg to the next, 0 to 180 degrees whichever way it goes.
[[nodiscard]] double TurnDeg(double arriving_deg, double leaving_deg);

enum class RouteRule {
  kTurn,       // a place turns by more than kSharpestTurnDeg
  kSpacing,    // two places that turn are too near each other for their curves
  kDeparture,  // the first turn is too near the takeoff pad
  kArrival,    // the last turn is too near the landing pad
};
[[nodiscard]] std::string_view NameOf(RouteRule rule);  // "turn"

// Where some aircraft can not stay on its wing.
struct RouteProblem {
  RouteRule rule{RouteRule::kTurn};
  std::size_t place{};  // the place that turns; of a leg that is too short the one at its end
  double value{};       // degrees of the turn, metres of the leg
  double limit{};       // what it may be at most, or has to be at least
};

// Goes along a way leg by leg: the same for a finished way and for one that is still being looked for.
class RouteTrace {
 public:
  explicit RouteTrace(bool from_pad);

  // Flies the next leg to a waypoint and turns there. Gives what is outside the criteria: at most the leg and the turn.
  struct Found {
    std::optional<RouteProblem> leg;
    std::optional<RouteProblem> turn;
    [[nodiscard]] int Count() const { return (leg ? 1 : 0) + (turn ? 1 : 0); }
  };
  [[nodiscard]] Found Fly(double length_m, double turn_deg);
  // Flies the last leg, to the landing pad.
  [[nodiscard]] std::optional<RouteProblem> Land(double length_m);

 private:
  std::size_t place_{};  // the one flown from
  double clear_m_{};     // flown since the last curve, or since the end of the climb; below zero while that is still ahead
  double reach_m_{};     // what the curve at the last place takes of the leg that begins there
  bool from_pad_{};      // no turn yet since the takeoff pad
  bool turned_{};
};

// Everything outside the criteria on a way from pad to pad, in the order it is flown.
[[nodiscard]] std::vector<RouteProblem> RouteProblems(std::span<const foundation::geodesy::Geodetic> places);

// The places that take the turn from `before` over `corner` to `after` along its curve, none of them turning by more than 30
// degrees. Nothing when the legs are too short for it, the turn is sharper than any curve, or the pilot rounds it off by itself.
// `reach_before_m` and `reach_after_m` are what the curves at the two neighbours take of the same legs.
[[nodiscard]] std::vector<foundation::geodesy::Geodetic> CurveAround(const foundation::geodesy::Geodetic& before,
                                                                     const foundation::geodesy::Geodetic& corner,
                                                                     const foundation::geodesy::Geodetic& after,
                                                                     double reach_before_m = 0.0, double reach_after_m = 0.0);

// The same for every place of a way: the places of its curve, or nothing where it is flown over as it is.
[[nodiscard]] std::vector<std::vector<foundation::geodesy::Geodetic>> CurvesAlong(
    std::span<const foundation::geodesy::Geodetic> places);
// By how much the way over the places of a curve is shorter than the one over its corner.
[[nodiscard]] double CurveSavesM(double turn_deg);

// How a way from pad to pad turns at a place. Nothing turns at the two pads.
struct RouteTurn {
  double turn_deg{};
  double saves_m{};     // where it is flown along the places of a curve
  bool is_corner{};     // more than the pilot rounds off by itself, and no curve: only a slow aircraft gets around it
};
// The curves lie on what is cruised of the way: none of them begins before the climb is over, or ends after the cruise.
[[nodiscard]] std::vector<RouteTurn> TurnsAlong(std::span<const foundation::geodesy::Geodetic> places);

// Where the climb of a first leg ends, or the cruise of a last one: the share of the leg from its pad. Nothing when the leg is
// too short to be cut; then the stage goes on to its end. With a corner there it takes longer to get onto the wing and off it
// again than to fly on slowly, up to kBesidePadM.
[[nodiscard]] std::optional<double> ShareOffPad(double leg_m, double end_m, bool to_corner = false);

// The link that leaves the takeoff pad and the one that comes to the landing pad, by what is flown on them. `turns` are those
// of the way (TurnsAlong), which has a place between its pads.
struct TerminalLinks {
  double climb_m{};
  double after_climb_m{};      // cruised
  double before_approach_m{};  // cruised
  double approach_m{};
};
[[nodiscard]] TerminalLinks CutTerminalLinks(double first_link_m, double last_link_m, std::span<const RouteTurn> turns);

}  // namespace aerodt::models
