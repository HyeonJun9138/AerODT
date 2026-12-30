// A read-only walk through one installed concourse. The day and the gate assignments belong to operations.
// Unlike the rectangular studio, this floor can be round or rotated, with a separate lift at each gate.
#include "aerodt/engine/simulation/terminal_flow.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>
#include <queue>
#include <stdexcept>
#include <tuple>
#include <utility>

#include "aerodt/foundation/random/mersenne_twister.hpp"
#include "aerodt/models/boarding_records.hpp"

namespace aerodt::engine::simulation {
namespace concourse {

using foundation::random::MersenneTwister;
using foundation::records::Json;
using models::FacilityKind;
using Point = models::FloorPoint;
constexpr double kInf = std::numeric_limits<double>::infinity();
constexpr double kClearance = 0.29;
constexpr double kGateLeadS = 44;
constexpr double kLiftDoorS = models::kLiftCloseS;
constexpr double kStandingRoom = 0.68;

Point Read(const Json& pair) { return {pair.At(0).AsReal(), pair.At(1).AsReal()}; }
Point Delta(Point a, Point b) { return {a[0] - b[0], a[1] - b[1]}; }
double Dot(Point a, Point b) { return a[0] * b[0] + a[1] * b[1]; }
double Length(Point a) { return std::hypot(a[0], a[1]); }
Point Unit(Point a) {
  const double n = Length(a);
  if (n < 1e-6) return {0, 1};
  return {a[0] / n, a[1] / n};
}
Point Right(Point forward) { return {forward[1], -forward[0]}; }
Point Plus(Point a, Point dir, double m) { return {a[0] + dir[0] * m, a[1] + dir[1] * m}; }
double Bearing(Point dir) { return std::atan2(dir[0], dir[1]) * 180 / std::numbers::pi; }
double Stamp(const Json& row, std::string_view name, double otherwise = -1) {
  const Json* value = row.Find(name);
  return value && value->IsNumber() ? value->AsReal() : otherwise;
}

// The deck walk ends per traveller, not at the end of the last person's route.
// The stair and the lift alternate as in LoungeWalk::ToRecord and passenger_boarding.js.
double ArrivalS(const models::BoardingSchedule& walk, std::size_t index) {
  const double hold = walk.crew ? walk.crew->hold_s.value_or(0.) : 0.;
  if (index >= walk.release_s.size() || !walk.walk_visible) return hold + walk.duration_s;
  double end = hold + walk.release_s[index] +
               (index < walk.passenger_routes.size() ? walk.passenger_routes[index].walk_s : walk.walk_s);
  if (walk.lounge) {
    const auto& lounge = *walk.lounge;
    const bool ride = index % 2 && index < lounge.queue.size() && lounge.lift && !lounge.lift_distances_m.empty();
    const auto& lengths = ride ? lounge.lift_distances_m : lounge.distances_m;
    if (!lengths.empty()) end += lengths.back() / models::kWalkMps;
    if (ride) end += models::kLiftCloseS;
  }
  return end;
}

// An inflated rectangle and an exact segment test in its own axes. A crossing between two samples is
// a collision too. This matters particularly for the 34 cm glass walls at the entrance.
struct Rect {
  Point center, right, forward;
  double x, y;

