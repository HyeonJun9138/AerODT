#pragma once

// The flight a controller tuning is judged by: the same steps for every candidate, measured the same way.
//
//   const CourseResult flown = FlyCourse(kp2, {{true, true, false, false}}, preset);
//   const double cost = CourseCost(flown.figures, untuned.figures);
//
// One flight goes through the parts chosen for the tuning and asks the controller for steps it must follow: a climb rate, a
// speed, a turn. Measured is how far the aircraft was from what was asked, and how much it shook on the way. The commands are
// the controller's own inputs, given to the aircraft directly, with no mission and no pilot shaping between.

#include <array>
#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/runtime/flown_kp2.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

inline constexpr double kCourseStepS = 0.04;
// A flight that failed, or one that has nothing to compare.
inline constexpr double kFailedCourseCost = 50.0;

enum class CourseSegment { kHover, kTransition, kCruise, kReconversion };
inline constexpr std::size_t kCourseSegments = 4;
[[nodiscard]] std::string_view NameOf(CourseSegment segment);  // "reconversion"
using ChosenSegments = std::array<bool, kCourseSegments>;      // by CourseSegment

struct CourseFigure {
  std::string name;  // "hover_climb_iae": its end says its unit
  double value{};
};
struct CourseResult {
  std::vector<CourseFigure> figures;  // in the order measured; a failed flight keeps what it has
  std::optional<std::string> failed;  // "climb", "conversion", "reconversion", "attitude", "ground", "diverged"
  double sim_s{};
};

// Flies the chosen parts, with a candidate tuning if one is given. Throws std::invalid_argument for a preset the control law
// refuses.
[[nodiscard]] CourseResult FlyCourse(engine::runtime::FlownKp2& aircraft, const ChosenSegments& segments,
                                     const foundation::records::Json& preset = {});

// The least a figure counts as when a candidate's is divided by the untuned controller's: the noise floor of its unit.
[[nodiscard]] double FloorOf(std::string_view figure);
// How a candidate did against the untuned controller, 1 being the same.
[[nodiscard]] double CourseCost(std::span<const CourseFigure> figures, std::span<const CourseFigure> baseline);

}  // namespace aerodt::solutions::aam::aircraft_analysis
