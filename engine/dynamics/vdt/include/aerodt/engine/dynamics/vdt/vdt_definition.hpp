#pragma once

// An aircraft of the VDT delivery as AerODT's control law reads an aircraft definition.
//
// `models/vdt_kp2.py` reads the JSBSim files of the earlier delivery. This takes the same quantities from the database the
// plant flies, and the centre of gravity it flies with, so the law sees the aircraft it is flying: mass, wing, rotor arms and
// turning senses, aerodynamic tables, propeller tables and blade range.

#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "aerodt/engine/control/vdt_controller.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_lookup_table.hpp"
#include "aerodt/engine/dynamics/vdt/vdt_plant.hpp"
#include "aerodt/foundation/math/matrix3.hpp"
#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/models/models_vdt_kp2.hpp"

namespace aerodt::engine::dynamics::vdt {

// A table of the delivery as the law asks for it. One with a single variable takes no notice of the column.
class DeliveredTable final : public models::CoefficientTable {
 public:
  explicit DeliveredTable(LookupTable table) : table_(std::move(table)) {}
  [[nodiscard]] double At(double row, double column = 0.0) const override { return table_.At(row, column); }

 private:
  LookupTable table_;  // shares its nodes with the plant
};

struct DeliveredAircraft : models::Kp2AircraftModel {
  std::string database;  // its name in the delivery: "kp2a_v05"
  foundation::math::Matrix3 inertia_kgm2;

  // The coefficients of the surfaces are given in stability axes about a point of their own.
  foundation::math::Vector3 aero_arm_m;  // from the centre of gravity to that point, in body axes
  // The angles of attack between which the rates, and the authority of the surfaces, pass over into stability axes.
  RateAxisBlend incidence_blend;

  // Of a cell of its battery; zero where the file has none.
  double cell_cutoff_v{};
  double cell_resistance_ohm{};
  double cell_rate_limit{};  // highest current over the capacity (C rate)

  // Throws std::invalid_argument for a surface whose actuator and tables have no common travel, and for a blend that is not
  // an interval between 0 and 90 degrees; MissingField for what the database does not give.
  [[nodiscard]] static DeliveredAircraft Read(const std::filesystem::path& folder, const PlantDatabase& database,
                                              const RateAxisBlend& incidence_blend);

  [[nodiscard]] control::SurfaceProjection Projection() const {
    return {.reference_arm_m = aero_arm_m,
            .span_m = span_m,
            .chord_m = chord_m,
            .incidence_deg = {incidence_blend.low_deg, incidence_blend.high_deg}};
  }
};

// Which aircraft of the delivery flies for one of AerODT: the one with that name, or the newest version of a name that begins
// so. Nothing when there is none.
[[nodiscard]] std::optional<std::string> DeliveredVersion(const std::filesystem::path& databases, std::string_view name);

}  // namespace aerodt::engine::dynamics::vdt