  static Rect Of(const Json& ring) {
    const Point a = Read(ring.At(0)), b = Read(ring.At(1)), c = Read(ring.At(2));
    return {Plus(a, Delta(c, a), .5), Unit(Delta(b, a)), Unit(Delta(c, b)),
            Length(Delta(b, a)) / 2 + kClearance, Length(Delta(c, b)) / 2 + kClearance};
  }
  bool Cuts(Point a, Point b) const {
    const Point d = Delta(b, a);
    const Point base = Delta(a, center);
    double begin = 0, end = 1;
    const auto slab = [&](Point axis, double bound) {
      const double step = Dot(axis, d), offset = Dot(axis, base);
      if (std::abs(step) < 1e-8) return std::abs(offset) < bound;
      const double lo = (-bound - offset) / step, hi = (bound - offset) / step;
      begin = std::max(begin, std::min(lo, hi));
      end = std::min(end, std::max(lo, hi));
      return begin <= end;
    };
    return slab(right, x) && slab(forward, y);
  }
};

// A sparse visibility graph for this floor only. Connect a pair of doors just once, then give all
// travellers the same shortest walk. There is deliberately no straight-through-walls fallback.
class Aisles {
 public:
  Aisles(const Json& terminal, const Json& plan) {
    for (const Json& p : terminal.At("outline_m").AsList()) outline_.push_back(Read(p));
    for (const Json& box : plan.At("blocks_m").AsList()) solids_.push_back(Rect::Of(box));
    solids_.push_back(Rect::Of(plan.At("entry").At("outline_m")));
    for (const Json& core : terminal.At("cores").AsList()) {
      const Point center = Read(core.At("center_m")), size = Read(core.At("size_m"));
      const Point inward = Unit(Delta(Read(core.At("landing_m")), center));
      solids_.push_back({center, Right(inward), inward, size[0] / 2 + kClearance, size[1] / 2 + kClearance});
    }
    if (const auto* fittings = terminal.Find("fittings")) {
      for (const Json& box : fittings->At("blocks_m").AsList()) solids_.push_back(Rect::Of(box));
    }
    for (const auto& rect : solids_) {
      for (int x : {-1, 1}) {
        for (int y : {-1, 1}) {
          const Point p = Plus(Plus(rect.center, rect.right, x * (rect.x + .06)), rect.forward, y * (rect.y + .06));
          if (Free(p)) corners_.push_back(p);
        }
      }
    }
    edges_.resize(corners_.size());
    for (std::size_t i = 0; i < corners_.size(); ++i) {
      for (std::size_t j = 0; j < i; ++j) {
        const Point delta = Delta(corners_[i], corners_[j]);
        // A local graph around the 12 m column grid. A destination is also tested directly
        // from every expanded corner, including across an open floor.
        if (Dot(delta, delta) > 22 * 22 || !Clear(corners_[i], corners_[j])) continue;
        const double d = Length(delta);
        edges_[i].emplace_back(j, d);
        edges_[j].emplace_back(i, d);
      }
    }
  }

  bool Clear(Point a, Point b) const {
    return std::none_of(solids_.begin(), solids_.end(), [&](const Rect& r) { return r.Cuts(a, b); });
  }
  bool Free(Point p) const {
    if (!Clear(p, p)) return false;
    // Both supported deck outlines (radial and rectangular) are convex.
    bool positive = false, negative = false;
    Point a = outline_.back();
    for (const Point& b : outline_) {
      const Point normal = Right(Unit(Delta(b, a)));
      const double d = Dot(Delta(p, a), normal);
      positive |= d > 0;
      negative |= d < 0;
      if (std::abs(d) < kClearance || (positive && negative)) return false;
      a = b;
    }
    return true;
  }

  std::optional<Point> Near(Point p, double reach = 3.0) const {
    if (Free(p)) return p;
    for (double r = .25; r <= reach; r += .25) {
      for (int i = 0; i < 16; ++i) {
        const double angle = i * std::numbers::pi / 8;
        const Point candidate = Plus(p, {std::cos(angle), std::sin(angle)}, r);
        if (Free(candidate)) return candidate;
      }
    }
    return {};
  }

  double Metres(Point a, Point b) {
    const auto& path = Path(a, b);
    if (path.empty()) return kInf;
    double total = 0;
    for (const Point& next : path) {
      total += Length(Delta(next, a));
      a = next;
    }
    return total;
  }

  const std::vector<Point>& Path(Point a, Point b) {
    auto [entry, fresh] = paths_.try_emplace({a, b});
    auto& path = entry->second;
    if (!fresh) return path;
    if (Clear(a, b)) {
      path.push_back(b);
      return path;
    }
    using Link = std::pair<double, std::size_t>;
    std::priority_queue<Link, std::vector<Link>, std::greater<>> pending;
    const std::size_t count = corners_.size();
    std::vector<double> costs(count, kInf);
    std::vector<std::size_t> previous(count, count);
    for (std::size_t i = 0; i < count; ++i) {
      if (!Clear(a, corners_[i])) continue;
      costs[i] = Length(Delta(a, corners_[i]));
      pending.emplace(costs[i], i);
    }
    double best = kInf;
    std::size_t last = count;
    while (!pending.empty()) {
      const auto [cost, i] = pending.top();
      pending.pop();
      if (cost > costs[i]) continue;
      if (cost >= best) break;
      const double goal = cost + Length(Delta(b, corners_[i]));
      if (goal < best && Clear(corners_[i], b)) {
        best = goal;
        last = i;
      }
      for (const auto& [j, d] : edges_[i]) {
        if (cost + d >= costs[j]) continue;
        previous[j] = i;
        costs[j] = cost + d;
        pending.emplace(costs[j], j);
      }
    }
    if (last == count) return path;
    for (std::size_t i = last; i != count; i = previous[i]) path.push_back(corners_[i]);
    std::reverse(path.begin(), path.end());
    path.push_back(b);
    return path;
  }

