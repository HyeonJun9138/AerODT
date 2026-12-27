#include "aerodt/engine/simulation/psu_permits.hpp"

#include <initializer_list>
#include <stdexcept>

namespace aerodt::engine::simulation {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;

// The members the bay has at present: one that was never written is left out, not null.
[[nodiscard]] Json RecordOf(const BayReservation& bay) {
  Json::Record record{{"owner", bay.owner},
                      {"port", bay.port},
                      {"slot", bay.slot},
                      {"target", PlaceOf(bay.target)},
                      {"rejoin", PlaceOf(bay.rejoin)},
                      {"state", NameOf(bay.state)},
                      {"assigned_s", bay.assigned_s},
                      {"move_start", bay.move_start ? PlaceOf(*bay.move_start) : Json(nullptr)}};
  const auto add = [&record](const char* name, const auto& value) {
    if (value) record.Append(name, *value);
  };
  const auto add_place = [&record](const char* name, const std::optional<Geodetic>& place) {
    if (place) record.Append(name, PlaceOf(*place));
  };
  if (bay.planned_route) record.Append("planned_route", true);
  add("direct", bay.direct);
  if (bay.manual) record.Append("manual", true);
  add("final_gate", bay.final_gate);
  add_place("previous_target", bay.previous_target);
  add("retargeted_s", bay.retargeted_s);
  if (bay.bay_passed) record.Append("bay_passed", true);
  add_place("return_hold", bay.return_hold);
  add_place("settled_target", bay.settled_target);
  add_place("movement_target", bay.movement_target);
  add("retry_s", bay.retry_s);
  add_place("via", bay.via);
  return record;
}

// The member of an enumeration that has this name.
template <typename Value>
[[nodiscard]] Value ValueOf(std::string_view name, std::initializer_list<Value> values, const char* what) {
  for (const Value value : values) {
    if (NameOf(value) == name) return value;
  }
  throw std::invalid_argument(std::string("unsupported ") + what + ": " + std::string(name));
}

}  // namespace

Json PlaceOf(const Geodetic& place) {
  return Json::Array({place.latitude_deg, place.longitude_deg, place.altitude_m});
}

Json TextsOf(std::span<const std::string> texts) { return Json::List(texts.begin(), texts.end()); }

std::string_view NameOf(PermitState state) {
  switch (state) {
    case PermitState::kGranted: return "granted";
    case PermitState::kHolding: return "holding";
    case PermitState::kRefused: return "refused";
  }
  return "";
}

PermitState PermitStateOf(std::string_view name) {
  return ValueOf(name, {PermitState::kGranted, PermitState::kHolding, PermitState::kRefused}, "permit state");
}

std::string_view NameOf(ApproachMode mode) { return mode == ApproachMode::kInitial ? "initial" : "full"; }

ApproachMode ApproachModeOf(std::string_view name) {
  return ValueOf(name, {ApproachMode::kInitial, ApproachMode::kFull}, "approach mode");
}

std::string_view NameOf(BlockerReason reason) {
  switch (reason) {
    case BlockerReason::kTerminalPathsOverlap: return "terminal_paths_overlap";
    case BlockerReason::kTerminalGeometryMissing: return "terminal_geometry_missing";
    case BlockerReason::kFatoUnavailable: return "fato_unavailable";
    case BlockerReason::kPadOccupied: return "pad_occupied";
    case BlockerReason::kArrivalWindowTooShort: return "arrival_window_too_short";
    case BlockerReason::kDepartureWindowUnproven: return "departure_window_unproven";
    case BlockerReason::kWaitingArrivalPriority: return "waiting_arrival_priority";
    case BlockerReason::kReserveArrivalPriority:
      return "reserve_arrival_priority";
    case BlockerReason::kArrivalWaitBudget:
      return "arrival_wait_budget";
    case BlockerReason::kArrivalOnApproach:
      return "arrival_on_approach";
  }
  return "";
}

Json Clearance::ToRecord() const {
  return Json::Object({{"flight_id", flight_id},
                       {"vertiport", vertiport},
                       {"fato", fato},
                       {"stand", OrNull(stand)},
                       {"kind", NameOf(kind)},
                       {"sequence", sequence},
                       {"state", NameOf(state)},
                       {"requested_s", requested_s},
                       {"wanted_s", wanted_s},
                       {"cleared_s", cleared_s},
                       {"hold_s", hold_s},
                       {"reason", reason},
                       {"released_s", OrNull(released_s)},
                       {"eta_s", OrNull(eta_s)},
                       {"approach_s", OrNull(approach_s)},
                       {"approach_started_s", OrNull(approach_started_s)},
                       {"final_authorized_s", OrNull(final_authorized_s)},
                       {"prediction_s", OrNull(prediction_s)},
                       {"revision", OrNull(revision)},
                       {"used_s", OrNull(used_s)},
                       {"eat_s", OrNull(eat_s)},
                       {"eat_revision", OrNull(eat_revision)},
                       {"eat_revised_s", OrNull(eat_revised_s)},
                       {"eat_moved_s", OrNull(eat_moved_s)},
                       {"planned_stand", OrNull(planned_stand)},
                       {"gate_revision", OrNull(gate_revision)},
                       {"gate_reason", OrNull(gate_reason)},
                       {"gate_release_aircraft_id", OrNull(gate_release_aircraft_id)},
                       {"gate_available_s", OrNull(gate_available_s)},
                       {"landing_staging", OrNull(landing_staging)},
                       {"approach_mode", approach_mode ? Json(NameOf(*approach_mode)) : Json(nullptr)},
                       {"holding_assignment", holding_assignment ? RecordOf(*holding_assignment) : Json(nullptr)},
                       {"deferred_stand", OrNull(deferred_stand)},
                       {"arrival_forecast", arrival_forecast ? arrival_forecast->ToRecord() : Json(nullptr)}});
}

PermitBlocker PermitBlocker::Of(const TerminalBlocker& claim) {
  return {.reason = claim.conflict.geometry_missing ? BlockerReason::kTerminalGeometryMissing
                                                    : BlockerReason::kTerminalPathsOverlap,
          .flight_id = claim.owner.flight_id,
          .vertiport = claim.owner.vertiport,
          .fato = claim.owner.fato,
          .operation = claim.owner.operation,
          .overlap = claim.conflict,
          .departure_clear_s = std::nullopt,
          .arrival_guard_s = std::nullopt};
}

Json PermitBlocker::ToRecord() const {
  // The overlap brings a reason of its own: the one here takes its place in the row.
  Json::Record row = overlap ? overlap->ToRecord().AsRecord() : Json::Record();
  row.Set("flight_id", flight_id);
  row.Set("reason", NameOf(reason));
  if (operation) row.Set("operation", NameOf(*operation));
  if (reason == BlockerReason::kArrivalWindowTooShort || reason == BlockerReason::kDepartureWindowUnproven) {
    row.Set("departure_clear_s", OrNull(departure_clear_s));
    row.Set("arrival_guard_s", OrNull(arrival_guard_s));
  } else {
    row.Set("vertiport", vertiport);
    row.Set("fato", OrNull(fato));
  }
  return row;
}

Json HoldStatistics::ToRecord() const {
  return Json::Object({{"requests", requests},
                       {"held", held},
                       {"held_arrivals", held_arrivals},
                       {"refused", refused},
                       {"hold_seconds_total", held ? Json(hold_seconds_total) : Json(0)},
                       {"hold_seconds_mean", hold_seconds_mean},
                       {"hold_seconds_median", hold_seconds_median},
                       {"hold_seconds_max", hold_seconds_max}});
}

}  // namespace aerodt::engine::simulation
