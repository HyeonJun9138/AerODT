#pragma once

// A KP-2 aircraft as its plant, its electric drive and its controller see it, and the tables its data files hold.
//
// Reading the files stays with the loader of each delivery (models/vdt_kp2.py for the JSBSim packages). What a loader has
// read becomes one `Kp2AircraftModel`, shared by everything that flies the aircraft and never changed afterwards.

#include <array>
#include <cstddef>
#include <memory>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

// The value between two limits. One that is not a number becomes the lower limit.
[[nodiscard]] constexpr double Limit(double value, double low, double high) {
  return foundation::numeric::MaxOf(low, foundation::numeric::MinOf(value, high));
}

// Between which two ticks of an ascending grid a value lies, and how far along from the first (0) to the second (1).
// Beyond the ends it stays at the end.
struct GridInterval {
  std::size_t first{};
  double fraction{};
};

// Throws std::out_of_range for a grid of fewer than two ticks, numeric::ZeroDivision between two equal ones.
[[nodiscard]] GridInterval Bracket(std::span<const double> grid, double value);

// A coefficient over one variable (`row`) or two (`row`, `column`).
class CoefficientTable {
 public:
  virtual ~CoefficientTable() = default;
  [[nodiscard]] virtual double At(double row, double column = 0.0) const = 0;

 protected:
  CoefficientTable() = default;
  CoefficientTable(const CoefficientTable&) = default;
  CoefficientTable& operator=(const CoefficientTable&) = default;
};

// A table of a JSBSim file: straight lines between its rows and between its columns, the edge value beyond them.
class BlendTable final : public CoefficientTable {
 public:
  // The rows as the file has them. Each begins with its place on the grid. The first one is the column axis when it is not
  // as long as the second one; without a column axis the table has one variable, and its first value counts.
  // Throws std::out_of_range for fewer than two rows, std::invalid_argument for rows of different lengths.
  explicit BlendTable(const std::vector<std::vector<double>>& rows);

  // Throws like `Bracket` when an axis is too short to look something up, and std::out_of_range for a missing column.
  [[nodiscard]] double At(double row, double column = 0.0) const override;

  [[nodiscard]] const std::vector<double>& Rows() const { return rows_; }
  [[nodiscard]] const std::vector<double>& Columns() const { return columns_; }  // empty: a table of one variable
  [[nodiscard]] std::span<const double> ValuesOf(std::size_t row) const { return {values_.data() + row * width_, width_}; }

 private:
  std::vector<double> rows_;
  std::vector<double> columns_;
  std::vector<double> values_;  // row after row
  std::size_t width_{0};
};

// The control surfaces in the order of the controller's commands: the ailerons as one, then each ruddervator.
enum class ControlSurface : std::size_t { kAileron, kLeftRuddervator, kRightRuddervator };
inline constexpr std::size_t kControlSurfaceCount = 3;
// The six coefficients in the order the control allocation lists them: CD, CS, CL, Cl, Cm, Cn.
enum class AeroAxis : std::size_t { kDrag, kSide, kLift, kRoll, kPitch, kYaw };
inline constexpr std::size_t kAeroAxisCount = 6;

// An angle or a rate for each front nacelle.
struct NacelleValues {
  double left{};
  double right{};
};

// Where the parts are as a package gives them: metres in structural axes (x aft, y right, z up).
struct PartStations {
  foundation::math::Vector3 centre_of_gravity;
  std::vector<foundation::math::Vector3> rotor_hubs;
  std::vector<foundation::math::Vector3> wheels;
};

struct Kp2AircraftModel {
  using Table = std::shared_ptr<const CoefficientTable>;
  using AxisTables = std::array<Table, kAeroAxisCount>;
  using AxisSlopes = std::array<double, kAeroAxisCount>;

  double mass_kg{};
  double wing_area_m2{};
  double span_m{};
  double chord_m{};

  // From the centre of gravity to each hub in body axes (forward, right, down), and the sign of the yaw that the reaction
  // torque of the upright rotor gives. Front right, rear left, front left, rear right.
  std::vector<foundation::math::Vector3> rotor_arms_m;
  std::vector<int> rotor_senses;
  double clearance_m{};    // of the centre of gravity above the lowest wheel
  double gear_friction{};  // the smallest static coefficient of its wheels

  AxisTables airframe;                                   // over incidence and sideslip in degrees
  std::array<AxisTables, kControlSurfaceCount> surface;  // added by a surface, over its deflection in degrees; may be empty
  std::array<double, kControlSurfaceCount> surface_limits_deg{};  // travel to either side

  int blades{};
  double rotor_diameter_m{};
  double gear_ratio{1.0};  // motor over propeller speed
  double propeller_inertia_kgm2{};
  double blade_min_deg{};
  double blade_max_deg{};
  Table thrust_coefficient;  // over advance ratio and blade angle
  Table power_coefficient;
  double hover_rps{};  // of a rotor that carries a quarter of the weight at sea level, blades at their lowest angle
  double motor_rpm_limit{};
  double battery_capacity_ah{};

  // Puts a table where its name in the files says: "CL" is the airframe's, "CL_lrv" what a surface adds. A coefficient the
  // controller does not know is left out.
  void SetTable(std::string_view name, Table table);
  // Fills in what follows from the rest: the arms, the clearance and the hover speed. Throws std::invalid_argument for an
  // aircraft without wheels, and like `HoverSpeedRps`.
  void Complete(const PartStations& stations);

  // d(coefficient)/d(normalised deflection) at neutral, for each surface. Zero where a surface has no table.
  [[nodiscard]] std::array<AxisSlopes, kControlSurfaceCount> SurfaceSlopes() const;
};

// Structural axes (x aft, y right, z up) to the arm from the centre of gravity in body axes (x forward, y right, z down).
[[nodiscard]] constexpr foundation::math::Vector3 ArmFromStation(const foundation::math::Vector3& centre_of_gravity,
                                                                 const foundation::math::Vector3& station) {
  return {centre_of_gravity.x - station.x, station.y - centre_of_gravity.y, centre_of_gravity.z - station.z};
}

// Turns per second at which each of four rotors carries a quarter of the weight at sea level. Throws numeric::ZeroDivision
// for a propeller without thrust, std::invalid_argument for one that pulls the other way.
[[nodiscard]] double HoverSpeedRps(double mass_kg, double diameter_m, double static_thrust_coefficient);

}  // namespace aerodt::models
