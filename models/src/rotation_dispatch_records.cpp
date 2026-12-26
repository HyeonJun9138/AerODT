// A timetable as the program stores and shows it.

#include <iterator>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/rotation_dispatch.hpp"
#include "aerodt/models/rotation_estimate.hpp"

namespace aerodt::models {
namespace {

namespace numeric = foundation::numeric;
using foundation::records::Json;
using foundation::records::ListOf;
using foundation::records::OrNull;

constexpr int kSchemaVersion = 1;

[[nodiscard]] Json Whole(double seconds) { return Json(static_cast<std::int64_t>(seconds)); }

[[nodiscard]] Json CountsOf(const foundation::records::OrderedMap<std::string, std::int64_t>& counts) {
  Json::Record record;
  for (const auto& [name, count] : counts) record.Append(name, count);
  return record;
}

[[nodiscard]] Json RecordOf(const TimetableFlight& flight) {
  const PlannedFlight& plan = flight.plan;
  Json::Record record{
      {"aircraft_id", plan.aircraft_id},
      {"seat_capacity", plan.seat_capacity},
      {"passenger_count", plan.passenger_count},
      {"estimated_departure_soc_pct", flight.departure_soc_pct},
      {"estimated_arrival_soc_pct", flight.arrival_soc_pct},
      {"required_departure_soc_pct", *plan.required_departure_soc_pct},
      {"charge_window_s", flight.charge_window_s > 0.0 ? Json(flight.charge_window_s) : Json(0)},
      {"aircraft_type_id", plan.aircraft_type_id},
      {"origin_vertiport_id", plan.origin_vertiport_id},
      {"destination_vertiport_id", plan.destination_vertiport_id},
      {"origin_vertiport_name", plan.origin_vertiport_name},
      {"destination_vertiport_name", plan.destination_vertiport_name},
      {"demand_hour", plan.demand_hour},
      {"demand_service_hour", flight.demand_service_hour},
      {"demand_ready_s", flight.demand_ready_s},
      {"departure_stand_id", plan.departure_stand_id},
      {"departure_fato_id", plan.departure_fato_id},
      {"arrival_stand_id", plan.arrival_stand_id},
      {"arrival_fato_id", plan.arrival_fato_id},
      {"off_block_s", Whole(*plan.off_block_s)},
      {"lift_off_s", Whole(*plan.lift_off_s)},
      {"departure_handoff_s", flight.whole_handoff ? Whole(*plan.departure_handoff_s) : Json(*plan.departure_handoff_s)},
      {"touchdown_s", *plan.touchdown_s},
      {"in_block_s", *plan.in_block_s},
      {"turnaround_complete_s", *plan.turnaround_complete_s},
      {"departure_resource_wait_s", Whole(plan.departure_resource_wait_s)},
      {"arrival_resource_wait_s", plan.arrival_resource_wait_s},
      {"route_path", ListOf(plan.route_path)},
      {"route_distance_m", OrNull(flight.route_distance_m)},
      {"flight_status", plan.flight_status},
  };
  if (!plan.aircraft_asset_id.empty()) {
    record.Append("aircraft_asset_id", plan.aircraft_asset_id);
    record.Append("ground_mode", flight.on_carrier ? "carrier" : "taxi");
  }
  record.Append("flight_plan_id", plan.flight_plan_id);
  return record;
}

[[nodiscard]] Json RecordOf(const DemandReview& row) {
  return Json::Record{
      {"from", row.leg.from},
      {"to", row.leg.to},
      {"hour", row.hour},
      {"service_hour", row.service_hour},
      {"passengers", row.passengers},
      {"carried_passengers", row.carried},
      {"unserved_passengers", row.passengers - row.carried},
      {"network_lost_passengers", 0},  // the network lost its share before
      {"reasons", ListOf(row.reasons)},
  };
}

[[nodiscard]] Json RecordOf(const Timetable& day, const TimetableSummary& summary) {
  const std::int64_t flights = std::ssize(day.flights);
  const auto reserved = [&](const char* kind) {
    const std::int64_t* const count = summary.reservations.Find(kind);
    return count ? *count : 0;
  };
  Json::List trials;
  for (const auto& [method, trial_flights, passengers, delay_s] : summary.trials) {
    trials.push_back(Json::Record{
        {"method", method}, {"flights", trial_flights}, {"passengers", passengers}, {"delay_s", delay_s}});
  }
  const double energy_wait_s = numeric::RoundToDigits(summary.energy_wait_s, 1);
  Json::Record record{
      {"flights", flights},
      {"ready_flights", flights},
      {"unresolved_flights", 0},
      {"demand_release", TextOf(day.release)},
      {"start_seconds", summary.start_s},
      {"end_seconds", summary.end_s},
      {"aircraft", summary.aircraft},
      {"used_aircraft", summary.used_aircraft},
      {"demand_passengers", summary.demand_passengers},
      {"carried_passengers", summary.carried_passengers},
      {"unserved_passengers", summary.demand_passengers - summary.carried_passengers},
      {"capacity_delayed_flights", summary.delayed_flights},
      {"capacity_delay_seconds_total", summary.delay_total_s},
      {"capacity_delay_seconds_max", summary.delay_max_s},
      {"fato_slot_reservations", reserved("fato")},
      {"arrival_entry_reservations", reserved("arrival_entry")},
      {"turnaround_recovery_seconds", summary.recovery_s},
      {"energy_planning", true},
      {"energy_calibration_id", kRotationCalibration},
      {"energy_scheduled_kwh", flights > 0 ? Json(numeric::RoundToDigits(summary.scheduled_kwh, 1)) : Json(0)},
      {"rotation_flights_min", summary.rotation_flights_min},
      {"rotation_flights_max", summary.rotation_flights_max},
      {"rotation_flights_mean", summary.rotation_flights_mean},
      {"optimization", Json::Record{{"method", summary.method},
                                    {"reservations", CountsOf(summary.reservations)},
                                    {"objective", TextOf(day.objective)},
                                    {"wave_s", kDispatchWaveS},
                                    {"dense_lookahead_s", kDispatchLookaheadS},
                                    {"trials", std::move(trials)}}},
  };
  if (!summary.charger_kw.IsNull()) record.Append("charger_kw", summary.charger_kw);
  if (!summary.models.empty()) {
    Json::List shares;
    for (const ModelShare& share : summary.models) shares.push_back(ToRecord(share, true));
    record.Append("by_aircraft_model", std::move(shares));
  }
  if (!summary.range_limited_aircraft.Empty())
    record.Append("range_limited_aircraft", CountsOf(summary.range_limited_aircraft));
  record.Append("capacity_spill_events", summary.capacity_spill_events);
  record.Append("arrival_gate_rejections", summary.arrival_gate_rejections);
  record.Append("closing_rejections", summary.closing_rejections);
  record.Append("coordinated_departure_groups", summary.exchange_groups);
  record.Append("coordinated_departure_flights", summary.exchange_flights);
  record.Append("energy_delayed_flights", summary.energy_delayed_flights);
  record.Append("energy_wait_seconds_total", summary.whole_energy_wait ? Whole(energy_wait_s) : Json(energy_wait_s));
  record.Append("energy_rejected_options", summary.energy_rejected_options);
  record.Append("energy_spill_events", summary.energy_spill_events);
  return record;
}

}  // namespace

std::vector<PlannedFlight> Timetable::FileRows() const {
  std::vector<PlannedFlight> rows;
  for (const TimetableFlight& flight : flights) rows.push_back(flight.plan);
  return rows;
}

Json Timetable::ToRecord() const {
  Json::List flight_records;
  for (const TimetableFlight& flight : flights) flight_records.push_back(RecordOf(flight));
  Json::List review_records;
  for (const DemandReview& row : review) review_records.push_back(RecordOf(row));
  Json::Record record;
  record.Append("schema_version", kSchemaVersion);
  record.Append("scenario_id", "");  // whoever stores the day gives it one
  record.Append("scenario_date", scenario_date);
  record.Append("flights", std::move(flight_records));
  record.Append("notes", ListOf(notes));
  record.Append("demand_review", std::move(review_records));
  record.Append("summary", RecordOf(*this, summary));
  return record;
}

}  // namespace aerodt::models
