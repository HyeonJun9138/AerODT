#include "aerodt/models/flight_plan.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <span>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/route_criteria.hpp"

namespace aerodt::models {

using foundation::geodesy::Geodetic;
using foundation::numeric::CompensatedSum;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::RoundToDigits;

namespace {

constexpr double kFastestChargerKw = 600.0;

// The three airborne runs tilt the rotors (flight_mode.hpp): the climb forward as it accelerates and the descent back, the
// same transition that the tiltrotor's controller blends through.
constexpr std::array kStages{
    PlanStage{FlightStage::kGateOut, "지상 이동 (게이트 → FATO)", LegKind::kGround, "A"},
    PlanStage{FlightStage::kTakeoff, "수직 이륙", LegKind::kVertical, "B"},
    PlanStage{FlightStage::kClimb, "상승 (전환)", LegKind::kAir, "C"},
    PlanStage{FlightStage::kCruise, "순항", LegKind::kAir, "F"},
    PlanStage{FlightStage::kDescent, "강하 (전환)", LegKind::kAir, "G"},
    PlanStage{FlightStage::kLanding, "수직 착륙", LegKind::kVertical, "J"},
    PlanStage{FlightStage::kGateIn, "지상 이동 (FATO → 게이트)", LegKind::kGround, "K"},
    PlanStage{FlightStage::kCharge, "충전", LegKind::kGround, "-"},
};

// A leg as it is stored: every number rounded, and whatever is worked out from it later is worked out from the rounded one.
[[nodiscard]] FlightLeg LegOf(FlightStage stage, std::string name, double distance_m, double duration_s, double speed_mps) {
  FlightLeg leg;
  leg.stage = stage;
  leg.name = std::move(name);
  leg.distance_m = RoundToDigits(distance_m, 1);
  leg.duration_s = RoundToDigits(duration_s, 1);
  leg.speed_mps = RoundToDigits(speed_mps, 2);
  return leg;
}

[[nodiscard]] PlanPoint PointOf(double latitude_deg, double longitude_deg, double altitude_m, const HeightDatum& datum) {
  return {RoundToDigits(longitude_deg, 7), RoundToDigits(latitude_deg, 7), RoundToDigits(altitude_m, 2), datum};
}

[[nodiscard]] double SecondsFor(double distance_m, double speed_mps) { return speed_mps != 0 ? distance_m / speed_mps : 0.0; }

// A link that the operator marked C is climbed, one marked G is descended and every other one is cruised.
[[nodiscard]] FlightStage StageOf(const AirPathLink& link) {
  if (link.segment == "C" || link.segment == "c") return FlightStage::kClimb;
  if (link.segment == "G" || link.segment == "g") return FlightStage::kDescent;
  return FlightStage::kCruise;
}

// A link of the way, or the part of one that is flown in one stage.
struct Stretch {
  FlightStage stage;
  PlanPoint start;
  PlanPoint end;
  double distance_m;
  const AirWaypoint* leaves;  // the places on the network that it belongs to
  const AirWaypoint* reaches;
};

[[nodiscard]] double LengthOf(std::span<const Stretch> way) {
  CompensatedSum distance_m;
  for (const Stretch& stretch : way) distance_m.Add(stretch.distance_m);
  return distance_m.Value();
}

// Cuts a stretch in two. The height at the cut is the one that is cruised at, of the waypoint away from the pad.
[[nodiscard]] std::pair<Stretch, Stretch> CutAt(const Stretch& whole, double share, const PlanPoint& cruised) {
  const auto between = [share](double a, double b) { return a + (b - a) * share; };
  const PlanPoint cut = PointOf(between(whole.start.latitude_deg, whole.end.latitude_deg),
                                between(whole.start.longitude_deg, whole.end.longitude_deg), cruised.altitude_m, cruised.datum);
  std::pair parts(whole, whole);
  parts.first.end = parts.second.start = cut;
  parts.first.distance_m = whole.distance_m * share;
  parts.second.distance_m = whole.distance_m - parts.first.distance_m;
  return parts;
}

// The climb is over kClimbEndM from the pad however far the first waypoint is, and the way there is cruised: an aircraft that
// is still turning its rotors forward can not turn on its wing. Up to a corner beside the pad it goes on.
void EndClimb(std::vector<Stretch>& way, std::span<const RouteTurn> turns) {
  const auto cruised = std::find_if(way.begin(), way.end(), [](const Stretch& one) { return one.stage != FlightStage::kClimb; });
  const auto climbed = static_cast<std::size_t>(cruised - way.begin());
  for (std::size_t links = climbed; links > 0; --links) {
    if (!turns[links].is_corner || ShareOffPad(LengthOf(std::span(way).first(links)), kClimbEndM, true)) continue;
    for (std::size_t i = links; i < climbed; ++i) way[i].stage = FlightStage::kCruise;
    return;
  }
  if (climbed == 0 || !ShareOffPad(LengthOf(std::span(way).first(climbed)), kClimbEndM)) return;
  double left_m = kClimbEndM;
  std::size_t at = 0;
  for (; way[at].distance_m <= left_m; ++at) left_m -= way[at].distance_m;
  for (std::size_t i = at + 1; i < climbed; ++i) way[i].stage = FlightStage::kCruise;
  auto [climb, cruise] = CutAt(way[at], left_m / way[at].distance_m, way[at].end);
  cruise.stage = FlightStage::kCruise;
  cruise.leaves = cruise.reaches;
  way[at] = climb;
  way.insert(way.begin() + static_cast<std::ptrdiff_t>(at) + 1, cruise);
}

// And the cruise goes on until kCruiseEndM before the landing pad, or until a corner beside it.
void BeginDescent(std::vector<Stretch>& way, std::span<const RouteTurn> turns) {
  std::size_t first = way.size();
  while (first > 0 && way[first - 1].stage == FlightStage::kDescent) --first;
  const std::size_t descended = way.size() - first;
  for (std::size_t links = descended; links > 0; --links) {
    if (!turns[turns.size() - 1 - links].is_corner || ShareOffPad(LengthOf(std::span(way).last(links)), kCruiseEndM, true)) continue;
    for (std::size_t i = first; i < way.size() - links; ++i) way[i].stage = FlightStage::kCruise;
    return;
  }
  if (descended == 0 || !ShareOffPad(LengthOf(std::span(way).last(descended)), kCruiseEndM)) return;
  double left_m = kCruiseEndM;
  std::size_t at = way.size() - 1;
  for (; way[at].distance_m <= left_m; --at) left_m -= way[at].distance_m;
  for (std::size_t i = first; i < at; ++i) way[i].stage = FlightStage::kCruise;
  auto [cruise, descent] = CutAt(way[at], 1.0 - left_m / way[at].distance_m, way[at].start);
  cruise.stage = FlightStage::kCruise;
  cruise.reaches = cruise.leaves;
  way[at] = descent;
  way.insert(way.begin() + static_cast<std::ptrdiff_t>(at), cruise);
}

[[nodiscard]] Geodetic PlaceOf(const PlanPoint& point) { return {point.latitude_deg, point.longitude_deg, point.altitude_m}; }

// Where the cruise turns by more than the pilot rounds off by itself it goes along the places of a curve, at the height of
// the waypoint that it goes round. The aircraft is on its wing there: the climb is over and the descent has not begun.
void LayCurves(std::vector<Stretch>& way) {
  const auto is_cruised = [](const Stretch& one) { return one.stage == FlightStage::kCruise; };
  const auto first = std::find_if(way.begin(), way.end(), is_cruised);
  const auto last = std::find_if_not(first, way.end(), is_cruised);
  std::vector<Geodetic> places;
  for (auto stretch = first; stretch != last; ++stretch) places.push_back(PlaceOf(stretch->start));
  if (places.size() < 2) return;
  places.push_back(PlaceOf(std::prev(last)->end));

  std::vector<std::vector<Geodetic>> curves = CurvesAlong(places);
  std::vector<Stretch> laid(way.begin(), first);
  laid.push_back(*first);
  for (std::size_t i = 1; i + 1 < places.size(); ++i) {
    Stretch next = first[static_cast<std::ptrdiff_t>(i)];
    if (!curves[i].empty()) {
      const PlanPoint& corner = next.start;
      for (const Geodetic& place : curves[i]) {
        const PlanPoint point = PointOf(place.latitude_deg, place.longitude_deg, corner.altitude_m, corner.datum);
        Stretch& before = laid.back();
        before.end = point;
        before.distance_m = GreatCircleDistance(PlaceOf(before.start), PlaceOf(before.end));
        laid.push_back(next);
        laid.back().start = point;
        laid.back().reaches = next.leaves;
      }
      laid.back().reaches = next.reaches;
      laid.back().end = next.end;
      laid.back().distance_m = GreatCircleDistance(PlaceOf(laid.back().start), PlaceOf(next.end));
    } else {
      laid.push_back(next);
    }
  }
  laid.insert(laid.end(), last, way.end());
  way = std::move(laid);
}

// The way through the air as climb, cruise and descent. Stretches that follow each other in one stage are one leg.
void AddAirLegs(std::vector<FlightLeg>& legs, const ResolvedAirPath& air, const PlannedAircraft& aircraft) {
  // Whoever supplied the way may have changed its lists: no link may lead beyond the last place.
  if (air.links.size() >= air.waypoints.size()) throw std::out_of_range("list index out of range");
  std::vector<Stretch> way;
  way.reserve(air.links.size() + 2);
  for (std::size_t i = 0; i < air.links.size(); ++i) {
    const AirWaypoint &from = air.waypoints[i], &to = air.waypoints[i + 1];
    way.push_back({StageOf(air.links[i]), PointOf(from.latitude_deg, from.longitude_deg, from.altitude_m, from.datum),
                   PointOf(to.latitude_deg, to.longitude_deg, to.altitude_m, to.datum), from.DistanceTo(to), &from, &to});
  }
  std::vector<Geodetic> places;
  for (const Stretch& stretch : way) places.push_back(PlaceOf(stretch.start));
  if (!way.empty()) places.push_back(PlaceOf(way.back().end));
  const std::vector<RouteTurn> turns = TurnsAlong(places);
  EndClimb(way, turns);
  BeginDescent(way, turns);
  LayCurves(way);
  for (std::size_t first = 0; first < way.size();) {
    const FlightStage stage = way[first].stage;
    std::size_t last = first + 1;
    while (last < way.size() && way[last].stage == stage) ++last;
    const double speed_mps = stage == FlightStage::kClimb  ? aircraft.climb_mps
                           : stage == FlightStage::kCruise ? aircraft.cruise_mps
                                                           : aircraft.descent_mps;
    const std::span<const Stretch> flown = std::span(way).subspan(first, last - first);
    const AirWaypoint &from = *flown.front().leaves, &to = *flown.back().reaches;
    const double distance_m = LengthOf(flown);
    FlightLeg leg = LegOf(stage, &from == &to ? from.name : from.name + " → " + to.name, distance_m,
                          SecondsFor(distance_m, speed_mps), speed_mps);
    leg.path.push_back(flown.front().start);
    leg.waypoints.push_back(from.id);
    for (const Stretch& stretch : flown) {
      leg.path.push_back(stretch.end);
      if (stretch.reaches->id != leg.waypoints.back()) leg.waypoints.push_back(stretch.reaches->id);
    }
    legs.push_back(std::move(leg));
    first = last;
  }
}

// Off the deck to the hover point, or back down. Both ends stand on the same deck, so only how far above it changes.
[[nodiscard]] FlightLeg VerticalLeg(FlightStage stage, std::string name, const AirWaypoint& hover, double speed_mps) {
  FlightLeg leg = LegOf(stage, std::move(name), 0.0, SecondsFor(hover.altitude_m, speed_mps), speed_mps);
  const PlanPoint on_deck = PointOf(hover.latitude_deg, hover.longitude_deg, 0.0, hover.datum);
  const PlanPoint above = PointOf(hover.latitude_deg, hover.longitude_deg, hover.altitude_m, hover.datum);
  leg.path = stage == FlightStage::kTakeoff ? std::vector{on_deck, above} : std::vector{above, on_deck};
  leg.climb_m = RoundToDigits(hover.altitude_m, 2);
  return leg;
}

[[nodiscard]] FlightLeg ChargeLeg(const PlanEnd& stand, const Geodetic& place, const PlannedAircraft& aircraft,
                                  double battery_pct, double target_pct) {
  const double needed_kwh = MaxOf(0.0, (target_pct - battery_pct) / 100.0 * aircraft.battery_capacity_kwh);
  const double seconds = aircraft.charge_power_kw != 0 ? needed_kwh / aircraft.charge_power_kw * 3600.0 : 0.0;
  FlightLeg leg = LegOf(FlightStage::kCharge, stand.gate + " 충전", 0.0, seconds, 0.0);
  leg.path.assign(2, PointOf(place.latitude_deg, place.longitude_deg, 0.0, stand.Datum()));
  leg.charge = {stand.charger, stand.gate, RoundToDigits(needed_kwh, 2), aircraft.charge_power_kw, std::nullopt};
  return leg;
}

// The people of one end of the flight, walking to or from the aircraft at the end of its taxi path.
[[nodiscard]] std::shared_ptr<const BoardingSchedule> WalkAt(const VertiportLayout& layout, const AircraftDoor& door,
                                                             const FlightLeg& taxi, std::string_view gate, int passengers,
                                                             bool alighting) {
  if (passengers == 0 || !layout.boarding.PointOf(gate)) return nullptr;
  const std::vector<PlanPoint>& path = taxi.path;
  if (path.size() < 2) throw std::out_of_range("list index out of range");
  const PlanPoint& from = alighting ? path[path.size() - 2] : path[0];
  const PlanPoint& to = alighting ? path[path.size() - 1] : path[1];
  BoardingRequest request;
  request.gate = gate;
  request.count = passengers;
  request.alighting = alighting;
  request.taxi = {{from.longitude_deg, from.latitude_deg}, {to.longitude_deg, to.latitude_deg}, to.datum.Text()};
  auto schedule = PrepareBoarding(layout.boarding, door, request);
  return schedule ? std::make_shared<const BoardingSchedule>(*std::move(schedule)) : nullptr;
}

// The aircraft waits for its passengers: all times of its ground motion, and the leg, move by as much.
void WaitForPassengers(FlightLeg& leg, const BoardingSchedule& boarding) {
  if (!leg.taxi->motion) throw std::invalid_argument("boarding: 탑승 완료를 기다리는 지상 이동 시간표가 없습니다.");
  GroundMotionProfile motion = *leg.taxi->motion;
  const double delay_s = TaxiDelay(boarding, motion.times_s.front());
  for (double& time_s : motion.times_s) time_s += delay_s;
  leg.taxi->motion = std::make_shared<const GroundMotionProfile>(std::move(motion));
  leg.duration_s = RoundToDigits(leg.duration_s + delay_s, 1);
}

// Supplied routes can predate an edit of the vertiport. The current settings of the deck keep the air and the vertical legs
// continuous.
void StandOver(AirWaypoint& end, const VertiportRecord& vertiport, PadUse use) {
  const auto& own = use == PadUse::kTakeoff ? vertiport.takeoff_height_m : vertiport.landing_height_m;
  const auto& layouts = use == PadUse::kTakeoff ? vertiport.layout.takeoff_height_m : vertiport.layout.landing_height_m;
  end.altitude_m = own ? *own : layouts.value_or(end.altitude_m);
  end.datum = HeightDatum::Deck(vertiport.id);
}

// Everything is timed at the profile's speeds, and at no more than an aircraft was designed for.
[[nodiscard]] PlannedAircraft FlownAircraft(const PlanSources& sources, const OperatingSpeeds& speeds,
                                            std::optional<int> seats) {
  PlannedAircraft aircraft = sources.air_taxi;
  aircraft.asset_id = sources.aircraft.asset_id;
  if (seats) aircraft.passenger_capacity = *seats;
  aircraft.cruise_mps = speeds.cruise_mps;
  aircraft.climb_mps = speeds.climb_mps;
  aircraft.descent_mps = speeds.descent_mps;
  aircraft.vertical_mps = speeds.vertical_mps;
  aircraft.taxi_mps = speeds.taxi_out_mps;
  if (const auto& design = sources.aircraft.design) {
    const double lift_kw = design->hover_kw;
    const double level_kw = design->cruise_kw;
    aircraft.id = sources.aircraft.asset_id;
    aircraft.label = sources.aircraft.name;
    aircraft.cruise_mps = MinOf(design->cruise_mps, speeds.cruise_mps);
    aircraft.climb_mps = MinOf(aircraft.cruise_mps, speeds.climb_mps);
    aircraft.descent_mps = MinOf(aircraft.cruise_mps, speeds.descent_mps);
    aircraft.battery_capacity_kwh = design->battery_kwh;
    aircraft.charge_power_kw = MinOf(kFastestChargerKw, design->battery_kwh * 2.0);
    aircraft.power = {.gate_out_kw = 0.015 * lift_kw,
                      .gate_in_kw = 0.015 * lift_kw,
                      .takeoff_kw = lift_kw * 1.15,
                      .climb_kw = 0.5 * (lift_kw + level_kw),
                      .cruise_kw = level_kw,
                      .descent_kw = 0.6 * lift_kw,
                      .landing_kw = lift_kw,
                      .charge_kw = 0.0};
  }
  return aircraft;
}

// Time and battery run through the legs in order. The charge is last because how long it takes depends on what the flight
// spent.
class PlanClock {
 public:
  PlanClock(const PlannedAircraft& aircraft, double battery_pct) : aircraft_(aircraft), battery_pct_(battery_pct) {}

