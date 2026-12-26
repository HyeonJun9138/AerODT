// The lanes of a street, the drones, the landing areas, and everybody at a time of the flight. Who is on the streets of the
// campus is decided in campus_street_traffic_roster.cpp.
#include "aerodt/engine/simulation/campus_street_traffic.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

namespace aerodt::engine::simulation {
namespace {

using namespace foundation::numeric;
using Kind = StreetActorKind;

constexpr double kFullTurn = 2 * kPi;

// Directions and bends in radians, clockwise.
[[nodiscard]] double DirectionOf(const GroundPoint& from, const GroundPoint& to) {
  return std::atan2(to.east_m - from.east_m, to.north_m - from.north_m);
}
[[nodiscard]] double BendOf(double into, double out) { return FloorModulo(out - into + kPi, kFullTurn) - kPi; }

[[nodiscard]] GroundPoint Moved(const GroundPoint& from, double metres, double direction) {
  return {from.north_m + metres * std::cos(direction), from.east_m + metres * std::sin(direction)};
}

// Four wingbeats followed by a glide: `burst` is the share of the beats that is over, more than one in the glide.
[[nodiscard]] double WingPhase(double burst) { return FloorModulo(8 * kPi * MinOf(1.0, burst), kFullTurn); }

}  // namespace

// ---- the lanes of a street ----

std::vector<GroundPoint> CutCorners(std::span<const GroundPoint> points, double sharp_rad, double reach_m) {
  std::vector<GroundPoint> cut;
  if (!points.empty()) cut.push_back(points.front());
  for (std::size_t i = 1; i + 1 < points.size(); ++i) {
    const GroundPoint &a = points[i - 1], &p = points[i], &b = points[i + 1];
    const double into = DirectionOf(a, p), out = DirectionOf(p, b);
    if (std::fabs(BendOf(into, out)) <= sharp_rad) {
      cut.push_back(p);
      continue;
    }
    const double before = MinOf(reach_m, DistanceBetween(a, p) / 3), after = MinOf(reach_m, DistanceBetween(p, b) / 3);
    cut.push_back({p.north_m - before * std::cos(into), p.east_m - before * std::sin(into)});
    cut.push_back(Moved(p, after, out));
  }
  if (points.size() > 1) cut.push_back(points.back());
  return cut;
}

std::vector<GroundPoint> MarkEnds(std::vector<GroundPoint> points, double reach_m) {
  const std::vector<double> along = ChainageOf(points);
  if (points.size() < 2 || along.back() <= 2 * reach_m + 2) return points;
  std::vector<GroundPoint> marked = points;
  // The far mark first, so the index of the near one is still that of the line as given.
  for (const double at : {along.back() - reach_m, reach_m}) {
    if (at < 0) continue;
    const auto passed = static_cast<std::size_t>(std::upper_bound(along.begin(), along.end(), at) - along.begin());
    const std::size_t i = std::min(passed - 1, points.size() - 2);
    if (MinOf(at - along[i], along[i + 1] - at) < 1.0) continue;
    const GroundPoint &a = points[i], &b = points[i + 1];
    const double f = (at - along[i]) / (along[i + 1] - along[i]);
    marked.insert(marked.begin() + static_cast<std::ptrdiff_t>(i + 1),
                  {a.north_m + f * (b.north_m - a.north_m), a.east_m + f * (b.east_m - a.east_m)});
  }
  return marked;
}

StreetCircuit::StreetCircuit(std::span<const GroundPoint> way, GroundPoint launch, double lane_m,
                             std::optional<double> turn_lane_m)
    : StreetCircuit(Draw(way, launch, lane_m, turn_lane_m)) {}

StreetCircuit::StreetCircuit(Line line) : ClosedLane(std::move(line.points)), vertices_(line.vertices) {}

StreetCircuit::Line StreetCircuit::Draw(std::span<const GroundPoint> way, GroundPoint launch, double lane_m,
                                        std::optional<double> turn_lane_m) {
  std::vector<GroundPoint> center;
  for (const GroundPoint& place : way) {
    const GroundPoint point{place.north_m - launch.north_m, place.east_m - launch.east_m};
    if (center.empty() || point != center.back()) center.push_back(point);
  }
  center = CutCorners(center);
  if (turn_lane_m) center = MarkEnds(std::move(center), kOpeningM);
  if (center.empty()) throw std::out_of_range("list index out of range");
  const std::vector<double> along = ChainageOf(center);
  const std::size_t last = center.size() - 1;
  std::vector<double> normals, miters;
  for (std::size_t i = 0; i <= last; ++i) {
    const GroundPoint &a = center[i == 0 ? 0 : i - 1], &b = center[std::min(last, i + 1)], &point = center[i];
    normals.push_back(DirectionOf(a, b) + kPi / 2);
    // At a corner the lane keeps its distance from both sides of the road (a mitred offset, at most twice):
    // offset along the bisector alone, the two lanes of a sharp corner closed to 0.9 m and a bus turning
    // there swept the other lane (the lakeside road's 105 degree bend, 2026-12-12).
    const bool corner = i > 0 && i < last;
    miters.push_back(corner ? MinOf(2.0, 1 / MaxOf(.5, std::cos(BendOf(DirectionOf(a, point), DirectionOf(point, b)) / 2)))
                            : 1.0);
  }
  const auto offset = [&](std::size_t i, double angle) {
    double width = lane_m * miters[i];
    if (turn_lane_m) {
      // The lane opens into its turn over the last kOpeningM only. Opened along the whole last stretch of
      // the way (80 m at the lakeside road's start), the vehicles' lane crossed the cycleway and the
      // pavement on the way to its wider turn (2026-12-12).
      const double to_end = MinOf(along[i], along[last] - along[i]);
      if (to_end < kOpeningM) width += (*turn_lane_m - width) * (1 - to_end / kOpeningM);
    }
    return Moved(center[i], width, angle);
  };
  std::vector<GroundPoint> line;
  line.reserve(2 * center.size() + 15);
  for (std::size_t i = 0; i <= last; ++i) line.push_back(offset(i, normals[i]));
  for (int step = 1; step < 9; ++step) line.push_back(offset(last, normals[last] - kPi * step / 8));
  for (std::size_t i = last; i-- > 0;) line.push_back(offset(i, normals[i] - kPi));
  for (int step = 1; step < 8; ++step) line.push_back(offset(0, normals[0] - kPi * (1 + step / 8.0)));
  line.push_back(line.front());
  return {std::move(line), center.size()};
}

double StreetCircuit::AtVertex(std::int64_t index, bool returning) const {
  const auto size = static_cast<std::int64_t>(Chainage().size());
  std::int64_t place = returning ? 2 * static_cast<std::int64_t>(vertices_) + 6 - index : index;
  if (place < 0) place += size;
  if (place < 0 || place >= size) throw std::out_of_range("list index out of range");
  return Chainage()[static_cast<std::size_t>(place)];
}

// ---- drones ----

std::vector<AirProfile> CampusAirTraffic::BlockProfiles() {
  return {{-23., 3.5, 15., .8},    {12., 3.2, 9., -.9},   {74., -3.7, 17.5, .6},
          {192., -3.9, 10.5, -.6}, {415., 4.2, 19.5, 1.}, {638., -3.4, 13.5, -1.}};
}

std::vector<AirProfile> CampusAirTraffic::LakesideProfiles(double course_m) {
  std::vector<AirProfile> profiles;
  for (int i = 0; i < 12; ++i) {
    const bool even = i % 2 == 0;
    profiles.push_back({(i + .2) * course_m / 12, (3.1 + .27 * (i % 5)) * (even ? 1 : -1), 8.8 + .72 * ((5 * i) % 12),
                        (even ? 1 : -1) * (3.4 + i % 4)});
  }
  return profiles;
}

CampusAirTraffic::CampusAirTraffic(std::span<const GroundPoint> points, std::vector<double> chainage_m,
                                   std::span<const AirProfile> profiles)
    : chainage_m_(std::move(chainage_m)) {
  if (points.size() < 2 || points.size() != chainage_m_.size() || points.front() != points.back() || chainage_m_.back() <= 0)
    throw std::invalid_argument("Air traffic requires a closed campus course");
  const std::size_t count = points.size() - 1;
  std::vector<GroundPoint> normals;
  for (std::size_t i = 0; i < count; ++i) {
    const GroundPoint &before = points[(i + count - 1) % count], &after = points[(i + 1) % count];
    const double span = DistanceBetween(before, after);
    normals.push_back(span != 0.0 ? GroundPoint{(before.east_m - after.east_m) / span, (after.north_m - before.north_m) / span}
                                  : GroundPoint{});
  }
  normals.push_back(normals.front());
  for (const AirProfile& profile : profiles) {
    Aircraft aircraft{"air-" + std::to_string(fleet_.size() + 1), profile, {}};
    for (std::size_t i = 0; i < points.size(); ++i)
      aircraft.path.push_back(
          {points[i].north_m + profile.side_m * normals[i].north_m, points[i].east_m + profile.side_m * normals[i].east_m});
    fleet_.push_back(std::move(aircraft));
  }
}

void CampusAirTraffic::Sample(double time_s, std::vector<StreetActor>& actors) const {
  int number = 0;
  for (const Aircraft& aircraft : fleet_) {
    ++number;
    const double speed = aircraft.profile.speed_mps;
    const double s = FloorModulo(aircraft.profile.start_m + speed * time_s, chainage_m_.back());
    const auto i =
        static_cast<std::size_t>(std::upper_bound(chainage_m_.begin(), chainage_m_.end(), s) - chainage_m_.begin()) - 1;
    if (i + 1 >= aircraft.path.size()) throw std::invalid_argument("not enough values to unpack (expected 2, got 1)");
    const GroundPoint &a = aircraft.path[i], &b = aircraft.path[i + 1];
    const double length = chainage_m_[i + 1] - chainage_m_[i];
    const double dn = (b.north_m - a.north_m) / length, de = (b.east_m - a.east_m) / length;
    const double f = (s - chainage_m_[i]) / length;
    actors.push_back({.id = aircraft.id,
                      .kind = Kind::kDrone,
                      .marker_id = number,
                      .place = {a.north_m + f * (b.north_m - a.north_m), a.east_m + f * (b.east_m - a.east_m)},
                      .height_m = aircraft.profile.height_m,
                      .heading_deg = HeadingOf(dn * speed, de * speed),
                      .phase_rad = FloorModulo(time_s * 51 + number, kFullTurn)});
  }
}

// ---- the streets of the campus ----

void CampusStreetTraffic::Follow(double time_s, GroundPoint aircraft, double altitude_m) {
  if (!holds_column_ || !(altitude_m < kClearM)) return;
  if (Power(Power(aircraft.north_m, 2) + Power(aircraft.east_m, 2), .5) < kClearM) release_s_ = MaxOf(release_s_, time_s);
}

double CampusStreetTraffic::ColumnTime(double time_s) const {
  const double start = release_s_;
  if (time_s <= start) return 0.0;
  if (time_s <= start + kRampS) return Power(time_s - start, 2) / (2 * kRampS);
  return time_s - start - kRampS / 2;
}

std::vector<StreetActor> CampusStreetTraffic::Sample(double time_s) const {
  std::vector<StreetActor> actors;
  actors.reserve(travellers_.size() + block_birds_.size() + 4 * shore_flocks_.size() + 16);
  const double column_s = ColumnTime(time_s);
  for (const StreetTraveller& traveller : travellers_) {
    double travel;
    StreetPose pose;
    if (traveller.motion) {
      travel = traveller.motion->DistanceAt((traveller.held ? column_s : time_s) + traveller.clock_s) + traveller.gap_m;
      pose = traveller.motion->PoseAt(travel);
    } else {
      travel = traveller.speed_mps * time_s + traveller.offset_m;
      pose = traveller.lane->PoseAt(travel);
    }
    const double yaw = pose.heading_deg * kPi / 180;
    GroundPoint place = pose.place;
    if (traveller.side_m != 0.0)
      place = {place.north_m - traveller.side_m * std::sin(yaw), place.east_m + traveller.side_m * std::cos(yaw)};
    const double phase = FloorModulo(travel, kFullTurn);
    actors.push_back({.id = traveller.id,
                      .kind = traveller.kind,
                      .place = place,
                      .heading_deg = pose.heading_deg,
                      .phase_rad = phase,
                      .travel_m = travel});
    if (!traveller.dog_id.empty()) {
      const double lateral = 1.45 + .18 * std::sin(travel * .7);
      const double lead = .65 + .22 * std::cos(travel * .9);
      actors.push_back({.id = traveller.dog_id,
                        .kind = Kind::kDog,
                        .place = {place.north_m + lead * std::cos(yaw) - lateral * std::sin(yaw),
                                  place.east_m + lead * std::sin(yaw) + lateral * std::cos(yaw)},
                        .heading_deg = pose.heading_deg,
                        .phase_rad = phase,
                        .travel_m = travel});
    }
  }
  for (const BlockBird& bird : block_birds_) {
    const double a = .47 * time_s + static_cast<double>(FloorModulo(bird.way, std::int64_t{19}));
    // A different phase for each bird.
    const double burst = FloorModulo(time_s + .093 * static_cast<double>(FloorModulo(bird.way, std::int64_t{17})), 1.15) / .52;
    actors.push_back({.id = bird.id,
                      .kind = Kind::kBird,
                      .place = {bird.centre.north_m + 5 * std::cos(a), bird.centre.east_m + 3.2 * std::sin(a)},
                      .height_m = 7.5 + 1.3 * std::sin(2 * a),
                      .heading_deg = HeadingOf(-5 * std::sin(a), 3.2 * std::cos(a)),
                      .phase_rad = WingPhase(burst)});
  }
  static constexpr std::array<std::string_view, 4> kSpecies{"gull", "sparrow", "pigeon", "crow"};
  for (std::size_t flock = 0; flock < shore_flocks_.size(); ++flock) {
    const auto& [ids, centre, bearing] = shore_flocks_[flock];
    const int group = static_cast<int>(flock), species = group % 4;
    const double c = std::cos(bearing), s = std::sin(bearing);
    for (int j = 0; j < static_cast<int>(ids.size()); ++j) {
      const double a = (.29 + .018 * species) * time_s + group * 2.4 - j * .14;
      const double ahead = 14 * std::cos(a) - .8 * j, side = 9 * std::sin(a) + 1.15 * (j % 2);
      const double north = -14 * std::sin(a) * c - 9 * std::cos(a) * s, east = -14 * std::sin(a) * s + 9 * std::cos(a) * c;
      const double beat = FloorModulo(time_s + .18 * j + .21 * group, 1.12);
      actors.push_back({.id = ids[static_cast<std::size_t>(j)],
                        .kind = Kind::kBird,
                        .species = kSpecies[static_cast<std::size_t>(species)],
                        .place = {centre.north_m + ahead * c - side * s, centre.east_m + ahead * s + side * c},
                        .height_m = 6.4 + .7 * species + .32 * j + 1.2 * std::sin(2 * a),
                        .heading_deg = HeadingOf(north, east),
                        .phase_rad = WingPhase(beat / .55)});
    }
  }
  if (aircraft_) aircraft_->Sample(time_s, actors);
  return actors;
}

// ---- the landing areas ----

namespace {

using Crossing = LandingCrossing;

constexpr std::array<Crossing, 1> kDepartureCrossings{
    {{"landing-departure-walker", Kind::kPerson, {}, 0., 5.74, {-2.5, 1.1, 0.}, {4.5, 1.1, 0.}}}};
constexpr std::array<Crossing, 6> kForecourtCrossings{{
    {"landing-walker-a", Kind::kPerson, {}, 1.5, 23., {-13.5, 0., 0.}, {12.5, 0., 0.}},
    {"landing-walker-b", Kind::kPerson, {}, 5.5, 25., {12.5, 3.2, 0.}, {-12., 1.8, 0.}},
    {"landing-gull-a", Kind::kBird, "gull", 5.5, 17.5, {-14., -3., 4.5}, {14., -3., 4.9}},
    {"landing-pigeon", Kind::kBird, "pigeon", 7.8, 14.5, {.8, 17., 5.7}, {-3.9, -14., 6.3}},
    {"landing-crow", Kind::kBird, "crow", 11.8, 18.6, {17., 11.8, 2.6}, {-16., -6.2, 2.3}},
    {"landing-gull-b", Kind::kBird, "gull", 15.6, 22., {-14., 9., 6.9}, {4., -15., 5.3}},
}};
constexpr std::array<Crossing, 6> kRouteCrossings{{
    {"landing-walker-a", Kind::kPerson, {}, 1.5, 17., {-6.2, 0., 0.}, {11.5, 0., 0.}},
    {"landing-walker-b", Kind::kPerson, {}, 3.5, 25., {-5.4, -17., 0.}, {-5.4, 13., 0.}},
    {"landing-gull-a", Kind::kBird, "gull", .5, 13.5, {-18., -7., 8.7}, {17., -4., 8.4}},
    {"landing-pigeon", Kind::kBird, "pigeon", 2., 10., {.8, 17., 10.2}, {-3.9, -14., 10.9}},
    {"landing-crow", Kind::kBird, "crow", 5., 14., {17., 11.8, 4.6}, {-16., -6.2, 4.3}},
    {"landing-gull-b", Kind::kBird, "gull", 8.25, 15.5, {-14., 9., 7.2}, {6., -15., 6.3}},
}};

void AddCrossings(std::span<const Crossing> crossings, std::optional<double> clock_s, GroundPoint area,
                  std::vector<StreetActor>& actors) {
  if (!clock_s) return;
  for (const Crossing& crossing : crossings) {
    const Crossing::Spot &start = crossing.start, &finish = crossing.finish;
    if (!(crossing.begin_s <= *clock_s && *clock_s <= crossing.end_s)) continue;
    const double elapsed = *clock_s - crossing.begin_s;
    const double fraction = elapsed / (crossing.end_s - crossing.begin_s);
    const double dn = finish.north_m - start.north_m, de = finish.east_m - start.east_m, dh = finish.height_m - start.height_m;
    StreetActor actor{.id = crossing.id,
                      .kind = crossing.kind,
                      .species = crossing.species,
                      .place = {area.north_m + start.north_m + dn * fraction, area.east_m + start.east_m + de * fraction},
                      .height_m = start.height_m + dh * fraction,
                      .heading_deg = HeadingOf(dn, de),
                      .place_first = true};
    if (crossing.kind == Kind::kPerson) {
      actor.travel_m = Hypot(dn, de, dh) * fraction;
    } else {
      actor.phase_rad = FloorModulo(elapsed * 27, kFullTurn);
    }
    actors.push_back(actor);
  }
}

// Four drones over the lake, on a circuit of their own.
[[nodiscard]] std::shared_ptr<const CampusAirTraffic> LakeAircraft(GroundPoint launch) {
  // A separate circuit over the lake gives the transit several layers of moving traffic.
  std::vector<GroundPoint> loop{{-122., -229.}, {-83., -225.}, {-49., -211.}, {-14., -189.},  {14., -170.},
                                {21., -190.},   {5., -225.},   {-55., -247.}, {-108., -253.}, {-122., -229.}};
  for (GroundPoint& point : loop) point = {point.north_m - launch.north_m, point.east_m - launch.east_m};
  constexpr std::array<AirProfile, 4> kProfiles{
      {{12., 4.1, 27., 2.5}, {104., -4.6, 42., -2.5}, {185., 4.1, 33., 2.5}, {267., -3.7, 23., -2.5}}};
  return std::make_shared<const CampusAirTraffic>(loop, ChainageOf(loop), kProfiles);
}

}  // namespace

CampusLandingTraffic::CampusLandingTraffic(GroundPoint area) : CampusLandingTraffic(area, kForecourtCrossings, nullptr) {}

CampusLandingTraffic::CampusLandingTraffic(GroundPoint area, std::span<const LandingCrossing> crossings,
                                           std::shared_ptr<const CampusStreetTraffic> transit)
    : area_(area), crossings_(crossings), transit_(std::move(transit)) {}

std::vector<StreetActor> CampusLandingTraffic::Sample(std::optional<double> landing_s, std::optional<double> departure_s,
                                                      double time_s) const {
  std::vector<StreetActor> actors;
  AddCrossings(kDepartureCrossings, departure_s, {}, actors);
  AddCrossings(crossings_, landing_s, area_, actors);
  if (transit_) {
    const std::vector<StreetActor> transit = transit_->Sample(time_s);
    actors.insert(actors.end(), transit.begin(), transit.end());
  }
  return actors;
}

CampusLandingRouteTraffic::CampusLandingRouteTraffic(GroundPoint area, const CampusStreets& streets, GroundPoint launch)
    : CampusLandingTraffic(area, kRouteCrossings,
                           std::make_shared<const CampusStreetTraffic>(streets, launch, LakeAircraft(launch),
                                                                       StreetScene{.landing_route = true})) {}

}  // namespace aerodt::engine::simulation
