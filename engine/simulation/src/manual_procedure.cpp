#include "aerodt/engine/simulation/manual_procedure.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <iterator>
#include <stdexcept>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_schedule_members.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation::manual_procedure {

namespace numeric = foundation::numeric;
using models::TerminalOperation;
using models::schedule_members::ClockValue;
using foundation::records::OrNull;

namespace {

constexpr double kMetresPerDegree = 111320;
constexpr double kOnPadM = 7;
constexpr double kPoseKnownS = 3;
constexpr double kMessageValidS = 30.0;
constexpr std::size_t kLinesShown = 30;

[[nodiscard]] bool IsFilled(const std::optional<std::string>& text) { return text && !text->empty(); }
[[nodiscard]] std::string Joined(const std::vector<std::string>& names) {
  std::string text;
  for (const std::string& name : names) text += (text.empty() ? "" : ", ") + name;
  return text;
}

// Whoever has a permit for an arrival that is not over, but this one.
[[nodiscard]] std::vector<Permit> OthersToPad(const ScenarioEngine& engine, const Permit& own) {
  std::vector<Permit> others = engine.psu->Clearances(PadOperation::kArrival, PermitScope::kAll);
  std::erase_if(others, [&](const Permit& other) {
    return other == own || !other->Unreleased() || other->vertiport != own->vertiport || other->fato != own->fato;
  });
  return others;
}

// Up to the bay before the approach is cleared, down to the pad after that.
[[nodiscard]] RoutePtr TerminalRouteOf(ScenarioEngine& engine, const AircraftPtr& aircraft, bool final) {
  RoutePtr route = engine.ArrivalAuthorityRoute(aircraft->route);
  if (final) return route;
  const double remaining = engine.ComputeRemaining(aircraft, false);
  const RoutePtr entry = engine.ArrivalEntryRoute(aircraft, remaining);
  return entry ? entry : route;
}
[[nodiscard]] TerminalMovement ArrivalOf(const models::FlightRow& flight, const Clearance& clearance) {
  return {flight.flight_id, TerminalOperation::kArrival, flight.destination, clearance.fato};
}

[[nodiscard]] PhasePtr FirstPhase(const Aircraft& aircraft, std::string_view stage) {
  if (!aircraft.route) return nullptr;
  const auto& phases = aircraft.route->phases;
  const auto found = std::ranges::find_if(phases, [&](const PhasePtr& phase) { return phase->stage_name == stage; });
  return found == phases.end() ? nullptr : *found;
}

}  // namespace

// ---- where it stands ---------------------------------------------------------------------------

double Distance(const Aircraft& aircraft, const Geodetic& point) {
  return numeric::Hypot(
      (aircraft.latitude - point.latitude_deg) * kMetresPerDegree,
      (aircraft.longitude - point.longitude_deg) * kMetresPerDegree * std::cos(numeric::Radians(point.latitude_deg)));
}

std::optional<Geodetic> PadPoint(ScenarioEngine& engine, const models::FlightRow& flight, PadOperation operation) {
  const bool leaving = operation == PadOperation::kDeparture;
  const std::string& port = leaving ? flight.origin : flight.destination;
  const LayoutPtr layout = engine.Layout(port);
  const models::LayoutFato* const pad = layout->FindFato(leaving ? flight.departure_fato : flight.arrival_fato);
  if (!pad) return std::nullopt;
  const auto& [east, north] = *pad->center;
  const models::LayoutFrame& frame = *layout->boarding.frame;
  const double latitude = *frame.latitude_deg;
  return Geodetic{latitude + north / kMetresPerDegree,
                  *frame.longitude_deg + east / (kMetresPerDegree * std::cos(numeric::Radians(latitude))),
                  engine.DeckHeightOf(port)};
}

bool IsAtPad(ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight, PadOperation operation) {
  const std::optional<Geodetic> point = PadPoint(engine, flight, operation);
  return point && Distance(aircraft, *point) <= kOnPadM;
}

std::string DepartureStopReason(ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight) {
  const std::optional<Geodetic> point = PadPoint(engine, flight, PadOperation::kDeparture);
  if (!point) return "출발 FATO 위치를 확인할 수 없습니다";
  if (aircraft.IsAirborne()) return "출발 FATO 접지 상태를 확인하세요";
  const double away = Distance(aircraft, *point);
  if (away > kOnPadM) return "출발 FATO 중심까지 " + numeric::FixedText(away, 1) + " m 이동하세요";
  if (aircraft.speed_mps > .5)
    return "출발 FATO에서 완전히 정지하세요. 현재 " + numeric::FixedText(aircraft.speed_mps, 1) + " m/s";
  return "";
}

std::string ArrivalGateStopReason(ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight,
                                  const Permit& clearance) {
  if (!clearance || !IsFilled(clearance->stand)) return "착륙 보고와 도착 GATE 배정이 필요합니다";
  const Geodetic spot = engine.StandPlaceOf(flight.destination, *clearance->stand).position;
  const std::string gate = "도착 " + *clearance->stand;
  if (aircraft.IsAirborne()) return gate + " 접지 상태를 확인하세요";
  const double away = Distance(aircraft, spot);
  if (away > 3) return gate + " 중심까지 " + numeric::FixedText(away, 1) + " m 이동하세요";
  if (aircraft.speed_mps > .15)
    return gate + "에서 완전히 정지하세요. 현재 " + numeric::FixedText(aircraft.speed_mps, 1) + " m/s";
  return "";
}

