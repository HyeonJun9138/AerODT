// An aircraft in the air: what it may do next, what its pilot is asked for, and what comes back.

#include <algorithm>
#include <cmath>
#include <limits>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <variant>
#include <vector>

#include "aerodt/engine/simulation/scenario_energy.hpp"
#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/models/ground_motion.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::records::IsOneOf;
using foundation::records::OrNull;
using foundation::records::Problem;
using foundation::records::ProblemKind;

constexpr double kAlightingMinS = 8.0;
constexpr double kSettledM = 8.0;         // this near to where it was sent to move aside
constexpr double kSettledMps = 1.0;       // and this slow, it is there
constexpr double kSeparationEveryS = 2.0;  // between two searches for a place to move aside to

[[nodiscard]] const PhasePtr& PhaseAt(const Route& route, std::int64_t index) { return route.phases.at(static_cast<std::size_t>(index)); }

[[nodiscard]] bool IsOver(const Route& route, std::int64_t index) { return index >= static_cast<std::int64_t>(route.phases.size()); }

// Near enough to the ground distance over the few hundred metres at a deck.
[[nodiscard]] double Apart(const Geodetic& from, const Geodetic& to, double at_latitude_deg) {
  return Hypot((from.latitude_deg - to.latitude_deg) * kMetresPerDegree,
               (from.longitude_deg - to.longitude_deg) * kMetresPerDegree * std::cos(Radians(at_latitude_deg)));
}

[[nodiscard]] std::optional<std::string> GuidanceReason(const Aircraft& aircraft) {
  const auto& guidance = aircraft.telemetry->guidance;
  return guidance ? std::optional(guidance->reason) : std::nullopt;
}

// The landing ends the talk about the order of the arrivals.
void ForgetArrivalOrder(Instruction& told) {
  told.arrival_readback = nullptr;
  told.traffic_order = nullptr;
}

[[nodiscard]] bool IsFromPilotOrPorts(const std::exception& problem) {
  return IsOneOf(problem, {ProblemKind::kRuntime, ProblemKind::kValue, ProblemKind::kSystem});
}

void Unhold(ScenarioEngine& engine, const std::string& port, const std::string& aircraft_id) {
  if (const auto* const waiting = engine.holds->Find(port)) (*waiting)->Erase(aircraft_id);
}

}  // namespace

// ---- one step ----------------------------------------------------------------------------------

void ScenarioEngine::Fly(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations) {
  const FlightPtr flight = aircraft->flight;
  if (!aircraft->route || !flight) {
    aircraft->phase = Aircraft::kParked;
    return;
  }
  if (ground_control && (aircraft->phase == "gate_out" || aircraft->phase == "gate_in")) {
    return FlyGround(aircraft, now_s, step_s, observations);
  }
  if (pilots && aircraft->IsAirborne()) return FlyNative(aircraft, now_s, step_s, observations);

  // A rehearsal: every phase takes the time of the plan.
  aircraft->elapsed += step_s;
  AskPsu(aircraft, now_s);
  while (!IsOver(*aircraft->route, aircraft->index)) {
    const PhasePtr finished = PhaseAt(*aircraft->route, aircraft->index);
    if (aircraft->elapsed < finished->duration_s) break;
    // Here too a gate has to be seen free. That the planned wait is over does not make it so.
    if (finished->stage_name == "gate_out" && !DepartureMergeClear(aircraft, now_s)) {
      aircraft->elapsed = finished->duration_s;
      break;
    }
    if (ground_control && finished->stage_name == "hold") {
      const bool ready = EnsureArrivalGate(aircraft, now_s, observations);
      auto told = std::make_shared<Instruction>();
      told->clearance = ready ? "approach" : "hold";
      told->clearance_reason = ready ? std::optional<std::string>("주기장과 도착 출구 확보") : aircraft->clearance->gate_reason;
      if (!ready) {
        aircraft->elapsed = finished->duration_s;
        aircraft->hold_seconds += step_s;
      }
      aircraft->instruction = std::move(told);
      if (!ready) break;
    }
    const PhasePtr flown = PhaseAt(*aircraft->route, aircraft->index);  // the gate may have changed the route
    aircraft->elapsed -= flown->duration_s;
    aircraft->index += 1;
    if (const std::optional<HoldPlan> plan = HoldPhases(aircraft, flown, now_s, observations)) {
      return EnterHold(aircraft, *plan, now_s);
    }
    if (IsOver(*aircraft->route, aircraft->index)) return Arrive(aircraft, now_s);
    aircraft->phase = PhaseAt(*aircraft->route, aircraft->index)->stage_name;
    if (pilots && aircraft->IsAirborne()) return FlyNative(aircraft, now_s, 0.0, observations);
    if (flown->stage_name == "landing") {
      psu->MarkUsed(flight->flight_id, PadOperation::kArrival, now_s);
      ReleaseArrivalPad(aircraft, now_s);
      Record(now_s, "touchdown", flight, {{"hold_s", RoundToDigits(aircraft->hold_seconds, 1)}});
    }
  }
  if (IsOver(*aircraft->route, aircraft->index)) return;
  const PhasePtr phase = PhaseAt(*aircraft->route, aircraft->index);
  const PhasePose pose = phase->At(aircraft->elapsed);
  aircraft->Place(pose.place, pose.heading_deg, step_s);
  const auto& motion = phase->detail.ground_motion;
  aircraft->speed_mps = motion ? motion->At(aircraft->elapsed).speed_mps : phase->speed_mps;
  aircraft->phase = phase->stage_name;
  ObserveGroundDeparture(aircraft, now_s);
  aircraft->Remember(now_s);
}

