#pragma once

// What passes between the engine, the pilots and the traffic manager (PSU): how the engine sees an arrival, what the PSU
// forecasts for it, the traffic every pilot is shown, and what the pilots do about it.

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

// What decides who lands first among the arrivals that wait for one pad.
enum class ArrivalSequencePolicy {
  kBalanced,  // nobody below the reserve as far as possible, then the shortest waits
  kReserve,   // the most reserve for the worst of them
  kEta,       // whoever can touch down first
};
[[nodiscard]] std::string_view NameOf(ArrivalSequencePolicy policy);  // "balanced"
// Throws std::invalid_argument for a name no operator can choose.
[[nodiscard]] ArrivalSequencePolicy ArrivalSequencePolicyOf(std::string_view name);

// One arrival as the engine sees it now. What is not known is left out; without all four numbers of the battery the arrivals
// of its pad land in the order of their times.
struct ArrivalObservation {
  double eta_s{};        // when it could touch down as it flies now
  double remaining_s{};  // the flying time that is left until then
  std::optional<bool> approach_ready;  // false while it could not start the approach if it was cleared
  std::string approach_wait_reason;    // and why, for the pilot
  bool holding{};                      // it waits in the air now, or has waited on this approach
  bool manual{};                       // flown by a person
  std::optional<double> pad_available_s;       // no touchdown before this time
  std::optional<double> unimpeded_duration_s;  // to the touchdown if it was cleared now
  std::optional<double> final_descent_s;       // the vertical part at the end of it
  std::optional<double> pad_vacate_s;          // from the touchdown until the pad is free again
  std::optional<double> gate_cost_pct;         // the charge the planned taxi to the stand takes
  std::optional<double> unimpeded_touchdown_soc_pct;  // charge left if it was cleared now; negative when that is not enough
  std::optional<double> hold_soc_pct_per_s;           // and what every second of waiting costs
  std::optional<double> reserve_soc_pct;
  std::optional<double> critical_soc_pct;
};

// Whether somebody in the group will land below a limit whatever the order.
enum class GroupWarning { kNone, kReserve, kCritical };
[[nodiscard]] std::string_view NameOf(GroupWarning warning);  // "reserve"; empty without a warning
[[nodiscard]] std::string_view TextOf(GroupWarning warning);  // the sentence for the operator; empty without a warning

// The PSU's answer to one waiting arrival. Rounded the way it is shown; the pad counts as busy for the rounded time.
struct ArrivalForecast {
  ArrivalSequencePolicy policy{ArrivalSequencePolicy::kBalanced};
  std::int64_t order{};  // 1 lands next
  double expected_wait_s{};
  GroupWarning group_warning{GroupWarning::kNone};
  // Nothing when the battery of the arrival is not known.
  std::optional<double> touchdown_soc_pct;         // after the wait, not below 0
  std::optional<double> direct_touchdown_soc_pct;  // without any wait, not below 0
  std::optional<double> touchdown_shortfall_pct;   // how much charge would be missing
  std::optional<double> reserve_soc_pct;
  std::optional<double> critical_soc_pct;
  double expected_touchdown_s{};
  double pad_vacate_s{};
  std::string reason;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// ---- the pilots and the traffic around them ----

using foundation::geodesy::Geodetic;

// What an aircraft shows of its motion. The components win over heading and speed.
struct ObservedMotion {
  std::optional<double> heading_deg;
  std::optional<double> speed_mps;
  std::optional<double> ground_speed_mps;
  std::optional<double> north_mps;
  std::optional<double> east_mps;
  std::optional<double> climb_mps;
};

// One aircraft in the air as the others see it: where it is, how it moves, its place among the arrivals.
struct TrafficRow {
  std::string aircraft_id;
  std::string phase;  // what it does now: "hold" while it waits, whatever its route says
  Geodetic position;
  ObservedMotion motion;
  std::optional<std::string> route_phase;  // the stage of its route it has reached
  std::optional<double> sequence;          // its number among the arrivals; nothing before it has asked
  std::string destination;                 // empty when not known
  std::string arrival_fato;                // empty when not known
  bool terminal_arrival_active{};
  std::optional<double> approach_started_s;
  std::optional<double> final_authorized_s;
  std::optional<double> requested_s;
  std::optional<std::int64_t> psu_order;  // 1 lands next on its pad
  bool psu_slot_unavailable{};
  std::int64_t reserve_level{};              // 1 lands first for its low charge, 2 is an emergency
  std::optional<double> reserve_deadline_s;  // how long it could still wait
  bool psu_holding_assigned{};
  double right_room_m{};    // how much further right of its path there is room to give way
  double right_offset_m{};  // and how far right of it the aircraft is now
  std::optional<Geodetic> resume_target;  // where its approach goes on
  // The slot PSU gave it in this step, and what its pilot judges the slot by.
  std::shared_ptr<const ArrivalForecast> psu_forecast;
  bool manual{};                             // flown by a person, who judges it alone
  std::optional<double> unimpeded_soc_pct;   // charge left at touchdown without any wait
  std::optional<double> hold_soc_pct_per_s;  // and what every second of waiting costs
};

enum class TrafficAction { kMonitor, kYield, kWaitClear, kAvoidRight, kSlow, kRecover };
[[nodiscard]] std::string_view NameOf(TrafficAction action);  // "wait_clear"
// Throws std::invalid_argument for a name that is none.
[[nodiscard]] TrafficAction TrafficActionOf(std::string_view name);

// Two arrivals for one pad and the order PSU gave them.
struct TrafficOrder {
  std::string fato;
  std::int64_t own_order{};
  std::int64_t other_order{};