bool IsFresh(const Aircraft& aircraft) {
  const LegPtr leg = LegOf(aircraft);
  return leg->pose_received && leg->sources->steady_clock() - *leg->pose_received < kPoseKnownS;
}

double EarliestDeparture(const ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight) {
  const std::shared_ptr<EntryBooking>* const booked = engine.entry_forecasts->Find(flight.flight_id);
  return numeric::MaxOf(numeric::MaxOf(flight.off_block_s, aircraft.ready_s), booked ? (*booked)->departure_s : 0.);
}

// ---- asking and answering ----------------------------------------------------------------------

contracts::ArrivalRequestDecision ArrivalRequestReadiness(ScenarioEngine& engine, const AircraftPtr& aircraft,
                                                          const FlightPtr& flight, double now_s,
                                                          const std::optional<contracts::ArrivalRequestDecision>& known) {
  const contracts::ArrivalRequestDecision decision = known ? *known : engine.PilotArrivalRequestDecision(aircraft);
  const LegPtr leg = LegOf(*aircraft);
  if (decision.due && !leg->arrival_request_ready) {
    leg->arrival_request_ready = true;
    engine.Record(now_s, "pilot_arrival_request_ready", flight,
                  {{"role", "pilot"},
                   {"request_mode", "manual"},
                   {"trigger_reason", decision.reason},
                   {"remaining_s", numeric::RoundToDigits(decision.remaining_s, 1)},
                   {"lead_s", decision.lead_s}});
  }
  return decision;
}

Answer Exchange(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, PilotMessageKind kind,
                Answer answer, double now_s, const PilotMessagePtr& message) {
  const std::string kind_name(contracts::NameOf(kind));
  if (message) {
    auto& active = LegOf(*aircraft)->active_psu_requests;
    if (!active) active = std::make_shared<foundation::records::OrderedMap<std::string, PilotMessagePtr>>();
    active->Set(kind_name, message);
  }
  engine.Record(now_s, contracts::IsReport(kind) ? "pilot_report" : "pilot_request", flight,
                {{"role", "pilot"},
                 {"request_kind", kind_name},
                 {"direction", "pilot_to_psu"},
                 {"message", message ? std::visit([](const auto& sent) { return sent.ToRecord(); }, *message) : Json()}});
  return Respond(engine, aircraft, flight, kind, std::move(answer), now_s, true, message);
}

Answer Respond(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, PilotMessageKind kind, Answer answer,
               double now_s, bool record, PilotMessagePtr message) {
  const LegPtr leg = LegOf(*aircraft);
  const std::string kind_name(contracts::NameOf(kind));
  if (!message && leg->active_psu_requests) {
    if (const PilotMessagePtr* const asked = leg->active_psu_requests->Find(kind_name)) message = *asked;
  }
  const std::string state = answer.At("state").AsText();
  const Json* const said = answer.Find("reason");
  const Json reason = said ? *said : Json("");
  const auto told = [&answer](const char* name) -> std::optional<std::string> {
    const Json* const value = answer.Find(name);
    return value && !value->IsNull() ? std::optional(value->AsText()) : std::nullopt;
  };
  std::shared_ptr<const Json> sent;  // a new message of the PSU
  if (message) {
    const auto& [message_id, psu_id, pilot_id] =
        std::visit([](const auto& asked) { return std::tie(asked.message_id, asked.psu_id, asked.pilot_id); }, *message);
    const std::shared_ptr<const Json>& last = leg->last_psu_message;
    const bool same = last && last->Get("request_message_id") == Json(message_id) && last->Get("outcome") == Json(state) &&
                      last->Get("reason") == reason;
    if (record || !same) {
      const std::int64_t sequence = leg->psu_message_sequence.value_or(0) + 1;
      leg->psu_message_sequence = sequence;
      const contracts::PsuOutcome outcome = contracts::PsuOutcomeOf(state);
      const contracts::PsuPilotMessage reply{.message_id = leg->sources->new_message_id("psu"),
                                             .request_message_id = message_id,
                                             .flight_id = flight->flight_id,
                                             .aircraft_id = aircraft->aircraft_id,
                                             .psu_id = psu_id,
                                             .pilot_id = pilot_id,
                                             .kind = contracts::AnswerKind(kind, outcome),
                                             .outcome = outcome,
                                             .reason = reason.IsNull() ? std::string() : reason.AsText(),
                                             .issued_at_s = now_s,
                                             .expires_at_s = now_s + kMessageValidS,
                                             .sequence = sequence,
                                             .vertiport_id = told("vertiport"),
                                             .fato_id = told("fato"),
                                             .stand_id = told("stand")};
      reply.Validate();
      sent = std::make_shared<const Json>(reply.ToRecord());
      leg->last_psu_message = sent;
    }
    answer.Set("psu_message", *leg->last_psu_message);
  }
  Answer last_answer = answer;
  last_answer.Set("kind", kind_name);
  last_answer.Set("time_s", now_s);
  leg->last_answer = std::make_shared<const Json>(std::move(last_answer));
  if (!record) return answer;

  if (!leg->communications) leg->communications = std::make_shared<std::vector<std::shared_ptr<Communication>>>();
  auto& lines = *leg->communications;
  lines.push_back(std::make_shared<Communication>(Communication{
      now_s, kind_name, state, reason.IsNull() ? std::nullopt : std::optional(reason.AsText()), flight->flight_id}));
  if (lines.size() > kLinesShown) lines.erase(lines.begin(), lines.end() - kLinesShown);
  engine.Record(now_s, "psu_response", flight,
                {{"role", "psu"},
                 {"request_kind", kind_name},
                 {"direction", "psu_to_pilot"},
                 {"outcome", state},
                 {"reason", reason},
                 {"response", answer},
                 {"message", sent ? *sent : Json()}});
  return answer;
}

