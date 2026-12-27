#include "aerodt/engine/simulation/reserve_priority.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/engine/simulation/arrival_sequence.hpp"

namespace aerodt::engine::simulation {
namespace {

constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr double kRunsLowWithinS = 150.0;  // two turns over a deck take about that long
constexpr double kNextTurnS = 75.0;        // one of them

[[nodiscard]] bool Pending(const ObservedArrival& arrival) {
  const Clearance& permit = *arrival.permit;
  return !arrival.observed->manual && arrival.observed->approach_ready.value_or(true) && !permit.used_s && !permit.released_s &&
         !permit.final_authorized_s;
}

}  // namespace

std::string_view NameOf(ReserveLevel level) {
  switch (level) {
    case ReserveLevel::kPriority:
      return "priority";
    case ReserveLevel::kEmergency:
      return "emergency";
    case ReserveLevel::kNone:
      break;
  }
  return "";
}

foundation::records::Json ReserveReport::ToRecord() const {
  return foundation::records::Json::Object({{"level", std::string(NameOf(level))},
                                            {"reason", level == ReserveLevel::kEmergency ? "critical_margin" : "reserve_margin"},
                                            {"touchdown_soc_pct", touchdown_soc_pct},
                                            {"stand_soc_pct", stand_soc_pct},
                                            {"wait_s", wait_s},
                                            {"gate_cost_pct", gate_cost_pct},
                                            {"hold_soc_pct_per_s", hold_soc_pct_per_s},
                                            {"hold_until_s", hold_until_s},
                                            {"reserve_soc_pct", reserve_soc_pct},
                                            {"critical_soc_pct", critical_soc_pct}});
}

ReserveLevel ReservePriority::LevelOf(const std::string& flight_id) const {
  const auto report = reports_.find(flight_id);
  return report == reports_.end() ? ReserveLevel::kNone : report->second.level;
}

double ReservePriority::DeadlineOf(const std::string& flight_id) const {
  const auto report = reports_.find(flight_id);
  return report == reports_.end() ? kInfinity : report->second.deadline_s;
}

double ReservePriority::BeginsBy(const std::string& flight_id) const {
  const auto begins_by_s = begins_by_s_.find(flight_id);
  return begins_by_s == begins_by_s_.end() ? kInfinity : begins_by_s->second.critical_s;
}

double ReservePriority::KeepsReserveUntil(const std::string& flight_id) const {
  const auto begins_by_s = begins_by_s_.find(flight_id);
  return begins_by_s == begins_by_s_.end() ? kInfinity : begins_by_s->second.reserve_s;
}

bool ReservePriority::RunsLow(const std::string& flight_id, double now_s) const {
  // The report comes when it would touch its reserve. Until then somebody else may just have had the next turn.
  const bool known = LevelOf(flight_id) != ReserveLevel::kNone || reserve_at_s_.contains(flight_id);
  return KeepsReserveUntil(flight_id) - now_s <= (known ? kRunsLowWithinS : kNextTurnS);
}

bool ReservePriority::NeedsPad(const std::string& flight_id, double clear_by_s) const {
  const auto reserve_at_s = reserve_at_s_.find(flight_id);
  return (reserve_at_s == reserve_at_s_.end() ? kInfinity : reserve_at_s->second) <= clear_by_s;
}

bool ReservePriority::ProtectsApproach(const Clearance* permit, bool inside_column) const {
  return permit && permit->deferred_stand.value_or(false) && permit->approach_started_s && !permit->used_s &&
         !permit->released_s && (inside_column || LevelOf(permit->flight_id) != ReserveLevel::kNone);
}

std::optional<ReserveReport> ReservePriority::Assess(const Clearance& permit, const contracts::ArrivalObservation& observed,
                                                     double now_s) {
  reserve_at_s_.erase(permit.flight_id);
  if (permit.used_s || permit.released_s || permit.final_authorized_s || observed.manual) return std::nullopt;
  const std::optional<ArrivalBattery> battery = BatteryOf(observed);
  if (!battery) return std::nullopt;
  // The last forecast has the queue ahead and the time to vacate the pad in it, the direct estimate the way to the bay. The
  // time that has been waited already is in the charge of now and is not counted a second time.
  const double wait_s = permit.arrival_forecast ? DurationOr(permit.arrival_forecast->expected_wait_s, 0.0) : 0.0;
  const double taxi_pct = DurationOr(observed.gate_cost_pct, 0.0);
  const double touchdown_pct = battery->direct_pct - wait_s * battery->burn_pct_per_s;
  const double stand_pct = touchdown_pct - taxi_pct;
  const double empty_s = (battery->direct_pct - taxi_pct) / battery->burn_pct_per_s;
  begins_by_s_.insert_or_assign(permit.flight_id, Latest{now_s + empty_s - battery->reserve_pct / battery->burn_pct_per_s,
                                                         now_s + empty_s - battery->critical_pct / battery->burn_pct_per_s});
  if (observed.holding && permit.deferred_stand.value_or(false)) {
    // The wait for its slot and a new departure can overlap, so the queue does not count here: only what it burns from now on.
    const double spare_s = (battery->direct_pct - taxi_pct - battery->reserve_pct) / battery->burn_pct_per_s;
    reserve_at_s_.insert_or_assign(permit.flight_id, now_s + spare_s);
  }
  const ReserveLevel level = stand_pct <= battery->critical_pct  ? ReserveLevel::kEmergency
                             : stand_pct <= battery->reserve_pct ? ReserveLevel::kPriority
                                                                 : ReserveLevel::kNone;
  if (level <= LevelOf(permit.flight_id)) return std::nullopt;
  const double deadline_s = now_s + (battery->direct_pct - taxi_pct) / battery->burn_pct_per_s;
  reports_.insert_or_assign(permit.flight_id, Report{level, deadline_s, now_s});
  return ReserveReport{.level = level,
                       .touchdown_soc_pct = touchdown_pct,
                       .stand_soc_pct = stand_pct,
                       .wait_s = wait_s,
                       .gate_cost_pct = taxi_pct,
                       .hold_soc_pct_per_s = battery->burn_pct_per_s,
                       .hold_until_s = deadline_s,
                       .reserve_soc_pct = battery->reserve_pct,
                       .critical_soc_pct = battery->critical_pct};
}

std::unordered_map<std::string, std::string> ReservePriority::Precedence(std::span<const ObservedArrival> arrivals,
                                                                         double gap_s) const {
  std::unordered_map<std::string, std::string> yields_to;
  if (reports_.empty()) return yields_to;
  using Rank = std::tuple<int, double, double, std::string>;
  std::vector<std::pair<Rank, ObservedArrival>> ranked;
  for (const ObservedArrival& arrival : arrivals) {
    if (!Pending(arrival)) continue;
    const auto found = reports_.find(arrival.permit->flight_id);
    const Report report = found == reports_.end() ? Report{ReserveLevel::kNone, kInfinity, kInfinity} : found->second;
    ranked.push_back({{-static_cast<int>(report.level), report.deadline_s, report.issued_s, arrival.permit->flight_id}, arrival});
  }
  std::ranges::stable_sort(ranked, {}, &std::pair<Rank, ObservedArrival>::first);
  std::vector<ObservedArrival> ahead;
  for (const auto& [rank, arrival] : ranked) {
    const Clearance& permit = *arrival.permit;
    const auto leader = std::ranges::find_if(ahead, [&](const ObservedArrival& other) {
      return other.permit->vertiport == permit.vertiport && other.permit->fato == permit.fato &&
             std::abs(other.observed->eta_s - arrival.observed->eta_s) < gap_s;
    });
    if (leader != ahead.end() && !permit.approach_started_s) {
      yields_to.emplace(permit.flight_id, leader->permit->flight_id);
    } else if (LevelOf(permit.flight_id) != ReserveLevel::kNone) {
      ahead.push_back(arrival);
    }
  }
  return yields_to;
}

}  // namespace aerodt::engine::simulation
