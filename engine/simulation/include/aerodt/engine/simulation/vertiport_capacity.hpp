#pragma once

// How many aircraft a vertiport deck can turn around, found by running it full.
//
// Given a hand-drawn design (vertiport_design.hpp) and an operating procedure, this schedules arrivals, taxi movements, the
// turnaround at the stand and departures one after another, always as early as the deck's resources allow, for a set number of
// hours. Demand is either unlimited (the answer is the deck's capacity) or a fixed number of arrivals an hour (the answer is
// how well the deck keeps up).
//
// It is a scheduling calculation, not a flight simulation: aircraft appear at the FATO and leave from it, taxi at one speed
// along the drawn links, and nothing is random. The same input always gives the same result.
//
// Resources and what holds them:
//   FATO    from the start of a landing until the aircraft taxies off it, and from the moment a departure rolls onto it until
//           it has lifted clear, each followed by `fato_buffer_s`.
//   stand   reserved before landing until the departure and stand buffer clear it.
//   link    a single lane in either direction. Links meeting at a junction or crossing on the drawing exclude each other during
//           traversal. Under GroundRule::kOneAtATime all taxi movements also share one calendar.

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/models/design_finding.hpp"
#include "aerodt/models/vertiport_design.hpp"

namespace aerodt::engine::simulation {

inline constexpr int kCapacitySchemaVersion = 1;
inline constexpr std::size_t kMaxTurnaroundSteps = 12;

// ----------------------------------------------------------------------------------------- the operating procedure

enum class DeckPriority { kArrivalFirst, kDepartureFirst, kFirstAsked };
enum class GroundRule { kOnePerLink, kOneAtATime };
enum class FatoRule { kIndependent, kOneAtATime };

template <typename Rule>
struct DeckRuleOption {
  Rule rule;
  std::string_view id;
  std::string_view label;
};
[[nodiscard]] const std::array<DeckRuleOption<DeckPriority>, 3>& DeckPriorityOptions();
[[nodiscard]] const std::array<DeckRuleOption<GroundRule>, 2>& GroundRuleOptions();
[[nodiscard]] const std::array<DeckRuleOption<FatoRule>, 2>& FatoRuleOptions();

struct TurnaroundStep {
  std::string id;
  std::string label;
  double seconds{};
  bool charger{};  // needs a stand with a charger
};
[[nodiscard]] std::vector<TurnaroundStep> DefaultTurnaround();

struct DeckOperations {
  struct Parked {
    std::string stand;
    double ready_s{};
  };

  double hours{16.0};
  std::vector<TurnaroundStep> turnaround{DefaultTurnaround()};
  double landing_s{60.0};
  double takeoff_s{45.0};
  double fato_buffer_s{15.0};
  double stand_buffer_s{30.0};
  double taxi_speed_mps{1.5};
  DeckPriority priority{DeckPriority::kArrivalFirst};
  GroundRule ground_rule{GroundRule::kOnePerLink};
  FatoRule fato_rule{FatoRule::kIndependent};
  int initial_aircraft{0};
  double initial_ready_s{0.0};
  // Which stands already hold an aircraft when the day starts, and when each one's turnaround is done. Nothing keeps the older
  // rule: the first `initial_aircraft` stands, all done at `initial_ready_s`.
  std::optional<std::vector<Parked>> initial_stands;
  // After its turnaround an aircraft waits this long at the stand before it may taxi out (doors shut, clearance).
  double departure_hold_s{0.0};
  // With a set demand, an arrival that would have to wait longer than this in the air for a pad and a stand goes elsewhere
  // instead (counted as diverted). Nothing: it waits however long it takes.
  std::optional<double> max_hold_s;
  std::optional<double> demand_per_hour;
  int seats{4};
  double load_factor{0.8};

  // What somebody sent, with its defaults filled in. Throws std::invalid_argument("field: reason").
  [[nodiscard]] static DeckOperations Validated(const foundation::records::Json& raw);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  // Whether the turnaround needs a stand with a charger.
  [[nodiscard]] bool Charges() const;
};

// Assumed figures a user is expected to replace; won.
struct DeckFees {
  std::string currency{"KRW"};
  double landing_fee{30000.0};
  double parking_fee_per_min{500.0};
  double parking_free_min{10.0};
  double charging_price_per_kwh{300.0};
  double energy_per_turn_kwh{60.0};
  double passenger_fee{3000.0};

