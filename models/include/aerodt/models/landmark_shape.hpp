#pragma once

// Landmarks of the flying places whose true shape matters: a drone may pass under their arches and between their floats, where
// the outline and height of the building register would stop it.
//
// Positions are metres north and east of the origin of the flying place, heights are metres from the foot of the landmark.

#include <optional>
#include <string>
#include <utility>

namespace aerodt::models {

struct PlanBounds {
  double south_m{};
  double north_m{};
  double west_m{};
  double east_m{};
};

class LandmarkShape {
 public:
  LandmarkShape(std::string name, double north_m, double east_m, double height_m)
      : name_(std::move(name)), north_m_(north_m), east_m_(east_m), height_m_(height_m) {}
  virtual ~LandmarkShape() = default;

  [[nodiscard]] const std::string& Name() const { return name_; }
  [[nodiscard]] double NorthM() const { return north_m_; }
  [[nodiscard]] double EastM() const { return east_m_; }
  [[nodiscard]] double HeightM() const { return height_m_; }

  // Contact with a rotor disc (bottom and top the same) or with a vertical climb from bottom to top.
  [[nodiscard]] virtual bool Touches(double north_m, double east_m, double bottom_m, double top_m, double radius_m) const = 0;

  // The ground it covers, for a landmark that reaches beyond its outline in the building register.
  [[nodiscard]] virtual std::optional<PlanBounds> Bounds() const { return std::nullopt; }

 protected:
  LandmarkShape(const LandmarkShape&) = default;
  LandmarkShape(LandmarkShape&&) = default;
  LandmarkShape& operator=(const LandmarkShape&) = default;
  LandmarkShape& operator=(LandmarkShape&&) = default;

 private:
  std::string name_;
  double north_m_;
  double east_m_;
  double height_m_;
};

}  // namespace aerodt::models