 private:
  std::vector<Point> outline_, corners_;
  std::vector<Rect> solids_;
  std::vector<std::vector<std::pair<std::size_t, double>>> edges_;
  std::map<std::pair<Point, Point>, std::vector<Point>> paths_;
};

// Each mark describes what happens until the next one. Waiting, looking at a screen and sitting carry
// their own bearing. A moving mark faces the next mark. Angles are degrees clockwise from north.
enum class Action { kWalk, kQueue, kKiosk, kId, kScreen, kFood, kShop, kRest, kSit, kWait, kGate, kLift, kExit, kGone };

struct Mark {
  double at;
  Point where;
  Action action;
  double bearing;
};

struct Traveller {
  std::string flight, gate;
  int number{};
  bool inbound{};
  double due{}, present{}, call{}, speed{};
  double kiosk{}, id_s{}, security{}, gate_s{}, visit{};
  int unit{-1};
  Point place{};
  std::vector<Mark> steps;

  void MarkHere(Action action, double heading = 0) { steps.push_back({present, place, action, heading}); }
  void Stand(double duration, Action action, double heading) {
    if (duration <= 0) return;
    MarkHere(action, heading);
    present += duration;
  }
  void Go(Point p) {
    const Point dist = Delta(p, place);
    const double seconds = Length(dist) / speed;
    if (seconds > .001) {
      MarkHere(Action::kWalk, Bearing(dist));
      present += seconds;
    }
    place = p;
  }
  bool Follow(Aisles& floor, Point target) {
    const auto& path = floor.Path(place, target);
    if (path.empty()) return false;
    for (Point point : path) Go(point);
    return true;
  }

