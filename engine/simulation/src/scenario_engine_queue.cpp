// The instructions of an aircraft that waits in the air: the way to its bay, the wait there, the way back.
//
// One reservation lives from the bay to the rejoin and is written in place, because the queue screens the others against it.
// What hangs on the permit is a copy, and the instruction and the hold are new objects with every step: others compare the old
// ones with the new ones or still read them.

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <string_view>
#include <tuple>
#include <utility>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::geodesy::GreatCircleDistance;
using foundation::numeric::MinOf;

// "SURVEY-1-040" of "VP001/F2/SURVEY-1-040"
[[nodiscard]] std::string ShortName(const std::string& slot) { return slot.substr(slot.rfind('/') + 1); }

[[nodiscard]] std::string BayName(const BayReservation& bay) { return "PSU " + bay.port + " " + ShortName(bay.slot) + ", "; }

[[nodiscard]] std::string_view WordsOf(BayState state) {
  switch (state) {
    case BayState::kHolding: return "지정 위치 대기";
    case BayState::kMoving: return "대기 위치 이동";
    case BayState::kReturning: return "접근점 복귀";
    case BayState::kBlocked: return "이동 경로 재확인";
    case BayState::kRejoined: return "접근 재개";
    default: throw std::logic_error("no words for a bay that is " + std::string(NameOf(state)));
  }
}

[[nodiscard]] std::shared_ptr<const BayReservation> CopyOf(const BayReservation& bay) {
  return std::make_shared<const BayReservation>(bay);
}

[[nodiscard]] bool IsOutside(const Route& route, const Geodetic& position, const TerminalRules& rules) {
  std::vector<models::TerminalSegment> segments;
  for (const PhasePtr& phase : route.phases) {
    models::AddTerminalSegments(segments, phase->stage, phase->points, TerminalOperation::kArrival);
  }
  return models::IsClearOf(segments, position, rules.horizontal_m, rules.vertical_m);
}

}  // namespace