// Where the aircraft is comes from its pilot, never from the plan.
void ScenarioEngine::FlyNative(const AircraftPtr& aircraft, double now_s, double step_s, const ObservationsPtr& observations) try {
  if (!aircraft->pilot_active) {
    if (!PrepareWaitingRoute(aircraft, now_s)) return;
    pilots->Start(aircraft->aircraft_id, aircraft->route, aircraft->heading);
    aircraft->pilot_active = true;
    psu->MarkUsed(aircraft->flight->flight_id, PadOperation::kDeparture, now_s);
    Record(now_s, "takeoff", aircraft->flight);
  }
  AskPsu(aircraft, now_s);
  const Permit clearance = aircraft->clearance;
  std::optional<Geodetic> target;
  ReviewArrivalAllocation(aircraft, now_s, observations);
  const std::string flight_id = aircraft->flight->flight_id;
  const auto guidance = aircraft->telemetry->guidance;
  const bool landing_locked = guidance && guidance->available && guidance->landing_yaw_mutable == false;
  if (clearance && !clearance->stand && !ground_control) {
    psu->ReconsiderArrival(flight_id, now_s);
    if (clearance->stand) RetargetArrivalGate(aircraft, *clearance->stand);
  }
  RoutePtr route = aircraft->route;
  const PsuPolicy& rules = policy->psu;
  const bool predictive = rules.predictive_arrivals;
  const bool before_descent = aircraft->index < static_cast<std::int64_t>(route->descent_index.value_or(0));
  const bool approach_committed = clearance && !before_descent && clearance->approach_started_s;
  // Whoever has left its route for its bay is on its approach, however far the entry is from there.
  const bool near_entry = NearQueueEntry(aircraft) || BayAside(*aircraft);
  // It has its place in the order many minutes ahead, but the approach begins at the entry. Sent there earlier, everybody who
  // is late would wait at the same far point.
  if (clearance && (!before_descent || near_entry)) {
    const Permit& permit = clearance;
    double remaining = Remaining(aircraft);
    const std::optional<bool> final_by_hand = aircraft->external ? std::optional(AtFinalGate(aircraft)) : std::nullopt;
    const ClearBy clear_by = [&]() -> std::optional<double> {
      if (!predictive || (final_by_hand ? *final_by_hand : AtFinalGate(aircraft))) return std::nullopt;
      return now_s + remaining - rules.prediction_buffer_s;
    };
    bool egress = permit->final_authorized_s || !ground_control ||
                  EnsureArrivalGate(aircraft, now_s, observations, std::nullopt, clear_by);
    route = aircraft->route;
    // On its way straight down an aircraft is not moved sideways by another gate. It lands, and what has become blocked
    // since is a matter of the ground.
    if (GuidanceReason(*aircraft) == "vertical_landing") egress = true;
    const PadKey pad{aircraft->flight->destination, PadOf(route->arrival, aircraft->flight->arrival_fato)};
    const ArrivalCapacityDecision capacity = ArrivalDepartureCapacity(pad.vertiport, pad.fato, flight_id, now_s);
    bool occupied = false;
    if (psu->ResourceMonitor()) {
      occupied = !PadTakes(*aircraft, pad, now_s);
    } else {
      const std::optional<std::string> owner = ActivePadOwner(pad);
      occupied = owner && *owner != flight_id;
    }
    if (!occupied) {
      const std::vector<HeldResource> active = ActivePadItems();
      occupied = std::any_of(active.begin(), active.end(), [&](const HeldResource& held) {
        if (held.vertiport != pad.vertiport || held.holder == flight_id || !SameFato(held.vertiport, pad.fato, held.resource_id)) {
          return false;
        }
        const auto* const theirs = flights->Find(held.holder);
        return theirs && (*theirs)->origin == held.vertiport;
      });
    }
    remaining = Remaining(aircraft);
    // Where the air over the deck is shared it asks for its turn in its bay already. From then on nothing calls it back, and the
    // pad has to be free only when it comes to its last seconds over it.
    const bool shares = !aircraft->external && SharesDeckAir();
    const bool out_of_service = shares && !landing_locked && PadClosed(pad, now_s);
    const bool closed = out_of_service && PadClosedTo(*aircraft, pad, now_s);
    if (closed && permit->final_authorized_s) GiveTurnBack(aircraft, now_s);
    const bool in_turn = shares && permit->final_authorized_s;
    if (shares && !in_turn && ComesByBayAgain(aircraft, now_s)) route = aircraft->route;
    occupied = occupied || (in_turn && LandsBehind(aircraft, pad));
    bool pad_late = occupied && !(in_turn && PadFreeInTime(aircraft, pad, now_s));
    const bool at_gate = AtFinalGate(aircraft);
    const bool asks = shares && !in_turn && (at_gate || AtDeckEdge(aircraft));
    const bool final = at_gate || asks || (occupied && !in_turn && UnderActiveFinal(aircraft, pad));
    const TerminalMovement movement{flight_id, TerminalOperation::kArrival, aircraft->flight->destination,
                                    aircraft->flight->arrival_fato};
    RoutePtr terminal_route = ArrivalAuthorityRoute(route);
    std::vector<TerminalBlocker> blockers = terminal->Blockers(movement, terminal_route);
    // The first part of the approach is reserved also when nobody else is there: else the first arrival, however far away,
    // would lock the whole terminal against departures.
    if (predictive && !final) {
      if (const RoutePtr entry = ArrivalEntryRoute(aircraft, remaining); entry && terminal->Blockers(movement, entry).empty()) {
        terminal_route = entry;
        blockers.clear();
      }
    }
    permit->approach_mode = terminal_route->key != ArrivalAuthorityRoute(route)->key ? ApproachMode::kInitial : ApproachMode::kFull;
    bool ahead = false;
    bool waiting = false;
    if (predictive) {
      // A predicted time opens the entry only. At the final gate the pad itself has to be free.
      ahead = !permit->final_authorized_s && !shares &&
              ArrivalAhead(permit, psu->Clearances(PadOperation::kArrival, PermitScope::kActive), pad.vertiport, pad.fato);
      const bool pad_taken = final && ((pad_late && !asks) || ahead || !capacity.Granted());
      // The slots order those who come in. Over the deck the turn does.
      waiting =
          closed || pad_taken || !egress || !blockers.empty() || aircraft->instruction->Yields() || !QueueReturnClear(aircraft) ||
          (!asks && !in_turn &&
           !psu->BeginApproach(flight_id, now_s, rules.approach_headway_s, static_cast<std::int64_t>(rules.approach_capacity)));
    } else {
      const double landing_s = route->phases.at(route->landing_index.value())->duration_s;
      waiting = permit->state == PermitState::kRefused || !(permit->stand || permit->deferred_stand.value_or(false)) ||
                occupied || now_s < (permit->cleared_s != 0.0 ? permit->cleared_s : now_s) - landing_s;
    }
    bool traffic_wait = aircraft->instruction->Yields();
    bool separating = false;
    if (const auto hold = aircraft->hold; hold && hold->separation) {
      separating = Apart(hold->fix.value(), aircraft->Position(), aircraft->latitude) > kSettledM || aircraft->speed_mps > kSettledMps;
    }
    if (psu->Waiting().reservations->Contains(flight_id)) {
      // Whoever has a bay goes there when it has to give way, not to a place of its own. The way there is checked.
      traffic_wait = traffic_wait || !QueueReturnClear(aircraft);
      separating = false;
    }
    traffic_wait = traffic_wait || separating;
    // Whoever has left its route for its bay goes all the way there, and from there on when it is its turn.
    const bool goes_aside = shares && !in_turn && !asks && GoesAside(aircraft, now_s);
    waiting = waiting || traffic_wait || !blockers.empty() || !egress || goes_aside;
    // Going straight down it owns the column: no bay calls it back.
    if (landing_locked) waiting = (pad_late && (at_gate || !in_turn)) || !blockers.empty() || traffic_wait;
    std::vector<contracts::DepartureBlocker> over_deck;
    if (!waiting && shares && !in_turn) {
      // Whoever may land at once does not go to its bay at all. The others ask again there.
      const RoutePtr past_bay = WayPastBay(aircraft, !asks);
      if (asks || past_bay) {
        over_deck = DeckBlockers(aircraft, PadOperation::kArrival, now_s, past_bay);
        const bool lands = over_deck.empty() && GiveTurn(aircraft, pad, now_s);
        if (lands) GoOnFromBay(aircraft);
        if (asks) {
          waiting = !lands;
        } else {
          over_deck.clear();
        }
        if (lands && past_bay && PassBay(aircraft, past_bay, now_s)) {
          route = aircraft->route;
          terminal_route = ArrivalAuthorityRoute(route);
        }
      }
    }
    std::optional<Geodetic> stop = shares && !permit->final_authorized_s ? StepsAside(aircraft, now_s) : std::nullopt;
    const bool steps_aside = stop.has_value();
    if (!stop && shares && !permit->final_authorized_s) stop = StopsBefore(aircraft, now_s);
    const bool crosses = stop.has_value();
    // It asks for its landing long before its approach begins. Until then it still flies behind the others.
    if (!stop && shares && !permit->final_authorized_s) stop = StopsBehind(aircraft, now_s);
    const bool behind = stop && !crosses;
    const bool gives_way = shares && !stop && !permit->final_authorized_s && psu->Deck().StopOf(flight_id).to_bay;
    waiting = waiting || gives_way;
    if (!stop && shares && !in_turn && !asks && aircraft->instruction->Yields()) stop = StopsOnItsWay(aircraft, now_s);
    if (stop) {
      waiting = true;
    } else if (aircraft->hold && aircraft->hold->stands_back) {
      Unhold(*this, aircraft->flight->destination, aircraft->aircraft_id);
      aircraft->hold = nullptr;
      Record(now_s, "hold_released", aircraft->flight);
    }
    const bool takes_pad = shares ? permit->final_authorized_s && !occupied : final;
    if (!waiting && takes_pad && !CommitFinalArrival(aircraft, pad, now_s)) waiting = pad_late = true;
    if (!waiting) terminal->Acquire(movement, terminal_route);
    const bool capacity_missing = final && !capacity.Granted();
    const bool pad_wait = final && pad_late && !asks;
    const std::optional<std::string> wait_reason = steps_aside ? std::optional<std::string>("가까이 지나갈 기체를 피해 옆으로 이동")
                                                   : crosses   ? std::optional<std::string>("교차 교통 통과 대기")
                                                   : behind  ? std::optional<std::string>("주변 교통 분리 대기")
                                                   : closed  ? std::optional<std::string>("버티포트 보고상 FATO 사용 불가")
                                                   : !egress ? permit->gate_reason
                                                   : !blockers.empty()  ? std::optional(TerminalWaitReason(blockers))
                                                   : pad_wait           ? std::optional<std::string>("최종 패드 점유 대기")
                                                   : capacity_missing   ? std::optional(capacity.reason)
                                                   : traffic_wait       ? std::optional<std::string>("주변 교통 분리 대기")
                                                   : !over_deck.empty() ? std::optional<std::string>("데크 상공 이용 순서 대기")
                                                   : gives_way  ? std::optional<std::string>("교차 교통 회피, 대기 장소로 이동")
                                                   : goes_aside ? std::optional<std::string>("대기 장소에서 순서 대기")
                                                   : waiting    ? std::optional(permit->reason)
                                                   : out_of_service
                                                       ? std::optional<std::string>("예비 잔량 도달, 사용 중지 FATO에 비상 착륙")
                                                       : std::optional<std::string>("접근 경로 확보");
    Json::List blocking;
    for (const TerminalBlocker& blocker : blockers) blocking.push_back(blocker.ToRecord());
    for (const contracts::DepartureBlocker& blocker : over_deck) blocking.push_back(blocker.ToRecord());
    RecordDecision(now_s, aircraft->flight, "terminal_arrival", waiting ? "hold" : "granted", wait_reason.value_or(""),
                   {{"vertiport", pad.vertiport},
                    {"fato", pad.fato},
                    {"blockers", std::move(blocking)},
                    {"traffic_id", OrNull(aircraft->instruction->traffic_id)},
                    {"traffic_action", OrNull(aircraft->instruction->action)},
                    {"separation_active", separating},
                    {"departure_capacity_required", capacity.required},
                    {"departure_capacity_after", capacity.available_after},
                    {"pending_departures", Json::List(capacity.pending_departures.begin(), capacity.pending_departures.end())}});
    // Somebody who crosses can interrupt a way back that was granted. Then it brakes where it is and keeps the permission: sent
    // back to the bay, it would fly to and fro. Without pad or exit it does go back.
    const bool pause_return = waiting && traffic_wait && egress && blockers.empty() && !(pad_wait || (final && ahead));
    const QueueAnswer queue = stop ? QueueAnswer{true, StandBack(aircraft, *stop, now_s, step_s)}
                                   : QueueInstruction(aircraft, waiting, now_s, step_s, wait_reason.value_or(""), pause_return);
    if (queue.queued) {
      target = queue.target;
    } else if (waiting) {
      const bool can_separate = pilots->Abilities().separation;
      const bool told_to_yield = aircraft->instruction->action == "yield";
      std::optional<Geodetic> escape;
      if (can_separate && told_to_yield && !(aircraft->hold && aircraft->hold->separation) && !HoldingAboveFinal(aircraft) &&
          now_s - (aircraft->hold ? aircraft->hold->separation_checked_s : std::nullopt)
                      .value_or(-std::numeric_limits<double>::infinity()) >=
              kSeparationEveryS) {
        escape = SeparationFix(aircraft);
        if (aircraft->hold) aircraft->hold->separation_checked_s = now_s;
      }
      const bool relocate = aircraft->hold && (can_separate ? escape.has_value()
                                                            : std::holds_alternative<std::monostate>(aircraft->hold->slot) &&
                                                                  !aircraft->hold->separation && !final && told_to_yield);
      if (!aircraft->hold || relocate) {
        const Geodetic entry = aircraft->Position();
        auto hold = std::make_shared<Hold>();
        if (escape) {
          hold->fix = escape;
        } else if (obstacles || final || approach_committed || before_descent || aircraft->instruction->action == "wait_clear" ||
                   (can_separate && told_to_yield)) {
          hold->fix = entry;  // it stops where it is: any other way could lead through the one behind it
        } else {
          const HoldingFix found = HoldingFixAt(aircraft->flight->destination, entry);
          hold->fix = found.point;
          hold->slot = found.slot;
        }
        hold->entered_s = now_s;
        hold->separation_checked_s = now_s;
        hold->separation = escape.has_value();
        aircraft->hold = hold;
        if (escape) {
          Record(now_s, "approach_separation", aircraft->flight,
                 {{"reason", "관측 교통과 지형 확인 후 수평 분리 이동"},
                  {"traffic_id", OrNull(aircraft->instruction->traffic_id)},
                  {"target", PlaceOf(*escape)}});
        }
        const std::string& port = aircraft->flight->destination;
        if (!holds->Contains(port)) holds->Set(port, std::make_shared<PortHolds>());
        holds->At(port)->Set(aircraft->aircraft_id, hold);
        Record(now_s, "hold", aircraft->flight, {{"sequence", permit->sequence}});
      }
      if (aircraft->hold->separation) {
        const SeparationPicture seen = SeparationObservations(aircraft);
        if (!pilots->SeparationClear(seen.rows.at(seen.own), aircraft->hold->fix.value(), seen.rows, policy->pilot)) {
          aircraft->hold->fix = aircraft->Position();
          aircraft->hold->separation = false;
          Record(now_s, "approach_separation_stopped", aircraft->flight, {{"reason", "분리 경로 재검증 실패, 현 위치 대기"}});
        }
      }
      target = aircraft->hold->fix;
      aircraft->hold_seconds += step_s;
      auto told = std::make_shared<Instruction>(*aircraft->instruction);
      told->clearance = "hold";
      told->clearance_reason = separating                     ? std::optional<std::string>("분리 지점 이동 완료 확인")
                               : !egress                      ? permit->gate_reason
                               : !blockers.empty()            ? std::optional(TerminalWaitReason(blockers))
                               : pad_wait                     ? std::optional<std::string>("최종 패드 점유 확인")
                               : capacity_missing             ? std::optional(capacity.reason)
                               : traffic_wait                 ? std::optional(told->reason.value_or("주변 교통 분리 대기"))
                               : !over_deck.empty()           ? std::optional<std::string>("데크 상공 이용 순서 대기")
                               : predictive && final && ahead ? std::optional<std::string>("선행 착륙 완료 대기")
                                                              : std::optional(permit->reason);
      aircraft->instruction = std::move(told);
    } else {
      auto told = std::make_shared<Instruction>(*aircraft->instruction);
      told->clearance = final ? "land" : "approach";
      if (permit->landing_staging.value_or(false)) {
        told->clearance_reason = permit->gate_reason;
      } else {
        told->clearance_reason = permit->approach_mode == ApproachMode::kInitial ? "초기 접근 허가, 공용 최종 구간 재확인"
                                 : final                                         ? "최종 패드 확보"
                                                                                 : "예측 도착 슬롯에 맞춰 접근";
      }
      aircraft->instruction = std::move(told);
      if (aircraft->hold) {
        Unhold(*this, aircraft->flight->destination, aircraft->aircraft_id);
        aircraft->hold = nullptr;
        Record(now_s, "hold_released", aircraft->flight);
      }
    }
  } else if (const std::optional<Geodetic> stop = StopsBehind(aircraft, now_s)) {
    target = StandBack(aircraft, *stop, now_s, step_s);
  } else if (aircraft->hold && aircraft->hold->stands_back) {
    Unhold(*this, aircraft->flight->destination, aircraft->aircraft_id);
    aircraft->hold = nullptr;
    Record(now_s, "hold_released", aircraft->flight);
  }
  if (aircraft->hold && !aircraft->external && SharesDeckAir()) GoOnPastCorner(aircraft);
  if (pilots->Abilities().traffic_intent) {
    const Instruction& told = *aircraft->instruction;
    pilots->SetTraffic(aircraft->aircraft_id, told.right_m.value_or(0.0), told.speed_factor.value_or(1.0));
  }
  contracts::StepRequest request{aircraft->aircraft_id, step_s, target};
  if (handed_over) {
    pilots->HandOver(std::move(request));
    handed_over->push_back({aircraft, route, target});
    return;
  }
  ObserveAnswer({aircraft, route, target}, pilots->Advance(request), now_s);
} catch (const std::exception& problem) {
  if (!IsFromPilotOrPorts(problem)) throw;
  NativeFailed(aircraft, now_s, problem.what());
}