  Json Record() const {
    Json::List track;
    track.reserve(steps.size() * 5);
    const auto short_value = [](double value) { return std::round(value * 1000) / 1000; };
    for (const Mark& step : steps) {
      track.emplace_back(short_value(step.at));
      track.emplace_back(short_value(step.where[0]));
      track.emplace_back(short_value(step.where[1]));
      track.emplace_back(static_cast<int>(step.action));
      track.emplace_back(short_value(step.bearing));
    }
    return Json::Object({{"flight", flight}, {"gate", gate}, {"number", number}, {"inbound", inbound},
                         {"track", std::move(track)}});
  }
};

struct Counter {
  Point point;
  double heading;
  Action action;
  double free_s{-kInf};
  Point threshold{}, service{};
};
struct Seat {
  Point point, approach;
  double heading;
  double free_s{-kInf};
};
struct Gate {
  Point landing, door, forward;
  double heading;
  std::vector<Seat> seats;
  double ready{-kInf};
};

struct Lane {
  Point id, screen, end;
  double id_free{-kInf}, scanner_free{-kInf};
  std::vector<double> waiting;
};

class VisitDay {
 public:
  VisitDay(const Json& terminal, const Json& plan) : floor_(terminal, plan) {
    const auto& entry = plan.At("entry");
    center_ = Read(entry.At("center_m"));
    ahead_ = Unit(Read(entry.At("facing_m")));
    right_ = Right(ahead_);
    heading_ = Bearing(ahead_);
    if (const auto* fittings = terminal.Find("fittings")) {
      for (const Json& point : fittings->At("kiosks_m").AsList()) {
        kiosks_.push_back({Plus(Read(point), ahead_, .96), heading_ + 180, Action::kKiosk});
      }
    }
    if (const auto* layout = terminal.Find("deck")) deck_ = models::boarding_records::DeckOf(*layout);
    for (const Json& row : plan.At("security").At("lanes").AsList()) {
      const Point screen = Read(row.At("center_m"));
      const Point arch = Plus(Plus(screen, ahead_, 1), right_, .355);
      const Point end = Plus(arch, ahead_, 3.35);
      if (floor_.Free(end)) lanes_.push_back({Plus(screen, ahead_, -4.65), arch, end, -kInf, -kInf, {}});
    }
    if (lanes_.empty()) throw std::invalid_argument("terminal: no passable screening lane");
    exit_ = floor_.Near(Hall(12, 10.6)).value_or(lanes_.back().end);
    for (const Json& core : terminal.At("cores").AsList()) {
      const Point center = Read(core.At("center_m")), landing = Read(core.At("landing_m"));
      const Point axis = Unit(Delta(landing, center));
      const Point door = Plus(Plus(center, Right(axis), .6), axis, Read(core.At("size_m"))[1] * .5 + .45);
      if (const auto spot = floor_.Near(door, 2.5)) {
        gates_[core.At("gate").AsText()] = {floor_.Near(landing).value_or(*spot), *spot, axis, Bearing(Delta(center, *spot)), {}};
      }
    }
    for (const Json& lounge : plan.At("lounges").AsList()) {
      auto gate = gates_.find(lounge.At("gate").AsText());
      if (gate == gates_.end()) continue;
      for (const Json& row : lounge.At("rows").AsList()) {
        const Point dir = Unit(Read(row.At("facing_m")));
        for (const Json& seat : row.At("seats_m").AsList()) {
          const Point at = Read(seat), approach = Plus(at, dir, .88);
          if (floor_.Free(approach)) gate->second.seats.push_back({at, approach, Bearing(dir)});
        }
      }
    }
    for (const Json& unit : plan.At("units").AsList()) {
      // Retail is placed against the perimeter. Pick the face looking into the floor, including
      // installed layouts whose stored normal faces the curtain wall.
      const Point center = Read(unit.At("center_m"));
      const Point axis = Unit(Read(unit.At("facing_m")));
      const Point facing = Dot(center, axis) > 0 ? Point{-axis[0], -axis[1]} : axis;
      const Point face = Plus(center, facing, Read(unit.At("size_m"))[1] * .5);
      const auto& kind = unit.At("kind").AsText();
      const auto action = kind == "cafe" || kind == "restaurant" ? Action::kFood
                          : kind == "toilet"                     ? Action::kRest
                                                                 : Action::kShop;
      // Enter through the open bay in the glazing, then fan out in the clear central aisle.
      // A restroom visit ends at its privacy screen.
      const double width = Read(unit.At("size_m"))[0];
      const int bays = std::max(1, static_cast<int>(std::round(width / 3)));
      const double side = action == Action::kRest || bays % 2 ? 0. : -width / bays / 2;
      const Point entrance = Plus(face, Right(facing), side);
      const Point outside = Plus(entrance, facing, .76);
      const Point threshold = Plus(entrance, facing, -.72);
      const int capacity = action == Action::kRest ? 1 : 3;
      for (int slot = 0; slot < capacity && floor_.Free(outside); ++slot) {
        const Point at = action == Action::kRest ? threshold :
                         Plus(Plus(center, facing, action == Action::kFood ? -.46 : .22),
                              Right(facing), (slot - 1) * .82);
        units_.push_back({outside, Bearing({-facing[0], -facing[1]}), action, -kInf, threshold, at});
      }
    }
  }

  Point Hall(double x, double y) const { return Plus(Plus(center_, right_, x), ahead_, y); }

