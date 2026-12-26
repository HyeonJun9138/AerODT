#pragma once

// Model Library: conservative parameters for building a publishable UAM day.
//
// These are timetable-planning values, not live-control limits. Phase floors come from the current Seoul/Ulsan network and the
// AeroDT quad tiltrotor profile. The isolated native allowance and the shared final-entry spacing put part of the observed
// terminal timing into the planned day. The runtime PSU rules still own the actual airspace separation and may delay a flight
// further.
//
// The original phase-floor measurement is tools/calibrate_uam_schedule.py (ADR 0109). Native and energy evidence and
// limitations are in docs/adr/20260928_fixed_facility_schedule_energy.md.

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

inline constexpr std::int64_t kPlanningSchemaVersion = 1;
inline constexpr std::string_view kPlanningCalibration = "seoul_uam_native_20260928";

// Mean values are evidence the page and a report can show. The timetable uses the P80-derived floors below: an ordinary
// variation in terminal assignment should not make the day late before it starts.
struct PhaseMeans {
  double gate_out_s = 146.3;
  double takeoff_s = 13.7;
  double climb_s = 30.7;
  double cruise_s = 266.1;
  double descent_s = 30.3;
  double landing_s = 22.8;
  double gate_in_s = 134.6;
  double charge_s = 401.8;
};
struct PhaseFloors {
  double gate_out_s = 177.5;
  double takeoff_s = 13.7;
  double climb_s = 46.1;
  double descent_s = 45.1;
  double landing_s = 22.8;
  double gate_in_s = 160.7;
};

struct PlanningValues {
  PhaseFloors phase_floor;
  // 60 s is the measured P95 landing-pad motion (45.9 s) rounded up to include clearing margin.
  double fato_headway_s = 60.0;
  // A shared final approach is one queue even if it fans out to two FATOs. Matches the active PSU entry_spacing_s in the saved
  // 2026-09-28 policy.
  double arrival_entry_headway_s = 150.0;
  // P80 charge minus mean charge is 117.1 s; rounded to a usable two minutes. It is added after the cabin-class minimum
  // turnaround.
  double turnaround_recovery_s = 120.0;
  // Twelve isolated native flights on the saved 18-port network, with no other traffic or air hold, exceeded the old
  // off-block-to-touchdown plan by 177 to 372 s (median 283.7 s). 300 s covers the central sample without treating the
  // congested live-run delay as intrinsic flight time.
  double native_air_allowance_s = 300.0;

  // The values of a request. What it leaves out keeps the calibrated value, no request at all (null) keeps all of them, and
  // what nobody here knows is passed over. Throws foundation::text::Refusal with the name of the first value that is no number
  // of seconds from 0 to 3600.
  [[nodiscard]] static PlanningValues FromRecord(const foundation::records::Json& request);
  // With the calibration and its means, as the page shows them.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// One way to fly from one deck to another, and how long each part of it takes.
struct LegOption {
  double gate_out_s{};
  double takeoff_s{};
  double climb_s{};
  double cruise_s{};
  double descent_s{};
  double landing_s{};
  double gate_in_s{};
  double airborne_reference_s{};  // climb, cruise and descent
  double air_s{};                 // the same with the native allowance: from the end of the takeoff to the start of the landing
  std::string from_fato;          // empty when no pad was chosen
  std::string to_fato;
  std::shared_ptr<const std::vector<std::string>> route_path;  // nodes of the network, pads included; may be null
};

// Applies the calibrated terminal floors while keeping the cruise time of the route exact, and adds up the time in the air.
void ApplyPhaseFloors(LegOption& leg, const PlanningValues& planning);

// Something of a leg that only one flight at a time may use.
enum class SlotKind { kDeparturePad, kArrivalPad, kArrivalEntry };
struct SlotEvent {
  SlotKind kind{};
  std::string vertiport;
  std::string node;  // the pad, or the last network node that arrivals share
  double offset_s{};  // after the flight's off-block
  double headway_s{};

  [[nodiscard]] std::string Key() const;             // "fato:VP001:F1", "entry:VP001:N7": legs that share it have the same
  [[nodiscard]] std::string_view KindText() const;  // "fato" or "arrival_entry"
};

// The capacity events of one planned leg: departure pad, arrival pad, arrival entry, as far as it has them.
[[nodiscard]] std::vector<SlotEvent> SlotEventsOf(std::string_view origin, std::string_view destination, const LegOption& leg,
                                                  const PlanningValues& planning);

}  // namespace aerodt::models
