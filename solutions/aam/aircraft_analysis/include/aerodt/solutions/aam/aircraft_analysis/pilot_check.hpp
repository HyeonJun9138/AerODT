#pragma once

// The pilot of the practice room, replayed: take-off, a run ahead, a turn to the right and one to the left while it goes on,
// stick back against the run, a hover and the landing. It is the very flight of the practice room (drone_flight.hpp), with a
// drawn electric aircraft, on a flat site with nothing to strike.
//
//   const PilotCheck check = CheckWithPilot(design, {.heading_deg = -65., .wind_ned_mps = {1.2, -2., .4}});
//   check.grade.passed

#include <optional>
#include <string_view>

#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_grade.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_records.hpp"
#include "aerodt/solutions/aam/flight_simulation/mission_catalog.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// What a pilot may ask of a drawn aircraft with the sticks at their ends.
[[nodiscard]] flight_simulation::FlightProfile PilotLimitsOf(const models::electric_lab::ElectricDesign& design, bool wing);

struct PilotConditions {
  double heading_deg{35.};
  foundation::math::Vector3 wind_ned_mps{};
  flight_simulation::PilotMode mode{flight_simulation::PilotMode::kNormal};
};

// Why the check did not pass, in the order it is looked for.
enum class PilotFailure {
  kAttitude,
  kBattery,
  kGround,    // touched down before the landing was asked for
  kTakeoff,   // still climbing when it should fly away
  kSettling,  // not down when the time was over
  kSpeed,     // never got going
  kBraking,   // still moving when the landing was asked for
  kImpact,    // touched down too hard
  kTracking   // did not keep its height, or leaned too far
};
[[nodiscard]] std::string_view NameOf(PilotFailure failure);  // "attitude"

struct PilotCheck {
  FlightGrade grade{};
  std::optional<PilotFailure> failure{};
  double max_speed_mps{};
  double stop_mps{};  // the speed that is left when the landing is asked for

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] PilotCheck CheckWithPilot(const models::electric_lab::ElectricDesign& design,
                                        const PilotConditions& conditions = {});

}  // namespace aerodt::solutions::aam::aircraft_analysis