  void Add(const Json& row) {
    const bool inbound = row.At("direction").AsText() == "arrival";
    const double planned = Stamp(row, "time_s");
    const double actual = Stamp(row, inbound ? "ata_s" : "atd_s");
    if ((inbound && actual < 0) || planned < 0 || row.TextOr("status", "") == "cancelled") return;
    const std::string gate = row.TextOr("gate", "");
    const std::string flight = row.At("flight_id").AsText();
    const auto passengers = row.At("passengers").AsInteger();
    if (passengers <= 0) return;
    if (passengers > 32 || people_.size() + static_cast<std::size_t>(passengers) > 6000) throw std::invalid_argument("terminal: too many passengers");
    // A recorded watch has the pose at the stand. Reuse the same doors, stairs, aisle and
    // seat sequence as the real day, finishing before the first centimetre of taxi.
    std::optional<models::BoardingSchedule> walk;
    if (const auto* pose = row.Find("pose"); pose && deck_ && actual >= 0 && deck_->PointOf(gate)) {
      models::BoardingRequest request;
      request.gate = gate;
      request.count = static_cast<int>(passengers);
      request.alighting = inbound;
      request.stand_position = models::LonLat{pose->At(0).AsReal(), pose->At(1).AsReal()};
      request.parked_heading_deg = pose->At(2).AsReal();
      const auto door = models::boarding_records::DoorOf(row.At("door"));
      walk = models::PrepareBoarding(*deck_, door, request);
    }
    const auto begins = Stamp(row, "boarding_s", actual >= 0 ? actual - (walk ? walk->duration_s : 0.) : planned);
    // Gathering is tied to the aircraft's readiness. Dispatch can come minutes later,
    // especially on a shared taxiway or with a carrier still approaching the skids.
    const double gather = Stamp(row, "gather_s", begins);
    const auto* descent = row.Find("descent_s");
    if (walk) walks_.push_back(Json::Object({{"flight", flight}, {"gate", gate}, {"inbound", inbound},
                                            {"start_s", inbound ? actual : begins}, {"gather_s", gather},
                                            {"walk", walk->ToRecord()}}));
    for (int i = 0; i < passengers; ++i) {
      Traveller p;
      p.flight = flight;
      p.gate = gate;
      p.number = i;
      p.inbound = inbound;
      p.due = inbound ? actual : begins;
      // A delay changes the call, not the passenger's trip to the terminal. No future flight is
      // allowed to change a draw already made for this traveller.
      MersenneTwister rng(flight + (inbound ? "/in/" : "/out/") + std::to_string(i));
      const auto draw = [&](const models::Spread& dist) { return rng.Gauss(dist.mean, dist.deviation); };
      const auto service = [&](FacilityKind kind) { return std::max(2.0, draw(*models::SpecOf(kind).service_s)); };
      p.speed = habits_.walk_mps * (.90 + .20 * rng.Random());
      if (inbound) {
        const auto index = static_cast<std::size_t>(i);
        const double leave = descent && index < descent->AsList().size() ? descent->At(index).AsReal()
                             : walk ? actual + ArrivalS(*walk, index)
                                    : Stamp(row, "unloaded_s", actual) + i * .9;
        p.present = std::max(actual, leave) + kLiftDoorS;
        if (rng.Random() < habits_.arrival_restroom_share) {
          Pick(p, rng, Action::kRest, draw(habits_.restroom_min));
        }
      } else {
        // Reserve the same lift loads as GatherParty, including the gap for a second trip.
        // Arrivals are drawn once from the planned time, irrespective of delays.
        p.due = gather - models::kGatherS + (i / models::kLiftLoad) * models::kGatherGapS +
                (i % models::kLiftLoad) * .9;
        p.present = planned - std::clamp(60 * draw(habits_.arrive_before_min), models::kGatherS + 225., 5400.);
        p.call = p.due - kGateLeadS + 7 * (i % models::kLiftLoad);
        p.kiosk = rng.Random() < habits_.kiosk_share && !kiosks_.empty() ? service(FacilityKind::kKiosk) : 0;
        p.id_s = service(FacilityKind::kIdCheck);
        p.security = service(FacilityKind::kSecurityLane);
        p.gate_s = service(FacilityKind::kGate);
        // A traveller needing in-person check-in allows for it before leaving home.
        // This draw stays anchored to the published schedule even when the gate is late.
        p.present = std::min(p.present, planned - models::kGatherS - 225 - p.kiosk);
        if (rng.Random() < habits_.restroom_share) Pick(p, rng, Action::kRest, draw(habits_.restroom_min));
        else if (rng.Random() < habits_.shop_share) Pick(p, rng, Action::kShop, draw(habits_.shop_min));
        else if (rng.Random() < habits_.fnb_share) Pick(p, rng, Action::kFood, draw(habits_.fnb_min));
      }
      people_.push_back(std::move(p));
    }
  }

  void Pick(Traveller& p, MersenneTwister& rng, Action action, double minutes) const {
    if (minutes <= 0 || units_.empty()) return;
    const auto offset = static_cast<std::size_t>(rng.Random() * units_.size());
    for (std::size_t i = 0; i < units_.size(); ++i) {
      const auto index = (offset + i) % units_.size();
      if (units_[index].action == action) {
        p.unit = static_cast<int>(index);
        p.visit = std::min(30.0, minutes) * 60;
        return;
      }
    }
  }

