#pragma once

// The buildings under the VehicleTwin test route, and the heights a flight keeps above them.
//
// Until 2026-12-03 the route's heights were the plan's alone (transition, cruise and arrival
// heights, and a four-degree descent to the arrival height), drawn over a city they did not know:
// a low plan flew through the towers round Jamsil and Yongsan. The buildings come from the V-World
// register near the route (tools/fetch_vehicle_twin_buildings.py writes the file). The flight's
// heights are above the ground the display draws under the aircraft (drone_scene.js
// surfaceOffset), so a building's height is its top.
//
// What a flight keeps:
// - On the wing, kClearanceM above every building within kWingSideM of its track, reached early
//   enough to climb at kClimbSlope and left no faster than the plan's own descent
//   (RouteHeights::SafeAt).
// - On the rotors near the pads (kHoverSideM), the same clearance; over a deck itself, nothing:
//   the deck's own building is the vertiport's and the last metres are a vertical descent onto it.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <unordered_map>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/seoul_site.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// How far either side of the route the file keeps buildings (the route's bend is flown up to 90 m
// inside its corner).
inline constexpr double kCorridorM = 400.0;
// The vertical clearance over a building top, the one the AAM route check warns below
// (route_conflicts.TIGHT_CLEARANCE_M).
inline constexpr double kClearanceM = 30.0;
// How far beside the track a building is cleared: on the wing the span, the turn and the track
// error; on the rotors less.
inline constexpr double kWingSideM = 60.0;
inline constexpr double kHoverSideM = 25.0;
// The climb the plan reserves for a rise. On the wing the aircraft climbs at 0.1 of its speed
// (VdtProfileFlight.wing_climb_mps), but through the conversion at 2 m/s whatever its speed: about
// 0.05 at the full-size aircraft's 40 m/s. With 0.08 it passed the 198 m tower 1.2 km out 8 m over
// its roof.
inline constexpr double kClimbSlope = 0.08;
inline constexpr double kConversionClimbMps = 2.0;
// The spacing of the height profile along the route.
inline constexpr double kHeightStepM = 10.0;
// Round each deck, past its outline, a descent onto it is vertical.
inline constexpr double kDeckMarginM = 10.0;
// The side of a square of the grid the buildings are found by.
inline constexpr double kGridM = 50.0;

// The rise per metre an aircraft can be counted on for: its conversion climb at 0.7 of its cruise
// speed, at most kClimbSlope (0.05 for the full-size aircraft, 0.08 for the small one, which
// converts in a few hundred metres).
[[nodiscard]] double ClimbSlope(double cruise_mps);

// The nearest point of the segment a-b to a place.
struct SegmentPoint {
  double share{};  // of the way from a to b
  double distance_m{};
};
[[nodiscard]] SegmentPoint NearestOnSegment(const GroundPoint& place, const GroundPoint& a, const GroundPoint& b);

// The route's corners from the origin: the line the building file is kept along.
[[nodiscard]] std::vector<GroundPoint> RoutePolyline(std::span<const RouteCorner> corners);

struct Building {
  // Throws std::invalid_argument for a footprint without corners.
  Building(double top_m, std::string name, std::vector<GroundPoint> ring);

  // 0 inside the footprint, else to its nearest wall.
  [[nodiscard]] double Distance(const GroundPoint& place) const;

  double top_m{};
  std::string name;               // often empty
  std::vector<GroundPoint> ring;  // the footprint's corners; the last wall leads back to the first
  GroundPoint low;                // the footprint's extent
  GroundPoint high;
};

// A deck the flight uses, as the display draws it (site_vertiports.js deckDisc).
struct DeckDisc {
  double north_m{};
  double east_m{};
  double radius_m{};

  // Of a vertiport at a place, from the `platform` of its compiled layout.
  [[nodiscard]] static DeckDisc FromPlatform(const GroundPoint& vertiport, const foundation::records::Json& platform);
};

// Where a field's buildings are from.
struct BuildingSource {
  bool missing{false};  // there is no file for the route, and the rest is empty
  std::string source;
  std::string fetched;
  double corridor_m{};
  bool covered{false};  // whether the route lies well inside the strip the file was kept along
};

// The buildings near the route, found by a grid; the decks the flight uses are taken out of it.
class ObstacleField {
 public:
  using BuildingPointer = std::shared_ptr<const Building>;

  // A building that comes nearer to a deck's middle than its radius is the deck's own and is left out.
  explicit ObstacleField(const std::vector<BuildingPointer>& buildings, std::vector<DeckDisc> decks = {},
                         std::optional<BuildingSource> source = std::nullopt);

  // The buildings whose footprint comes within `radius_m` of a place, in the order that decides
  // between equals below (that of a Python set of whole numbers: records::IntegerSet).
  [[nodiscard]] std::vector<BuildingPointer> Near(const GroundPoint& place, double radius_m) const;
  // The tallest building within `radius_m`, the first of equals; null when there is none.
  [[nodiscard]] BuildingPointer Highest(const GroundPoint& place, double radius_m) const;
  // Its top, or 0.
  [[nodiscard]] double TopNear(const GroundPoint& place, double radius_m) const;
  // The building a place at a height is inside, or null.
  [[nodiscard]] BuildingPointer Hit(const GroundPoint& place, double height_m) const;
  [[nodiscard]] bool OnDeck(const GroundPoint& place) const;