void Observe(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, bool was_airborne, double now_s) {
  const LegPtr leg = LegOf(*aircraft);
  leg->pose_received = leg->sources->steady_clock();
  if (!flight || leg->completed) return;
  const bool airborne = aircraft->IsAirborne();
  const auto observed = [&](const char* kind) {
    engine.Record(now_s, kind, flight, {{"source", "manual_observation"}});
  };
  // A take-off in the first second of the day counts as none here.
  if (aircraft->flight && !airborne && leg->observed_takeoff_s.value_or(0.) == 0.)
    engine.ObserveGroundDeparture(aircraft, now_s);
  if (airborne && !was_airborne && !leg->observed_takeoff_s) {
    leg->observed_takeoff_s = now_s;
    if (aircraft->flight) {
      engine.psu->MarkUsed(flight->flight_id, PadOperation::kDeparture, now_s);
      observed("takeoff");
    }
  }
  if (aircraft->flight && aircraft->route && airborne) {
    const std::optional<Geodetic> point = PadPoint(engine, *flight, PadOperation::kDeparture);
    if (point && Distance(*aircraft, *point) >= engine.policy->pilot.traffic_horizontal_m) {
      const PadKey pad{flight->origin, flight->departure_fato};
      if (engine.ActivePadOwner(pad) == flight->flight_id) {
        engine.ReleasePadObservation(pad, std::nullopt, engine.time_s);
        engine.psu->Complete(flight->flight_id, PadOperation::kDeparture, now_s);
      }
    }
    std::vector<models::TerminalSegment> path;
    for (const PhasePtr& phase : aircraft->route->phases)
      models::AddTerminalSegments(path, phase->stage, phase->points, TerminalOperation::kDeparture);
    if (models::IsClearOf(path, aircraft->Position(), engine.terminal->rules.horizontal_m, engine.terminal->rules.vertical_m))
      engine.TerminalRelease(aircraft, TerminalOperation::kDeparture, now_s);
  }
  if (was_airborne && !airborne && leg->observed_takeoff_s && IsAtPad(engine, *aircraft, *flight, PadOperation::kArrival) &&
      !leg->observed_landing_s) {
    leg->observed_landing_s = now_s;
    engine.psu->MarkUsed(flight->flight_id, PadOperation::kArrival, now_s);
    engine.AssignLandedGates(now_s);
    observed("touchdown");
  }
}

// ---- the way in --------------------------------------------------------------------------------

namespace {

// Before the approach has begun: the time, the way out of the bay and those who go first.
[[nodiscard]] std::string WaitForApproach(ScenarioEngine& engine, const AircraftPtr& aircraft, double now_s) {
  const Clearance& own = *aircraft->clearance;
  const PsuPolicy& rules = engine.policy->psu;
  std::optional<double> when = own.approach_s;
  if (!when && !rules.predictive_arrivals) {
    // Without predictions the slot is still the touchdown and not the entry.
    std::vector<double> way_down;
    for (const PhasePtr& phase : aircraft->route->phases)
      if (phase->stage_name == "descent" || phase->stage_name == "landing") way_down.push_back(phase->duration_s);
    when = own.cleared_s - numeric::Sum(way_down);
  }
  if (!when) return own.reason.empty() ? "접근 가능 여부 재계산 대기" : own.reason;
  if (*when > now_s + .5)
    return "접근 검토까지 " + std::to_string(numeric::CeilToInteger(*when - now_s)) + "초, 허가 전 접근 금지";
  if (!engine.QueueReturnClear(aircraft)) return "대기점 복귀 경로 확보 대기";
  const std::vector<Permit> others = OthersToPad(engine, aircraft->clearance);
  const auto committed = std::ranges::count_if(others, [](const Permit& other) { return other->approach_started_s.has_value(); });
  if (static_cast<double>(committed) >= rules.approach_capacity || std::ranges::any_of(others, [&](const Permit& other) {
        return other->approach_started_s && now_s - *other->approach_started_s < rules.approach_headway_s;
      }))
    return "선행 접근 간격 대기";
  if (std::ranges::any_of(others, [&](const Permit& other) {
        return other->state != PermitState::kRefused && IsFilled(other->stand) && other->approach_s &&
               !other->approach_started_s && other->cleared_s < own.cleared_s;
      }))
    return "선행편 접근 개시 대기";
  return "";
}

// Before the last part: nobody on the pad or next to it, and nobody who comes first.
[[nodiscard]] ArrivalWait WaitForLanding(ScenarioEngine& engine, const AircraftPtr& aircraft, const std::string& flight_id,
                                         double now_s) {
  const Clearance& own = *aircraft->clearance;
  if (engine.ComputeRemaining(aircraft, false) > engine.policy->psu.final_guard_s)
    return {"허가된 도착 경로로 접근하세요. 최종 접근 구간에서 착륙 요청", true};
  std::optional<std::pair<std::string, std::string>> taken;  // the first pad by its name, and who is on it
  for (const HeldResource& held : engine.ActivePadItems()) {
    if (held.vertiport != own.vertiport || held.holder == flight_id || !engine.SameFato(held.vertiport, own.fato, held.resource_id))
      continue;
    std::pair found(held.resource_id, held.holder);
    if (!taken || found < *taken) taken = std::move(found);
  }
  if (taken) {
    const auto* const blocking = engine.flights->Find(taken->second);
    const bool leaves = blocking && (*blocking)->origin == own.vertiport;
    const std::string& name = blocking && !(*blocking)->aircraft_id.empty() ? (*blocking)->aircraft_id : taken->second;
    return {taken->first + (leaves ? " 출발편 " : " 도착편 ") + name + " 점유 대기, 최종 하강 금지"};
  }
  const auto turn = [](const Clearance& permit) { return std::tie(*permit.approach_started_s, permit.requested_s, permit.flight_id); };
  if (std::ranges::any_of(OthersToPad(engine, aircraft->clearance), [&](const Permit& other) {
        return other->approach_started_s && turn(*other) < turn(own);
      }))
    return {"선행 기체 착륙 완료 대기, 최종 하강 금지"};
  const double free_s = engine.psu->Pad({own.vertiport, own.fato})
                            .Earliest(now_s, PadOperation::kArrival, engine.psu->CurrentTuning().landing_separation_s, flight_id);
  if (free_s > now_s + .5) return {"패드 예약 또는 실제 이착륙 분리 간격 대기, 최종 하강 금지"};
  return {};
}

}  // namespace