QueueAnswer ScenarioEngine::QueueInstruction(const AircraftPtr& aircraft, bool waiting, double now_s, double step_s,
                                             const std::string& hold_reason, bool pause_return) {
  RequireFlight(*aircraft);
  const FlightPtr flight = aircraft->flight;
  const std::string owner = flight->flight_id;
  HoldingQueue& queue = psu->Waiting();
  const auto* const found = queue.reservations->Find(owner);
  std::shared_ptr<BayReservation> r = found ? *found : nullptr;
  if (r || waiting) RequireRoute(*aircraft);
  const PilotPolicy rules = policy->pilot;
  const Separation apart{rules.traffic_horizontal_m, rules.traffic_vertical_m};
  const auto free_among = [&owner, &apart](std::vector<TrafficObservation> observations) -> HoldingQueue::Allowed {
    return [&owner, &apart, seen = std::move(observations)](const Geodetic& point) {
      return std::all_of(seen.begin(), seen.end(), [&](const TrafficObservation& other) {
        return other.owner == owner || !Nearby(point, other.position, apart);
      });
    };
  };
  const auto segment = [&] { return aircraft->telemetry->segment_index.value_or(0); };
  const auto permit = [&aircraft]() -> Clearance& {
    if (!aircraft->clearance) throw std::logic_error("the queue of an aircraft without a permit: " + aircraft->aircraft_id);
    return *aircraft->clearance;
  };
  const auto approach_started = [&] { return permit().approach_started_s.has_value(); };

  const bool paused_return = r && pause_return && r->state == BayState::kReturning && approach_started();
  // A live queue-rank update must not turn a committed, paused return into a new bay transfer. A published native route
  // already contains its bay; moving only the reservation would leave that unflown bay unprotected.
  if (r && waiting && !paused_return && !r->planned_route) {
    const HoldingQueue::Allowed available = free_among(QueueObservations());
    const std::string previous_slot = r->slot;
    const Geodetic previous_target = r->target;
    const std::unique_ptr<BayCandidates> candidates = QueueCandidates(aircraft);
    const Geodetic anchor = QueueAnchor(aircraft);
    r = queue.Retarget(owner, flight->destination, *candidates, anchor, now_s, apart, available);
    if (r && !(previous_slot == r->slot && IsSamePlace(previous_target, r->target))) {
      const std::int64_t rank = ArrivalQueueRank(aircraft);
      Record(now_s, "holding_rank_changed", flight,
             {{"sequence", permit().sequence},
              {"rank", rank},
              {"slot", r->slot},
              {"target", PlaceOf(r->target)},
              {"previous_slot", previous_slot}});
    }
  }
  if (r && r->state == BayState::kEnroute) {
    const bool early_yield = waiting && aircraft->instruction->Yields();
    const auto descent = static_cast<std::int64_t>(aircraft->route->descent_index.value());
    const bool before_bay_leg =
        aircraft->index == descent &&
        segment() < aircraft->route->phases.at(static_cast<std::size_t>(descent))->detail.psu_bay_leg.value_or(0);
    if ((aircraft->index < descent || before_bay_leg) && !early_yield) {
      permit().holding_assignment = CopyOf(*r);
      auto told = std::make_shared<Instruction>(*aircraft->instruction);
      told->clearance = "proceed_to_bay";
      told->clearance_reason = BayName(*r) + "지정 접근점으로 비행";
      told->holding_slot = r->slot;
      told->holding_target = r->target;
      told->holding_state = "enroute";
      aircraft->instruction = std::move(told);
      return {true, std::nullopt};
    }
    // A sequenced follower can already conflict while its authored phase is still labelled cruise. Activate its preplanned bay
    // before it reaches the shared approach entry; otherwise two arrivals can stop on the same point and wait for one another.
    r->state = BayState::kHolding;
    Record(now_s, "hold", flight, {{"sequence", permit().sequence}, {"slot", r->slot}});
  }
  // A committed vertical landing must never be redirected to a bay.
  const auto& guidance = aircraft->telemetry->guidance;
  if (guidance && guidance->available && guidance->landing_yaw_mutable == false) {
    return {};
  }
  if (!r) {
    // An approach that PSU has already committed stays on its authored corridor. A late traffic or capacity recheck may brake
    // it, but must not create a fresh side trip to a queue bay; that is the visible bounce and can also strand two arrivals
    // waiting on one another. Queue bays are assigned before the approach begins.
    if (!waiting || !aircraft->route->descent_index || approach_started()) return {};
    const Geodetic rejoin = QueueAnchor(aircraft);
    const HoldingQueue::Allowed available = free_among(QueueObservations());
    const std::unique_ptr<BayCandidates> candidates = QueueCandidates(aircraft);
    r = queue.Reserve(owner, flight->destination, *candidates, rejoin, now_s, apart, available);
    if (!r) return {};
    r->final_gate = AtFinalGate(aircraft);
    Record(now_s, "hold", flight, {{"sequence", permit().sequence}, {"slot", r->slot}});
    Record(now_s, "holding_assignment", flight,
           {{"slot", r->slot},
            {"target", PlaceOf(r->target)},
            {"rejoin", PlaceOf(r->rejoin)},
            {"sequence", permit().sequence}});
  }

  const Geodetic position = aircraft->Position();
  const bool paused = waiting && pause_return && r->state == BayState::kReturning && approach_started();
  if (!paused) r->return_hold.reset();
  if (!waiting) r->settled_target.reset();
  // Released from a bay the approach was planned through, the aircraft starts its approach where it is: the pilot's next point
  // is already the descent, so control is handed back at the bay rather than after a return to the entry it once left the
  // corridor at.
  const bool direct = r->direct.value_or(false) && r->planned_route && !r->final_gate.value_or(false);
  if (paused && !r->return_hold) r->return_hold = position;
  Geodetic destination = paused    ? *r->return_hold
                         : waiting ? r->settled_target.value_or(r->target)
                         : direct  ? position
                                   : r->rejoin;
  const LocalOffset delta = Relative(position, destination);
  // For a preplanned direct approach the destination is the observed position only to avoid steering the native pilot away from
  // its route. It is not a physical rejoin, even when the aircraft is stopped there.
  const LocalOffset capture_delta = direct && !waiting ? Relative(position, r->rejoin) : delta;
  bool captured = Across(capture_delta) < 8 && std::abs(capture_delta[2]) < 3 && aircraft->speed_mps < 1 &&
                  std::abs(aircraft->climb_mps) < .5;
  const auto passage = [&] { return MinOf(20., GreatCircleDistance(r->target, r->rejoin) * .15); };
  if (!waiting && r->planned_route && !r->final_gate.value_or(false)) {
    // This is an intermediate native approach waypoint, not a landing hover. Hand control back inside its bounded passage
    // envelope; native guidance still owns waypoint advancement and physical pose.
    const LocalOffset handoff = Relative(position, r->rejoin);
    captured = captured || (Across(handoff) < passage() && std::abs(handoff[2]) <= 12 &&
                            aircraft->speed_mps <= rules.approach_horizontal_speed_mps && std::abs(aircraft->climb_mps) < .5 &&
                            std::abs(aircraft->telemetry->tilt_deg.value_or(std::numeric_limits<double>::infinity())) < 1.);
    const auto descent = aircraft->route->descent_index.value();
    const PhasePtr& phase = aircraft->route->phases.at(descent);
    const std::int64_t rejoin_leg = phase->detail.psu_bay_leg.value_or(0) + 1;
    if (obstacles && aircraft->index == static_cast<std::int64_t>(descent) && segment() > rejoin_leg &&
        rejoin_leg + 2 < static_cast<std::int64_t>(phase->points.size())) {
      // A surveyed intermediate rejoin can be crossed while still descending. Release once the pilot has advanced and the
      // observed aircraft is beyond the rejoin on the protected leg.
      const LocalOffset outgoing = Relative(r->rejoin, phase->points.at(static_cast<std::size_t>(rejoin_leg + 2)));
      const LocalOffset progress = Relative(r->rejoin, position);
      const double length = Across(outgoing);
      const double away = Across(Relative(r->target, position));
      captured = captured || (length > 0 && away >= rules.traffic_horizontal_m &&
                              foundation::numeric::Sum({outgoing[0] * progress[0], outgoing[1] * progress[1]}) >=
                                  MinOf(15., length / 2) * length);
    }
  }
  if (waiting && !paused) {
    // A holding bay is an area, not a precision landing waypoint. Once slow inside it, hold a fixed observed point instead of
    // chasing its exact centre. Never move this point every tick (unbounded drift).
    const bool inside_bay = Across(delta) < 15 && std::abs(delta[2]) < 5;
    // Keep steering to the reserved fix through braking. Freezing it at the bay entrance while still moving commands a
    // needless return.
    const bool slow = r->settled_target ? aircraft->speed_mps < 2 : aircraft->speed_mps <= .5;
    captured = inside_bay && slow && std::abs(aircraft->climb_mps) < .5;
    if (captured && !r->settled_target) {
      r->settled_target = position;
      destination = position;
      if (SharesDeckAir()) GoOnFromBay(aircraft);
    }
  }
  if (!waiting && captured) {
    queue.Release(owner);
    permit().holding_assignment.reset();
    if (const auto* const port = holds->Find(flight->destination)) (*port)->Erase(aircraft->aircraft_id);
    aircraft->hold.reset();
    Record(now_s, "hold_released", flight, {{"slot", r->slot}});
    Record(now_s, "holding_rejoin_complete", flight, {{"slot", r->slot}});
    return {};
  }
  const bool near_rejoin = Across(Relative(position, r->rejoin)) < passage();
  if (direct && !waiting && !(near_rejoin && aircraft->speed_mps > rules.approach_horizontal_speed_mps)) {
    // Keep the published bay/return reservation until the OBSERVED aircraft crosses the rejoin. Native guidance already
    // contains the bay, so a second steering target would cut that corner.
    const Geodetic movement_target = PlannedBayPassed(aircraft, r) ? r->rejoin : r->target;
    r->movement_target = movement_target;
    if (r->state != BayState::kReturning) {
      r->state = BayState::kReturning;
      r->move_start = position;
      Record(now_s, "holding_movement", flight,
             {{"slot", r->slot},
              {"state", "returning"},
              {"target", PlaceOf(movement_target)},
              {"reason", "원래 비행 경로의 PSU 대기점과 복귀 지점 유지"}});
    }
    permit().holding_assignment = CopyOf(*r);
    return {};
  }

  // Where the ways of all are foreseen, that decides whether it stands and waits. Elsewhere it looks for a way round.
  const bool foresees = waiting && SharesDeckAir() && QueueTransferOverGround(aircraft, destination);
  const bool looks = !paused && foresees && (!captured || !psu->Deck().StopOf(owner).lets_go.empty());
  const OnTheWayToBay way = looks ? GoesOnToBay(aircraft, destination, now_s) : OnTheWayToBay::kGoesOn;
  const bool stands = way == OnTheWayToBay::kWaits;
  const bool moves_over = way == OnTheWayToBay::kMovesOver;  // out of its bay as well, for a departure
  // Somebody who stands there is seen where it is. Whether the way past it is free does not depend on a forecast.
  const bool goes_around = way == OnTheWayToBay::kGoesAround;
  captured = captured && !moves_over;
  const bool by_forecast = foresees && !goes_around;
  bool clear = paused || captured ||
               (by_forecast ? way == OnTheWayToBay::kGoesOn || moves_over : QueueTransferClear(aircraft, destination));
  Geodetic movement_target = moves_over ? *psu->Deck().StopOf(owner).moves_to : destination;
  // The way round it has begun it flies to its end. Half way another one would look better, which leads back.
  const auto has_reached = [&](const Geodetic& place) {
    return GreatCircleDistance(position, place) <= 8 && std::abs(position.altitude_m - place.altitude_m) <= 5;
  };
  const bool keeps_on = goes_around && !clear && r->via && !has_reached(*r->via) && QueueTransferClear(aircraft, *r->via);
  if (keeps_on) {
    movement_target = *r->via;
    clear = true;
  }
  if (!clear && !stands && std::abs(delta[2]) > 1 && Across(delta) > 8) {
    // First vacate laterally at the observed level; change altitude only once clear of the close neighbour's volume.
    const Geodetic level{destination.latitude_deg, destination.longitude_deg, position.altitude_m};
    if (QueueTransferClear(aircraft, level)) {
      clear = true;
      movement_target = level;
    }
  }
  if (!clear && !stands) {
    // A two-leg lateral route can bypass an occupied neighbouring bay. Others will move away, a building will not.
    for (const Geodetic& via : {Geodetic{destination.latitude_deg, position.longitude_deg, position.altitude_m},
                                Geodetic{position.latitude_deg, destination.longitude_deg, position.altitude_m}}) {
      if (GreatCircleDistance(position, via) > 15 && QueueTransferClear(aircraft, via) &&
          (goes_around ? QueueTransferClear(aircraft, destination, via) : QueueTransferOverGround(aircraft, destination, via))) {
        clear = true;
        movement_target = via;
        break;
      }
    }
  }
  if (clear) {
    if (!keeps_on) r->via.reset();
  } else if (const std::optional<Geodetic> previous = r->via;
             !stands && previous && !has_reached(*previous) && QueueTransferClear(aircraft, *previous)) {
    movement_target = *previous;
    clear = true;
  } else if (!stands && now_s >= r->retry_s.value_or(0.)) {
    r->retry_s = now_s + 2.;
    using Option = std::tuple<bool, double, int, Geodetic>;  // does not lead on, how far is left, which way
    std::optional<Option> best;
    for (int angle = 0; angle < 360; angle += 15) {
      const Geodetic via = Offset(position, angle, 180.);
      if (!QueueTransferClear(aircraft, via)) continue;
      const bool complete = QueueTransferClear(aircraft, destination, via);
      Option option{!complete, GreatCircleDistance(via, destination), angle, via};
      const auto order = [](const Option& one) { return std::tuple(std::get<0>(one), std::get<1>(one), std::get<2>(one)); };
      if (!best || order(option) < order(*best)) best = std::move(option);
    }
    // The ground or a building is in the way at this height. Up first, until the way from there is free. To one side and back
    // again would not lead past it.
    const bool barred = !best || (std::get<0>(*best) && !QueueTransferOverGround(aircraft, destination));
    for (double up_m = 30.; barred && up_m <= 300.; up_m += 30.) {
      const Geodetic above{position.latitude_deg, position.longitude_deg, position.altitude_m + up_m};
      if (!QueueTransferClear(aircraft, above)) break;
      if (!QueueTransferClear(aircraft, destination, above)) continue;
      best = {false, 0., 0, above};
      break;
    }
    if (best) {
      movement_target = std::get<3>(*best);
      r->via = movement_target;
      clear = true;
    }
  }
  // Describe the command actually sent to the pilot. A paused aircraft's future rejoin is not a moving claim; it is rechecked
  // before resuming.
  r->movement_target = movement_target;
  const BayState state = paused     ? BayState::kReturning
                         : captured ? (waiting ? BayState::kHolding : BayState::kRejoined)
                         : clear    ? (waiting ? BayState::kMoving : BayState::kReturning)
                                    : BayState::kBlocked;
  if (state != r->state) {
    r->state = state;
    r->move_start = position;
    Record(now_s, "holding_movement", flight,
           {{"slot", r->slot},
            {"state", NameOf(state)},
            {"target", PlaceOf(destination)},
            {"reason", clear ? "PSU 지정 대기와 복귀 경로 확인" : "대기 구역 이동 경로의 교통 확인"}});
  }
  if (waiting && !paused && captured && approach_started() &&
      IsOutside(*ArrivalAuthorityRoute(aircraft->route), position, terminal->rules)) {
    // A physically captured off-route bay is not an active approach. Release only observed-vacated route and pad claims, never
    // by the time that is forecast.
    terminal->Release(owner, TerminalOperation::kArrival);
    ReleasePadsByOwner(owner, now_s);
    permit().approach_started_s.reset();
    Record(now_s, "approach_suspended", flight,
           {{"slot", r->slot}, {"reason", "지정 대기점 도착과 접근 경로 실제 이탈 확인"}});
  }
  const Geodetic target = clear ? movement_target : position;
  aircraft->hold_seconds += step_s;
  auto hold = std::make_shared<Hold>();
  hold->fix = target;
  hold->slot = r->slot;
  hold->entered_s = r->assigned_s;
  hold->psu_queue = true;
  aircraft->hold = hold;
  auto& port = holds->SetDefault(flight->destination);
  if (!port) port = std::make_shared<PortHolds>();
  port->Set(aircraft->aircraft_id, std::move(hold));
  permit().holding_assignment = CopyOf(*r);
  const std::string bay_reason = BayName(*r) + (paused ? "복귀 경로 교통 통과 대기" : std::string(WordsOf(state)));
  // Keep the current decision cause, not a previous tick's instruction. Returning to the approach must not retain an
  // already-cleared blocker.
  auto told = std::make_shared<Instruction>(*aircraft->instruction);
  told->clearance = "hold";
  told->clearance_reason = waiting && !hold_reason.empty() ? hold_reason + ", " + bay_reason : bay_reason;
  told->holding_slot = r->slot;
  told->holding_target = r->target;
  told->holding_state = std::string(NameOf(state));
  aircraft->instruction = std::move(told);
  return {true, target};
}

