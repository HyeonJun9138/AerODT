#include "aerodt/solutions/aam/aircraft_analysis/transition_procedures.hpp"

#include <algorithm>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::MinOf;

constexpr std::array<ProcedureDescription, 5> kProcedures{{
    {Procedure::kLevel, "T1", "고도 유지", "Level", "수평 역천이",
     {Landmark::kCruise, Landmark::kCruise, Landmark::kCruise},
     "순항 고도에서 수평 천이", "순항 고도에서 수평 역천이 후 로터로 하강"},
    {Procedure::kClimbing, "T2", "천이 중 상승", "Climbing conversion", "고정익 상승 후 하강 역천이",
     {Landmark::kCruise, Landmark::kCruise, Landmark::kAbove},
     "순항 고도에서 상승 천이 후 고정익으로 순항 고도까지 하강", "고정익으로 먼저 상승한 뒤 역천이하며 순항 고도로 하강"},
    {Procedure::kDescending, "T3", "천이 중 하강", "Descending conversion", "고정익 하강 후 상승 역천이",
     {Landmark::kCruise, Landmark::kCruise, Landmark::kBelow},
     "순항 고도에서 하강 천이 후 고정익으로 순항 고도까지 상승", "고정익으로 먼저 하강한 뒤 역천이하며 순항 고도로 상승"},
    {Procedure::kRotorClimb, "T4", "로터 전진 상승 후 상승 천이", "Rotor climb into conversion", "하강 역천이 후 로터 전진 하강",
     {Landmark::kLow, Landmark::kRotor, Landmark::kCruise},
     "이륙 고도에서 로터로 전진 상승하고 천이하며 순항 고도에 도달", "순항 고도에서 하강 역천이 후 로터로 전진 하강해 도착 호버"},
    {Procedure::kWingClimb, "T5", "천이 후 고정익 상승", "Wing climb after conversion", "고정익 하강 후 수평 역천이",
     {Landmark::kLow, Landmark::kLow, Landmark::kLow},
     "이륙 고도에서 수평 천이 후 고정익으로 순항 고도까지 상승", "고정익으로 도착 고도까지 하강 후 수평 역천이"},
}};

}  // namespace

std::span<const ProcedureDescription> Procedures() { return kProcedures; }

std::pair<std::string, std::string> ProcedureIds(std::string departure, const std::string& arrival) {
  std::string flown = arrival == "mirror" ? departure : arrival;
  return {std::move(departure), std::move(flown)};
}

ProcedureLevels LevelsOf(Procedure procedure, double low_m, double cruise_m, double change_m) {
  const auto height = [&](Landmark landmark) {
    switch (landmark) {
      case Landmark::kLow: return low_m;
      // T4 leaves the selected height change for the tilt, and at least half the rise for rotor travel.
      case Landmark::kRotor: return cruise_m - MinOf(change_m, (cruise_m - low_m) / 2);
      case Landmark::kCruise: return cruise_m;
      case Landmark::kAbove: return cruise_m + change_m;
      case Landmark::kBelow: return cruise_m - change_m;
    }
    return cruise_m;
  };
  const auto& [hover, rotor_end, wing_entry] = kProcedures[static_cast<std::size_t>(procedure)].levels;
  return {height(hover), height(rotor_end), height(wing_entry)};
}

std::optional<ProcedureLevels> LevelsOf(std::string_view id, double low_m, double cruise_m, double change_m) {
  if (id == "custom") return std::nullopt;
  const auto found = std::find_if(kProcedures.begin(), kProcedures.end(), [&](const auto& entry) { return entry.id == id; });
  if (found == kProcedures.end()) throw foundation::records::MissingField(std::string(id));
  return LevelsOf(found->procedure, low_m, cruise_m, change_m);
}

double TiltHeight(double start_m, double end_m, double progress) {
  const double p = ClampOf(progress, 0.0, 1.0);
  return start_m + (end_m - start_m) * p * p * (3 - 2 * p);
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