  void Fly(FlightLeg& leg) {
    const double used_kwh = aircraft_.power.Of(leg.stage) * leg.duration_s / 3600.0;
    Run(leg);
    leg.energy_kwh = RoundToDigits(used_kwh, 3);
    leg.battery_start_pct = RoundToDigits(battery_pct_, 2);
    const double capacity_kwh = aircraft_.battery_capacity_kwh;
    battery_pct_ = MaxOf(0.0, battery_pct_ - (capacity_kwh != 0 ? used_kwh / capacity_kwh * 100.0 : 0.0));
    leg.battery_end_pct = RoundToDigits(battery_pct_, 2);
  }
  void Charge(FlightLeg& leg, double target_pct) {
    Run(leg);
    leg.energy_kwh = -leg.charge->energy_kwh;
    leg.battery_start_pct = RoundToDigits(battery_pct_, 2);
    leg.battery_end_pct = RoundToDigits(MaxOf(battery_pct_, target_pct), 2);
  }

  [[nodiscard]] double ElapsedS() const { return elapsed_s_; }
  [[nodiscard]] double BatteryPct() const { return battery_pct_; }

 private:
  void Run(FlightLeg& leg) {
    leg.start_s = RoundToDigits(elapsed_s_, 1);
    elapsed_s_ += leg.duration_s;
    leg.end_s = RoundToDigits(elapsed_s_, 1);
  }