  [[nodiscard]] static DeckFees Validated(const foundation::records::Json& raw);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// What the studio can offer: the defaults, the rules, the limits.
[[nodiscard]] foundation::records::Json CapacityOptions();

// ------------------------------------------------------------------------------------------------------ the study

// One aircraft that stood on the deck. Its times are exact; the record has them to the hundredth of a second.
struct CapacityFlight {
  struct Arrival {
    std::string fato;
    double requested_s{};
    double landing_s{};
    double fato_clear_s{};
    double taxi_in_s{};
    std::vector<std::string> taxi_nodes;
  };
  struct Departure {
    std::string fato;
    double fato_reserved_s{};
    double fato_clear_s{};
    double stand_release_s{};
    double taxi_out_s{};
    double takeoff_s{};
    double airborne_s{};
    std::vector<std::string> taxi_nodes;
  };

  std::string aircraft;  // "A001"
  std::string stand;
  std::optional<Arrival> arrival;  // not of an aircraft that was there when the day started
  double at_stand_s{};
  double ready_s{};
  std::optional<Departure> departure;  // not of one that is still there at the end

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// A request to land that the deck did not serve: sent elsewhere, or still in the air at the end.
struct UnservedArrival {
  std::string aircraft;
  std::optional<std::string> fato;  // when there is only one it could be waiting for
  double requested_s{};
  std::optional<double> diverted_s;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

enum class CapacityLimit { kFato, kStand, kDemand, kGround };

struct CapacityReport {
  struct Summary {
    int arrivals{};
    int departures{};
    double movements_per_hour{};
    double turnarounds_per_hour{};
    int peak_hour_movements{};
    double passengers{};
    double turnaround_s{};
    double mean_stand_time_s{};
    double mean_departure_wait_s{};
    double max_departure_wait_s{};
    std::optional<double> mean_arrival_hold_s;  // with a set demand
    std::optional<double> max_arrival_hold_s;
    double mean_taxi_in_s{};
    double mean_taxi_out_s{};
    int stands_in_use{};
    std::vector<std::string> stands_without_charger;
    int initial_parked{};
    std::vector<std::string> initial_unplaced;  // named as parked on, but not a stand this deck can use
    int diverted{};
  };
  // Turnarounds an hour that each could carry alone.
  struct Limits {
    double fato{};
    double stand{};
    std::optional<double> demand;
    // The deck without the rule of one taxi movement at a time, when that rule holds it back.
    std::optional<double> free_ground;
    CapacityLimit limiting{CapacityLimit::kFato};
  };
  struct Hour {
    int arrivals{};
    int departures{};
    [[nodiscard]] int Movements() const { return arrivals + departures; }
  };
  struct FatoUse {
    std::string id;
    models::PadRole role{models::PadRole::kBoth};
    int landings{};
    int takeoffs{};
    foundation::records::Number busy_s;  // a FATO nobody used has the whole number 0
    double utilization{};
  };
  struct StandUse {
    std::string id;
    int turns{};
    double busy_s{};
    bool charger{};
    bool used{};
    double utilization{};
  };
  struct LinkUse {
    std::string id;
    std::string from;
    std::string to;
    double length_m{};
    int runs{};
    double utilization{};
  };
  struct Charge {
    const char* id{};
    const char* label{};
    foundation::records::Number quantity;
    const char* unit{};
    double amount{};
  };
  // Amounts are whole. They are kept as doubles because the highest prices allowed lead beyond 64 bits.
  struct Charges {
    std::array<Charge, 4> items;
    double total{};
    double per_hour{};
    double per_turnaround{};
    double per_passenger{};
  };

  models::VertiportDesign design;
  DeckOperations operations;
  DeckFees fees;
  std::vector<models::DesignFinding> checks;
  Summary summary;
  Limits limits;
  std::vector<Hour> hourly;
  std::vector<FatoUse> fatos;
  std::vector<StandUse> stands;
  std::vector<LinkUse> links;
  double window_s{};
  std::vector<CapacityFlight> flights;
  std::vector<UnservedArrival> unserved;  // the diverted ones first
  Charges charges;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The schedule a full deck works to and what it adds up to. Throws std::invalid_argument when the design cannot be operated;
// models::CheckDesign says why. The three are taken as Validated() leaves them: whoever fills them in C++ keeps to its ranges
// (`hours` from 1, a speed and a demand above 0, no stand named twice), they are not checked again here.
[[nodiscard]] CapacityReport AnalyzeCapacity(const models::VertiportDesign& design, const DeckOperations& operations = {},
                                             const DeckFees& fees = {});

}  // namespace aerodt::engine::simulation
