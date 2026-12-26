#pragma once

// Clock-driven civilian street actors for the simulator's two camera renderers: where every car, bus, walker, dog, bird
// and drone of the campus is at a time of a flight. Once it is built, the traffic is a pure function of that time, with one
// exception: the column on the shore lane stands while an aircraft is low over its launch point (CampusStreetTraffic::Follow).

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/simulation/street_actor_motion.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

// ---- one row ----

// Somebody at one moment, in metres from where the flight lifts off.
struct StreetActor {
  std::string_view id{};  // belongs to the traffic that gave the row
  StreetActorKind kind{};
  std::string_view species{};  // of a bird: gull, sparrow, pigeon, crow, or empty
  int marker_id{};             // of a drone, counted from one
  GroundPoint place{};
  double height_m{};
  double heading_deg{};
  std::optional<double> phase_rad{};  // of its steps, its wheels or its wings
  std::optional<double> travel_m{};   // how far it has come
  bool place_first{};                 // its record names the place before the kind (the crossings of CampusLandingTraffic)
};

enum class StreetActorField { kId, kKind, kSpecies, kMarkerId, kNorth, kEast, kHeight, kHeading, kPhase, kTravel };
inline constexpr std::array<std::string_view, 10> kStreetActorFields{"id",        "kind",    "species",  "marker_id",
                                                                     "north_m",   "east_m",  "height_m", "heading_deg",
                                                                     "phase_rad", "travel_m"};

// Calls `visit(field, value)` for every field a row has, in the order of its record. A value is a text, an int or a double.
template <typename Visitor>
void ForEachField(const StreetActor& actor, Visitor&& visit) {
  using Field = StreetActorField;
  const auto visit_place = [&] {
    visit(Field::kNorth, actor.place.north_m);
    visit(Field::kEast, actor.place.east_m);
    visit(Field::kHeight, actor.height_m);
    visit(Field::kHeading, actor.heading_deg);
  };
  visit(Field::kId, actor.id);
  if (actor.place_first) visit_place();
  visit(Field::kKind, NameOf(actor.kind));
  if (!actor.species.empty()) visit(Field::kSpecies, actor.species);
  if (actor.marker_id != 0) visit(Field::kMarkerId, actor.marker_id);
  if (!actor.place_first) visit_place();
  if (actor.phase_rad) visit(Field::kPhase, *actor.phase_rad);
  if (actor.travel_m) visit(Field::kTravel, *actor.travel_m);
}

// ---- the lanes of a street ----

// A street's line with each sharp corner (a bend of more than `sharp_rad`) cut into two gentler ones, `reach_m` metres
// (at most a third of each side) before and after it. A long vehicle turning at one point swept the other lane.
inline constexpr double kSharpBendRad = foundation::numeric::kPi / 4;
inline constexpr double kCornerReachM = 6.0;
[[nodiscard]] std::vector<GroundPoint> CutCorners(std::span<const GroundPoint> points, double sharp_rad = kSharpBendRad,
                                                  double reach_m = kCornerReachM);

// A street's line with a vertex `reach_m` metres along it from each end, where its lanes begin to open into the turn at that
// end (StreetCircuit, `turn_lane_m`), unless one is already within a metre of there.
[[nodiscard]] std::vector<GroundPoint> MarkEnds(std::vector<GroundPoint> points, double reach_m);

// Two offset lanes joined by semicircular turns at the ends of an open way.
class StreetCircuit : public ClosedLane {
 public:
  // Metres before each end over which a lane with a turn of its own (`turn_lane_m`) opens into it.
  static constexpr double kOpeningM = 16.0;

  // `way` is the middle of the street, `lane_m` how far the lane is from it and `turn_lane_m` how far in its turns.
  StreetCircuit(std::span<const GroundPoint> way, GroundPoint launch, double lane_m,
                std::optional<double> turn_lane_m = std::nullopt);

  // Points of the street's line. The circuit passes each of them twice.
  [[nodiscard]] std::size_t Vertices() const { return vertices_; }
  // How far along the circuit it passes one of them, on its way out or returning. A negative index counts from the end.
  [[nodiscard]] double AtVertex(std::int64_t index, bool returning) const;

 private:
  struct Line {
    std::vector<GroundPoint> points;
    std::size_t vertices{};
  };
  static Line Draw(std::span<const GroundPoint> way, GroundPoint launch, double lane_m, std::optional<double> turn_lane_m);
  explicit StreetCircuit(Line line);

  std::size_t vertices_;
};

// ---- drones ----