  void In(Traveller& p) {
    p.place = Hall(1.6 - .8 * (p.number % 3), -2.95);
    if (p.kiosk) {
      auto& kiosk = *std::min_element(kiosks_.begin(), kiosks_.end(),
                                      [](const Counter& a, const Counter& b) { return a.free_s < b.free_s; });
      const Point lobby = Plus(kiosk.point, ahead_, -1.7 - Dot(Delta(kiosk.point, center_), ahead_));
      p.Go(lobby);
      p.Stand(kiosk.free_s - p.present, Action::kQueue, kiosk.heading);
      p.Go(kiosk.point);
      p.Stand(p.kiosk, Action::kKiosk, kiosk.heading);
      kiosk.free_s = p.present;
      p.Go(lobby);
    }
  }

  void Screen(Traveller& p) {
    // The two counters are independent. An occupied scanner holds the next person downstream of ID.
    auto& lane = *std::min_element(lanes_.begin(), lanes_.end(), [&](const auto& a, const auto& b) {
      const auto ready = [&](const auto& l) {
        return std::max(l.id_free, p.present) + Length(Delta(p.place, l.id)) / p.speed;
      };
      return ready(a) < ready(b);
    });
    auto& q = lane.waiting;
    q.erase(q.begin(), std::upper_bound(q.begin(), q.end(), p.present));
    const auto slot = [&](std::size_t position) {
      // At the end of the short entrance hall the line turns outward, clear of the street lift.
      const double side = Dot(Delta(lane.id, center_), right_) < 0 ? -1 : 1;
      return Plus(Plus(lane.id, ahead_, -.9 - .75 * std::min<std::size_t>(4, position)), right_,
                  position > 4 ? side * .75 * std::min<std::size_t>(position - 4, 10) : 0);
    };
    std::size_t position = q.size();
    p.Go(slot(position));
    for (double free_s : q) {
      p.Stand(free_s - p.present, Action::kQueue, heading_);
      p.Go(slot(--position));
    }
    p.Stand(lane.id_free - p.present, Action::kQueue, heading_);
    p.Go(lane.id);
    p.Stand(p.id_s, Action::kId, heading_);
    lane.id_free = p.present;
    q.push_back(lane.id_free);
    p.Go(Plus(lane.id, ahead_, 3.22));
    p.Stand(lane.scanner_free - p.present, Action::kQueue, heading_);
    p.Go(lane.screen);
    p.Stand(p.security, Action::kScreen, heading_);
    lane.scanner_free = p.present;
    p.Go(lane.end);
  }

  void Visit(Traveller& p, Gate* gate = nullptr) {
    if (p.unit < 0) return;
    auto& counter = units_[p.unit];
    auto& ready = counter.free_s;
    const double access = (Length(Delta(counter.threshold, counter.point)) +
                           Length(Delta(counter.threshold, counter.service))) / p.speed;
    const double travel = floor_.Metres(p.place, counter.point) / p.speed + access;
    const double back = gate ? floor_.Metres(counter.point, gate->landing) / p.speed : 0.;
    const double budget = p.inbound ? 1800 : p.call - p.present - back - access - 12;
    // Skip optional errands if the flight is already calling or the counter is occupied.
    const double dwell = std::min(p.visit, budget - travel);
    if (dwell < 30 || ready > p.present + travel) return;
    if (!p.Follow(floor_, counter.point)) return;
    p.Go(counter.threshold);
    p.Go(counter.service);
    p.Stand(dwell, counter.action, counter.heading);
    ready = p.present;
    p.Go(counter.threshold);
    p.Go(counter.point);
  }

  void Lounge(Traveller& p, Gate& gate) {
    const double last_call = p.call;
    for (Seat& seat : gate.seats) {
      if (seat.free_s > p.present || last_call <= p.present + 12) continue;
      if (!p.Follow(floor_, seat.approach)) continue;
      if (last_call > p.present + 8) {
        p.Go(seat.point);
        p.Stand(last_call - p.present, Action::kSit, seat.heading);
        seat.free_s = p.present + 1;
        p.Go(seat.approach);
      }
      return;
    }
    // A full lounge does not acquire more chairs. Wait in the concourse beside the assigned gate.
    const Point where = Plus(gate.landing, Right(Unit(Delta(gate.door, gate.landing))),
                             (p.number % 6 - 2.5) * kStandingRoom);
    if (const auto near = floor_.Near(where); near && p.Follow(floor_, *near)) {
      p.Stand(last_call - p.present, Action::kWait, gate.heading);
    }
  }

