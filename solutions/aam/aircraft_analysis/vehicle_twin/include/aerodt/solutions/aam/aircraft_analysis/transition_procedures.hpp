#pragma once

// Height landmarks for a rotor-to-wing procedure. Read the same landmarks backwards on arrival.

#include <array>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>

namespace aerodt::solutions::aam::aircraft_analysis {

enum class Procedure {
  kLevel,              // T1
  kClimbing,           // T2
  kDescending,         // T3
  kRotorClimb,         // T4
  kWingClimb,          // T5
};

// The height a landmark lies at: the plan's transition (or arrival) height, the end of the climb
// on the rotors, the cruise height, or that much above or below it as the plan's height change.
enum class Landmark { kLow, kRotor, kCruise, kAbove, kBelow };

// The landmarks in flight order: established hover, start of nacelle travel, end of nacelle
// travel. The wing segment joins wing_entry to the operator's cruise altitude.
struct ProcedureLevels {
  double hover_m{};
  double rotor_end_m{};
  double wing_entry_m{};
};

struct ProcedureDescription {
  Procedure procedure{};
  std::string_view id;
  std::string_view name;
  std::string_view name_en;
  std::string_view reverse_name;  // flown backwards, on arrival
  std::array<Landmark, 3> levels{};
  std::string_view tip;
  std::string_view reverse_tip;
};

// T1 to T5, in the order they are offered.
[[nodiscard]] std::span<const ProcedureDescription> Procedures();

// The departure's and the arrival's procedure of a plan, each an id of Procedures() or "custom"
// (heights set by hand). The arrival "mirror" reads the departure's landmarks backwards.
[[nodiscard]] std::pair<std::string, std::string> ProcedureIds(std::string departure = "custom",
                                                               const std::string& arrival = "mirror");

// The heights of a procedure between a low height and the cruise height.
[[nodiscard]] ProcedureLevels LevelsOf(Procedure procedure, double low_m, double cruise_m, double change_m);
// Nothing for "custom". Throws records::MissingField for a name that is none.
[[nodiscard]] std::optional<ProcedureLevels> LevelsOf(std::string_view id, double low_m, double cruise_m, double change_m);

// The height asked for at a share of the nacelle travel, leaving and reaching the ends smoothly.
[[nodiscard]] double TiltHeight(double start_m, double end_m, double progress);

}  // namespace aerodt::solutions::aam::aircraft_analysis