// ---- the steps that are flown together ---------------------------------------------------------

void ScenarioEngine::BeginHandingOver() {
  handed_over.reset();
  if (pilots && pilots->Abilities().steps_in_background) handed_over.emplace();
}

// What the pilots have flown, in the order in which it was handed over: who gets what does not depend on who was done first.
void ScenarioEngine::ObserveHandedOver(double now_s) {
  if (!handed_over) return;
  std::vector<contracts::StepAnswer> answers;
  WithoutPythonLock([&] { answers = pilots->Collect(); });
  const std::vector<HandedOver> steps = std::move(*handed_over);
  handed_over.reset();
  for (std::size_t i = 0; i < steps.size(); ++i) {
    try {
      ObserveAnswer(steps[i], answers.at(i), now_s);
    } catch (const std::exception& problem) {
      if (!IsFromPilotOrPorts(problem)) throw;
      NativeFailed(steps[i].aircraft, now_s, problem.what());
    }
  }
}

void ScenarioEngine::DropHandedOver() noexcept {
  if (!handed_over) return;
  handed_over.reset();
  try {
    WithoutPythonLock([this] { static_cast<void>(pilots->Collect()); });
  } catch (...) {  // the step has failed already, with an exception that says more
  }
}

void ScenarioEngine::ObserveAnswer(const HandedOver& step, const contracts::StepAnswer& answer, double now_s) {
  if (const auto* const problem = std::get_if<contracts::PilotProblem>(&answer)) {
    throw Problem(problem->kind == contracts::PilotProblemKind::kInvalid ? ProblemKind::kValue : ProblemKind::kRuntime, problem->text);
  }
  ObserveNative(step.aircraft, step.route, step.target, std::get<contracts::PilotSample>(answer), now_s);
}

