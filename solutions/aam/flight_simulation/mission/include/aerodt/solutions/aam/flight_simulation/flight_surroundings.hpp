#pragma once

// What lies beyond a flying field for an ordinary free flight, from maps on this computer: the ground outside the survey of
// the field and the roofs a return has to pass over. And the landmarks on a field whose true shape is known.

#include <cstddef>
#include <functional>
#include <optional>
#include <vector>

#include "aerodt/models/landmark_shape.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_records.hpp"

namespace aerodt::solutions::aam::flight_simulation {

class FlightSurroundings {
 public:
  // Height of the ground above the sea. Nothing where the map has none.
  using ElevationSource = std::function<std::optional<double>(double longitude_deg, double latitude_deg)>;
  // Height above its ground of the tallest roof within reach. Nothing where there is none.
  using RoofSource = std::function<std::optional<double>(double latitude_deg, double longitude_deg, double reach_m)>;

  // Either source may be missing. The site has to name its range and the height of its pad above the sea.
  FlightSurroundings(const FlightSite& site, ElevationSource elevation_msl_m, RoofSource roof_agl_m);

  // The field ends here; its own records count inside.
  [[nodiscard]] double RadiusM() const { return radius_m_; }
  // Metres the ground stands above the level of the pad. Nothing inside the field and where the map ends.
  [[nodiscard]] std::optional<double> Rise(double north_m, double east_m) const;
  // Metres of the tallest roof within reach, 0 when there is none and inside the field.
  [[nodiscard]] double Roof(double north_m, double east_m, double reach_m) const;

 private:
  ElevationSource elevation_msl_m_;
  RoofSource roof_agl_m_;
  double radius_m_;
  bool gridded_;  // the field has a survey of its ground that ends at its edge
  double pad_msl_m_;
  double latitude_deg_;
  double longitude_deg_;
  // Degrees a metre, as in the survey of the field.
  double latitude_per_m_;
  double longitude_per_m_;
};

// A building of the register that stands for a landmark.
struct Landmark {
  std::size_t building{};
  const models::LandmarkShape* shape{};
};

// Each landmark with the first building of the register around its middle, whatever the order of the register.
[[nodiscard]] std::vector<Landmark> LandmarksOf(const FlightSite& site);

}  // namespace aerodt::solutions::aam::flight_simulation
