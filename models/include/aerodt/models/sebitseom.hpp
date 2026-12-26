#pragma once

// Three floating venues of Banpo Hangang Park. Heights from the official venue schedule.
// https://www.somesevit.co.kr/kr/company/facilities.do
// Plan centres and axes fit the three registered floats. Rings approximate the glazed envelopes.

#include <array>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/models/landmark_shape.hpp"

namespace aerodt::models {

// One of the floats: a platform and a glazed hall whose width changes with the height.
class FloatingIsland final : public LandmarkShape {
 public:
  struct Ring {
    double height_m{};
    double fraction{};  // of the platform's radius
  };

  // `half_length_m` lies along the heading. The profile runs upwards; two rings at one height make a terrace.
  FloatingIsland(std::string name, double north_m, double east_m, double height_m, double heading_deg, double half_length_m,
                 double half_width_m, std::vector<Ring> profile);

  [[nodiscard]] double HeadingDeg() const { return heading_deg_; }
  [[nodiscard]] double HalfLengthM() const { return half_length_m_; }
  [[nodiscard]] double HalfWidthM() const { return half_width_m_; }
  [[nodiscard]] const std::vector<Ring>& Profile() const { return profile_; }

  // The outline of the hall against an ellipse, at this angle from the heading.
  [[nodiscard]] double Scale(double angle_rad) const;

  [[nodiscard]] bool Touches(double north_m, double east_m, double bottom_m, double top_m, double radius_m) const override;
  // The rotated pontoon: it projects outside the older registered outline.
  [[nodiscard]] std::optional<PlanBounds> Bounds() const override;

 private:
  double heading_deg_;
  double cosine_;
  double sine_;
  double half_length_m_;
  double half_width_m_;
  std::vector<Ring> profile_;
  bool lobed_;  // the hall of 가빛 has lobes, the other two are ovals
};

[[nodiscard]] const std::array<FloatingIsland, 3>& SebitseomIslands();

}  // namespace aerodt::models
