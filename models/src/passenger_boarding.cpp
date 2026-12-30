// One boarding or getting off: the walk over the deck and through the cabin, everybody's times, and what happens inside the
// stand's lounge.

#include "aerodt/models/passenger_boarding.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;

namespace {

// The aircraft on its stand, in the deck's axes: where it is, which way it faces and on which side people get in.
struct StandingAircraft {
  DeckPoint place;
  DeckPoint forward;
  DeckPoint right;
  int door_side{1};  // 1: its right, -1: its left

  [[nodiscard]] DeckPoint At(double forward_m, double right_m) const {
    return {place.x_m + forward.x_m * forward_m + right.x_m * right_m, place.y_m + forward.y_m * forward_m + right.y_m * right_m};
  }
  [[nodiscard]] DeckPoint BesideDoorSide(double outward_m, double forward_m) const {
    return {place.x_m + right.x_m * door_side * outward_m + forward.x_m * forward_m,
            place.y_m + right.y_m * door_side * outward_m + forward.y_m * forward_m};
  }
  [[nodiscard]] DeckPoint Outward(DeckPoint point, double metres) const {
    return {point.x_m + right.x_m * door_side * metres, point.y_m + right.y_m * door_side * metres};
  }
};

// ------------------------------------------------------------------------------------------------ over the deck

// The face of a shelter that looks at the aircraft: people stand before it and get off into it.
class ShelterFace {
 public:
  ShelterFace(DeckPoint centre, const DeckSize& size, DeckPoint aircraft)
      : toward_{aircraft.x_m - centre.x_m, aircraft.y_m - centre.y_m},
        across_x_(!(std::abs(toward_.y_m) / size.y_m > std::abs(toward_.x_m) / size.x_m)) {
    outside_ = Moved(centre, (across_x_ ? size.x_m : size.y_m) / 2 + .5);
  }

  [[nodiscard]] DeckPoint Outside() const { return outside_; }
  [[nodiscard]] DeckPoint Inside() const { return Moved(outside_, -.9); }

 private:
  [[nodiscard]] DeckPoint Moved(DeckPoint point, double metres) const {
    if (across_x_) {
      point.x_m += std::copysign(1.0, toward_.x_m) * metres;
    } else {
      point.y_m += std::copysign(1.0, toward_.y_m) * metres;
    }
    return point;
  }

