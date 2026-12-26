// A capacity study as the studio shows and stores it.

#include <cmath>
#include <cstdint>
#include <utility>

#include "aerodt/engine/simulation/vertiport_capacity.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {

using foundation::records::Json;
using foundation::records::ListOf;
using foundation::records::OrNull;

namespace {

[[nodiscard]] Json Shown(double moment_s) { return foundation::numeric::RoundToDigits(moment_s, 2); }

template <typename Items, typename Write>
[[nodiscard]] Json EachOf(const Items& items, Write&& write) {
  Json::List records;
  records.reserve(items.size());
  for (const auto& item : items) records.push_back(write(item));
  return records;
}

// An amount beyond 64 bits stays a double here.
[[nodiscard]] Json WholeAmount(double amount) {
  constexpr double kBeyond64Bits = 9223372036854775808.0;
  return amount < kBeyond64Bits ? Json(static_cast<std::int64_t>(amount)) : Json(amount);
}

struct LimitName {
  const char* id;
  const char* label;
};
[[nodiscard]] const LimitName& NameOf(CapacityLimit limit) {
  static constexpr LimitName kNames[] = {{"fato", "FATO"}, {"stand", "주기장"}, {"demand", "수요"}, {"ground", "지상 이동"}};
  return kNames[static_cast<std::size_t>(limit)];
}

[[nodiscard]] Json SummaryRecord(const CapacityReport& report) {
  const CapacityReport::Summary& summary = report.summary;
  return Json::Object({{"hours", report.operations.hours},
                       {"saturated", !report.operations.demand_per_hour},
                       {"arrivals", summary.arrivals},
                       {"departures", summary.departures},
                       {"movements", summary.arrivals + summary.departures},
                       {"movements_per_hour", summary.movements_per_hour},
                       {"turnarounds_per_hour", summary.turnarounds_per_hour},
                       {"peak_hour_movements", summary.peak_hour_movements},
                       {"passengers", summary.passengers},
                       {"aircraft", report.flights.size()},
                       {"turnaround_s", summary.turnaround_s},
                       {"mean_stand_time_s", summary.mean_stand_time_s},
                       {"mean_departure_wait_s", summary.mean_departure_wait_s},
                       {"max_departure_wait_s", summary.max_departure_wait_s},
                       {"mean_arrival_hold_s", OrNull(summary.mean_arrival_hold_s)},
                       {"max_arrival_hold_s", OrNull(summary.max_arrival_hold_s)},
                       {"mean_taxi_in_s", summary.mean_taxi_in_s},
                       {"mean_taxi_out_s", summary.mean_taxi_out_s},
                       {"stands_in_use", summary.stands_in_use},
                       {"stands_without_charger", ListOf(summary.stands_without_charger)},
                       {"initial_parked", summary.initial_parked},
                       {"initial_unplaced", ListOf(summary.initial_unplaced)},
                       {"diverted", summary.diverted},
                       {"departure_hold_s", report.operations.departure_hold_s}});
}

[[nodiscard]] Json LimitsRecord(const CapacityReport::Limits& limits) {
  Json bounds = Json::Object({{"fato", limits.fato}, {"stand", limits.stand}});
  if (limits.demand) bounds.Set("demand", *limits.demand);
  if (limits.free_ground) bounds.Set("free_ground", *limits.free_ground);
  const LimitName& limiting = NameOf(limits.limiting);
  return Json::Object(
      {{"turnarounds_per_hour", std::move(bounds)}, {"limiting", limiting.id}, {"limiting_label", limiting.label}});
}

[[nodiscard]] Json ResourcesRecord(const CapacityReport& report) {
  return Json::Object({{"fatos", EachOf(report.fatos,
                                        [](const CapacityReport::FatoUse& fato) {
                                          return Json::Object({{"id", fato.id},
                                                               {"kind", "fato"},
                                                               {"role", models::NameOf(fato.role)},
                                                               {"landings", fato.landings},
                                                               {"takeoffs", fato.takeoffs},
                                                               {"busy_s", fato.busy_s},
                                                               {"utilization", fato.utilization}});
                                        })},
                       {"stands", EachOf(report.stands,
                                         [](const CapacityReport::StandUse& stand) {
                                           return Json::Object({{"id", stand.id},
                                                                {"kind", "stand"},
                                                                {"turns", stand.turns},
                                                                {"busy_s", stand.busy_s},
                                                                {"charger", stand.charger},
                                                                {"used", stand.used},
                                                                {"utilization", stand.utilization}});
                                         })},
                       {"links", EachOf(report.links, [](const CapacityReport::LinkUse& link) {
                          return Json::Object({{"id", link.id},
                                               {"kind", "link"},
                                               {"from", link.from},
                                               {"to", link.to},
                                               {"length_m", link.length_m},
                                               {"runs", link.runs},
                                               {"utilization", link.utilization}});
                        })}});
}

[[nodiscard]] Json ChargesRecord(const CapacityReport& report) {
  const CapacityReport::Charges& charges = report.charges;
  return Json::Object({{"currency", report.fees.currency},
                       {"items", EachOf(charges.items,
                                        [](const CapacityReport::Charge& item) {
                                          return Json::Object({{"id", item.id},
                                                               {"label", item.label},
                                                               {"quantity", item.quantity},
                                                               {"unit", item.unit},
                                                               {"amount", WholeAmount(item.amount)}});
                                        })},
                       {"total", WholeAmount(charges.total)},
                       {"per_hour", WholeAmount(charges.per_hour)},
                       {"per_turnaround", WholeAmount(charges.per_turnaround)},
                       {"per_passenger", WholeAmount(charges.per_passenger)}});
}

}  // namespace

