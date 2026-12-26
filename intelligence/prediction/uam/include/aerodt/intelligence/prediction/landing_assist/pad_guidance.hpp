#pragma once

// The landing judgement drawn from the grid: is the pad clear, how sure, how close is the nearest thing, which way is the
// vehicle drifting, and what to advise.
//
// The pad is clear only when the touchdown area has been seen recently enough nearly everywhere and no obstacle cell is in the
// final approach area. A cell that is only remembered still counts as an obstacle until it is seen clear. This is advice for
// the cabin display; it commands nothing.

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/landing_assist.hpp"
#include "aerodt/intelligence/prediction/landing_assist/observation_grid.hpp"

namespace aerodt::intelligence::prediction::landing_assist {

// The share of the touchdown area that has to be fresh.
inline constexpr double kCoverageClear = 0.95;
// An obstacle not seen again for this long is a memory: it may have gone, it may be there.
inline constexpr double kStaleS = 5.0;

inline constexpr const char* kDegradedText = "먼지와 비로 시야 불량";

enum class PadStatus : std::uint8_t { kClear, kOccupied, kUnconfirmed };
[[nodiscard]] const char* NameOf(PadStatus status);
[[nodiscard]] const char* TextOf(PadStatus status);
// Throws std::invalid_argument for a name that is none of them.
[[nodiscard]] PadStatus PadStatusOf(std::string_view name);

enum class LandingAdvice : std::uint8_t { kApproach, kLand, kHold, kGoAround, kAbort, kLanded };
[[nodiscard]] const char* NameOf(LandingAdvice advice);
[[nodiscard]] const char* TextOf(LandingAdvice advice);

// The cells of the touchdown area (TLOF) and of the final approach area (FATO).
struct PadAreas {
  PadAreas(std::span<const CellCentre> centres, const engine::contracts::PadGeometry& pad);

  CellMask tlof;
  CellMask fato;
};

// Cells whose evidence may count while the sensors look through clutter. `confirmed` are the cells found while the view was
// clear; one not measured now keeps what was found of it before.
[[nodiscard]] CellMask StrongEvidence(std::span<const std::uint8_t> measured, std::span<const float> returns_a_frame,
                                      std::span<const float> persistence, std::span<const float> raised_share,
                                      std::span<const std::uint8_t> confirmed);

struct SensingQuality {
  double clutter{};  // share of the cells round the vehicle whose raised returns do not come back
  bool degraded{};
};
[[nodiscard]] SensingQuality Sensing(std::span<const CellCentre> centres, const engine::contracts::LandingPose& pose,
                                     std::span<const std::uint8_t> measured, std::span<const std::uint8_t> known,
                                     std::span<const float> persistence, std::span<const float> last_elevated);

struct PadView {
  PadStatus status{PadStatus::kUnconfirmed};
  double coverage{};  // share of the touchdown area that is fresh
  std::int64_t occupied_cells{};
};
// `strong` (when the sensors are looking through clutter, else null) marks the cells whose evidence may count. `age` is how
// long ago each cell was last seen, empty when that is not to be asked: an obstacle remembered from longer ago than kStaleS
// says neither "obstacle" nor "clear" (measured 2026-11-23: with the belly camera out nothing looks at the pad again, and a
// cell wrongly found from afar read "obstacle on the pad" to the ground).
[[nodiscard]] PadView ViewOfPad(const PadAreas& areas, std::span<const float> probability, std::span<const std::uint8_t> fresh,
                                std::span<const std::uint8_t> seen, double threshold = 0.5, const CellMask* strong = nullptr,
                                std::span<const double> age = {});

// Steadies the pad's status across frames, as a perception output should be.
//
// An obstacle is reported once the evidence is there in `rise` of the last `window` frames, and withdrawn only after `fall`
// frames in a row without it. A pad not seen well enough is never "clear", whatever the history says.
class PadStatusFilter {
 public:
  explicit PadStatusFilter(int rise = 2, int window = 3, int fall = 3) : rise_(rise), window_(window), fall_(fall) {}

  PadStatus Update(PadStatus raw);

 private:
  int rise_;
  int window_;
  int fall_;
  std::vector<bool> evidence_;
  int quiet_{0};
  bool occupied_{false};
};

// The nearest obstacle to the rotor envelope and the cell it is in.
struct Clearance {
  double distance_m{};
  double x{};
  double y{};
  double top_m{};
};
[[nodiscard]] std::optional<Clearance> ClearanceOf(const engine::contracts::LandingPose& pose,
                                                   std::span<const CellCentre> centres, std::span<const float> probability,
                                                   std::span<const float> heights, std::span<const std::uint8_t> seen,
                                                   double envelope_m, double threshold = 0.5);

// Where the vehicle would touch down at its present drift, and its offset from the pad in its own frame.
struct Drift {
  double touchdown_x{};
  double touchdown_y{};
  double offset_m{};
  double forward_m{};
  double left_m{};
  double speed_mps{};
  std::optional<double> time_to_ground_s;  // while it is falling
};
[[nodiscard]] Drift DriftOf(const engine::contracts::LandingPose& pose);
[[nodiscard]] std::string TextOf(const Drift& drift);

[[nodiscard]] LandingAdvice AdviceFor(engine::contracts::LandingPhase phase, PadStatus status);

}  // namespace aerodt::intelligence::prediction::landing_assist