  DeckPoint toward_;
  bool across_x_;
  DeckPoint outside_;
};

// Out of the stand's door, round everything on the deck and round the aircraft itself, to its door.
[[nodiscard]] std::vector<DeckPoint> WalkToDoor(const StandingAircraft& aircraft, DeckPoint start, DeckPoint step, DeckPoint door,
                                                DeckPoint approach, const DeckObstacles& deck, std::span<const DeckRing> rings,
                                                bool up_a_stair) {
  if (!rings.empty()) {
    // Approach the stair squarely with space to plant the trailing foot.
    const DeckPoint lead = aircraft.Outward(step, .92);
    const auto free_line = [&] {
      return std::none_of(rings.begin(), rings.end(), [&](const DeckRing& ring) { return Crosses(lead, step, ring); }) &&
             std::none_of(deck.boxes.begin(), deck.boxes.end(), [&](const DeckBox& box) { return Crosses(lead, step, box); });
    };
    const bool squarely = up_a_stair && deck.bounds.Contains(lead) && !Blocked(lead, deck.boxes, rings) && free_line();
    std::vector<DeckPoint> walk = FindWalk(start, squarely ? lead : step, deck, rings);
    if (!walk.empty()) {
      if (squarely) walk.push_back(step);
      walk.push_back(door);
      return walk;
    }
  }
  // Boxed in: the walk as it was before the aircraft was an obstacle.
  std::vector<DeckPoint> walk = ShortestWalk(start, approach, deck);
  for (const auto& [from, to] : {std::pair(approach, step), std::pair(step, door)}) {
    const std::vector<DeckPoint> next = ShortestWalk(from, to, deck);
    walk.insert(walk.end(), next.begin() + 1, next.end());
  }
  return walk;
}

// The stair hand: out of the lounge to beside the foot of the stair (ahead of it, clear of the line people walk). Getting
// off, they are already waiting a few metres short of it when the aircraft stops; the stair comes out when they reach it.
[[nodiscard]] std::optional<StairHandWalk> WalkOfStairHand(const CrewStation& station, const StandingAircraft& aircraft,
                                                           DeckPoint step, DeckPoint door, double stand_radius_m,
                                                           const DeckObstacles& deck, std::span<const DeckRing> rings,
                                                           const DeckAxes& axes, bool alighting) {
  std::optional<DeckPoint> post;
  for (const double along : {1.3, -1.3, 2.2, -2.2}) {  // ahead of the stair first
    const DeckPoint candidate{step.x_m + aircraft.forward.x_m * along + aircraft.right.x_m * aircraft.door_side * 0.5,
                              step.y_m + aircraft.forward.y_m * along + aircraft.right.y_m * aircraft.door_side * 0.5};
    if (deck.bounds.Contains(candidate) && !Blocked(candidate, deck.boxes, rings)) {
      post = candidate;
      break;
    }
  }
  if (!post) return std::nullopt;
  const std::vector<DeckPoint> points = CrewWay(station, *post, deck, rings);
  if (points.empty()) return std::nullopt;
  StairHandWalk walk;
  walk.distances_m = WalkMarks(points);
  const double whole = walk.distances_m.back();
  double wait = 0.0;
  if (alighting) {
    const double inside = WalkMarks(std::span(points).first(1 + station.way.size())).back();
    wait = whole - kStairWaitBackM;
    if (stand_radius_m > 0) {
      // back along the walk until off the stand: nobody waits where an aircraft is taxiing in
      double at = whole;
      while (at > inside) {
        const DeckPoint p = PointAlong(points, walk.distances_m, at);
        if (Hypot(p.x_m - aircraft.place.x_m, p.y_m - aircraft.place.y_m) >= stand_radius_m + kStandClearM) break;
        at -= 0.1;
      }
      wait = MinOf(wait, at);
    }
    wait = MaxOf(inside, wait);
  }
  walk.path = axes.ToLonLat(points);
  walk.face = axes.ToLonLat(door);
  walk.wait_m = RoundToDigits(wait, 3);
  walk.at_post_s = RoundToDigits((whole - wait) / kCrewMps, 2);
  walk.bearing_deg = station.bearing_deg;
  return walk;
}

// ------------------------------------------------------------------------------------------- inside the lounge

// What happens inside a stand's lounge, for the display alone (no time in the schedule depends on it).
//
// Arriving people carry on from where their walk ends (`joint`, just inside the door) round to the stair and down
// it out of sight. A boarding party stands in a queue by the door until each one's release, and walks out from there.
[[nodiscard]] LoungeWalk WalkInLounge(const StandLounge& lounge, DeckPoint joint, const DeckAxes& axes, int count, bool alighting) {
  const StandLounge::Stair& stair = *lounge.stair;
  const std::vector<DeckPoint> aisle = axes.ToDeck(*lounge.aisle);
  std::vector<DeckPoint> way{joint};
  way.insert(way.end(), aisle.begin(), aisle.end());
  way.push_back(axes.ToDeck(*stair.top));
  way.push_back(axes.ToDeck(*stair.bottom));

  LoungeWalk walk;
  walk.path = axes.ToLonLat(way);
  walk.distances_m = WalkMarks(way);
  walk.height_offsets_m.assign(way.size() - 1, 0.0);
  walk.height_offsets_m.push_back(-*stair.drop_m);
  std::vector<DeckPoint> queue;
  const std::vector<DeckPoint> places = axes.ToDeck(*lounge.queue);
  for (int i = 0; i < count; ++i) {
    queue.push_back(places[static_cast<std::size_t>(FloorModulo(std::int64_t{i}, static_cast<std::int64_t>(places.size())))]);
  }
  walk.queue = axes.ToLonLat(queue);
  walk.queue_bearing_deg = *lounge.queue_bearing_deg;
  walk.duration_s = RoundToDigits(WalkDistances(way).back() / kWalkMps, 2);
  if (!lounge.lift) return walk;

  const DeckPoint inside = axes.ToDeck(*lounge.lift->inside);
  const DeckPoint door = axes.ToDeck(*lounge.lift->door);
  std::vector<DeckPoint> from_lift = axes.ToDeck(*lounge.lift_way);
  if (!from_lift.empty()) from_lift.erase(from_lift.begin());
  walk.lift = LoungeWalk::Lift{axes.ToLonLat(inside), axes.ToLonLat(door)};
  if (alighting) {
    // Every other one turns from the aisle to the lift instead of the stair.
    if (aisle.empty()) throw std::out_of_range("list index out of range");
    std::vector<DeckPoint> down{joint, aisle.front()};
    down.insert(down.end(), from_lift.rbegin(), from_lift.rend());
    down.push_back(door);
    down.push_back(inside);
    walk.lift_path = axes.ToLonLat(down);
    walk.lift_distances_m = WalkMarks(down);
    walk.duration_s = RoundToDigits(MaxOf(walk.duration_s, walk.lift_distances_m.back() / kWalkMps + kLiftCloseS), 2);
    return walk;
  }
  for (int i = 0; i < count; ++i) {
    std::vector<DeckPoint> up{inside, door};
    up.insert(up.end(), from_lift.begin(), from_lift.end());
    up.push_back(queue[static_cast<std::size_t>(i)]);
    walk.gather.push_back({axes.ToLonLat(up), WalkMarks(up),
                           RoundToDigits(-kGatherS + (i / kLiftLoad) * kGatherGapS + (i % kLiftLoad) * 0.9, 1)});
  }
  return walk;
}

// --------------------------------------------------------------------------------------------- through the cabin

// The threshold, the cross aisle and the approach to each seat, joined to the walk over the deck. A configured fleet can use
// a smaller stand-in model: without a seat for everybody the walk ends at the door.
void AddSeatRoutes(BoardingSchedule& schedule, const CabinPath& cabin, const StandingAircraft& aircraft, double door_ahead_m,
                   const DeckAxes& axes) {
  const auto count = static_cast<std::size_t>(schedule.count);
  if (cabin.seat_approaches.size() < count) return;
  const double floor = *cabin.floor_height_m;
  const bool alighting = schedule.alighting;
  const double aisle_m = cabin.entry.empty() ? door_ahead_m : cabin.entry.back().forward_m;
  const std::vector<LonLat>& deck_path = schedule.path;
  const std::vector<double>& deck_marks = schedule.distances_m;
  std::vector<double> releases;
  double last_clear = 0.0;
  for (std::size_t seat = 0; seat < count; ++seat) {
    const AircraftPoint& approach = cabin.seat_approaches[seat];
    // From the sill inward, whichever way they walk it.
    std::vector<LonLat> places{alighting ? deck_path.front() : deck_path.back()};
    std::vector<double> heights{schedule.door_height_m};
    std::vector<double> distances{0.0};
    const auto go_on = [&](double forward_m, double right_m, double height_m) {
      const LonLat place = axes.ToLonLat(aircraft.At(forward_m, right_m));
      const LonLat& previous = places.back();
      const double east = (place.longitude_deg - previous.longitude_deg) * kMetresPerDegree * std::cos(Radians(place.latitude_deg));
      const double north = (place.latitude_deg - previous.latitude_deg) * kMetresPerDegree;
      const double metres = Hypot(east, north, height_m - heights.back());
      if (metres < 1e-6) return;
      places.push_back(place);
      heights.push_back(height_m);
      distances.push_back(distances.back() + metres);
    };
    for (const CabinPath::EntryStep& step : cabin.entry) go_on(step.forward_m, schedule.door_side * step.outboard_m, step.height_m);
    go_on(aisle_m, 0.0, floor);
    go_on(approach.forward_m, 0.0, floor);
    go_on(approach.forward_m, approach.right_m, floor);

    PassengerRoute route;
    const double cabin_m = distances.back();
    if (alighting) {
      route.path.assign(places.rbegin(), places.rend());
      route.path.insert(route.path.end(), deck_path.begin() + 1, deck_path.end());
      route.path_height_offsets_m.assign(heights.rbegin(), heights.rend());
      route.path_height_offsets_m.resize(route.path.size(), 0.0);
      for (std::size_t i = distances.size(); i-- > 0;) route.distances_m.push_back(cabin_m - distances[i]);
      for (std::size_t i = 1; i < deck_marks.size(); ++i) route.distances_m.push_back(cabin_m + deck_marks[i]);
      route.sill_distance_m = cabin_m;
    } else {
      route.sill_distance_m = deck_marks.back();
      route.path.assign(deck_path.begin(), deck_path.end() - 1);
      route.path.insert(route.path.end(), places.begin(), places.end());
      route.path_height_offsets_m.assign(deck_path.size() - 1, 0.0);
      route.path_height_offsets_m.insert(route.path_height_offsets_m.end(), heights.begin(), heights.end());
      route.distances_m.assign(deck_marks.begin(), deck_marks.end() - 1);
      for (const double metres : distances) route.distances_m.push_back(route.sill_distance_m + metres);
    }
    route.walk_s = route.distances_m.back() / kWalkMps;
    // The next person may approach outside while the previous one finds a seat.
    const double enters_s = alighting ? 0.0 : route.sill_distance_m / kWalkMps;
    const double release_s = MaxOf(releases.empty() ? 2.0 : releases.back() + kSpacingS, last_clear - enters_s);
    last_clear = release_s + (alighting ? route.sill_distance_m / kWalkMps : route.walk_s + kEnterS) + .5;
    releases.push_back(release_s);
    schedule.passenger_routes.push_back(std::move(route));
  }
  schedule.release_s = std::move(releases);
  if (alighting) {
    double clear_s = -std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i < count; ++i) {
      clear_s = MaxOf(clear_s, schedule.release_s[i] + (schedule.passenger_routes[i].sill_distance_m + 1.3) / kWalkMps);
    }
    schedule.door_clear_s = clear_s;
  }
  schedule.walk_height_m = cabin.walk_height_m;
  schedule.walk_width_m = cabin.walk_width_m;
}