SeparationPicture ScenarioEngine::SeparationObservations(const AircraftPtr& aircraft) {
  SeparationPicture picture;
  std::optional<std::size_t> own;
  picture.rows.reserve(fleet->Size());
  for (const auto& [identifier, other] : *fleet) {
    const contracts::Telemetry& observed = *other->telemetry;
    contracts::SeparationRow row;
    row.aircraft_id = other->aircraft_id;
    row.position = other->Position();
    row.motion = {.heading_deg = other->heading,
                  .speed_mps = other->speed_mps,
                  .ground_speed_mps = observed.ground_speed_mps,
                  .north_mps = observed.north_mps,
                  .east_mps = observed.east_mps,
                  .climb_mps = other->climb_mps};
    row.airborne = other->IsAirborne();
    if (observed.guidance) row.landing_yaw_mutable = observed.guidance->landing_yaw_mutable;
    row.traffic_id = other->instruction->traffic_id;
    if (other->hold && other->hold->separation) row.separation_target = other->hold->fix;
    if (!own && row.aircraft_id == aircraft->aircraft_id) own = picture.rows.size();
    picture.rows.push_back(std::move(row));
  }
  if (!own) throw std::out_of_range("aircraft " + aircraft->aircraft_id + " is not one of this day");
  picture.own = *own;
  return picture;
}