ArrivalWait WaitOfArrival(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, double now_s, bool final) {
  const Permit clearance = aircraft->clearance;
  if (!IsFresh(*aircraft)) return {"기체 위치 수신 지연, 재확인 필요"};
  const bool gate_later = clearance && clearance->deferred_stand.value_or(false);
  if (!aircraft->IsAirborne() || !clearance || clearance->released_s || clearance->state == PermitState::kRefused ||
      (!IsFilled(clearance->stand) && !gate_later))
    return {"접근 순번과 착륙 자원 확인 필요"};
  if (!LegOf(*aircraft)->HasReported(PilotMessageKind::kReportAirborne)) return {"이륙 완료 보고를 먼저 보내세요"};
  if (!aircraft->route || !aircraft->route->landing_index) return {"도착 경로 확인 필요"};
  if (!clearance->approach_started_s) {
    if (final) return {"접근 허가를 먼저 요청하세요. 최종 하강 금지"};
    if (std::string reason = WaitForApproach(engine, aircraft, now_s); !reason.empty()) return {std::move(reason)};
  }
  if (aircraft->instruction->Yields() && !engine.psu->Waiting().reservations->Contains(flight->flight_id)) {
    const std::optional<std::string>& reason = aircraft->instruction->reason;
    return {IsFilled(reason) ? *reason : "선행 기체 분리 대기"};
  }
  const std::vector<TerminalBlocker> blockers =
      engine.terminal->Blockers(ArrivalOf(*flight, *clearance), TerminalRouteOf(engine, aircraft, final));
  if (!blockers.empty()) {
    std::vector<std::string> owners;
    for (const TerminalBlocker& blocker : blockers) owners.push_back(blocker.owner.flight_id);
    return {"접근 경로 점유, " + Joined(owners)};
  }
  if (final && !clearance->final_authorized_s) {
    const ArrivalCapacityDecision capacity =
        engine.ArrivalDepartureCapacity(clearance->vertiport, clearance->fato, flight->flight_id, now_s);
    if (!capacity.Granted()) return {capacity.reason + ", 최종 하강 대기"};
  }
  if (!gate_later && !engine.psu->Stands().Free(clearance->vertiport, *clearance->stand, flight->flight_id))
    return {"도착 " + *clearance->stand + " 점유 또는 예약 충돌, 최종 하강 금지"};
  if (engine.ground_control && !gate_later) {
    const PhasePtr way_in = FirstPhase(*aircraft, "gate_in");
    if (!way_in) return {"착륙 후 지상 이동 경로 확인 필요"};
    const std::vector<std::string> occupied = engine.GatePathBlockers(aircraft, way_in);
    if (!occupied.empty()) return {"착륙 출구 확보 대기, " + Joined(occupied)};
  }
  return final ? WaitForLanding(engine, aircraft, flight->flight_id, now_s) : ArrivalWait{};
}

// ---- requests and reports ----------------------------------------------------------------------

