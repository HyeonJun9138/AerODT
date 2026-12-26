#pragma once

// How well an aircraft flew a scene, as far as one controller setting is compared with another by it. Trials are graded in
// tuning.hpp, the flight of the practice room's pilot in pilot_check.hpp.

namespace aerodt::solutions::aam::aircraft_analysis {

inline constexpr double kFailedScore = 100.;

struct FlightGrade {
  bool passed{};
  double score{};  // without a unit, lower is better; kFailedScore for a flight that did not pass
  double duration_s{};
  double peak_deg{};      // the largest roll or pitch
  double height_rms_m{};  // off the height that was asked for
  double impact_mps{};
  double energy_wh{};
};

}  // namespace aerodt::solutions::aam::aircraft_analysis