Json CapacityFlight::ToRecord() const {
  Json::Record record;
  record.Append("aircraft", aircraft);
  record.Append("stand", stand);
  record.Append("initial", !arrival);
  record.Append("arrival_fato", arrival ? Json(arrival->fato) : Json());
  record.Append("requested_s", arrival ? Shown(arrival->requested_s) : Json());
  record.Append("landing_s", arrival ? Shown(arrival->landing_s) : Json());
  if (arrival) record.Append("arrival_fato_clear_s", Shown(arrival->fato_clear_s));
  record.Append("taxi_in_s", arrival ? Shown(arrival->taxi_in_s) : Json());
  record.Append("at_stand_s", Shown(at_stand_s));
  record.Append("ready_s", Shown(ready_s));
  record.Append("taxi_in_nodes", arrival ? ListOf(arrival->taxi_nodes) : Json());
  if (departure) {
    record.Append("departure_fato", departure->fato);
    record.Append("departure_fato_reserved_s", Shown(departure->fato_reserved_s));
    record.Append("departure_fato_clear_s", Shown(departure->fato_clear_s));
    record.Append("stand_release_s", Shown(departure->stand_release_s));
    record.Append("taxi_out_s", Shown(departure->taxi_out_s));
    record.Append("takeoff_s", Shown(departure->takeoff_s));
    record.Append("airborne_s", Shown(departure->airborne_s));
    record.Append("taxi_out_nodes", ListOf(departure->taxi_nodes));
  }
  return record;
}

Json UnservedArrival::ToRecord() const {
  Json::Record record;
  record.Append("aircraft", aircraft);
  record.Append("initial", false);
  record.Append("stand", nullptr);
  record.Append("arrival_fato", OrNull(fato));
  record.Append("requested_s", Shown(requested_s));
  if (diverted_s) record.Append("diverted_s", Shown(*diverted_s));
  for (const char* key : {"landing_s", "taxi_in_s", "at_stand_s", "ready_s", "taxi_in_nodes"}) record.Append(key, nullptr);
  return record;
}

Json CapacityReport::ToRecord() const {
  Json::List hours;
  for (const Hour& hour : hourly)
    hours.push_back(Json::Object({{"hour", hours.size()},
                                  {"arrivals", hour.arrivals},
                                  {"departures", hour.departures},
                                  {"movements", hour.Movements()}}));
  Json::List timeline;
  timeline.reserve(flights.size() + unserved.size());
  for (const CapacityFlight& flight : flights) timeline.push_back(flight.ToRecord());
  for (const UnservedArrival& request : unserved) timeline.push_back(request.ToRecord());
  return Json::Object({{"schema_version", kCapacitySchemaVersion},
                       {"design", design.ToRecord()},
                       {"operations", operations.ToRecord()},
                       {"fees", fees.ToRecord()},
                       {"checks", EachOf(checks, [](const models::DesignFinding& finding) { return finding.ToRecord(); })},
                       {"summary", SummaryRecord(*this)},
                       {"limits", LimitsRecord(limits)},
                       {"hourly", std::move(hours)},
                       {"resources", ResourcesRecord(*this)},
                       {"timeline", Json::Object({{"window_s", window_s}, {"flights", std::move(timeline)}})},
                       {"charges", ChargesRecord(*this)}});
}

}  // namespace aerodt::engine::simulation
