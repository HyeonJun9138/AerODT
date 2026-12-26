#pragma once

// What the air does to the airframe of the VDT delivery (vendor/dynamic/physic/aerodynamic.py).
//
// Six coefficients, each a sum of three parts:
//   airframe    a table over angle of attack and sideslip, all around the aircraft
//   surfaces    what the aileron and the two ruddervators add, tables over their deflection
//   rates       fixed derivatives times the body rates, made dimensionless with span or chord over twice the airspeed
// They hold in stability axes at the aerodynamic reference point. Force and moment come out in body axes about the centre of
// gravity of the database, also for an aircraft whose centre of gravity has been moved since: so does the delivery.

#include <array>
#include <cstddef>
#include <filesystem>
#include <optional>
#include <string_view>
#include <vector>

#include "aerodt/engine/dynamics/vdt/vdt_lookup_table.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_mass_and_loads.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::dynamics::vdt {

// One value for each coefficient, by models::AeroAxis.
using AeroCoefficients = std::array<double, models::kAeroAxisCount>;
// Degrees for each control surface, by models::ControlSurface.
using SurfaceAngles = std::array<double, models::kControlSurfaceCount>;

struct WingDimensions {
  double area_m2{};
  double span_m{};
  double chord_m{};
};

// The aircraft in the air around it.
struct Airflow {
  double airspeed_mps{};
  double alpha_deg{};
  double beta_deg{};
  double dynamic_pressure_pa{};
  foundation::math::Vector3 rates;  // roll, pitch, yaw rate, dimensionless
};

// Where the rates about the body axes pass over into those about the stability axes.
//
// The delivery turns the moments from stability to body axes, but gives its derivatives the rates about the body axes. With the
// air from behind that makes a feedback out of the damping of roll and yaw. AerODT keeps the rates as they are up to an angle
// of attack of `low_deg`, turns them into stability axes from `high_deg` on, and blends in between.
struct RateAxisBlend {
  double low_deg{};
  double high_deg{};
};

class Aerodynamics {
 public:
  // What a surface adds to one coefficient.
  struct SurfaceTable {
    models::ControlSurface surface{};
    LookupTable table;
  };

  // From the database of an aircraft: 1_configuration.csv, 1_geometry.csv, and aero_clean.csv, aero_control.csv and
  // aero_dynamic.csv in its folder `aero`, of which each may be missing and then adds nothing. Throws std::runtime_error
  // without one of the first two, and MissingField or std::invalid_argument for a file without a column or a row it needs
  // or with a text where a number belongs.
  [[nodiscard]] static Aerodynamics Read(const std::filesystem::path& folder);

  // `air_velocity_body_mps` is that of the aircraft through the air. Without a blend the derivatives see the rates about the
  // body axes at every angle, as in the delivery.
  [[nodiscard]] Airflow FlowAt(const foundation::math::Vector3& air_velocity_body_mps,
                               const foundation::math::Vector3& rates_radps, double air_density_kg_m3,
                               const std::optional<RateAxisBlend>& blend = std::nullopt) const;
  [[nodiscard]] AeroCoefficients SurfaceIncrements(const SurfaceAngles& deflections_deg) const;
  // `increments` are those of the surfaces.
  [[nodiscard]] AeroCoefficients CoefficientsIn(const Airflow& flow, const AeroCoefficients& increments) const;
  [[nodiscard]] BodyLoads LoadsIn(const Airflow& flow, const AeroCoefficients& increments) const;

  [[nodiscard]] const WingDimensions& Wing() const { return wing_; }
  // Over angle of attack and sideslip in degrees.
  [[nodiscard]] const LookupTable& AirframeTable(models::AeroAxis axis) const {
    return airframe_[static_cast<std::size_t>(axis)];
  }
  // In the order of the file.
  [[nodiscard]] const std::vector<SurfaceTable>& SurfaceTables(models::AeroAxis axis) const {
    return surfaces_[static_cast<std::size_t>(axis)];
  }

 private:
  Aerodynamics() = default;
  void ReadConfiguration(std::string_view text);
  void ReadGeometry(std::string_view text);
  void ReadAirframe(std::string_view text);
  void ReadSurfaces(std::string_view text);
  void ReadRateDerivatives(std::string_view text);

  WingDimensions wing_;
  foundation::math::Vector3 reference_point_body_m_;  // from the centre of gravity
  std::array<LookupTable, models::kAeroAxisCount> airframe_;
  std::array<std::vector<SurfaceTable>, models::kAeroAxisCount> surfaces_;
  std::array<foundation::math::Vector3, models::kAeroAxisCount> rate_derivatives_;  // for roll, pitch and yaw rate
};

}  // namespace aerodt::engine::dynamics::vdt