  [[nodiscard]] static TrafficOrder FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const TrafficOrder&, const TrafficOrder&) = default;
};

// What a pilot does about the traffic. A field without a value was never set.
struct TrafficCommand {
  TrafficAction action{TrafficAction::kMonitor};
  std::optional<double> right_m;
  std::optional<double> speed_factor;
  std::optional<std::string> traffic_id;
  std::optional<double> cpa_s;
  std::optional<double> miss_m;
  double observed_s{};
  std::optional<std::string> reason;
  std::optional<TrafficOrder> traffic_order;

  [[nodiscard]] static TrafficCommand FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const TrafficCommand&, const TrafficCommand&) = default;
};

// What the charge at touchdown means to the pilot of an arrival.
enum class ArrivalEnergyLevel { kNormal, kReserve, kCritical };
[[nodiscard]] std::string_view NameOf(ArrivalEnergyLevel level);  // "reserve"

// The pilot reads its slot back: its place, the wait, the charge it expects at touchdown and how long it could wait.
struct ArrivalReadback {
  std::string fato;  // empty when not known
  std::int64_t order{};
  double reported_s{};
  std::optional<double> expected_wait_s;
  std::optional<double> touchdown_soc_pct;
  std::optional<double> reserve_soc_pct;
  std::optional<double> critical_soc_pct;
  std::optional<ArrivalEnergyLevel> level;  // nothing when the battery is not known
  std::string reason;
  std::optional<double> reserve_hold_budget_s;   // waiting time until the reserve is touched
  std::optional<double> critical_hold_budget_s;  // and until the critical limit is

  // What is not in the record keeps its default.
  [[nodiscard]] static ArrivalReadback FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const ArrivalReadback&, const ArrivalReadback&) = default;
};

// What the pilot of one aircraft answers in one step: what it does about the traffic, its readback, or both.
struct PilotInstruction {
  std::optional<TrafficCommand> traffic;
  std::optional<ArrivalReadback> arrival_readback;

  [[nodiscard]] foundation::records::Json ToRecord() const;  // the members of the command, then "arrival_readback"
  friend bool operator==(const PilotInstruction&, const PilotInstruction&) = default;
};

// ---- questions a pilot is asked before it moves ----

// Why a pilot does not lift off yet.
struct DepartureBlocker {
  std::string flight_id;
  std::string aircraft_id;
  std::string operation{"departure"};
  // climb_merge, arrival_fix, approach_crossing, entry_merge, pad_merge, shared_leg or route_crossing of the pilot;
  // occupied_column or priority_arrival_column of the engine.
  std::string reason{"climb_merge"};

  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const DepartureBlocker&, const DepartureBlocker&) = default;
};

// One aircraft as the pilot sees it that looks for a place to give way to.
struct SeparationRow {
  std::string aircraft_id;
  Geodetic position;
  ObservedMotion motion;
  bool airborne{};
  std::optional<bool> landing_yaw_mutable;    // only true lets it move: before the last vertical part of its landing
  std::optional<std::string> traffic_id;      // whom it yields to
  std::optional<Geodetic> separation_target;  // where it gives way to already
};

}  // namespace aerodt::engine::contracts