  [[nodiscard]] const std::vector<BuildingPointer>& Buildings() const { return buildings_; }
  [[nodiscard]] const std::vector<DeckDisc>& Decks() const { return decks_; }
  [[nodiscard]] const std::optional<BuildingSource>& Source() const { return source_; }
  // How many buildings were a deck's own.
  [[nodiscard]] std::size_t Cleared() const { return cleared_; }

 private:
  struct Square {
    std::int64_t north{};
    std::int64_t east{};
    friend bool operator==(const Square&, const Square&) = default;
  };
  struct SquareHash {
    [[nodiscard]] std::size_t operator()(const Square& square) const;
  };

  std::vector<BuildingPointer> buildings_;
  std::vector<DeckDisc> decks_;
  std::optional<BuildingSource> source_;
  std::size_t cleared_{0};
  std::unordered_map<Square, std::vector<std::int64_t>, SquareHash> grid_;  // the buildings in each square
};

// The buildings a file keeps along one route, about the file's own origin.
struct RouteBuildings {
  double latitude_deg{};
  double longitude_deg{};
  std::vector<Building> buildings;
  std::vector<GroundPoint> line;  // the route they were kept along
  double corridor_m{};            // and how far beside it
  std::string source;
  std::string fetched;

  // Of the document tools/fetch_vehicle_twin_buildings.py writes.
  [[nodiscard]] static RouteBuildings FromRecord(const foundation::records::Json& document);
};

// Where a site's metres count from, and the metres of one degree there.
struct SiteFrame {
  double latitude_deg{};
  double longitude_deg{};
  double north_m_per_deg{};
  double east_m_per_deg{};
};

// A file's buildings for a site. `route` is the site's own RoutePolyline.
[[nodiscard]] ObstacleField RouteField(const RouteBuildings& kept, const SiteFrame& frame, std::span<const GroundPoint> route,
                                       std::vector<DeckDisc> decks);

// How the heights along a track are kept.
struct HeightRules {
  double descent_slope{};  // the plan's own
  double climb_slope{kClimbSlope};
  double side_m{kWingSideM};
  double clearance_m{kClearanceM};
  // Over the last stretch of this length at least the other side is cleared; 0 for no such stretch.
  double approach_length_m{0.0};
  double approach_side_m{kWingSideM};
};

// One of the tallest buildings under a track, and where along it.
struct TallBuilding {
  double height_m{};
  std::int64_t along_m{};
  std::string name;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The heights to keep along one flown ground track (vdt_turn_course.plot_path), by distance along it.
class RouteHeights {
 public:
  struct Station {
    double along_m{};
    ObstacleField::BuildingPointer tallest;  // within the side of the track; null over a deck or open ground
    double floor_m{};      // the clearance over it, or 0
    double safe_m{};       // the floors ahead and behind can be reached from here
    double remaining_m{};  // the highest floor from here to the end
  };

  // Throws std::out_of_range for a track without points.
  RouteHeights(std::shared_ptr<const ObstacleField> field, std::span<const GroundPoint> track, const HeightRules& rules);

  // The place at a distance along the track.
  [[nodiscard]] GroundPoint At(double along_m) const;
  [[nodiscard]] double SafeAt(double along_m) const;
  // The highest safe height between two distances along the track.
  [[nodiscard]] double HighestBetween(double from_m, double to_m) const;
  // The highest floor from here to the end of the track (stations at or after a distance): what a
  // reconversion over the last stretch must keep above.
  [[nodiscard]] double RemainingAt(double along_m) const;
  // The distance along the track nearest a place (searched round `hint_m` when one is given).
  [[nodiscard]] double Project(const GroundPoint& place, std::optional<double> hint_m = std::nullopt,
                               double window_m = 600.0) const;
  // What the setup and the result show: the tallest buildings under the track and where.
  [[nodiscard]] std::vector<TallBuilding> Summary() const;

  [[nodiscard]] const std::shared_ptr<const ObstacleField>& Field() const { return field_; }
  [[nodiscard]] double LengthM() const { return cumulative_m_.back(); }
  // The track without points that repeat the one before them, and the distance to each.
  [[nodiscard]] const std::vector<GroundPoint>& Points() const { return points_; }
  [[nodiscard]] const std::vector<double>& CumulativeM() const { return cumulative_m_; }
  // Evenly spaced from the start of the track to its end.
  [[nodiscard]] const std::vector<Station>& Stations() const { return stations_; }

 private:
  // How many steps between stations a distance along the track is.
  [[nodiscard]] double StepsTo(double along_m) const;

  std::shared_ptr<const ObstacleField> field_;
  std::vector<GroundPoint> points_;
  std::vector<double> cumulative_m_;
  std::vector<Station> stations_;
};

// The height to keep moving on the rotors from a place to a goal (a pad): the highest building
// near the way, the decks excepted.
[[nodiscard]] double HoverFloor(const ObstacleField& field, const GroundPoint& place, const GroundPoint& goal,
                                double side_m = kHoverSideM, double clearance_m = kClearanceM, double step_m = 10.0);

}  // namespace aerodt::solutions::aam::aircraft_analysis