namespace {

[[nodiscard]] Answer AskTakeoff(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, HandLeg& leg,
                                double now_s) {
  if (!leg.Departed() || !aircraft->flight) return Said("refused", "지상 이동 허가를 먼저 받으세요");
  if (std::string reason = DepartureStopReason(engine, *aircraft, *flight); !reason.empty())
    return Said("hold", std::move(reason));
  const Permit slot = engine.psu->RequestDeparture(
      {.flight_id = flight->flight_id, .pad = {flight->origin, flight->departure_fato}, .earliest_s = now_s, .now_s = now_s});
  const std::vector<PermitBlocker> blockers = engine.DepartureBlockers(flight, aircraft->route);
  if (!blockers.empty() || now_s < slot->cleared_s) {
    leg.takeoff_cleared_s.reset();
    Json::List flights;
    for (const PermitBlocker& blocker : blockers) flights.emplace_back(blocker.flight_id);
    return {{"state", "hold"},
            {"reason", blockers.empty() ? "이륙 슬롯 시각 대기" : "이륙 경로 점유"},
            {"cleared_s", slot->cleared_s},
            {"blocked_by", std::move(flights)}};
  }
  leg.takeoff_cleared_s = now_s;
  return Said("granted", flight->departure_fato + " 이륙 허가, 이륙 후 보고하세요");
}

[[nodiscard]] Answer AskApproach(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, HandLeg& leg,
                                 double now_s) {
  if (ArrivalWait wait = WaitOfArrival(engine, aircraft, flight, now_s)) return Said("hold", std::move(wait.reason));
  const Permit clearance = aircraft->clearance;
  if (!clearance->approach_s) clearance->approach_s = now_s;  // without predictions; that it may enter was checked above
  const PsuPolicy& rules = engine.policy->psu;
  if (!engine.psu->BeginApproach(flight->flight_id, now_s, rules.approach_headway_s,
                                 static_cast<std::int64_t>(rules.approach_capacity)))
    return Said("hold", clearance->reason.empty() ? "선행 접근 순번 대기" : clearance->reason);
  engine.terminal->Acquire(ArrivalOf(*flight, *clearance), TerminalRouteOf(engine, aircraft, false));
  clearance->state = PermitState::kGranted;
  leg.approach_cleared_s = now_s;
  return Said("granted", "접근 허가, 도착 경로로 접근하세요. 최종 하강은 별도 착륙 허가 필요");
}

[[nodiscard]] Answer AskLanding(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, HandLeg& leg,
                                double now_s) {
  if (ArrivalWait wait = WaitOfArrival(engine, aircraft, flight, now_s, true)) {
    leg.landing_cleared_s.reset();
    return Said("hold", std::move(wait.reason));
  }
  const Permit clearance = aircraft->clearance;
  engine.terminal->Acquire(ArrivalOf(*flight, *clearance), engine.ArrivalAuthorityRoute(aircraft->route));
  if (!engine.CommitFinalArrival(aircraft, {clearance->vertiport, clearance->fato}, now_s))
    return Said("hold", "최종 FATO 점유 재확인 필요");
  clearance->state = PermitState::kGranted;
  clearance->reason = "최종 착륙 허가";
  leg.landing_cleared_s = now_s;
  return Said("granted", clearance->vertiport + " " + clearance->fato + " 착륙 허가, 접지 후 보고하세요");
}

[[nodiscard]] Answer ReportGate(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, HandLeg& leg,
                                double now_s) {
  const Permit clearance = aircraft->clearance;
  if (!clearance || !IsFilled(clearance->stand) || !leg.HasReported(PilotMessageKind::kReportLanded))
    return Said("refused", "착륙 보고와 도착 GATE 배정이 필요합니다");
  if (std::string reason = ArrivalGateStopReason(engine, *aircraft, *flight, clearance); !reason.empty())
    return Said("refused", std::move(reason));
  if (!engine.psu->Stands().Free(flight->destination, *clearance->stand, flight->flight_id))
    return Said("hold", "도착 GATE 점유, PSU 재확인 필요");
  // The day closes the flight as any other, and the aircraft stays where the pilot put it.
  const Geodetic place = aircraft->Position();
  const std::optional<double> heading = aircraft->heading;
  engine.Arrive(aircraft, now_s);
  aircraft->Place(place, heading);
  leg.completed = true;
  leg.reports->Set(std::string(contracts::NameOf(PilotMessageKind::kReportGate)), now_s);
  return Said("accepted", "GATE 도착 보고 접수, TURNAROUND에서 하차와 충전을 요청하세요");
}

}  // namespace

Answer Act(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, PilotMessageKind kind, double now_s) {
  const LegPtr leg = LegOf(*aircraft);
  if (!leg->reports) leg->reports = std::make_shared<foundation::records::OrderedMap<std::string, double>>();
  if (leg->HasReported(kind)) return Said("accepted", "이미 접수된 보고입니다");
  if (!IsFresh(*aircraft)) return Said("hold", "기체 위치 수신을 기다리세요");
  const std::string kind_name(contracts::NameOf(kind));
  switch (kind) {
    case PilotMessageKind::kTakeoff:
      return AskTakeoff(engine, aircraft, flight, *leg, now_s);
    case PilotMessageKind::kApproach:
      return AskApproach(engine, aircraft, flight, *leg, now_s);
    case PilotMessageKind::kLanding:
      return AskLanding(engine, aircraft, flight, *leg, now_s);
    case PilotMessageKind::kReportAirborne:
      if (!aircraft->IsAirborne() || !leg->observed_takeoff_s)
        return Said("refused", "이륙 관측이 없습니다. 지상에서 이륙 보고할 수 없습니다");
      leg->reports->Set(kind_name, now_s);
      return Said("accepted", "이륙 보고 접수, 항로 비행 후 접근 순번을 요청하세요");
    case PilotMessageKind::kReportLanded: {
      if (aircraft->IsAirborne() || !leg->observed_landing_s) return Said("refused", "도착 FATO 접지 관측 후 보고하세요");
      leg->reports->Set(kind_name, now_s);
      engine.AssignLandedGates(now_s);
      const Permit clearance = aircraft->clearance;
      return Said("accepted", clearance && IsFilled(clearance->stand)
                                  ? "착륙 보고 접수, " + *clearance->stand + "까지 지정 지상경로로 이동하세요"
                                  : "착륙 보고 접수, FATO 정지 유지, 접지 순서 GATE 배정 대기");
    }
    case PilotMessageKind::kReportGate:
      return ReportGate(engine, aircraft, flight, *leg, now_s);
    default:
      throw std::invalid_argument(kind_name + ": 알 수 없는 조종사 요청입니다");
  }
}