  const PlannedAircraft& aircraft_;
  double battery_pct_;
  double elapsed_s_{0.0};
};

[[nodiscard]] const LayoutFato& PadOf(const PlanSources& sources, const VertiportRecord& vertiport,
                                      const std::optional<std::string>& asked, PadUse use) {
  const LayoutFato* pad = nullptr;
  if (asked && !asked->empty()) {
    pad = vertiport.layout.FindFato(*asked);
  } else {
    const std::set<std::string> joined = sources.network.LinkedPads(vertiport.id, use);
    pad = vertiport.layout.FatoFor(use, {}, &joined);
    if (pad) pad = vertiport.layout.FindFato(pad->id);  // of two with one name the first counts, as if it had been asked for
  }
  if (!pad) throw std::invalid_argument(use == PadUse::kTakeoff ? "from_fato: unknown FATO" : "to_fato: unknown FATO");
  return *pad;
}

[[nodiscard]] PlanEnd EndAt(const VertiportRecord& vertiport, const std::string& gate, const LayoutFato& pad,
                            const AirWaypoint& hover) {
  return {.vertiport = vertiport.id,
          .name = vertiport.name,
          .gate = gate,
          .fato = pad.id,
          .deck_height_m = vertiport.layout.platform_height_m,
          .hover_m = hover.altitude_m,
          .charger = std::nullopt};
}

}  // namespace

double WaypointCapture(bool vertical, double rise_m, double hover_m, double route_m) {
  if (!vertical) return route_m;
  return rise_m > 0.0 ? MinOf(hover_m, MaxOf(1.5, rise_m * 0.06)) : hover_m;
}

double StagePower::Of(FlightStage stage) const {
  switch (stage) {
    case FlightStage::kGateOut: return gate_out_kw;
    case FlightStage::kGateIn: return gate_in_kw;
    case FlightStage::kTakeoff: return takeoff_kw;
    case FlightStage::kClimb: return climb_kw;
    case FlightStage::kCruise: return cruise_kw;
    case FlightStage::kDescent: return descent_kw;
    case FlightStage::kLanding: return landing_kw;
    case FlightStage::kCharge: return charge_kw;
    default: return 0.0;
  }
}

std::string_view NameOf(LegKind kind) {
  switch (kind) {
    case LegKind::kGround: return "ground";
    case LegKind::kVertical: return "vertical";
    case LegKind::kAir: return "air";
  }
  return {};
}

std::span<const PlanStage> PlanStages() { return kStages; }

const PlanStage& PlanStageOf(FlightStage stage) {
  const auto found =
      std::find_if(kStages.begin(), kStages.end(), [&](const PlanStage& candidate) { return candidate.stage == stage; });
  if (found == kStages.end()) throw std::out_of_range("a plan has no stage '" + std::string(NameOf(stage)) + "'");
  return *found;
}

UnconnectedAirRoute::UnconnectedAirRoute()
    : Problem(foundation::records::ProblemKind::kValue, "to_vertiport: the route network does not join these two vertiports") {}

FlightLeg GroundLeg(FlightStage stage, std::string name, const TaxiRoute& way, const HeightDatum& deck, double speed_mps) {
  PreparedTaxi driven = Prepare(way.points, speed_mps, kGateHoldS);
  FlightLeg leg = LegOf(stage, std::move(name), driven.distance_m, driven.duration_s, speed_mps);
  leg.path.reserve(driven.path.size());
  for (const Geodetic& point : driven.path) leg.path.push_back(PointOf(point.latitude_deg, point.longitude_deg, 0.0, deck));
  leg.taxi = {way, driven.profile ? std::make_shared<const GroundMotionProfile>(*std::move(driven.profile)) : nullptr};
  return leg;
}

FlightPlan BuildPlan(const PlanRequest& request, const PlanSources& sources) {
  if (!sources.departure || !sources.arrival) throw std::invalid_argument("from_vertiport: unknown vertiport");
  const VertiportRecord& from = *sources.departure;
  const VertiportRecord& to = *sources.arrival;
  const std::string* const start_gate = from.layout.GateFor(request.from_gate);
  const std::string* const end_gate = to.layout.GateFor(request.to_gate);
  if (!start_gate) throw std::invalid_argument("from_gate: the departure vertiport has no stand");
  if (!end_gate) throw std::invalid_argument("to_gate: the arrival vertiport has no stand");
  const LayoutFato& start_fato = PadOf(sources, from, request.from_fato, PadUse::kTakeoff);
  const LayoutFato& end_fato = PadOf(sources, to, request.to_fato, PadUse::kLanding);
  if (!start_fato.Serves(PadUse::kTakeoff) || !end_fato.Serves(PadUse::kLanding)) {
    throw std::invalid_argument("FATO 역할이 출발/착륙 용도와 다릅니다");
  }

  const auto shortest_out = sources.departure_taxi ? std::nullopt : from.layout.taxiways.Between(*start_gate, start_fato.id);
  const TaxiRoute* const taxi_out = sources.departure_taxi ? sources.departure_taxi : shortest_out ? &*shortest_out : nullptr;
  const auto taxi_in = to.layout.taxiways.Between(end_fato.id, *end_gate);
  if (!taxi_out) throw std::invalid_argument("from_gate: " + *start_gate + " has no taxiway to " + start_fato.id);
  if (taxi_out->nodes.empty() || taxi_out->nodes.front() != *start_gate || taxi_out->nodes.back() != start_fato.id) {
    throw std::invalid_argument("departure taxi proposal does not join the selected stand and FATO");
  }
  if (!taxi_in) throw std::invalid_argument("to_gate: " + end_fato.id + " has no taxiway to " + *end_gate);

  const std::string start = "fato:" + from.id + ":" + start_fato.id;
  const std::string goal = "fato:" + to.id + ":" + end_fato.id;
  std::optional<ResolvedAirPath> found;
  if (sources.supplied) {
    const std::vector<AirWaypoint>& places = sources.supplied->waypoints;
    if (places.empty() || places.front().id != start || places.back().id != goal) {
      throw std::invalid_argument("supplied route endpoints do not match FATO");
    }
    found = *sources.supplied;
  } else {
    found = sources.network.AirPath(start, goal);
  }
  if (!found) throw UnconnectedAirRoute();
  ResolvedAirPath& air = *found;
  StandOver(air.waypoints.front(), from, PadUse::kTakeoff);
  StandOver(air.waypoints.back(), to, PadUse::kLanding);

  FlightPlan plan;
  const OperatingSpeeds speeds = SpeedsOf(sources.profile);
  plan.request = request;
  plan.profile = sources.profile;
  plan.choice = sources.aircraft;
  plan.aircraft = FlownAircraft(sources, speeds, request.seat_capacity);
  plan.departure = EndAt(from, *start_gate, start_fato, air.waypoints.front());
  plan.arrival = EndAt(to, *end_gate, end_fato, air.waypoints.back());
  const auto charger = std::find_if(to.layout.chargers.begin(), to.layout.chargers.end(),
                                    [&](const LayoutCharger& candidate) { return candidate.gate == *end_gate; });
  if (charger != to.layout.chargers.end()) plan.arrival.charger = charger->id;

  std::vector<FlightLeg>& legs = plan.legs;
  // Out to the pad and back in are different speeds in the operating figures, and so are the lift off the pad and the
  // descent onto it.
  legs.push_back(GroundLeg(FlightStage::kGateOut, *start_gate + " → " + start_fato.id, *taxi_out, plan.departure.Datum(),
                           speeds.taxi_out_mps));
  legs.push_back(VerticalLeg(FlightStage::kTakeoff, start_fato.id + " 이륙", air.waypoints.front(), speeds.vertical_mps));
  AddAirLegs(legs, air, plan.aircraft);
  legs.push_back(VerticalLeg(FlightStage::kLanding, end_fato.id + " 착륙", air.waypoints.back(), speeds.landing_vertical_mps));
  legs.push_back(
      GroundLeg(FlightStage::kGateIn, end_fato.id + " → " + *end_gate, *taxi_in, plan.arrival.Datum(), speeds.taxi_in_mps));

  plan.boarding = WalkAt(from.layout, sources.door, legs.front(), *start_gate, request.passengers, false);
  if (plan.boarding) WaitForPassengers(legs.front(), *plan.boarding);
  plan.alighting = WalkAt(to.layout, sources.door, legs.back(), *end_gate, request.passengers, true);

  PlanClock clock(plan.aircraft, request.battery_start_pct);
  for (FlightLeg& leg : legs) clock.Fly(leg);
  FlightLeg charge =
      ChargeLeg(plan.arrival, taxi_in->points.back(), plan.aircraft, clock.BatteryPct(), request.charge_target_pct);
  if (plan.alighting) {
    // Keep the stand phase alive even if the requested battery level is already met.
    charge.charge->passenger_hold_s = std::ceil(plan.alighting->duration_s * 10) / 10;
    charge.duration_s = MaxOf(charge.duration_s, *charge.charge->passenger_hold_s);
  }
  clock.Charge(charge, request.charge_target_pct);
  legs.push_back(std::move(charge));

  CompensatedSum air_m, energy_kwh;
  for (const FlightLeg& leg : legs) {
    if (PlanStageOf(leg.stage).kind == LegKind::kAir) air_m.Add(leg.distance_m);
    if (leg.energy_kwh > 0) energy_kwh.Add(leg.energy_kwh);
  }
  plan.duration_s = RoundToDigits(clock.ElapsedS(), 1);
  plan.air_distance_m = RoundToDigits(air_m.Value(), 1);
  plan.ground_distance_m = RoundToDigits(taxi_out->distance_m + taxi_in->distance_m, 1);
  plan.energy_kwh = RoundToDigits(energy_kwh.Value(), 3);
  plan.waypoints = air.waypoints.size();
  return plan;
}

std::vector<PlanChoice> PlanChoices(const std::vector<VertiportRecord>& vertiports, const RouteNetwork& network) {
  std::vector<PlanChoice> choices;
  for (const VertiportRecord& vertiport : vertiports) {
    const auto pad_for = [&](PadUse use) -> std::optional<std::string> {
      const std::set<std::string> joined = network.LinkedPads(vertiport.id, use);
      const LayoutFato* const pad = vertiport.layout.FatoFor(use, {}, &joined);
      return pad ? std::optional(pad->id) : std::nullopt;
    };
    PlanChoice choice{vertiport.id, vertiport.layout.gates, pad_for(PadUse::kTakeoff), pad_for(PadUse::kLanding), std::nullopt};
    if (!choice.gates.empty() && (choice.takeoff_fato || choice.landing_fato)) choices.push_back(std::move(choice));
  }
  const auto offered = [&](std::string_view id) {
    return std::any_of(choices.begin(), choices.end(), [&](const PlanChoice& choice) { return choice.id == id; });
  };
  for (PlanChoice& choice : choices) {
    if (!choice.takeoff_fato) continue;
    std::set<std::string> reached;
    for (const AirWaypoint* place : network.WithinReach("fato:" + choice.id + ":" + *choice.takeoff_fato)) {
      if (!place->id.starts_with("fato:")) continue;
      const std::size_t begins = std::string_view("fato:").size();
      const std::string vertiport = place->id.substr(begins, place->id.find(':', begins) - begins);
      if (vertiport != choice.id && offered(vertiport)) reached.insert(vertiport);
    }
    choice.reachable.emplace(reached.begin(), reached.end());
  }
  return choices;
}

}  // namespace aerodt::models
