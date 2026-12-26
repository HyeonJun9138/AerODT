// Who is on the streets of the campus, on which lane, and by which clock.
#include <algorithm>
#include <charconv>
#include <cmath>
#include <limits>
#include <map>
#include <stdexcept>
#include <system_error>
#include <tuple>
#include <utility>

#include "aerodt/engine/simulation/campus_street_traffic.hpp"

namespace aerodt::engine::simulation {
namespace {

using namespace foundation::numeric;
using Kind = StreetActorKind;

// The two junctions the camera of the block's course looks into.
constexpr std::string_view kLakesideBend = "way/367251080";
constexpr std::string_view kWestJunction = "way/367553840";

// The number at the end of a way's name.
[[nodiscard]] std::string_view NumberOf(std::string_view osm) { return osm.substr(osm.rfind('/') + 1); }
[[nodiscard]] std::int64_t WayNumber(std::string_view osm) {
  const std::string_view text = NumberOf(osm);
  std::int64_t number{};
  const char* const end = text.data() + text.size();
  if (const auto read = std::from_chars(text.data(), end, number); read.ec != std::errc{} || read.ptr != end || text.empty())
    throw std::invalid_argument("invalid literal for int() with base 10: '" + std::string(text) + "'");
  return number;
}

[[nodiscard]] double LengthOf(const CampusWay& way) {
  CompensatedSum length;
  for (std::size_t i = 1; i < way.points.size(); ++i) length.Add(DistanceBetween(way.points[i - 1], way.points[i]));
  return length.Value();
}

[[nodiscard]] double OwnPace(Kind kind) {
  switch (kind) {
    case Kind::kCar: return 5.4;
    case Kind::kVan: return 4.8;
    case Kind::kBus: return 4.1;
    case Kind::kBicycle: return 2.8;
    default: return 1.22;
  }
}

// Where somebody in a staged crossing stands, seen from where the others meet.
[[nodiscard]] double StopFromCrossing(Kind kind) {
  switch (kind) {
    case Kind::kBus: return 18.;
    case Kind::kCar:
    case Kind::kVan: return -20.;
    default: return 9.;
  }
}

[[nodiscard]] const CampusWay& ShoreWay(const CampusStreets& streets, std::string_view osm) {
  const auto shore =
      std::find_if(streets.ways.begin(), streets.ways.end(), [&](const CampusWay& way) { return way.osm == osm; });
  if (shore == streets.ways.end()) throw std::invalid_argument("the campus map has no " + std::string(osm));
  return *shore;
}

// `points[from:to]`.
[[nodiscard]] std::vector<GroundPoint> Part(const std::vector<GroundPoint>& points, std::size_t from, std::size_t to) {
  to = std::min(to, points.size());
  if (from >= to) return {};
  return {points.begin() + static_cast<std::ptrdiff_t>(from), points.begin() + static_cast<std::ptrdiff_t>(to)};
}

}  // namespace

WayKind WayKindOf(std::string_view name) {
  if (name == "road") return WayKind::kRoad;
  if (name == "avenue") return WayKind::kAvenue;
  if (name == "walk") return WayKind::kWalk;
  return WayKind::kOther;
}

bool HasRoadUsers(const CampusWay& way) {
  return way.kind != WayKind::kOther && way.points.size() >= 2 && !(LengthOf(way) < 45);
}

CampusStreetTraffic::CampusStreetTraffic(const CampusStreets& streets, GroundPoint launch,
                                         std::shared_ptr<const CampusAirTraffic> aircraft, const StreetScene& scene)
    : aircraft_(std::move(aircraft)) {
  if (!scene.lakeside && !scene.landing_route) {
    AddBlock(streets, launch, scene.crossings);
    return;
  }
  AddShore(streets, launch, scene.crossings, scene.landing_route);
  if (scene.parking_pass) {
    if (!streets.parking_shuttle) throw std::invalid_argument("the campus map has no parking shuttle");
    AddShuttle(*streets.parking_shuttle, launch);
  }
}

StreetTraveller& CampusStreetTraffic::Add(std::string id, StreetActorKind kind, std::shared_ptr<const StreetCircuit> lane,
                                          double speed_mps, double offset_m) {
  return travellers_.emplace_back(StreetTraveller{
      .id = std::move(id), .kind = kind, .lane = std::move(lane), .speed_mps = speed_mps, .offset_m = offset_m});
}

// ---- the block ----

void CampusStreetTraffic::AddBlock(const CampusStreets& streets, GroundPoint launch, bool crossings) {
  for (const CampusWay& way : streets.ways) {
    if (!HasRoadUsers(way)) continue;
    const double length = LengthOf(way);
    const std::int64_t way_id = WayNumber(way.osm);
    const bool street = way.kind != WayKind::kWalk;
    const auto lane = std::make_shared<const StreetCircuit>(way.points, launch, way.width_m * (street ? .23 : .16));
    const bool staged = crossings && (way.osm == kLakesideBend || way.osm == kWestJunction);
    if (staged) {
      // The camera rounds the lakeside bend and then the west junction.
      // Time several independent lane and pavement users through each field of view.
      const bool bend = way.osm == kLakesideBend;
      AddCrossing(way, launch, bend ? 4 : 1, bend ? 35. : 73.);
    }
    const int count = static_cast<int>(std::clamp<std::int64_t>(RoundToInteger(std::trunc(length / (street ? 85 : 60))), 1, 5));
    const auto user = [&](int i) {
      static constexpr std::array<Kind, 4> kVehicles{Kind::kCar, Kind::kVan, Kind::kBus, Kind::kBicycle};
      return street ? kVehicles[static_cast<std::size_t>(FloorModulo(way_id + i, std::int64_t{4}))] : Kind::kPerson;
    };
    // One lane, one pace: a campus road has no room to pass, so the users of a lane go at the slowest one's
    // speed and keep their spacing (at their own speeds a car drove through the bus ahead of it, 2026-12-12).
    // Where a crossing is staged its own lane users take the lane.
    double pace = std::numeric_limits<double>::infinity();
    for (int i = 0; i < count; ++i) pace = MinOf(pace, OwnPace(user(i)));
    for (int i = 0; i < count && !(staged && street); ++i)
      Add(std::to_string(way_id) + "-" + std::to_string(i), user(i), lane, pace,
          length * i / count + static_cast<double>(FloorModulo(way_id, std::int64_t{29})));
    if (street && length >= 80) {
      const auto sidewalk = std::make_shared<const StreetCircuit>(way.points, launch, way.width_m * .5 + 1.15);
      for (int i = 0; i < (length >= 190 ? 2 : 1); ++i)
        Add("walk-" + std::to_string(way_id) + "-" + std::to_string(i), Kind::kPerson, sidewalk,
            1.05 + .08 * static_cast<double>(FloorModulo(way_id, std::int64_t{4})), length * (.27 + .48 * i));
    }
    if (block_birds_.size() < 12) {
      const GroundPoint& middle = way.points[way.points.size() / 2];
      block_birds_.push_back(
          {"bird-" + std::to_string(way_id), way_id, {middle.north_m - launch.north_m, middle.east_m - launch.east_m}});
    }
  }
  if (crossings) AddWalkingGroups();
}

void CampusStreetTraffic::AddCrossing(const CampusWay& way, GroundPoint launch, int vertex, double arrival_s) {
  const double lane = way.width_m / 4;
  const double pavement = way.width_m / 2 + 1.;
  struct Participant {
    Kind kind;
    double offset_m;
    bool returning;
    double speed_mps;
    double spacing_m;
  };
  const std::array<Participant, 7> participants{{{Kind::kBus, lane, false, 3.8, 0.},
                                                 {Kind::kCar, lane, true, 4.6, 0.8},
                                                 {Kind::kVan, lane, false, 3.8, -14.},
                                                 {Kind::kBicycle, pavement - .65, true, 2.4, -4.},
                                                 {Kind::kPerson, pavement + .25, false, 1.2, 1.6},
                                                 {Kind::kPerson, pavement + 1.15, false, 1.05, 3.0},
                                                 {Kind::kPerson, -pavement, true, 1.35, 2.2}}};
  int number = 0;
  for (const auto& [kind, offset, returning, speed, spacing] : participants) {
    auto circuit = std::make_shared<const StreetCircuit>(way.points, launch, offset);
    const double phase = circuit->AtVertex(vertex, returning) + spacing - arrival_s * speed;
    Add("junction-" + std::string(NumberOf(way.osm)) + "-" + std::to_string(number++), kind, std::move(circuit), speed, phase)
        .crossing_s = arrival_s;
  }
}

// The busy block: everybody brakes for bends, and the walkers have company.
void CampusStreetTraffic::AddWalkingGroups() {
  // Who has the same lane, kind, speed and stop shares one motion.
  using Spec = std::tuple<const StreetCircuit*, Kind, double, std::optional<double>>;
  std::map<Spec, std::shared_ptr<const StreetMotion>> motions;
  for (StreetTraveller& traveller : travellers_) {
    const double crossing = traveller.offset_m + traveller.crossing_s * traveller.speed_mps;
    std::optional<double> stop;
    if (traveller.crossing_s != 0.0) stop = crossing + StopFromCrossing(traveller.kind);
    std::shared_ptr<const StreetMotion>& motion = motions[{traveller.lane.get(), traveller.kind, traveller.speed_mps, stop}];
    if (!motion)
      motion = std::make_shared<const StreetMotion>(traveller.lane, LimitsOf(traveller.kind), traveller.speed_mps, stop);
    traveller.motion = motion;
    traveller.clock_s = motion->TimeAt(crossing) - traveller.crossing_s;
  }
  // Four people travel in each group, staggered along and across the same pavement.
  struct Companion {
    double lag_m;
    double side_m;
  };
  constexpr std::array<Companion, 3> kCompanions{{{1.45, .42}, {3.15, -.34}, {4.65, .18}}};
  const std::size_t independent = travellers_.size();
  for (std::size_t at = 0; at < independent; ++at) {
    if (travellers_[at].kind != Kind::kPerson) continue;
    const StreetTraveller leader = travellers_[at];
    int number = 0;
    for (const auto& [lag, side] : kCompanions) {
      StreetTraveller& member = Add("crowd-" + leader.id + "-" + std::to_string(++number), leader.kind, leader.lane,
                                    leader.speed_mps, leader.offset_m - lag);
      member.side_m = side;
      member.motion = leader.motion;
      member.clock_s = leader.clock_s;
      member.gap_m = -lag;
    }
  }
  // A dog walks on the pavement beside an independent pedestrian at
  // each junction and beside two walkers elsewhere on the block.
  int elsewhere = 0;
  for (StreetTraveller& walker : travellers_) {
    if (walker.kind != Kind::kPerson) continue;
    const bool at_junction = walker.id.starts_with("junction-") && (walker.id.ends_with("-4") || walker.id.ends_with("-6"));
    if (at_junction || (walker.id.starts_with("walk-") && elsewhere++ < 2)) walker.dog_id = "dog-" + walker.id;
  }
}

// ---- by the lake ----

void CampusStreetTraffic::AddShore(const CampusStreets& streets, GroundPoint launch, bool busy, bool landing_route) {
  const CampusWay& shore = ShoreWay(streets, landing_route ? kLandingShoreWay : kLakesideShoreWay);
  std::vector<GroundPoint> street;
  if (landing_route) {
    // Return outside the two building envelopes, where the full bus can swing clear.
    street = Part(shore.points, 1, 6);
    street.insert(street.begin(), {-81., -183.69});
    street.push_back({26.13, -123.21});
  } else {
    street = Part(shore.points, 2, 13);
  }
  const double lane = shore.width_m * .28, cycle = shore.width_m / 2 + .50, walk = shore.width_m / 2 + 2.2;
  const double turn = landing_route ? 4.2 : 8.;
  const auto road = std::make_shared<const StreetCircuit>(street, launch, lane, turn);
  // On the lakeside course the cycleway and the pavement turn round outside the vehicles' wide turn, as far
  // out as they run beside the road and as far again as a bus's corners swing out on that turn, so no lane
  // crosses another as they open into their turns. Inside it (cycleway 6.2 m, pavement 4.8 m) the vehicles
  // crossed both (2026-12-12). The landing route's narrow turns, between two buildings, keep their own.
  const double cycle_turn = landing_route ? 4.6 : turn + kSwingM + cycle - lane;
  std::optional<double> walk_turn;
  if (!landing_route) walk_turn = turn + kSwingM + walk - lane;
  const auto pavement = std::make_shared<const StreetCircuit>(street, launch, walk, walk_turn);

  // All vehicles on a lane follow the lead bus's speed profile with a time
  // headway. Each slows at its own turn.
  const auto convoy = std::make_shared<const StreetMotion>(road, LimitsOf(Kind::kBus), 4.5);
  static constexpr std::array<Kind, 4> kBusyColumn{Kind::kBus, Kind::kCar, Kind::kCar, Kind::kVan};
  static constexpr std::array<Kind, 5> kCalmColumn{Kind::kCar, Kind::kVan, Kind::kBus, Kind::kCar, Kind::kCar};
  const std::span<const Kind> kinds = busy ? std::span<const Kind>(kBusyColumn) : std::span<const Kind>(kCalmColumn);
  const int vehicles = landing_route ? 10 : busy ? 56 : 20;
  for (int i = 0; i < vehicles; ++i) {
    StreetTraveller& vehicle =
        Add("shore-vehicle-" + std::to_string(i + 1), kinds[static_cast<std::size_t>(i) % kinds.size()], road, 4.5, 0.);
    vehicle.motion = convoy;
    vehicle.clock_s = (i + .25) * convoy->RoundTime() / vehicles;
  }
  if (!landing_route) HoldAtLaunch(*road, *convoy, travellers_);

  const int groups = landing_route ? 10 : busy ? 38 : 16, members = landing_route || !busy ? 2 : 4;
  for (int group = 0; group < groups; ++group) {
    const double speed = 1.03 + .09 * (group % 4);
    const double start = (group + .3) * pavement->Length() / groups;
    static constexpr std::array<double, 4> kSides{.4, -.5, .16, -.25};
    const std::string number = std::to_string(group + 1);
    for (int j = 0; j < members; ++j)
      Add("crowd-shore-" + number + "-" + std::to_string(j + 1), Kind::kPerson, pavement, speed, start - 1.7 * j).side_m =
          kSides[static_cast<std::size_t>(j)];
    if (group % 2 == 0) Add("child-shore-" + number, Kind::kChild, pavement, speed, start + 1.6).side_m = .53;
  }

  const auto cycleway = std::make_shared<const StreetCircuit>(street, launch, cycle, cycle_turn);
  const int riders = busy ? 24 : 8;
  // One cycleway, one pace, as on the campus roads' lanes: at their own speeds (4.7 and 3.15 m/s) the
  // bicycles rode through the scooters ahead of them (2026-12-12).
  const auto riding = std::make_shared<const StreetMotion>(cycleway, LimitsOf(Kind::kScooter), 3.6);
  for (int i = 0; i < riders; ++i) {
    const Kind kind = i % 2 == 0 ? Kind::kBicycle : Kind::kScooter;
    StreetTraveller& rider = Add(std::string(NameOf(kind)) + "-shore-" + std::to_string(i + 1), kind, cycleway, 0., 0.);
    rider.motion = riding;
    rider.clock_s = (i + .51) * riding->RoundTime() / riders;
  }

  // Neighbouring birds bank across the road as a flock. Flock centres are
  // spread along the road, independent of the camera and its clock.
  const int flocks = busy ? 12 : 6;
  for (int i = 0; i < flocks; ++i) {
    const StreetPose pose = road->PoseAt((i + .5) * road->Length() / flocks);
    ShoreFlock& flock =
        shore_flocks_.emplace_back(ShoreFlock{.centre = pose.place, .bearing_rad = pose.heading_deg * kPi / 180});
    for (int j = 0; j < (busy ? 4 : 2); ++j)
      flock.ids.push_back("bird-shore-" + std::to_string(i + 1) + "-" + std::to_string(j + 1));
  }
}

void CampusStreetTraffic::AddShuttle(const ParkingShuttle& shuttle, GroundPoint launch) {
  const auto aisle = std::make_shared<const StreetCircuit>(shuttle.points, launch, shuttle.lane_offset_m);
  StreetTraveller& bus = Add("parking-shuttle", Kind::kBus, aisle, shuttle.speed_mps, 0.);
  bus.motion = std::make_shared<const StreetMotion>(aisle, LimitsOf(Kind::kBus), shuttle.speed_mps);
  bus.clock_s = shuttle.initial_time_s;
}

// Stand the column with the launch point (0, 0) in its widest gap, in both of its lanes there, while the
// aircraft lifts off its lane.
void CampusStreetTraffic::HoldAtLaunch(const StreetCircuit& road, const StreetMotion& convoy,
                                       std::span<StreetTraveller> column) {
  constexpr double kStepM = .25;
  const double length = road.Length();
  std::vector<double> away(static_cast<std::size_t>(length / kStepM));
  for (std::size_t i = 0; i < away.size(); ++i)
    away[i] = DistanceBetween({}, road.PoseAt(static_cast<double>(i) * kStepM).place);
  if (away.empty() || *std::min_element(away.begin(), away.end()) > 2.5) return;
  // Where the circuit passes the launch point, and how far to the side: on the aircraft's own lane (0.5 m)
  // and the other way (2.4 m).
  struct Passage {
    double at_m;
    double side_m;
  };
  std::vector<Passage> passes;
  for (std::size_t i = 0; i < away.size(); ++i) {
    const double d = away[i];
    if (d < 4. && d <= away[(i + away.size() - 1) % away.size()] && d <= away[(i + 1) % away.size()])
      passes.push_back({static_cast<double>(i) * kStepM, d});
  }
  // The least room between the launch point and a vehicle's outline, ahead or behind and to the side.
  const auto clearance = [&](double shift) {
    double worst = std::numeric_limits<double>::infinity();
    for (const StreetTraveller& vehicle : column) {
      const double travel = convoy.DistanceAt(vehicle.clock_s + shift);
      const auto size = std::find_if(kVehicleHalfSizes.begin(), kVehicleHalfSizes.end(),
                                     [&](const VehicleHalfSize& half) { return half.kind == vehicle.kind; });
      for (const auto& [launch_at, side] : passes) {
        const double apart = FloorModulo(travel - launch_at, length);
        const double ahead = MaxOf(0., MinOf(apart, length - apart) - size->length_m);
        worst = MinOf(worst, Hypot(ahead, MaxOf(0., side - size->width_m)));
      }
    }
    return worst;
  };
  // Over six headways, so the launch point may stand between any two kinds of the column's repeating order
  // (four or five long): within one headway the gap at hand could be a bus's.
  const double headway = convoy.RoundTime() / static_cast<double>(column.size());
  double best = 0.0, room = -std::numeric_limits<double>::infinity();
  for (int j = 0; j < 360; ++j) {
    const double shift = headway * j / 60, clear = clearance(shift);
    if (clear > room) {  // the first of equals
      best = shift;
      room = clear;
    }
  }
  for (StreetTraveller& vehicle : column) {
    vehicle.clock_s += best;
    vehicle.held = true;
  }
  holds_column_ = true;
}

}  // namespace aerodt::engine::simulation