// ---- what the cockpit shows --------------------------------------------------------------------

Json GroundChart(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight) {
  const LegPtr leg = LegOf(*aircraft);
  const bool landed = leg->HasReported(PilotMessageKind::kReportLanded);
  const bool arriving = aircraft->IsAirborne() || landed;
  const std::string& port = arriving ? flight->destination : flight->origin;
  Json::List points;
  if (const PhasePtr phase = FirstPhase(*aircraft, arriving ? "gate_in" : "gate_out"); phase && !phase->points.empty()) {
    // The way to a stand that is no longer the assigned one is not drawn.
    const LayoutPtr layout = engine.Layout(port);
    const std::optional<std::string> target = !arriving             ? std::optional(flight->departure_fato)
                                              : aircraft->clearance ? aircraft->clearance->stand
                                                                    : std::optional(flight->arrival_stand);
    std::optional<models::EastNorth> center;
    double radius_m = 0;
    if (const auto* const gate = target && arriving ? layout->boarding.StandOf(*target) : nullptr) {
      center = *gate->center;
      radius_m = gate->radius_m;
    } else if (const auto* const pad = target && !arriving ? layout->FindFato(*target) : nullptr) {
      center = *pad->center;
      radius_m = pad->radius_m;
    }
    if (center) {
      const models::LayoutFrame& frame = *layout->boarding.frame;
      const Geodetic& last = phase->points.back();
      const double delta = numeric::Hypot(
          (last.latitude_deg - *frame.latitude_deg) * kMetresPerDegree - center->north_m,
          (last.longitude_deg - *frame.longitude_deg) * kMetresPerDegree * std::cos(numeric::Radians(*frame.latitude_deg)) -
              center->east_m);
      if (!(delta > numeric::MaxOf(5, radius_m))) {
        for (const Geodetic& point : phase->points)
          points.push_back(Json::Record{{"latitude_deg", point.latitude_deg}, {"longitude_deg", point.longitude_deg}});
      }
    }
  }
  Json::List occupied;
  const ObservationsPtr standing = engine.GroundObservations();
  for (const contracts::GroundObservation& seen : *standing) {
    if (seen.vertiport_id != port || seen.aircraft_id == aircraft->aircraft_id) continue;
    if (const AircraftPtr* const other = engine.fleet->Find(seen.aircraft_id)) {
      occupied.push_back(Json::Record{{"aircraft_id", (*other)->aircraft_id},
                                      {"latitude_deg", (*other)->latitude},
                                      {"longitude_deg", (*other)->longitude},
                                      {"radius_m", seen.radius_m}});
    }
  }
  const bool may_taxi = !aircraft->IsAirborne() && IsFresh(*aircraft) && (arriving ? landed : leg->Departed());
  return Json::Record{
      {"vertiport", port}, {"points", std::move(points)}, {"occupied", std::move(occupied)}, {"taxi_granted", may_taxi}};
}

namespace {

// The card of the cockpit while it is filled in.
struct Card {
  std::string stage{"준비"};
  std::string text{"GATE 대기, 출발 준비 후 허가 요청"};
  std::string tone{"hold"};  // "hold", "info", "go"
  std::string reason;
  // The button: nothing to ask or report when there is no kind.
  std::optional<PilotMessageKind> kind{PilotMessageKind::kDeparture};
  std::string label{"출발 준비, 이동 요청"};
  bool enabled{};

