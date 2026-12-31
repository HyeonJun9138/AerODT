#pragma once

// The way of a plan as the maps draw it and as it is flown: along its legs, and where two of them meet round a curve that
// touches both. The curves are those of the route criteria (aerodt/models/route_criteria.hpp), smaller where a leg has no room.
//
// Whatever is asked of the way is asked by the distance along it. Places are metres north, east and up from where the aircraft
// stood at the start, headings radians from north.

#include <cstddef>
#include <span>
#include <vector>

#include "aerodt/solutions/aam/mission/route_pilot.hpp"

namespace aerodt::solutions::aam::mission {

class CurvedRoute {
 public:
  struct Place {
    double along_m{};
    double right_m{};  // how far the aircraft is to the right of the way
    double off_m{};    // and how far from it in any direction
  };
  struct Curve {
    double from_m{};
    double to_m{};
    double radius_m{};  // 0 where the way turns back on the spot
  };

  // A waypoint less than a metre from the one before only changes its height. Throws std::invalid_argument without waypoints.
  explicit CurvedRoute(std::span<const RouteWaypoint> waypoints);

  [[nodiscard]] double LengthM() const { return length_m_; }
  [[nodiscard]] const std::vector<Curve>& Curves() const { return curves_; }
  // Where a waypoint is flown past: at the middle of its curve.
  [[nodiscard]] double WaypointAtM(std::size_t waypoint) const { return passed_at_m_[waypoint]; }
  // Where the way begins to go down to its end: at the last corner, or where the curve round it begins. The end of the way when
  // its last leg does not go down.
  [[nodiscard]] double DescentFromM() const { return descent_from_m_; }

  // The place beside which an aircraft is. It is looked for from the last answer on and not far ahead, so that a way that
  // comes back over itself is followed in its order; farther by what the aircraft has been carried off the way.
  Place Follow(double north_m, double east_m);

  // Before the way and past its end: as at its ends.
  [[nodiscard]] double HeadingAt(double along_m) const;
  [[nodiscard]] double BendAt(double along_m) const;  // radians to the right on every metre
  [[nodiscard]] double UpAt(double along_m) const;
  [[nodiscard]] double SlopeAt(double along_m) const;  // metres up on every metre
  [[nodiscard]] double SpeedAt(double along_m) const;

 private:
  // A straight piece or half a curve. The height changes evenly along a leg and all along a curve.
  struct Part {
    double from_m{};
    double length_m{};
    double north_m{};
    double east_m{};
    double heading{};
    double bend{};
    double up_m{};
    double slope{};
    double speed_mps{};
  };
  struct Beside {
    double along_m{};  // in the part
    double right_m{};
    double distance_m{};
  };

  void Add(double length_m, double bend, double up_from_m, double up_to_m, double speed_mps);
  [[nodiscard]] const Part& PartAt(double along_m) const;
  [[nodiscard]] static Beside BesidePart(const Part& part, double north_m, double east_m);

  std::vector<Part> parts_;
  std::vector<Curve> curves_;
  std::vector<double> passed_at_m_;
  double length_m_{};
  double descent_from_m_{};
  Place last_;
  double north_m_{}, east_m_{}, heading_{};  // where the next part begins
};

}  // namespace aerodt::solutions::aam::mission
