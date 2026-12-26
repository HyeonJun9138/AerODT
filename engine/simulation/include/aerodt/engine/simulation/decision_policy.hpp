#pragma once

// The numbers the four deciding parties of a day turn on: the traffic manager (PSU), the pilot, the airline and the
// vertiport. An operator changes them on a screen; engine/simulation/decision_policy.py describes them there (texts, ranges,
// charts) and checks what comes in. The calculations get the checked values once, when a day is set up.
//
// The values below are the ones the screens start with; tests/web_live/test_decision_policy_native.py compares the two.

#include <string>

namespace aerodt::engine::simulation {

struct PsuPolicy {
  std::string arrival_sequence_policy{"balanced"};  // who lands next: balanced, reserve (lowest charge), eta
  // Conflicts between the paths of a take-off and a landing at one vertiport.
  bool assume_distinct_fatos_separated{true};
  bool assume_mixed_separated{true};
  bool terminal_separation{true};
  double terminal_horizontal_m{120.0};
  double terminal_vertical_m{45.0};
  // Metering of arrivals before they leave their own stand.
  double entry_spacing_s{150.0};
  bool entry_per_fato{true};
  // Gates and taxiways.
  bool predictive_ground{true};
  double ground_lookahead_s{120.0};
  double landing_staging_wait_s{30.0};
  bool assign_gate_after_touchdown{true};
  double stand_wait_s{120.0};
  bool reassign_stand{true};
  // The approach.
  bool progressive_approach{true};
  bool direct_approach{true};
  bool predictive_arrivals{true};
  double prediction_buffer_s{12.0};
  double approach_headway_s{30.0};
  double approach_capacity{3.0};
  double final_guard_s{45.0};
  double pad_clear_radius_m{25.0};
  double arrival_request_lead_s{180.0};
  // Pads.
  bool allocate_fatos{true};
  bool protect_departure_capacity{true};
  double departure_fato_reserve_ratio{0.5};
  double departure_reserve_lookahead_s{300.0};
  double fato_landing_separation_s{90.0};
  double fato_departure_separation_s{60.0};
  double fato_mixed_separation_s{75.0};
  bool release_pad_at_touchdown{true};
  // Waiting in the air.
  double minimum_hold_s{20.0};
  double maximum_hold_s{1800.0};
  double hold_radius_m{600.0};
  double hold_min_radius_m{400.0};
  double hold_speed_mps{15.0};
  double hold_min_station_s{10.0};
};

struct PilotPolicy {
  double arrival_request_lead_s{180.0};  // the pilot asks for a place in the queue this long before the pad
  bool pilot_self_hold{true};
  bool traffic_avoidance{true};
  double traffic_lookahead_s{35.0};
  double traffic_horizontal_m{120.0};
  double traffic_vertical_m{45.0};
  double traffic_right_m{35.0};
  double traffic_clear_s{8.0};
  double max_speed_mps{60.0};
  double precision_capture_m{8.0};
  double turn_capture_m{150.0};
  // Handed to the flight library when a flight starts; an aircraft in the air keeps the ones it left with.
  double approach_brake_mps2{0.7};
  double approach_gain{0.35};
  double reverse_speed_mps{8.0};
  double reverse_transition_s{20.0};
  double reverse_margin_m{100.0};
  bool reverse_brake_span{true};
  double climb_rate_mps{8.0};
  double wing_altitude_gain{0.7};
  double descent_rate_mps{2.54};
  double approach_horizontal_speed_mps{10.0};
  double landing_rate_mps{1.2};
  double hover_capture_m{0.6};
  double hover_settle_s{1.0};
  double descent_settle_s{1.0};
  double hold_speed_mps{8.0};
  double wing_stall_mps{23.0};
  double wing_recover_mps{26.0};
  // Whether somebody gave these two: a pilot without them flies by the values above, a forecast of his flight assumes the ones of
  // `UamPredictionIntent`.
  bool climb_rate_given{true};
  bool hold_speed_given{true};

  friend bool operator==(const PilotPolicy&, const PilotPolicy&) = default;
};

struct AirlinePolicy {
  double turnaround_scale{1.0};
  double departure_lead_s{0.0};
  double fato_departure_separation_s{60.0};
};

struct VertiportPolicy {
  bool release_pad_at_touchdown{true};
  double alighting_min_s{8.0};
  double turnaround_scale{1.0};
  bool reassign_stand{true};
};

struct DecisionPolicy {
  PsuPolicy psu;
  PilotPolicy pilot;
  AirlinePolicy airline;
  VertiportPolicy vertiport;
};

// Spacing between arrivals that are still on their way out, given what the pads allow in a row.
[[nodiscard]] double EntrySpacing(const PsuPolicy& rules, double landing_separation_s);
[[nodiscard]] inline double EntrySpacing(const PsuPolicy& rules) { return EntrySpacing(rules, rules.fato_landing_separation_s); }

}  // namespace aerodt::engine::simulation
