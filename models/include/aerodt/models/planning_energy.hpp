#pragma once

// Representative preflight energy and gate-charge estimates for timetables.
//
// The coefficients are fitted to 114 completed, zero-air-hold, non-deficit flights in the 2026-09-28 saved run and
// cross-checked against 12 isolated native flights. They are planning estimates, not certified endurance or a propulsion
// limit. The input is the old authored airborne duration; the separate native timing allowance is not counted twice.

#include <optional>
#include <string_view>

#include "aerodt/models/models_uam_energy.hpp"

namespace aerodt::models {

inline constexpr std::string_view kPlanningEnergyCalibration = "seoul_uam_energy_20260928";

// What a flight takes from this pack. The curves are by pack, so by airframe. A pack without a fit scales the air taxi's and
// keeps its residual margin rather than inventing a new curve.
[[nodiscard]] double EstimateFlightKwh(const EnergyProfile& pack, double airborne_reference_s);

// Seconds on the charger from a state of charge to the one a flight needs. Nothing when it lies beyond the charger's target
// or is not reached within six hours.
[[nodiscard]] std::optional<double> ChargeWaitSeconds(const EnergyProfile& pack, double soc_pct, double required_pct);

}  // namespace aerodt::models