  void Show(std::string new_stage, std::string new_text) {
    stage = std::move(new_stage);
    text = std::move(new_text);
  }
  void Show(std::string new_stage, std::string new_text, const char* new_tone) {
    Show(std::move(new_stage), std::move(new_text));
    tone = new_tone;
  }
  void Offer(std::optional<PilotMessageKind> new_kind, std::string new_label, bool now) {
    kind = new_kind;
    label = std::move(new_label);
    enabled = now;
  }
};

[[nodiscard]] std::string ClockText(std::int64_t seconds) {
  char text[32];
  std::snprintf(text, sizeof text, "%02lld:%02lld:%02lld", static_cast<long long>(seconds / 3600),
                static_cast<long long>(seconds / 60 % 60), static_cast<long long>(seconds % 60));
  return text;
}

void ShowDeparture(Card& card, const HandLeg& leg, double ready_s, double now_s) {
  if (!card.enabled) card.reason = "계획 출발, 회항 준비, 도착 진입 순서 시각 대기";
  if (leg.Departed()) return;
  if (now_s < leg.initial_priority_until_s.value_or(-1)) {
    card.text = "초기 우선 출발편, GATE에서 출발 준비, 이동 요청";
    if (card.reason.empty()) card.reason = "초기 2분 출발 요청 우선, 지상 이동 허가는 별도입니다";
  }
  if (!card.enabled) {
    const std::int64_t left = std::max<std::int64_t>(0, numeric::CeilToInteger(ready_s - now_s));
    const std::string wait = std::to_string(left / 60) + "분 " + std::to_string(left % 60) + "초";
    card.Show("출발 시각 대기", "출발 요청까지 " + wait + ", GATE 대기");
    card.label = "출발 요청 대기, " + wait;
    card.reason = "요청 가능 시각 " + ClockText(numeric::CeilToInteger(ready_s)) + ", 시각 도달은 이동 허가가 아닙니다";
  }
  if (leg.departure_pending) {
    card.Show("출발 배정 대기", "출발 요청 접수, PSU 자동 재검토 중, GATE 대기 유지");
    card.Offer(card.kind, "요청 접수됨, 자동 배정 대기", false);
  }
}

void ShowTaxiOut(Card& card, ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight,
                 const HandLeg& leg) {
  card.Show("지상 이동 허가", flight.origin + " " + flight.departure_fato + "로 지상 이동, 이륙은 별도 허가", "info");
  card.reason = DepartureStopReason(engine, aircraft, flight);
  card.Offer(PilotMessageKind::kTakeoff, "FATO 도착, 이륙 요청", card.reason.empty());
  if (leg.takeoff_cleared_s) {
    card.Show("이륙 허가", flight.departure_fato + "에서 이륙하세요. 이륙 후 보고", "go");
    card.Offer(PilotMessageKind::kReportAirborne, "이륙 완료 보고", false);
    card.reason = "아직 지상, 이륙 관측 후 보고 가능";
  }
}

void ShowTaxiIn(Card& card, ScenarioEngine& engine, const Aircraft& aircraft, const models::FlightRow& flight,
                const Permit& clearance) {
  if (clearance && IsFilled(clearance->stand)) {
    card.Show("도착 지상 이동", flight.destination + ", " + *clearance->stand + "로 이동 후 정차 보고");
    card.reason = ArrivalGateStopReason(engine, aircraft, flight, clearance);
    card.Offer(PilotMessageKind::kReportGate, "GATE 도착 보고", card.reason.empty());
  } else {
    card.Show("GATE 배정 대기", "FATO 정지 유지, 접지 순서대로 GATE 배정 중", "hold");
    card.Offer(std::nullopt, "GATE 배정 대기", false);
    card.reason = "사용 가능한 GATE와 지상경로를 재확인하고 있습니다";
  }
}

// With a landing number: the approach, then the landing.
void ShowApproach(Card& card, ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, HandLeg& leg,
                  double now_s) {
  const Permit clearance = aircraft->clearance;
  const bool approached = clearance->approach_started_s.has_value();
  const ArrivalWait wait = WaitOfArrival(engine, aircraft, flight, now_s, approached);
  card.reason = wait.reason;
  card.Offer(approached ? PilotMessageKind::kLanding : PilotMessageKind::kApproach,
             approached ? "최종 착륙 허가 요청" : "접근 허가 요청", !wait);
  if (!approached) {
    std::string bay;  // "VP001/B2": the part after the last slash
    if (aircraft->hold)
      if (const auto* const slot = std::get_if<std::string>(&aircraft->hold->slot)) bay = slot->substr(slot->rfind('/') + 1);
    card.Show(wait ? "접근 대기" : "접근 요청 가능",
              (bay.empty() ? "현재 허가된 경로와 고도 유지" : bay + " 대기점에서 대기") + ", 접근 허가 전 접근 금지");
    if (!wait) card.reason = "지금 접근 허가를 요청하세요. 예상 접지 시각까지 기다리지 않습니다";
  } else {
    card.Show("접근 허가", "도착 경로로 접근하세요. 착륙 허가 전 최종 하강 금지", "info");
    if (!wait) {
      card.stage = "착륙 요청 가능";
      card.reason = "최종 접근 구간, 지금 최종 착륙 허가를 요청하세요";
    } else if (!wait.keeps_coming) {
      card.Show("접근 보류", "추가 접근과 최종 하강 금지, 아래 대기 사유를 확인하세요", "hold");
    }
  }
  if (!leg.landing_cleared_s) return;
  if (!WaitOfArrival(engine, aircraft, flight, now_s, true)) {
    card.Show("착륙 허가", clearance->vertiport + " " + clearance->fato + " 최종 하강과 착륙 허가, 접지 후 보고", "go");
    card.Offer(PilotMessageKind::kReportLanded, "착륙 완료 보고", false);
    card.reason = "아직 공중, 접지 관측 후 보고 가능";
  } else {
    leg.landing_cleared_s.reset();
    card.Show("착륙 허가 보류", "최종 하강 중단, 허가 재확인 필요", "hold");
  }
}

}  // namespace

