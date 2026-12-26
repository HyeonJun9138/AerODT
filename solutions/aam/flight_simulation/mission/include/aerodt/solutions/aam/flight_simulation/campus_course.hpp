#pragma once

// A course over the campus: the line a camera drone flies along its streets, in metres north and east of its launch point.
//
//   CampusCourse course{.key = "campus_lakeside", .cruise_height_m = 11, .points = line, .chainage_m = along, ...};
//   CampusCourse low = course;  low.cruise_height_m = 5;   // the same line at another observation level

#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/solutions/aam/flight_simulation/mission_scenarios.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// Where a course ends that is landed by the camera: a circle of the pavement with an H and a V painted in it.
struct CampusLandingSite {
  PlanPoint center;
  double radius_m{};
  // The height of the look at the marks before the descent; the height of the course when none is named.
  std::optional<double> approach_height_m;
  // The course comes in high: its last leg is a glide from the course height down to that look.
  bool high_approach{};
};

struct CampusCourse {
  std::string key;
  double cruise_height_m{};
  std::vector<PlanPoint> points;   // at least two; a course without a landing ends where it begins
  std::vector<double> chainage_m;  // how far along the line each of them is
  double road_reference_m{};       // the length of the surveyed road under it
  bool lakeside{};                 // laps along the lake, with its own road users
  std::optional<CampusLandingSite> landing;

  // The way it sets off.
  [[nodiscard]] double HeadingDeg() const;
  [[nodiscard]] double LengthM() const { return chainage_m.back(); }
};

// How far to the right of the road a course flies at a distance along it; in between it moves over evenly.
struct LateralOffset {
  double along_m{};
  double right_m{};
};
// Moves only the surveyed section of a course across the road, for the line and its new chainage. The offsets lie inside the
// course in order, and the first and the last of them are zero; std::invalid_argument otherwise.
[[nodiscard]] std::pair<std::vector<PlanPoint>, std::vector<double>> ClearanceCourse(std::span<const PlanPoint> points,
                                                                                     std::span<const double> chainage_m,
                                                                                     std::span<const LateralOffset> offsets);

// A mark painted for the camera.
struct LandingMark {
  std::string symbol;  // "H" or "V"
  PlanPoint center;
  double side_m{};
  double heading_deg{};
};
// std::invalid_argument unless the circle lies on one of the paved outlines and holds one H and one V. The outlines and the
// launch point are on the plan of the campus, the circle and its marks relative to the launch point.
void ValidateLandingLayout(const CampusLandingSite& site, std::span<const LandingMark> marks,
                           std::span<const std::vector<PlanPoint>> paved, PlanPoint launch);

}  // namespace aerodt::solutions::aam::flight_simulation