  void Board(Traveller& p, Gate& gate) {
    if (!p.Follow(floor_, gate.landing)) {
      ++unrouted_;
      return;
    }
    p.Stand(gate.ready - p.present, Action::kQueue, gate.heading);
    if (!p.Follow(floor_, gate.door)) {
      ++unrouted_;
      return;
    }
    p.Stand(p.gate_s, Action::kGate, gate.heading);
    gate.ready = p.present;
    // Queue in the cabin, with one space per member of this trip.
    p.Go(Plus(gate.door, gate.forward, -2.6 + (p.number % models::kLiftLoad) * .69));
    p.Stand(p.due - p.present, Action::kLift, gate.heading);
    if (p.present > p.due + .001) ++tight_;
  }

  Json Result() {
    const auto in_order = [&] {
      std::stable_sort(people_.begin(), people_.end(), [](const auto& a, const auto& b) { return a.present < b.present; });
    };
    in_order();
    for (auto& p : people_) {
      if (!p.inbound) In(p);
    }
    in_order();
    for (auto& p : people_) {
      if (!p.inbound) Screen(p);
    }
    in_order();
    for (auto& p : people_) {
      auto gate = gates_.find(p.gate);
      if (p.inbound) {
        if (gate == gates_.end()) continue;
        p.place = gate->second.door;
        p.Stand(1.2, Action::kLift, gate->second.heading + 180);
        p.Follow(floor_, gate->second.landing);
        Visit(p);
        if (p.Follow(floor_, exit_)) p.Stand(2, Action::kExit, heading_ + 180);
        else ++unrouted_;
      } else {
        if (gate != gates_.end()) {
          Visit(p, &gate->second);
          Lounge(p, gate->second);
        }
        else {
          // A missing stand is not a licence to send someone to G1.
          p.Stand(std::max(604800., p.due) - p.present, Action::kWait, heading_);
          ++unassigned_;
        }
      }
    }
    in_order();
    Json::List tracks;
    for (auto& p : people_) {
      if (p.steps.empty()) continue;
      if (!p.inbound) {
        if (auto gate = gates_.find(p.gate); gate != gates_.end()) Board(p, gate->second);
      }
      p.MarkHere(Action::kGone);
      tracks.push_back(p.Record());
    }
    const models::CongestionMeasure congestion;
    return Json::Object({
        {"walks", std::move(walks_)}, {"tracks", std::move(tracks)}, {"unrouted", unrouted_}, {"unassigned", unassigned_}, {"tight", tight_},
        {"lanes", lanes_.size()}, {"threshold", congestion.very_congested},
        {"weights", Json::Array({congestion.weights[0], congestion.weights[1], congestion.weights[2]})},
        {"id_s", models::SpecOf(FacilityKind::kIdCheck).service_s->mean},
        {"screen_s", models::SpecOf(FacilityKind::kSecurityLane).service_s->mean},
        {"exit", Json::Array({exit_[0], exit_[1]})},
        {"actions", Json::Array({"walk", "queue", "kiosk", "id", "screen", "food", "shop", "restroom", "sit",
                                 "wait", "gate", "lift", "exit", "gone"})}});
  }

 private:
  const models::PassengerHabits habits_;
  Aisles floor_;
  Point center_, ahead_, right_, exit_;
  double heading_{};
  std::optional<models::BoardingDeck> deck_;
  Json::List walks_;
  std::vector<Counter> kiosks_;
  std::vector<Lane> lanes_;
  std::map<std::string, Gate> gates_;
  std::vector<Counter> units_;
  std::vector<Traveller> people_;
  int unrouted_{}, unassigned_{}, tight_{};
};

}  // namespace concourse

foundation::records::Json ConcourseDay(const foundation::records::Json& terminal,
                                      std::span<const foundation::records::Json> movements) {
  if (terminal.At("outline_m").AsList().size() < 3) throw std::invalid_argument("terminal: no outline");
  concourse::VisitDay visits(terminal, terminal.At("plan"));
  for (const auto& row : movements) visits.Add(row);
  return visits.Result();
}
}  // namespace aerodt::engine::simulation
