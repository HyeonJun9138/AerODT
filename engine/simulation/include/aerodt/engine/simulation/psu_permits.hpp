#pragma once

// What the traffic manager (PSU) hands out, and what it is asked with.
//
// The engine measures: where aircraft are, which terminal paths come too close, how long a taxi takes. The PSU interprets:
// whether that stops an operation, who goes first, and when. None of these records moves an aircraft.

#include <compare>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/contracts/traffic.hpp"
#include "aerodt/engine/simulation/holding_queue.hpp"
#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "aerodt/engine/simulation/stand_tables.hpp"
#include "aerodt/engine/simulation/terminal_reservations.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"

namespace aerodt::engine::simulation {

// Three numbers in a list.
[[nodiscard]] foundation::records::Json PlaceOf(const foundation::geodesy::Geodetic& place);
[[nodiscard]] foundation::records::Json TextsOf(std::span<const std::string> texts);

// One landing and take-off area (FATO) of a vertiport.
struct PadKey {
  std::string vertiport;
  std::string fato;

  friend auto operator<=>(const PadKey&, const PadKey&) = default;
};

// ---- permits -----------------------------------------------------------------------------------------------------------

enum class PermitState {
  kGranted,
  kHolding,
  kRefused,  // it would have to wait longer than anybody may; nothing is booked for it
};
[[nodiscard]] std::string_view NameOf(PermitState state);  // "granted"
// Throws std::invalid_argument for any other word.
[[nodiscard]] PermitState PermitStateOf(std::string_view name);

// How far the way to the pad has been cleared.
enum class ApproachMode {
  kInitial,  // to the final gate, while the pad itself can still be in use
  kFull,
};
[[nodiscard]] std::string_view NameOf(ApproachMode mode);  // "initial"
// Throws std::invalid_argument for any other word.
[[nodiscard]] ApproachMode ApproachModeOf(std::string_view name);

// One answer to one request, and the record of what it cost.
//
// A flight has at most one for its arrival and one for its departure. The sequencer, the aircraft and the log of the day hold
// the same object, and both the sequencer and the engine write into it.
struct Clearance {
  std::string flight_id;
  std::string vertiport;
  std::string fato;
  std::optional<std::string> stand;  // none while it has not got one yet, and for a departure
  PadOperation kind{PadOperation::kArrival};
  std::int64_t sequence{};  // arrivals are numbered per vertiport, departures of all vertiports together
  PermitState state{PermitState::kGranted};
  double requested_s{};
  double wanted_s{};   // the earliest time it asked for first; every wait is counted from here
  double cleared_s{};  // its slot on the pad
  double hold_s{};
  std::string reason;
  std::optional<double> released_s;  // the pad is clear of it; the permit is over
  std::optional<double> eta_s;       // of the prediction its slot was made with
  std::optional<double> approach_s;  // when the approach has to begin to meet the slot; none while there is no slot
  std::optional<double> approach_started_s;
  std::optional<double> final_authorized_s;  // from here on the pad is kept for it, whatever else happens
  std::optional<double> prediction_s;        // when that prediction was made
  std::optional<std::int64_t> revision;      // how often the slot has moved
  std::optional<double> used_s;              // the touchdown, or the start of the take-off
  // The approach time the pilot was told. It stands until the calculated one has moved far enough to say so.
  std::optional<double> eat_s;
  std::optional<std::int64_t> eat_revision;
  std::optional<double> eat_revised_s;
  std::optional<double> eat_moved_s;
  std::optional<std::string> planned_stand;
  std::optional<std::int64_t> gate_revision;
  std::optional<std::string> gate_reason;
  // Its stand is still taken: by whom, until when, and whether it waits beside the pad for that.
  std::optional<std::string> gate_release_aircraft_id;
  std::optional<double> gate_available_s;
  std::optional<bool> landing_staging;
  std::optional<ApproachMode> approach_mode;
  // The waiting bay as it was when the engine wrote it here.
  foundation::records::PartPtr<const BayReservation> holding_assignment;
  std::optional<bool> deferred_stand;                        // it gets its stand after the touchdown
  // A new one with every prediction, never edited.
  foundation::records::PartPtr<const contracts::ArrivalForecast> arrival_forecast;