// One aircraft of CampusAirTraffic: initial chainage, signed speed, height above launch and lateral offset.
struct AirProfile {
  double start_m{};
  double speed_mps{};
  double height_m{};
  double side_m{};
};

// Civilian aircraft on independent paths along the mapped course.
class CampusAirTraffic {
 public:
  // The aircraft of the block's course, and those of the lakeside one, spread over its length.
  [[nodiscard]] static std::vector<AirProfile> BlockProfiles();
  [[nodiscard]] static std::vector<AirProfile> LakesideProfiles(double course_m);

  // `points` lead back to the first one and `chainage_m` is how far along the course each of them is; std::invalid_argument
  // for any other course.
  CampusAirTraffic(std::span<const GroundPoint> points, std::vector<double> chainage_m, std::span<const AirProfile> profiles);

  void Sample(double time_s, std::vector<StreetActor>& actors) const;  // adds its rows to the list

 private:
  struct Aircraft {
    std::string id{};
    AirProfile profile{};
    std::vector<GroundPoint> path{};
  };
  std::vector<double> chainage_m_;
  std::vector<Aircraft> fleet_;
};

// ---- the streets of the campus ----

// The part of the campus map the traffic needs.
enum class WayKind { kRoad, kAvenue, kWalk, kOther };  // nobody moves on the other ones: steps, trails, plazas ...
[[nodiscard]] WayKind WayKindOf(std::string_view name);
struct CampusWay {
  WayKind kind{WayKind::kOther};
  std::string osm{};  // its name in OpenStreetMap, such as way/367251080
  double width_m{};
  std::vector<GroundPoint> points{};
};
struct ParkingShuttle {  // the bus that passes the parking bays by the lake
  std::vector<GroundPoint> points{};
  double lane_offset_m{};
  double speed_mps{};
  double initial_time_s{};
};
struct CampusStreets {
  std::vector<CampusWay> ways{};
  std::optional<ParkingShuttle> parking_shuttle{};
};
// Whether anybody moves on a way: a road, an avenue or a walk of 45 m and more. Looks at its kind and its points only.
[[nodiscard]] bool HasRoadUsers(const CampusWay& way);
// The ways from which the shore traffic of the lakeside course and of the landing route is laid out.
inline constexpr std::string_view kLakesideShoreWay = "way/367251088";
inline constexpr std::string_view kLandingShoreWay = "way/367251080";

// Which of the campus's scenes is played. Without any of them the whole block has its ordinary road users.
struct StreetScene {
  bool crossings{};      // busy: walking groups, and road users timed to cross in the camera's view
  bool lakeside{};       // only the road along the lake
  bool parking_pass{};   // with the parking shuttle; only by the lake
  bool landing_route{};  // the shore street of the landing route instead of the lakeside road
};

// Somebody on a lane.
struct StreetTraveller {
  std::string id{};
  StreetActorKind kind{};
  std::shared_ptr<const StreetCircuit> lane{};
  double speed_mps{};
  double offset_m{};    // where on the lane it is at time zero, at that speed
  double side_m{};      // how far beside the lane it walks
  double crossing_s{};  // when it takes part in a staged crossing; zero for everybody else
  // The one that brakes for bends and stops goes by a motion instead of its speed and offset.
  std::shared_ptr<const StreetMotion> motion{};
  double clock_s{};      // how far its clock is ahead of the flight's
  double gap_m{};        // how far from there it is: behind a leader the gap is negative
  bool held{};           // stands with the column at the launch point (CampusStreetTraffic::ColumnTime)
  std::string dog_id{};  // of the dog it walks; empty without one
};

// Half the size of each vehicle of the shore column (the drawn models), for the gap at the launch point.
struct VehicleHalfSize {
  StreetActorKind kind{};
  double length_m{};
  double width_m{};
};
inline constexpr std::array<VehicleHalfSize, 3> kVehicleHalfSizes{
    {{StreetActorKind::kCar, 2.3, .95}, {StreetActorKind::kVan, 2.7, 1.05}, {StreetActorKind::kBus, 6.1, 1.3}}};

