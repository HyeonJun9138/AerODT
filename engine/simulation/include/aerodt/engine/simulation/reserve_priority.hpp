#pragma once

// Which arrivals land first because their charge runs low.
//
// An arrival is reported once when the charge it is forecast to have on its stand falls to its reserve, and once more at the
// critical limit. The report stands until the touchdown or the end of the permit. For one that waits in the air there is also a
// forecast of the time until which it could wait, which a departure is compared with before it leaves its stand.

#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>

#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/psu_permits.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation {

enum class ReserveLevel {
  kNone,
  kPriority,   // it would reach its stand with no more than the reserve
  kEmergency,  // and with no more than the critical charge
};
[[nodiscard]] std::string_view NameOf(ReserveLevel level);  // "priority"; empty for none

// Why an arrival rose to a level, in percent of its battery.
struct ReserveReport {
  ReserveLevel level{ReserveLevel::kPriority};
  double touchdown_soc_pct{};  // may be negative, as `stand_soc_pct`
  double stand_soc_pct{};
  double wait_s{};
  double gate_cost_pct{};
  double hold_soc_pct_per_s{};
  double hold_until_s{};
  double reserve_soc_pct{};
  double critical_soc_pct{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// An arrival that waits for its slot, as it is seen now.
struct ObservedArrival {
  const Clearance* permit{};
  const contracts::ArrivalObservation* observed{};
};

class ReservePriority {
 public:
  void Reset() {
    reports_.clear();
    reserve_at_s_.clear();
    begins_by_s_.clear();
  }
  void Finish(const std::string& flight_id) {
    reports_.erase(flight_id);
    reserve_at_s_.erase(flight_id);
    begins_by_s_.erase(flight_id);
  }

  [[nodiscard]] ReserveLevel LevelOf(const std::string& flight_id) const;
  // The time until which it could go on waiting, as it was last reported. Infinite without a report.
  [[nodiscard]] double DeadlineOf(const std::string& flight_id) const;
  // The time at which it has to go on to its pad at the latest, to stand there with more than the critical charge, or with more
  // than its reserve: known for every arrival from its first forecast on, long before a level is reported. Infinite as long as
  // nothing is known of its battery.
  [[nodiscard]] double BeginsBy(const std::string& flight_id) const;
  [[nodiscard]] double KeepsReserveUntil(const std::string& flight_id) const;
  // Whether one that waits in the air, or was reported, needs one of the next turns over the deck to come down with more than its
  // reserve, or any other one the very next. A level stays, also when the queue it was reported for is gone: over the deck only
  // what is left now decides.
  [[nodiscard]] bool RunsLow(const std::string& flight_id, double now_s) const;
  // Whether it waits in the air and would fall to its reserve while its pad is taken until `clear_by_s`. Reports nothing.
  [[nodiscard]] bool NeedsPad(const std::string& flight_id, double clear_by_s) const;
  // Whether a departure beside its pad has to stay on the ground: it comes down, and it is in the climb space already
  // (`inside_column`) or has been reported.
  [[nodiscard]] bool ProtectsApproach(const Clearance* permit, bool inside_column) const;

  // Nothing unless the arrival rises to a higher level now. One that is flown by hand or has its final clearance is left alone.
  // Notes for one that waits in the air until when it could, and forgets what was noted before.
  std::optional<ReserveReport> Assess(const Clearance& permit, const contracts::ArrivalObservation& observed, double now_s);

  // Who gives up its slot, and for whom: an arrival that has not begun its approach, when one with a higher rank wants the same
  // pad less than `gap_s` before or after it. Rank: the level, the earlier deadline, the earlier report.
  [[nodiscard]] std::unordered_map<std::string, std::string> Precedence(std::span<const ObservedArrival> arrivals,
                                                                        double gap_s) const;

 private:
  struct Report {
    ReserveLevel level{};
    double deadline_s{};
    double issued_s{};
  };
  std::unordered_map<std::string, Report> reports_;       // by flight
  std::unordered_map<std::string, double> reserve_at_s_;  // of those that wait in the air, as they were seen last
  struct Latest {
    double reserve_s{};
    double critical_s{};
  };
  std::unordered_map<std::string, Latest> begins_by_s_;  // of all, as they were seen last
};

}  // namespace aerodt::engine::simulation
