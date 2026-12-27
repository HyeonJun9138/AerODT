#include "aerodt/engine/simulation/skid_transport.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <iterator>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/ground_motion.hpp"
#include "deck_line.hpp"

namespace aerodt::engine::simulation {

using deck_line::Bearing;
using deck_line::Between;
using deck_line::MarksOf;
using deck_line::Metres;
using deck_line::Moved;
using deck_line::PointAt;
using deck_line::Unit;
using foundation::numeric::FloorModulo;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using models::TurnDelta;

namespace {

constexpr double kSamePointM = 0.01;

[[nodiscard]] double Eased(double share) {
  const double t = MaxOf(0.0, MinOf(1.0, share));
  return t * t * (3 - 2 * t);
}

constexpr std::array<std::string_view, 9> kPhaseNames{"approach", "engage",  "secured", "lift",  "loaded",
                                                      "lower",    "release", "clear",   "parked"};

}  // namespace

bool OnSkids(std::string_view asset_id, std::string_view aircraft_id) {
  if (asset_id != "kp2a") return asset_id == "kp2a_skid" || asset_id == "projectairsim_airtaxi" || asset_id == "volocity";
  // The low bit of FNV-1a over the UTF-16 units of "scenario:" and the id is their XOR parity.
  unsigned parity = 1;
  for (const char letter : std::string_view("scenario:")) parity ^= static_cast<unsigned char>(letter);
  for (std::size_t i = 0; i < aircraft_id.size();) {
    const auto lead = static_cast<unsigned char>(aircraft_id[i]);
    const std::size_t bytes = lead < 0x80 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
    if (i + bytes > aircraft_id.size()) break;
    // The last byte of a letter ends in its lowest bits. Those of the first unit of a pair are bits 10 and up of the letter
    // less 0x10000: bit 10 lies in the third byte.
    parity ^= static_cast<unsigned char>(aircraft_id[i + bytes - 1]);
    if (bytes == 4) parity ^= static_cast<unsigned char>(aircraft_id[i + 2]) >> 4;
    i += bytes;
  }
  return parity & 1U;
}

std::string_view NameOf(CarrierPhase phase) { return kPhaseNames[static_cast<std::size_t>(phase)]; }

CarrierPhase CarrierPhaseOf(std::string_view name) {
  const auto found = std::find(kPhaseNames.begin(), kPhaseNames.end(), name);
  if (found == kPhaseNames.end()) throw std::invalid_argument("a carrier has no phase '" + std::string(name) + "'");
  return static_cast<CarrierPhase>(found - kPhaseNames.begin());
}

CarrierRouteUnavailable::CarrierRouteUnavailable()
    : Problem(foundation::records::ProblemKind::kValue, "장비 출동과 복귀 유도로 연결을 확인하세요.") {}

// ------------------------------------------------------------------------------------- the way of an empty robot

EmptyRun::EmptyRun(std::span<const GroundPoint> route, const GroundPoint& target, double heading_deg, double bay_heading_deg,
                   bool returning, const CarrierSpeeds& speeds)
    : target_(target), heading_deg_(heading_deg), bay_heading_deg_(bay_heading_deg), returning_(returning) {
  if (route.empty()) throw std::invalid_argument("a carrier's run begins at its bay");
  path_.push_back(route.front());
  const auto go_to = [this](const GroundPoint& point) {
    if (Metres(path_.back(), point) > kSamePointM) path_.push_back(point);
  };
  for (const GroundPoint& point : route.subspan(1)) go_to(point);
  // Go round the footprint to the straight docking lead-in instead of cutting across the skids.
  const double bearing = Bearing(target, route.back());
  const double delta = TurnDelta(bearing, heading_deg);
  const int steps = std::max(1, static_cast<int>(std::abs(delta) / 30) + 1);
  for (int i = 0; i < steps; ++i) go_to(Moved(target, Unit(bearing + delta * i / steps), kCarrierClearM));
  go_to(Moved(target, Unit(heading_deg), kCarrierClearM));
  marks_m_ = MarksOf(path_);
  travel_s_ = MaxOf(MaxOf(1.0, Quotient(1.5 * marks_m_.back(), speeds.empty_mps)),
                    std::abs(TurnDelta(bay_heading_deg, heading_deg)) / 28.0);
  dock_s_ = Quotient(1.5 * kCarrierClearM, speeds.dock_mps);
  std::vector<GroundPoint> whole = path_;
  whole.push_back(target);
  corridor_ = models::MakeRoute(whole);
}

CarrierPlace EmptyRun::At(double elapsed_s) const {
  const double t = returning_ ? DurationS() - elapsed_s : elapsed_s;
  if (t >= travel_s_) {
    const double share = Eased((t - travel_s_) / dock_s_);
    return {Between(path_.back(), target_, share), heading_deg_, marks_m_.back() + share * kCarrierClearM};
  }
  const double share = Eased(t / travel_s_);
  const double yaw = bay_heading_deg_ + TurnDelta(bay_heading_deg_, heading_deg_) * share;
  const double driven = marks_m_.back() * share;
  return {PointAt(path_, marks_m_, driven), FloorModulo(yaw, 360.0), driven};
}

models::ArcInterval EmptyRun::Remaining(double elapsed_s) const {
  // A dock's nominal length and its Euclidean one can differ by an ulp. The swept interval is measured on the reserved
  // polyline.
  const double at = MinOf(corridor_->LengthM(), MaxOf(0.0, At(elapsed_s).travel_m));
  return returning_ ? models::ArcInterval{0.0, at} : models::ArcInterval{at, corridor_->LengthM()};
}

std::vector<std::string> EmptyRun::BlockedBy(std::span<const CarrierTraffic> traffic, models::RouteOverlapTable& overlaps) const {
  std::vector<std::string> blockers;
  for (const CarrierTraffic& other : traffic) {
    if (!overlaps.OccupiedIntervals(corridor_, other.route, kEmptyCarrierRadiusM + other.radius_m, corridor_->Whole(),
                                    {other.start_m, other.end_m}).empty()) {
      blockers.push_back(other.key);
    }
  }
  std::sort(blockers.begin(), blockers.end());
  blockers.erase(std::unique(blockers.begin(), blockers.end()), blockers.end());
  return blockers;
}

// ------------------------------------------------------------------------------------------------- one transfer

namespace {

// The way from the bay to the last junction before the stand or pad nearest to `end`. `returning`: it is driven from there to
// the bay. Ask for the permitted direction first, including one-way links.
[[nodiscard]] std::vector<GroundPoint> WayTo(const CarrierDeck& deck, const std::vector<models::DeckPlace>& places,
                                             const CarrierHome& home, const GroundPoint& end, bool returning) {
  if (places.empty()) throw std::invalid_argument("min() iterable argument is empty");
  const std::string* target = nullptr;
  double nearest = 0.0;
  for (const models::DeckPlace& place : places) {
    const double away = Metres(end, deck_line::NodeAt(deck, *place.id));
    if (!target || away < nearest) {
      target = &*place.id;
      nearest = away;
    }
  }
  const auto route = returning ? deck.taxiways.Between(*target, home.junction_id) : deck.taxiways.Between(home.junction_id, *target);
  if (!route) throw CarrierRouteUnavailable();
  std::vector<std::string> nodes = route->nodes;
  if (returning) std::reverse(nodes.begin(), nodes.end());
  nodes.pop_back();
  std::vector<GroundPoint> way{home.bay_m};
  for (const std::string& node : nodes) way.push_back(deck_line::NodeAt(deck, node));
  return way;
}

}  // namespace

models::RouteGeometryPtr WayToPad(const CarrierDeck& deck, const CarrierHome& home, const GroundPoint& pad_m) {
  try {
    std::vector<GroundPoint> way = WayTo(deck, *deck.ground.fatos, home, pad_m, false);
    way.push_back(pad_m);
    return models::MakeRoute(way);
  } catch (const CarrierRouteUnavailable&) {
    return nullptr;
  }
}

SkidTransfer::SkidTransfer(const SkidAssignment& assignment, const CarrierDeck& deck, const std::optional<CarrierHome>& home,
                           const CarrierSpeeds& speeds)
    : speeds_(speeds),
      equipment_(assignment.equipment),
      board_(assignment.board && !assignment.inbound),
      inbound_(assignment.inbound),
      has_home_(home.has_value()) {
  if (assignment.line.empty()) throw std::out_of_range("list index out of range");
  std::vector<GroundPoint> driven(assignment.line.begin(), assignment.line.end());
  if (inbound_) std::reverse(driven.begin(), driven.end());
  line_.push_back(driven.front());
  for (const GroundPoint& point : driven) {
    if (Metres(point, line_.back()) > kSamePointM) line_.push_back(point);
  }
  marks_m_ = MarksOf(line_);
  if (marks_m_.back() < 2 * kCarrierClearM) throw std::invalid_argument("스키드 이송 경로의 길이를 확인하세요.");
  if (home) {
    bay_ = home->bay_m;
    bearing_deg_ = home->heading_deg;
    // The return animation traverses its stored points backwards.
    gate_way_ = WayTo(deck, deck.ground.gates, *home, line_.front(), inbound_);
    pad_way_ = WayTo(deck, *deck.ground.fatos, *home, line_.back(), !inbound_);
  } else {
    const deck_line::Pocket pocket = deck_line::PocketBeside(line_, marks_m_, deck);
    bay_ = pocket.point_m;
    join_m_ = pocket.join_m;
    bearing_deg_ = Bearing(line_[0], line_[1]);
  }
  const GroundPoint& start = inbound_ ? line_.back() : line_.front();
  const GroundPoint& towards = inbound_ ? line_[line_.size() - 2] : line_[1];
  reverse_ = std::abs(TurnDelta(assignment.heading_deg, Bearing(start, towards))) > 90;
  run_ = RunTo(inbound_, assignment.heading_deg, false);
}

std::shared_ptr<const EmptyRun> SkidTransfer::RunTo(bool pad, double heading_deg, bool returning) const {
  const double contact_m = pad ? marks_m_.back() - kCarrierClearM : kCarrierClearM;
  std::vector<GroundPoint> route;
  if (has_home_) {
    route = pad ? pad_way_ : gate_way_;
  } else {
    route = {bay_, PointAt(line_, marks_m_, join_m_)};
    for (std::size_t i = 0; pad && i < line_.size(); ++i) {
      if (join_m_ < marks_m_[i] && marks_m_[i] < contact_m) route.push_back(line_[i]);
    }
  }
  route.push_back(PointAt(line_, marks_m_, contact_m));
  const double yaw = FloorModulo(heading_deg + (reverse_ ? 180 : 0), 360.0);
  return std::make_shared<const EmptyRun>(route, pad ? line_.back() : line_.front(), yaw, bearing_deg_, returning, speeds_);
}

double SkidTransfer::DurationS() const {
  switch (phase) {
    case CarrierPhase::kEngage:
    case CarrierPhase::kRelease:
      return kCarrierGripS;
    case CarrierPhase::kLift:
    case CarrierPhase::kLower:
      return kCarrierLiftS;
    case CarrierPhase::kApproach:
    case CarrierPhase::kClear:
      return run_->DurationS();
    case CarrierPhase::kSecured:
    case CarrierPhase::kLoaded:
    case CarrierPhase::kParked:
      break;
  }
  return 0.0;
}

double SkidTransfer::LeavesInS() const {
  switch (phase) {
    case CarrierPhase::kLower:
      return kCarrierLiftS - elapsed_s + kCarrierGripS + run_->DurationS();
    case CarrierPhase::kRelease:
      return kCarrierGripS - elapsed_s + run_->DurationS();
    case CarrierPhase::kClear:
      return run_->DurationS() - elapsed_s;
    case CarrierPhase::kParked:
      return 0.0;
    case CarrierPhase::kApproach:
    case CarrierPhase::kEngage:
    case CarrierPhase::kSecured:
    case CarrierPhase::kLift:
    case CarrierPhase::kLoaded:
      break;
  }
  const std::vector<GroundPoint>& line = line_;
  const double along_deg = inbound_ ? Bearing(line[1], line[0]) : Bearing(line[line.size() - 2], line.back());
  return kCarrierLiftS + kCarrierGripS + RunTo(!inbound_, along_deg + (reverse_ ? 180.0 : 0.0), true)->DurationS();
}

void SkidTransfer::Unload(double heading_deg, const std::optional<GroundPoint>& position) {
  if (position) {
    (inbound_ ? line_.front() : line_.back()) = *position;
    marks_m_ = MarksOf(line_);
  }
  run_ = RunTo(!inbound_, heading_deg, true);
  elapsed_s = 0.0;
  phase = CarrierPhase::kLower;
}

void SkidTransfer::Advance(double seconds, std::span<const GroundObstacle> obstacles) {
  const double duration = DurationS();
  if (duration == 0.0) return;
  const double t = MinOf(elapsed_s + seconds, duration);
  if (!obstacles.empty() && (phase == CarrierPhase::kApproach || phase == CarrierPhase::kClear)) {
    double from = run_->At(elapsed_s).travel_m;
    double to = run_->At(t).travel_m;
    if (to < from) std::swap(from, to);
    for (const GroundObstacle& other : obstacles) {
      if (!run_->Corridor()->OccupiedIntervals(other.point_m, other.radius_m + kEmptyCarrierRadiusM, {from, to}).empty()) return;
    }
  }
  elapsed_s = t;
  if (t < duration) return;
  elapsed_s = 0.0;
  switch (phase) {
    case CarrierPhase::kApproach: phase = CarrierPhase::kEngage; break;
    case CarrierPhase::kEngage: phase = board_ ? CarrierPhase::kSecured : CarrierPhase::kLift; break;
    case CarrierPhase::kLift: phase = CarrierPhase::kLoaded; break;
    case CarrierPhase::kLower: phase = CarrierPhase::kRelease; break;
    case CarrierPhase::kRelease: phase = CarrierPhase::kClear; break;
    case CarrierPhase::kClear: phase = CarrierPhase::kParked; break;
    case CarrierPhase::kSecured:
    case CarrierPhase::kLoaded:
    case CarrierPhase::kParked: break;
  }
}

contracts::SkidCarrierPose SkidTransfer::Sample(const GroundPoint& aircraft, double heading_deg, double distance_m) const {
  const double duration = DurationS();
  const double progress = duration != 0.0 ? elapsed_s / duration : 0.0;
  double load = 0.0;
  double grip = 0.0;
  CarrierPlace place{aircraft, FloorModulo(heading_deg + (reverse_ ? 180 : 0), 360.0), distance_m};
  switch (phase) {
    case CarrierPhase::kApproach:
    case CarrierPhase::kClear: place = run_->At(elapsed_s); break;
    case CarrierPhase::kEngage: grip = Eased(progress); break;
    case CarrierPhase::kSecured: grip = 1.0; break;
    case CarrierPhase::kLift:
      grip = 1.0;
      load = Eased(progress);
      break;
    case CarrierPhase::kLoaded: grip = load = 1.0; break;
    case CarrierPhase::kLower:
      grip = 1.0;
      load = 1.0 - Eased(progress);
      break;
    case CarrierPhase::kRelease: grip = 1.0 - Eased(progress); break;
    case CarrierPhase::kParked: place = {bay_, bearing_deg_, 0.0}; break;
  }
  contracts::SkidCarrierPose pose;
  pose.equipment = equipment_;
  pose.phase = NameOf(phase);
  pose.north_m = place.point_m.north_m - aircraft.north_m;
  pose.east_m = place.point_m.east_m - aircraft.east_m;
  pose.heading_deg = place.heading_deg;
  pose.reverse = reverse_;
  pose.lift_m = load * kCarrierLiftM;
  pose.grip = grip;
  pose.travel_m = place.travel_m;
  return pose;
}

CarrierOnDeck SkidTransfer::DeckPosition(const GroundPoint& aircraft, double heading_deg, double distance_m) const {
  const contracts::SkidCarrierPose pose = Sample(aircraft, heading_deg, distance_m);
  CarrierOnDeck deck{{aircraft.east_m + pose.east_m, aircraft.north_m + pose.north_m}, pose.heading_deg, {}};
  const auto pass = [&deck](const GroundPoint& point) { deck.remaining.push_back({point.east_m, point.north_m}); };
  if (phase == CarrierPhase::kApproach) {
    const auto points = run_->Corridor()->Points();
    const auto marks = run_->Corridor()->Distances();
    for (std::size_t i = 0; i < points.size(); ++i) {
      if (marks[i] > pose.travel_m) pass(points[i]);
    }
  } else if (phase == CarrierPhase::kClear) {
    for (std::size_t i = run_->Path().size(); i-- > 0;) {
      if (run_->Marks()[i] < pose.travel_m) pass(run_->Path()[i]);
    }
  } else if (phase == CarrierPhase::kLoaded && inbound_) {
    for (std::size_t i = line_.size(); i-- > 0;) {
      if (marks_m_[i] < marks_m_.back() - distance_m) pass(line_[i]);
    }
  } else if (phase == CarrierPhase::kLoaded) {
    const auto next = std::upper_bound(marks_m_.begin(), marks_m_.end(), distance_m) - marks_m_.begin();
    std::for_each(line_.begin() + next, line_.end(), pass);
  }
  return deck;
}

}  // namespace aerodt::engine::simulation