Json Guidance(ScenarioEngine& engine, const AircraftPtr& aircraft, const FlightPtr& flight, double now_s) {
  const LegPtr leg = LegOf(*aircraft);
  const bool airborne = aircraft->IsAirborne();
  // The report at the gate ends the permit of the aircraft. Which gate it was stays known.
  const Permit clearance =
      leg->completed ? engine.psu->FindClearance(flight->flight_id, PadOperation::kArrival) : aircraft->clearance;
  const std::optional<std::string> arrival_gate = clearance        ? clearance->stand
                                                  : leg->completed ? std::optional(aircraft->stand)
                                                                   : std::optional(flight->arrival_stand);
  if (leg->takeoff_cleared_s && !airborne && aircraft->flight && !engine.DepartureBlockers(flight, aircraft->route).empty()) {
    leg->takeoff_cleared_s.reset();
    leg->last_answer = std::make_shared<const Json>(
        Json::Record{{"kind", "takeoff"}, {"state", "hold"}, {"reason", "이륙 경로 점유 변경, 허가 재확인 필요"}});
  }
  const Permit departure = engine.psu->FindClearance(flight->flight_id, PadOperation::kDeparture);
  const double ready_s = EarliestDeparture(engine, *aircraft, *flight);
  std::optional<contracts::ArrivalRequestDecision> timing;
  Card card;
  card.enabled = now_s >= ready_s;
  ShowDeparture(card, *leg, ready_s, now_s);
  if (leg->completed) {
    card.Show("도착 완료", "하차와 충전은 TURNAROUND에서 요청", "info");
    card.reason = flight->destination + " " + (IsFilled(arrival_gate) ? *arrival_gate : "GATE 미확인") +
                  " 도착 보고 완료, 추가 이동 지시 없음";
    card.Offer(std::nullopt, "운항 보고 완료", false);
  } else if (!airborne && leg->HasReported(PilotMessageKind::kReportLanded)) {
    ShowTaxiIn(card, engine, *aircraft, *flight, clearance);
  } else if (!airborne && leg->observed_landing_s) {
    card.Show("접지 관측", "착륙 보고를 보내세요");
    card.Offer(PilotMessageKind::kReportLanded, "착륙 완료 보고", true);
  } else if (airborne) {
    card.Show("항로 비행", "항로 유지, 접근 순번 요청 기준을 기다리세요", "info");
    card.Offer(PilotMessageKind::kArrival, "접근 순번 요청", false);
    const bool reported = leg->HasReported(PilotMessageKind::kReportAirborne);
    if (!reported) {
      card.text = "이륙 관측, PSU에 이륙 보고를 보내세요";
      card.Offer(PilotMessageKind::kReportAirborne, "이륙 완료 보고", true);
    } else {
      // The time left is the one the pilot asks by, so that the map does not show another one.
      timing = engine.PilotArrivalRequestDecision(aircraft);
    }
    if (reported && !clearance) {
      const contracts::ArrivalRequestDecision decision = ArrivalRequestReadiness(engine, aircraft, flight, now_s, timing);
      card.enabled = decision.due;
      card.reason = decision.reason;
      if (decision.due) card.Show("접근 순번 요청 가능", "조종사 요청 기준 도달, PSU에 접근 순번을 요청하세요");
    } else if (clearance && clearance->Active()) {
      ShowApproach(card, engine, aircraft, flight, *leg, now_s);
    }
  } else if (leg->Departed()) {
    ShowTaxiOut(card, engine, *aircraft, *flight, *leg);
  }
  if (!airborne && !leg->completed && aircraft->instruction->WaitsOnGround()) {
    card.Show("지상 대기", "정지 유지, 지상 이동 지시를 재확인하세요", "hold");
    const std::optional<std::string>& reason = aircraft->instruction->reason;
    card.reason = IsFilled(reason) ? *reason : "지상 경로 점유";
    card.enabled = false;
  }
  if (card.kind && *card.kind != PilotMessageKind::kApproach && *card.kind != PilotMessageKind::kLanding && leg->last_answer) {
    const Json& last = *leg->last_answer;
    const std::string state = last.TextOr("state", "");
    if ((state == "hold" || state == "refused") && last.TextOr("kind", "") == contracts::NameOf(*card.kind)) {
      if (std::string reason = last.TextOr("reason", ""); !reason.empty()) card.reason = std::move(reason);
    }
  }
  if (card.kind && *card.kind != PilotMessageKind::kDeparture && !IsFresh(*aircraft)) {
    card.enabled = false;
    card.reason = "기체 위치 수신 지연, 재확인 필요";
    card.Show("위치 수신 대기", "새 관측으로 현재 운항 지시를 재확인하세요", "hold");
  }

  Json::Record reports;
  if (leg->reports)
    for (const auto& [kind, when] : *leg->reports) reports.Append(kind, when);
  Json::List lines;
  if (leg->communications)
    for (const auto& line : *leg->communications) lines.push_back(line->ToRecord());
  Json::Record timeline{{"now_s", now_s},
                        {"off_block_s", ClockValue(flight->off_block_s)},
                        {"ready_s", ready_s},
                        {"takeoff_s", departure ? Json(departure->cleared_s) : Json()},
                        {"landing_s", clearance ? Json(clearance->cleared_s) : Json()},
                        {"remaining_route_eta_s", timing ? Json(timing->remaining_s) : Json()},
                        {"arrival_request_lead_s", timing ? Json(timing->lead_s) : Json()},
                        {"arrival_request_due", timing ? Json(timing->due) : Json()}};
  return Json::Record{
      {"version", 2},
      {"stage", card.stage},
      {"text", card.text},
      {"tone", card.tone},
      {"reason", card.reason},
      {"next", Json::Record{{"kind", card.kind ? Json(contracts::NameOf(*card.kind)) : Json()},
                            {"label", card.label},
                            {"enabled", card.enabled}}},
      {"timeline", std::move(timeline)},
      {"ground_chart", GroundChart(engine, aircraft, flight)},
      {"origin", flight->origin},
      {"destination", flight->destination},
      {"departure_fato", flight->departure_fato},
      {"departure_gate", flight->departure_stand},
      {"arrival_fato", clearance ? clearance->fato : flight->arrival_fato},
      {"arrival_gate", OrNull(arrival_gate)},
      {"reports", std::move(reports)},
      {"communications", std::move(lines)}};
}

}  // namespace aerodt::engine::simulation::manual_procedure
