// The rule values as the record classes tests and screens read: engine.policy['psu']['approach_capacity'].
#include "aerodt/engine/simulation/decision_policy.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/record_view.hpp"

namespace simulation = aerodt::engine::simulation;
using aerodt::communication::python::RecordClass;

AERODT_PYTHON_BINDING(decision_policy) {
  // In the order of decision_policy.py: recordings and checkpoints write the rules down in it.
  RecordClass<simulation::PsuPolicy>(module, "PsuPolicy")
      .Field("arrival_sequence_policy", &simulation::PsuPolicy::arrival_sequence_policy)
      .Field("assume_distinct_fatos_separated", &simulation::PsuPolicy::assume_distinct_fatos_separated)
      .Field("assume_mixed_separated", &simulation::PsuPolicy::assume_mixed_separated)
      .Field("terminal_separation", &simulation::PsuPolicy::terminal_separation)
      .Field("terminal_horizontal_m", &simulation::PsuPolicy::terminal_horizontal_m)
      .Field("terminal_vertical_m", &simulation::PsuPolicy::terminal_vertical_m)
      .Field("entry_spacing_s", &simulation::PsuPolicy::entry_spacing_s)
      .Field("entry_per_fato", &simulation::PsuPolicy::entry_per_fato)
      .Field("predictive_ground", &simulation::PsuPolicy::predictive_ground)
      .Field("ground_lookahead_s", &simulation::PsuPolicy::ground_lookahead_s)
      .Field("progressive_approach", &simulation::PsuPolicy::progressive_approach)
      .Field("direct_approach", &simulation::PsuPolicy::direct_approach)
      .Field("landing_staging_wait_s", &simulation::PsuPolicy::landing_staging_wait_s)
      .Field("allocate_fatos", &simulation::PsuPolicy::allocate_fatos)
      .Field("predictive_arrivals", &simulation::PsuPolicy::predictive_arrivals)
      .Field("assign_gate_after_touchdown", &simulation::PsuPolicy::assign_gate_after_touchdown)
      .Field("protect_departure_capacity", &simulation::PsuPolicy::protect_departure_capacity)
      .Field("departure_fato_reserve_ratio", &simulation::PsuPolicy::departure_fato_reserve_ratio)
      .Field("departure_reserve_lookahead_s", &simulation::PsuPolicy::departure_reserve_lookahead_s)
      .Field("prediction_buffer_s", &simulation::PsuPolicy::prediction_buffer_s)
      .Field("approach_headway_s", &simulation::PsuPolicy::approach_headway_s)
      .Field("approach_capacity", &simulation::PsuPolicy::approach_capacity)
      .Field("final_guard_s", &simulation::PsuPolicy::final_guard_s)
      .Field("pad_clear_radius_m", &simulation::PsuPolicy::pad_clear_radius_m)
      .Field("arrival_request_lead_s", &simulation::PsuPolicy::arrival_request_lead_s)
      .Field("fato_landing_separation_s", &simulation::PsuPolicy::fato_landing_separation_s)
      .Field("fato_departure_separation_s", &simulation::PsuPolicy::fato_departure_separation_s)
      .Field("fato_mixed_separation_s", &simulation::PsuPolicy::fato_mixed_separation_s)
      .Field("stand_wait_s", &simulation::PsuPolicy::stand_wait_s)
      .Field("minimum_hold_s", &simulation::PsuPolicy::minimum_hold_s)
      .Field("maximum_hold_s", &simulation::PsuPolicy::maximum_hold_s)
      .Field("release_pad_at_touchdown", &simulation::PsuPolicy::release_pad_at_touchdown)
      .Field("hold_radius_m", &simulation::PsuPolicy::hold_radius_m)
      .Field("hold_min_radius_m", &simulation::PsuPolicy::hold_min_radius_m)
      .Field("hold_speed_mps", &simulation::PsuPolicy::hold_speed_mps)
      .Field("hold_min_station_s", &simulation::PsuPolicy::hold_min_station_s)
      .Field("reassign_stand", &simulation::PsuPolicy::reassign_stand);
  RecordClass<simulation::PilotPolicy>(module, "PilotPolicy")
      .Field("arrival_request_lead_s", &simulation::PilotPolicy::arrival_request_lead_s)
      .Field("pilot_self_hold", &simulation::PilotPolicy::pilot_self_hold)
      .Field("traffic_avoidance", &simulation::PilotPolicy::traffic_avoidance)
      .Field("traffic_lookahead_s", &simulation::PilotPolicy::traffic_lookahead_s)
      .Field("traffic_horizontal_m", &simulation::PilotPolicy::traffic_horizontal_m)
      .Field("traffic_vertical_m", &simulation::PilotPolicy::traffic_vertical_m)
      .Field("traffic_right_m", &simulation::PilotPolicy::traffic_right_m)
      .Field("traffic_clear_s", &simulation::PilotPolicy::traffic_clear_s)
      .Field("max_speed_mps", &simulation::PilotPolicy::max_speed_mps)
      .Field("precision_capture_m", &simulation::PilotPolicy::precision_capture_m)
      .Field("turn_capture_m", &simulation::PilotPolicy::turn_capture_m)
      .Field("approach_brake_mps2", &simulation::PilotPolicy::approach_brake_mps2)
      .Field("approach_gain", &simulation::PilotPolicy::approach_gain)
      .Field("reverse_speed_mps", &simulation::PilotPolicy::reverse_speed_mps)
      .Field("reverse_transition_s", &simulation::PilotPolicy::reverse_transition_s)
      .Field("reverse_margin_m", &simulation::PilotPolicy::reverse_margin_m)
      .Field("reverse_brake_span", &simulation::PilotPolicy::reverse_brake_span)
      .Field("climb_rate_mps", &simulation::PilotPolicy::climb_rate_mps)
      .Field("wing_altitude_gain", &simulation::PilotPolicy::wing_altitude_gain)
      .Field("descent_rate_mps", &simulation::PilotPolicy::descent_rate_mps)
      .Field("approach_horizontal_speed_mps", &simulation::PilotPolicy::approach_horizontal_speed_mps)
      .Field("landing_rate_mps", &simulation::PilotPolicy::landing_rate_mps)
      .Field("hover_capture_m", &simulation::PilotPolicy::hover_capture_m)
      .Field("hover_settle_s", &simulation::PilotPolicy::hover_settle_s)
      .Field("descent_settle_s", &simulation::PilotPolicy::descent_settle_s)
      .Field("hold_speed_mps", &simulation::PilotPolicy::hold_speed_mps)
      .Field("wing_stall_mps", &simulation::PilotPolicy::wing_stall_mps)
      .Field("wing_recover_mps", &simulation::PilotPolicy::wing_recover_mps);
  RecordClass<simulation::AirlinePolicy>(module, "AirlinePolicy")
      .Field("turnaround_scale", &simulation::AirlinePolicy::turnaround_scale)
      .Field("departure_lead_s", &simulation::AirlinePolicy::departure_lead_s)
      .Field("fato_departure_separation_s", &simulation::AirlinePolicy::fato_departure_separation_s);
  RecordClass<simulation::VertiportPolicy>(module, "VertiportPolicy")
      .Field("release_pad_at_touchdown", &simulation::VertiportPolicy::release_pad_at_touchdown)
      .Field("alighting_min_s", &simulation::VertiportPolicy::alighting_min_s)
      .Field("turnaround_scale", &simulation::VertiportPolicy::turnaround_scale)
      .Field("reassign_stand", &simulation::VertiportPolicy::reassign_stand);
  RecordClass<simulation::DecisionPolicy>(module, "DecisionPolicy")
      .Part("psu", &simulation::DecisionPolicy::psu)
      .Part("pilot", &simulation::DecisionPolicy::pilot)
      .Part("airline", &simulation::DecisionPolicy::airline)
      .Part("vertiport", &simulation::DecisionPolicy::vertiport);
  module.def("psu_entry_spacing", [](const simulation::PsuPolicy& rules, std::optional<double> landing_separation_s) {
    return landing_separation_s ? simulation::EntrySpacing(rules, *landing_separation_s) : simulation::EntrySpacing(rules);
  }, py::arg("rules"), py::arg("landing_separation_s") = py::none());
}