  [[nodiscard]] bool Holding() const { return state == PermitState::kHolding; }
  [[nodiscard]] bool Unreleased() const { return !released_s; }
  // Part of the traffic that has to be kept apart.
  [[nodiscard]] bool Active() const { return !released_s && state != PermitState::kRefused; }
  // Every member in the order above, null where there is nothing.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};
using Permit = foundation::records::PartPtr<Clearance>;  // null: none was asked for

// ---- what is in the way of a departure ---------------------------------------------------------------------------------

enum class BlockerReason {
  kTerminalPathsOverlap,     // too close to a path that somebody else has claimed at a pad
  kTerminalGeometryMissing,  // nobody can say whether it is
  kFatoUnavailable,          // closed, or its state is not known
  kPadOccupied,
  kArrivalWindowTooShort,    // it would not be gone before an arrival needs the space
  kDepartureWindowUnproven,  // that could not be calculated
  kWaitingArrivalPriority,   // somebody has waited in the air long enough
  kReserveArrivalPriority,   // an arrival on this pad has reported low charge
  kArrivalWaitBudget,        // one that waits for this pad would run low while the departure uses it
  kArrivalOnApproach,        // one comes down to this pad before the departure has climbed away
};
[[nodiscard]] std::string_view NameOf(BlockerReason reason);  // "pad_occupied"

// One thing in the way of a departure.
struct PermitBlocker {
  BlockerReason reason{BlockerReason::kPadOccupied};
  std::string flight_id;  // whose; "resource:VP001:F1" when the pad itself is the reason
  std::string vertiport;
  std::optional<std::string> fato;
  std::optional<PadOperation> operation;  // of a claim on the airspace at a pad
  std::optional<TerminalConflict> overlap;
  // When the departure would be over and when it has to be. Only with the two reasons about a window, and none when unproven.
  std::optional<double> departure_clear_s;
  std::optional<double> arrival_guard_s;

  // Somebody else's claim on the airspace at a pad.
  [[nodiscard]] static PermitBlocker Of(const TerminalBlocker& claim);
  // The row of the event log. Its members and their order are part of it: the engine finds out by comparing the text whether
  // there is anything new to tell.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Whether a departure that begins now would be over before an arrival needs the airspace at the pads.
struct DepartureWindow {
  bool fits{};
  BlockerReason reason{BlockerReason::kDepartureWindowUnproven};  // read when it does not fit
  std::optional<double> departure_clear_s;
  std::optional<double> arrival_guard_s;
};

// An arrival whose path to the pad comes too close to that of a departure.
struct ArrivalConflict {
  const Clearance* permit{};
  std::optional<TerminalConflict> overlap;
  bool airborne{};
  bool failed{};
  double hold_seconds{};        // it has waited in the air so far
  std::optional<BayState> bay;  // what it does with its waiting bay; none without a bay
  bool return_clear{};          // it could leave the bay for the approach now
  bool told_to_yield{};         // it has been sent out of somebody's way
  // Only for an approach that is cleared to the final gate and no further.
  std::optional<DepartureWindow> window;
};

// The facts about one departure. The lists belong to whoever asks.
struct DepartureSituation {
  std::string flight_id;
  PadKey pad;
  double now_s{};
  std::span<const TerminalBlocker> terminal_conflicts;   // claims of others on the airspace at the pads
  std::span<const HeldResource> pad_occupants;           // the flights on the pads of all vertiports
  std::span<const std::string> adjacent_fatos;           // of its vertiport, not usable together with its own; that one too
  std::span<const ArrivalConflict> arrival_conflicts;
  bool predictive_arrivals{true};
  bool terminal_enabled{true};
  bool distinct_fatos_separated{};
  double taxi_s{};   // planned, to the pad
  double climb_s{};  // planned, for the take-off and the climb
};

// ---- decisions ---------------------------------------------------------------------------------------------------------

// The PSU's answer at one decision point of a departure. What stood in the way is the list the question came with.
struct DepartureDecision {
  PermitState state{PermitState::kHolding};
  std::string reason;
  Permit clearance;  // null when no slot was asked for