void ScenarioEngine::ObserveNative(const AircraftPtr& aircraft, const RoutePtr& route, const std::optional<Geodetic>& target,
                                   const contracts::PilotSample& sample, double now_s) {
  const std::optional<std::string> guided_before = GuidanceReason(*aircraft);
  aircraft->telemetry = std::make_shared<contracts::Telemetry>(sample);
  if (const auto& guidance = sample.guidance; guidance && guidance->available && guided_before != guidance->reason) {
    Record(now_s, "pilot_guidance", aircraft->flight,
           {{"reason", guidance->reason}, {"waypoint_index", OrNull(guidance->waypoint_index)}});
  }
  aircraft->Place({sample.latitude_deg, sample.longitude_deg, sample.altitude_m}, sample.heading_deg);
  aircraft->speed_mps = sample.speed_mps;
  if (sample.climb_mps && !std::isnan(*sample.climb_mps)) aircraft->climb_mps = *sample.climb_mps;  // measured, not a difference
  aircraft->Remember(now_s);
  aircraft->index = sample.phase_index;
  aircraft->elapsed = sample.phase_elapsed;
  aircraft->phase = target ? "hold" : PhaseAt(*route, aircraft->index)->stage_name;
  const auto takeoff = std::find_if(route->phases.begin(), route->phases.end(),
                                    [](const PhasePtr& phase) { return phase->stage_name == "takeoff"; });
  if (takeoff == route->phases.end()) throw Problem(ProblemKind::kOther, "the route has no takeoff");
  const Geodetic start = (*takeoff)->points.at(0);
  // High above its pad it is out of the way of the next one that comes from its gate, where the turns keep the two apart.
  const bool left_the_pad =
      aircraft->phase != "takeoff"
          ? Apart(aircraft->Position(), start, start.latitude_deg) >= policy->pilot.traffic_horizontal_m
          : SharesDeckAir() && aircraft->Position().altitude_m - start.altitude_m >= policy->pilot.traffic_vertical_m;
  if (left_the_pad) {
    const PadKey pad{aircraft->flight->origin, PadOf(route->departure, aircraft->flight->departure_fato)};
    if (ActivePadOwner(pad) == aircraft->flight->flight_id) {
      ReleasePadObservation(pad, aircraft->flight->flight_id, now_s);
      psu->Complete(aircraft->flight->flight_id, PadOperation::kDeparture, now_s);
    }
  }
  if (const std::string& stage = PhaseAt(*route, aircraft->index)->stage_name; stage != "takeoff" && stage != "climb") {
    std::vector<models::TerminalSegment> way_out;
    for (const PhasePtr& phase : route->phases) {
      models::AddTerminalSegments(way_out, phase->stage, phase->points, TerminalOperation::kDeparture);
    }
    if (models::IsClearOf(way_out, aircraft->Position(), terminal->rules.horizontal_m, terminal->rules.vertical_m)) {
      TerminalRelease(aircraft, TerminalOperation::kDeparture, now_s);
    }
  }
  if (!sample.done) return;
  ForgetArrivalOrder(*aircraft->instruction);
  psu->MarkUsed(aircraft->flight->flight_id, PadOperation::kArrival, now_s);
  pilots->Finish(aircraft->aircraft_id);
  aircraft->pilot_active = false;
  Record(now_s, "touchdown", aircraft->flight, {{"hold_s", RoundToDigits(aircraft->hold_seconds, 1)}});
  aircraft->index = static_cast<std::int64_t>(route->landing_index.value()) + 1;
  aircraft->elapsed = 0.0;
  if (IsOver(*route, aircraft->index)) return Arrive(aircraft, now_s);
  aircraft->phase = PhaseAt(*route, aircraft->index)->stage_name;
  aircraft->ground = nullptr;
  aircraft->telemetry = std::make_shared<contracts::Telemetry>();
}