// The whole movement, including the stairs and the transition to and from each seat.
//
// Times are seconds after release just as distances are metres after release. On arrival release is the first movement on
// the seat. The first distance interval is therefore a timed hold at zero, before leaving the seat approach.
void TimeMovement(BoardingSchedule& schedule, const SeatMotion& motion, const StandingAircraft& aircraft, double heading_deg,
                  const DeckAxes& axes) {
  const bool alighting = schedule.alighting;
  double ready = MaxOf(kStairOpenS, schedule.crew ? schedule.crew->at_post_s : 0.0) + kStairUnfoldS + .25;
  const double seat_s = *motion.seat_s;
  schedule.enter_s = seat_s;
  schedule.boarding_motion = StairMotion{heading_deg, *motion.run_m, *motion.treads, *motion.seat_top_m, ready - kStairUnfoldS - .25};
  std::vector<double> releases;
  for (std::size_t i = 0; i < schedule.passenger_routes.size(); ++i) {
    PassengerRoute& route = schedule.passenger_routes[i];
    const SeatMotion::Seat& seat = (*motion.seats)[i];
    const LonLat at = axes.ToLonLat(aircraft.At(*seat.forward_m, *seat.right_m));
    route.seat = PassengerRoute::Seat{*seat.figure, at, FloorModulo(heading_deg + *seat.facing_deg, 360.0)};
    const std::vector<double>& marks = route.distances_m;
    const auto sill = std::find(marks.begin(), marks.end(), route.sill_distance_m) - marks.begin();
    const auto foot = sill + (alighting ? 1 : -1);
    // Small pace differences by seat are deterministic, with a fixed stair cadence.
    const double pace = std::array{1., .966, 1.045, .987}[i % 4];
    std::vector<double> times{0.0};
    for (std::ptrdiff_t j = 0; j + 1 < std::ssize(marks); ++j) {
      const double metres = marks[static_cast<std::size_t>(j) + 1] - marks[static_cast<std::size_t>(j)];
      double seconds;
      if (j == std::min(foot, sill)) {
        seconds = static_cast<double>(*motion.treads) * *motion.step_s / pace;
      } else if (alighting ? j < sill : j >= sill) {
        seconds = MaxOf(.225, metres / (*motion.aisle_mps * pace));
      } else {
        seconds = metres / (kWalkMps * pace);
        if (j == foot || j == foot - 1) seconds += .35;  // leave room to settle the feet at the change of grade
      }
      if (alighting && j == 0) seconds += seat_s;
      times.push_back(times.back() + seconds);
    }
    route.walk_s = times.back();
    route.sill_s = times[static_cast<std::size_t>(sill)];
    route.foot_s = times[static_cast<std::size_t>(foot)];
    route.times_s = std::move(times);
    // Do not put two people in the narrow passage. A following traveller can
    // already be walking from the lounge before the previous one sits down.
    const double start = MaxOf(alighting ? ready : ready - route.foot_s, releases.empty() ? 2.0 : releases.back() + kSpacingS);
    releases.push_back(start);
    ready = start + (alighting ? route.foot_s : route.walk_s + seat_s) + .35;
  }
  schedule.release_s = std::move(releases);
  schedule.walk_s = alighting ? schedule.passenger_routes.front().foot_s : schedule.passenger_routes.front().sill_s;
  if (alighting) {
    if (schedule.crew) schedule.crew->hold_s = 0.0;  // included in the schedule, not added a second time by the display
    schedule.door_clear_s = ready + .5;
  }
}

}  // namespace