// Keep yielding at a safe hold while the leader to the same pad descends.
//
// An advisory can persist until the leader clears its column. Repeatedly selecting a lateral escape in that interval sent a
// stationary follower back and forth. Neither the yield nor any approach checks are released.
bool ScenarioEngine::HoldingAboveFinal(const AircraftPtr& aircraft) {
  if (!aircraft->hold || !aircraft->instruction->traffic_id) return false;
  const AircraftPtr* const found = fleet->Find(*aircraft->instruction->traffic_id);
  if (!found) return false;
  const Aircraft& other = **found;
  if (!other.IsAirborne() || !other.clearance || !other.clearance->final_authorized_s || other.clearance->released_s ||
      !aircraft->clearance || other.clearance->vertiport != aircraft->clearance->vertiport ||
      other.clearance->fato != aircraft->clearance->fato) {
    return false;
  }
  const double floor = other.altitude + policy->pilot.traffic_vertical_m;
  return MinOf(aircraft->altitude, aircraft->hold->fix.value().altitude_m) > floor && aircraft->speed_mps < 1.;
}

std::optional<Geodetic> ScenarioEngine::SeparationFix(const AircraftPtr& aircraft) {
  const SeparationPicture seen = SeparationObservations(aircraft);
  for (const Geodetic& target : pilots->SeparationCandidates(seen.rows.at(seen.own), seen.rows, policy->pilot)) {
    if (!HoldingLegClear(aircraft->Position(), target)) continue;
    // Unknown terrain is not permission to leave the approach. A level transfer avoids climbing through a predecessor's
    // waiting height.
    bool clear = true;
    for (int i = 0; i < 13 && clear; ++i) {
      const double latitude = aircraft->latitude + (target.latitude_deg - aircraft->latitude) * i / 12;
      const double longitude = aircraft->longitude + (target.longitude_deg - aircraft->longitude) * i / 12;
      clear = !(target.altitude_m < GroundHeightAt(latitude, longitude, std::numeric_limits<double>::infinity()) +
                                        policy->pilot.traffic_vertical_m);
    }
    if (clear) return target;
  }
  return std::nullopt;
}

}  // namespace aerodt::engine::simulation