// It still takes up space where it is, and keeps its bay.
void ScenarioEngine::NativeFailed(const AircraftPtr& aircraft, double now_s, const std::string& problem) {
  ForgetArrivalOrder(*aircraft->instruction);
  aircraft->failed = true;
  pilots->Finish(aircraft->aircraft_id);
  aircraft->pilot_active = false;
  problems->push_back(aircraft->aircraft_id + ": " + problem);
  Record(now_s, "pilot_failed", aircraft->flight, {{"reason", problem}});
}

// ---- on the stand ------------------------------------------------------------------------------

// Parks the aircraft and gives back what it held.
void ScenarioEngine::Arrive(const AircraftPtr& aircraft, double now_s) {
  const FlightPtr flight = aircraft->flight;
  if (!flight) throw std::logic_error(aircraft->aircraft_id + " arrives without a flight");
  psu->Waiting().Release(flight->flight_id);
  const Permit clearance = aircraft->clearance;
  const std::string stand =
      clearance && clearance->stand && !clearance->stand->empty() ? *clearance->stand : flight->arrival_stand;
  psu->Stands().OccupyReserved(flight->destination, stand, flight->flight_id, aircraft->aircraft_id);
  aircraft->vertiport = flight->destination;
  aircraft->stand = stand;
  aircraft->Place(StandPlaceOf(flight->destination, stand).position);
  aircraft->speed_mps = aircraft->climb_mps = 0.0;
  aircraft->phase = Aircraft::kParked;
  // Its passengers walk off as the plan drew it for this stand. Until the last one is away it is not turned around.
  const std::int64_t carried = aircraft->passengers;
  const auto walk = aircraft->route ? aircraft->route->alighting : nullptr;
  const double unload_s = carried != 0 ? MaxOf(kAlightingMinS, walk ? walk->duration_s : 0.0) : 0.0;
  aircraft->unloading = nullptr;
  if (carried != 0 && !aircraft->external) {
    aircraft->unloading = std::make_shared<Unloading>(Unloading{now_s, RoundToDigits(unload_s, 1), carried, flight->flight_id,
                                                                flight->destination, stand, walk});
  }
  aircraft->completed += 1;
  aircraft->ready_s = now_s + MaxOf(models::SeatClassFor(aircraft->seats).turnaround_seconds, unload_s);
  ReleasePadsByOwner(flight->flight_id, now_s);
  psu->Complete(flight->flight_id, PadOperation::kArrival, now_s);
  entry_forecasts->Erase(flight->flight_id);
  arrival_reviews->Erase(flight->flight_id);
  TerminalRelease(aircraft, TerminalOperation::kArrival, now_s);
  TerminalRelease(aircraft, TerminalOperation::kDeparture, now_s);
  Unhold(*this, flight->destination, aircraft->aircraft_id);
  const double planned_s = flight->in_block_s.value_or(0.0);
  Record(now_s, "in_block", flight,
         {{"stand", stand},
          {"hold_s", RoundToDigits(aircraft->hold_seconds, 1)},
          {"late_s", RoundToDigits(now_s - (planned_s != 0.0 ? planned_s : now_s), 1)}});
  scenario_energy::Arrive(*this, aircraft, now_s);
  aircraft->flight = nullptr;
  aircraft->route = nullptr;
  aircraft->clearance = nullptr;
  aircraft->hold = nullptr;
  aircraft->index = 0;
  aircraft->elapsed = aircraft->hold_seconds = 0.0;
}

}  // namespace aerodt::engine::simulation