// ------------------------------------------------------------------------------------------------ the schedule

const BoardingDeck::BoardingPoint* BoardingDeck::PointOf(std::string_view gate) const {
  const auto found = std::find_if(boarding_points.begin(), boarding_points.end(), [&](const BoardingPoint& p) { return *p.gate == gate; });
  return found == boarding_points.end() ? nullptr : &*found;
}

const BoardingDeck::Stand* BoardingDeck::StandOf(std::string_view gate) const {
  const auto found = std::find_if(stands->begin(), stands->end(), [&](const Stand& s) { return *s.id == gate; });
  return found == stands->end() ? nullptr : &*found;
}

std::optional<BoardingSchedule> PrepareBoarding(const BoardingDeck& deck, const AircraftDoor& spec, const BoardingRequest& request) {
  if (request.count == 0) return std::nullopt;
  const BoardingDeck::BoardingPoint* const point = deck.PointOf(request.gate);
  // Older layouts keep the plan they had rather than being given a building.
  if (!point) return std::nullopt;
  const bool alighting = request.alighting;
  const DeckAxes axes(*deck.frame);
  const BoardingDeck::Stand* const stand = deck.StandOf(request.gate);
  if (!stand) throw UnknownStand("boarding: no stand " + std::string(request.gate));

  StandingAircraft aircraft;
  aircraft.place = axes.ToDeck(*stand->center);
  if (request.stand_position) aircraft.place = axes.FromLonLat(*request.stand_position);
  const DeckPoint centre = axes.ToDeck(*point->center);
  const ShelterFace shelter(centre, *point->size, aircraft.place);
  // A stand with a lounge: people come and go by its door, not by the face of the building inside it.
  const DeckPoint start = point->lounge ? axes.ToDeck(*point->lounge->outside) : shelter.Outside();

  const auto& [from, to, datum] = request.taxi;
  EastNorth course{(to.longitude_deg - from.longitude_deg) * std::cos(Radians(from.latitude_deg)), to.latitude_deg - from.latitude_deg};
  if (request.parked_heading_deg) {
    const double angle = Radians(*request.parked_heading_deg);
    course = {std::sin(angle), std::cos(angle)};
  }
  const DeckPoint ahead = axes.ToDeck(course);
  const double metres = Hypot(ahead.x_m, ahead.y_m);
  const double length = metres != 0.0 ? metres : 1.0;
  aircraft.forward = {ahead.x_m / length, ahead.y_m / length};
  aircraft.right = {aircraft.forward.y_m, -aircraft.forward.x_m};
  const double lounge_side = foundation::numeric::Sum({(centre.x_m - aircraft.place.x_m) * aircraft.right.x_m,
                                                       (centre.y_m - aircraft.place.y_m) * aircraft.right.y_m});
  aircraft.door_side = lounge_side >= 0 ? 1 : -1;

  const SeatMotion* motion = spec.cabin && spec.cabin->boarding ? &*spec.cabin->boarding : nullptr;
  if (motion && motion->seats->size() < static_cast<std::size_t>(request.count)) motion = nullptr;
  const double run = motion ? *motion->run_m : 1.3;
  const DeckPoint door = aircraft.BesideDoorSide(spec.right_m, spec.forward_m);
  const DeckPoint step = aircraft.Outward(door, run);
  const DeckPoint approach = aircraft.BesideDoorSide(spec.right_m + run, MaxOf(4.5, spec.forward_m + 2));
  // A stand's own lounge is behind the door its walk starts at, so it is never between that door and the aircraft.
  const DeckObstacles obstacles = ObstaclesOf(deck, point->lounge ? point : nullptr);

  // The aircraft itself is in the way too: its pieces at walking height, set on this stand, turned with the aircraft and
  // given a margin. A piece the door's own step stands in is the door's own structure (a wing the door opens over), and is
  // left to the last few metres.
  std::vector<DeckRing> rings = AircraftRings(spec, aircraft.place, aircraft.forward, aircraft.right, kAircraftMarginM,
                                              motion ? RingGrowth::kByEdge : RingGrowth::kByCorner);
  std::erase_if(rings, [&](const DeckRing& ring) { return InsideRing(step, ring) || InsideRing(start, ring); });
  std::vector<DeckPoint> points = WalkToDoor(aircraft, start, step, door, approach, obstacles, rings, motion != nullptr);
  if (alighting) {
    std::reverse(points.begin(), points.end());
    // Cross the doorway only at the destination, then disappear inside.
    DeckPoint inside = shelter.Inside();
    if (point->lounge) {
      const DeckPoint exit = axes.ToDeck(*point->lounge->door);
      inside = {2 * exit.x_m - start.x_m, 2 * exit.y_m - start.y_m};  // as far inside the door as the walk began outside it
    }
    points.push_back(inside);
  }

  BoardingSchedule schedule;
  schedule.gate = request.gate;
  schedule.facility = *point->id;
  schedule.datum = datum;
  schedule.count = request.count;
  schedule.alighting = alighting;
  schedule.path = axes.ToLonLat(points);
  schedule.distances_m = WalkDistances(points);
  schedule.walk_s = schedule.distances_m.back() / kWalkMps;
  for (int i = 0; i < request.count; ++i) schedule.release_s.push_back(2 + i * kSpacingS);
  schedule.door_side = aircraft.door_side;
  schedule.door_height_m = spec.height_m;
  if (point->lounge) {
    schedule.lounge = WalkInLounge(*point->lounge, alighting ? points.back() : points.front(), axes, request.count, alighting);
  }
  schedule.walk_visible = spec.walk_visible;
  if (spec.walk_visible) {
    std::optional<CrewStation> station = StationOf(deck, request.gate, CrewRole::kStair);
    if (!station) station = CrewStation{start, {}, 0.0};  // a lounge without the crew's places (or a shelter): from its door
    // the stand's own room is in the crew's way too: they leave it by its door, not through its wall
    const DeckObstacles in_crew_way{point->lounge ? ObstaclesOf(deck).boxes : obstacles.boxes, obstacles.bounds};
    schedule.crew = WalkOfStairHand(*station, aircraft, step, door, stand->radius_m, in_crew_way, rings, axes, alighting);
  }
  if (spec.exterior_only) {
    schedule.exterior_limit_m = alighting ? schedule.distances_m[1] : schedule.distances_m[schedule.distances_m.size() - 2];
  }
  if (spec.cabin) AddSeatRoutes(schedule, *spec.cabin, aircraft, spec.forward_m, axes);
  const std::vector<PassengerRoute>& routes = schedule.passenger_routes;
  const bool measured = motion && !routes.empty();
  if (measured) {
    TimeMovement(schedule, *motion, aircraft, FloorModulo(Degrees(std::atan2(course.east_m, course.north_m)), 360.0), axes);
  }

  // Reserve enough time to retract the steps before shutting the hatch.
  const double stow_s = measured ? kStairUnfoldS + 2.1 : 2.0;
  if (schedule.release_s.empty()) throw std::invalid_argument("max() iterable argument is empty");
  double last_s = -std::numeric_limits<double>::infinity();
  for (std::size_t i = 0; i < schedule.release_s.size(); ++i) {
    last_s = MaxOf(last_s, schedule.release_s[i] + (routes.empty() ? schedule.walk_s : routes[i].walk_s) + schedule.enter_s + stow_s);
  }
  schedule.duration_s = RoundToDigits(last_s, 3);
  if (schedule.crew && alighting && !measured) {
    // Nobody steps out before the stair is down: on the screen the getting off starts this much later than the
    // schedule says (the aircraft is held for the schedule's own duration, which does not change).
    const double first = schedule.release_s[0] + (routes.empty() ? 0.0 : routes[0].sill_distance_m / kWalkMps);
    const double ready = MaxOf(kStairOpenS, schedule.crew->at_post_s) + kStairUnfoldS + 0.2;
    schedule.crew->hold_s = RoundToDigits(MaxOf(0.0, ready - first), 2);
  }
  return schedule;
}