  [[nodiscard]] bool Granted() const { return state == PermitState::kGranted; }
};

struct DepartureRequest {
  std::string flight_id;
  PadKey pad;
  double earliest_s{};  // when it could be on the pad
  double now_s{};
};

// Whether one more landing leaves enough pads for the departures that are due.
struct CapacityQuestion {
  std::span<const std::string> takeoff_fatos;
  std::span<const std::string> dedicated_takeoff_fatos;  // never used by arrivals, so not part of the share
  std::span<const std::string> unavailable_fatos;
  std::span<const std::string> currently_blocked_fatos;
  std::span<const std::string> candidate_blocked_fatos;  // by the landing in question
  std::span<const std::string> pending_departures;
  double reserve_ratio{0.5};
  bool enabled{true};
  // How many can take off at the same time at all, by the geometry of the deck.
  std::optional<std::int64_t> simultaneous_departure_capacity;
  bool candidate_already_committed{};
  std::string arrival_id;  // the flight that wants to land; empty when it is not known
};

// The engine supplies the geometry of the deck, the reported availability and the departures that are due; the PSU owns the
// rule. `available_before` caps the target on purpose: an unrelated closure does not make a landing that takes nothing
// responsible for restoring what was not there before it.
struct ArrivalCapacityDecision {
  PermitState state{PermitState::kHolding};
  std::string reason;
  std::int64_t required{};
  std::int64_t available_before{};
  std::int64_t available_after{};
  std::vector<std::string> pending_departures;
  std::vector<std::string> blocked_fatos;

  [[nodiscard]] bool Granted() const { return state == PermitState::kGranted; }
};

// ---- which way a departure goes ----------------------------------------------------------------------------------------

// A pad to leave from, a pad to land on, and the flight between them.
struct PlanCandidate {
  PadKey departure;
  PadKey arrival;
  double taxi_s{};          // to the pad; 0 when the route does not begin with a taxi
  double to_touchdown_s{};  // the whole route
  // The way over the deck that the vertiport proposes.
  std::string ground_route_id;
  std::int64_t ground_route_rank{1};
  double clear_distance_m{};  // before the first thing in the way
  bool ground_blocked{};
};

// Somebody already on the way to a pad.
struct ArrivalEta {
  std::string flight_id;
  PadKey pad;
  double eta_s{};
};

struct PlanChoice {
  std::size_t candidate{};
  // Of the chosen candidate, not rounded.
  double departure_wait_s{};
  double entry_wait_s{};
  double arrival_wait_s{};
  double forecast_touchdown_s{};
};

// A departure that is ready to move.
struct BundleCandidate {
  std::string flight_id;
  std::string origin;
  std::string destination;
  double off_block_s{};
};

// How many stands a vertiport has, and how many aircraft are parked there or on their way. A vertiport whose numbers are
// negative or not finite takes nobody.
struct ParkingBalance {
  double capacity{};
  double demand{};
};
using ParkingBalances = std::unordered_map<std::string, ParkingBalance>;

// ---- arrivals ----------------------------------------------------------------------------------------------------------

// A pilot asks for a landing.
struct ArrivalRequest {
  std::string flight_id;
  PadKey pad;
  std::optional<std::string> stand;  // of the flight plan
  double earliest_s{};               // the touchdown if it flew straight in
  double now_s{};
  std::optional<std::vector<std::string>> stands;  // it may get one of these, best first; otherwise any of the vertiport
  bool defer_stand{};                              // the stand is assigned after the touchdown
};

// How the engine sees every arrival now, by flight. A permit whose flight is not in it is left as it is.
using ArrivalObservations = std::unordered_map<std::string, contracts::ArrivalObservation>;

// What waiting cost so far, over every permit of the day.
struct HoldStatistics {
  std::int64_t requests{};
  std::int64_t held{};
  std::int64_t held_arrivals{};
  std::int64_t refused{};
  double hold_seconds_total{};  // rounded to a tenth like the others
  double hold_seconds_mean{};
  double hold_seconds_median{};
  double hold_seconds_max{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

}  // namespace aerodt::engine::simulation

template <>
struct std::hash<aerodt::engine::simulation::PadKey> {
  [[nodiscard]] std::size_t operator()(const aerodt::engine::simulation::PadKey& key) const noexcept {
    const std::hash<std::string> text;
    return text(key.vertiport) * 31 + text(key.fato);
  }
};