class CampusStreetTraffic {
 public:
  // The lakeside course begins on the shore lane itself (0.5 m from the lane's middle) and the aircraft lifts off
  // there, once its cameras are connected (2.4 s after the start in one recorded flight, 4.2 s in another), and
  // takes 2.7 s from the ground to a bus's roof. The column on that lane therefore stands with the launch point in
  // the widest gap between two of its vehicles while a flight reports its aircraft still under `kClearM` over the
  // launch point (`Follow`), at least `kHoldS` from the start (all that a flight that reports nothing gets), then
  // comes up to speed in `kRampS` (a bus's 1.1 m/s² from 4.5 m/s). Without it the busy column ran a car over the
  // aircraft on the ground and another through it at 1.3 m (2026-12-12).
  static constexpr double kHoldS = 5.0;
  static constexpr double kRampS = 4.0;
  static constexpr double kClearM = 4.0;
  // How far a bus's corners reach outside its lane on the lakeside vehicles' 8 m turn: a 12.2 m by 2.55 m body
  // on that circle reaches sqrt(9.275^2 + 6.1^2) = 11.1 m from its centre, 1.83 m past its outer side.
  static constexpr double kSwingM = 2.0;

  // Throws std::invalid_argument when the map lacks the shore way or the shuttle a scene needs.
  CampusStreetTraffic(const CampusStreets& streets, GroundPoint launch, std::shared_ptr<const CampusAirTraffic> aircraft,
                      const StreetScene& scene);

  // Everybody at a time of the flight, always the same ones in the same order.
  [[nodiscard]] std::vector<StreetActor> Sample(double time_s) const;

  // Where a flight's aircraft is, before the road users of its moment are asked for: while it is low over the launch
  // point the held column keeps standing.
  void Follow(double time_s, GroundPoint aircraft, double altitude_m);
  // The held column's own clock: standing until it is released, then up to speed over `kRampS`.
  [[nodiscard]] double ColumnTime(double time_s) const;
  [[nodiscard]] double ReleaseTime() const { return release_s_; }
  [[nodiscard]] bool HoldsColumn() const { return holds_column_; }

  [[nodiscard]] const std::vector<StreetTraveller>& Travellers() const { return travellers_; }

 private:
  struct BlockBird {
    std::string id{};
    std::int64_t way{};
    GroundPoint centre{};
  };
  struct ShoreFlock {
    std::vector<std::string> ids{};
    GroundPoint centre{};
    double bearing_rad{};
  };

  void AddBlock(const CampusStreets& streets, GroundPoint launch, bool crossings);
  void AddCrossing(const CampusWay& way, GroundPoint launch, int vertex, double arrival_s);
  void AddWalkingGroups();
  void AddShore(const CampusStreets& streets, GroundPoint launch, bool busy, bool landing_route);
  void AddShuttle(const ParkingShuttle& shuttle, GroundPoint launch);
  void HoldAtLaunch(const StreetCircuit& road, const StreetMotion& convoy, std::span<StreetTraveller> column);
  StreetTraveller& Add(std::string id, StreetActorKind kind, std::shared_ptr<const StreetCircuit> lane, double speed_mps,
                       double offset_m);

  std::vector<StreetTraveller> travellers_;
  std::vector<BlockBird> block_birds_;
  std::vector<ShoreFlock> shore_flocks_;
  std::shared_ptr<const CampusAirTraffic> aircraft_;
  bool holds_column_{};
  double release_s_{kHoldS};
};

// ---- the landing areas ----

// Somebody who crosses the landing area, or the place of the departure survey, once.
struct LandingCrossing {
  struct Spot {
    double north_m{};
    double east_m{};
    double height_m{};
  };
  std::string_view id{};
  StreetActorKind kind{};
  std::string_view species{};
  double begin_s{};
  double end_s{};
  Spot start{};
  Spot finish{};
};

// Independent crossings timed from the departure survey and takeoff.
class CampusLandingTraffic {
 public:
  explicit CampusLandingTraffic(GroundPoint area);

  // `landing_s` and `departure_s` are the clocks of the two phases, none before they begin; `time_s` is the flight's own.
  [[nodiscard]] std::vector<StreetActor> Sample(std::optional<double> landing_s,
                                                std::optional<double> departure_s = std::nullopt, double time_s = 0.0) const;

  [[nodiscard]] GroundPoint Area() const { return area_; }

 protected:
  CampusLandingTraffic(GroundPoint area, std::span<const LandingCrossing> crossings,
                       std::shared_ptr<const CampusStreetTraffic> transit);

 private:
  GroundPoint area_;
  std::span<const LandingCrossing> crossings_;
  std::shared_ptr<const CampusStreetTraffic> transit_;  // the road users around the area, if there are any
};

// Independent shore traffic and staged conflicts in the Engineering forecourt.
class CampusLandingRouteTraffic : public CampusLandingTraffic {
 public:
  CampusLandingRouteTraffic(GroundPoint area, const CampusStreets& streets, GroundPoint launch);
};

}  // namespace aerodt::engine::simulation