double TaxiDelay(const BoardingSchedule& boarding, double begins_s) { return MaxOf(0.0, boarding.duration_s - begins_s); }

int BoardingSchedule::Aboard(double elapsed_s) const {
  if (alighting && crew) elapsed_s -= MaxOf(0.0, crew->hold_s.value_or(0.0));
  int aboard = 0;
  for (std::size_t i = 0; i < release_s.size(); ++i) {
    if (alighting) {
      aboard += elapsed_s < release_s[i];
    } else {
      aboard += elapsed_s >= release_s[i] + (passenger_routes.empty() ? walk_s : passenger_routes[i].walk_s) + enter_s;
    }
  }
  return aboard;
}

std::optional<GatheringParty> GatherParty(const BoardingDeck& deck, std::string_view gate, int count) {
  const BoardingDeck::BoardingPoint* const point = deck.PointOf(gate);
  if (count == 0 || !point || !point->lounge || !point->lounge->lift) return std::nullopt;
  const DeckAxes axes(*deck.frame);
  const DeckPoint door = axes.ToDeck(*point->lounge->outside);
  LoungeWalk walk = WalkInLounge(*point->lounge, door, axes, count, false);
  return GatheringParty{std::string(gate), *point->id, count, axes.ToLonLat(door), std::move(walk)};
}

}  // namespace aerodt::models
