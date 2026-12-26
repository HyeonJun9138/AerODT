#pragma once

// An electric aircraft somebody draws in the flight lab: the rules it is held to, and what follows from its numbers.
//
// SI units. Geometry in forward, right, up about the body midpoint.
//
//   const ElectricDesign design = family.Checked(drawn);  // std::invalid_argument says what is wrong with it
//   const DesignReport report = ReportOf(design);         // motors, coefficients, power, range, warnings
//
// A search that changes numbers copies a design, changes the copy and has it checked again: a refusal means that this
// one does not count.

#include <array>
#include <cstddef>
#include <limits>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/math/vector3.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models::electric_lab {

inline constexpr double kGravityMps2 = 9.80665;
inline constexpr double kSeaLevelDensity = 1.225;  // kg/m3

// What turns on an airframe: `lift_count` rotors carry it in hover, the first `tilt_count` of them tilt forward, and a
// pusher is one more fixed propeller at the tail.
struct DriveLayout {
  int lift_count{};
  int tilt_count{};
  bool pusher{};
};

// The program's own aircraft whose mesh and motor places a design can take (library_layout.hpp).
enum class LibraryShell { kKp2a, kKp2aSkid, kKp2c, kCamera, kCompact, kHex };

// Optional visual donors for the editable model. Neither the motor layout nor a mesh path can be supplied through the
// component selectors.
inline constexpr std::array<std::string_view, 5> kBodyStyles{"kp2a", "kp2a_skid", "urban", "cruise", "tilt"};
inline constexpr std::array<std::string_view, 4> kBladeSets{"kp2a", "kp2c", "urban", "tilt"};

// What a vortex lattice (AVL) finds for the wing, the tail and the body of a design, trimmed at its cruise speed, in the
// terms and signs of AVL: stability axes, per radian, rates as pb/2V, qc/2V and rb/2V, moments about the centre of gravity.
struct LatticeSolution {
  double alpha_deg{};
  double lift{};  // lift coefficient, that of the deflected elevator included
  double elevator_deg{};
  double lift_slope{};
  double span_efficiency{};
  double pitch_by_alpha{};
  double side_by_slip{};
  double roll_by_slip{};
  double yaw_by_slip{};
  double roll_by_roll{};
  double yaw_by_roll{};
  double pitch_by_pitch{};
  double roll_by_yaw{};
  double yaw_by_yaw{};
  double roll_by_aileron{};  // the last three per degree
  double pitch_by_elevator{};
  double yaw_by_rudder{};

  // std::invalid_argument when a number is none or no wing could have it.
  [[nodiscard]] static LatticeSolution FromRecord(const foundation::records::Json& record);
};

struct ElectricDesign {
  std::string name;
  std::string airframe;  // as family.json calls it; `drives` says the same in numbers
  std::string skin;      // #rrggbb
  std::string accent;

  double fin_ratio{};
  double dihedral_deg{};
  int seats{};
  double mtow_kg{};
  double length_m{};
  double width_m{};
  double span_m{};
  double area_m2{};  // of the wing, 0 without one
  double diameter_m{};
  double motor_kw{};
  double battery_kwh{};
  double cruise_mps{};
  double wing_pct{};     // where the wing sits, per cent of the length from the nose
  double wing_height{};  // share of the body height from the keel
  double sweep_deg{};
  double tail_ratio{};
  double cg_pct{};
  double incidence_deg{};
  double response{};  // the last four are the controller's
  double damping{};
  double velocity_gain{};
  double tilt_rate{};  // degrees a second

  std::optional<LibraryShell> shell{};
  std::string body_style{};  // empty when none was chosen, as the next one
  std::string blade_set{};
  DriveLayout drives{};
  // Takes the place of the formulas for the wing and tail when somebody has worked it out for exactly this shape. It is no
  // number of the design: DesignFamily::Checked and ToRecord leave it out.
  std::optional<LatticeSolution> lattice{};

  // As it is saved with an account and shown to its designer.
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Who reads a number of a design. One that was saved before a number existed still answers whoever does not read it.
enum class NumberFor { kEveryAircraft, kWing, kController };

struct DesignNumber {
  std::string_view name;  // in the record of a design and in family.json
  NumberFor read_by{};
  double ElectricDesign::* field{};  // nothing for the seats, the one whole number
};
// All of them, in the order of a record.
[[nodiscard]] std::span<const DesignNumber> DesignNumbers();

// A design as it was handed in. Only the wording of the first four has been looked at.
struct DrawnDesign {
  std::string name;
  std::string airframe;
  std::string skin;
  std::string accent;
  std::vector<double> numbers{};       // in the order of DesignNumbers(); NaN for one that is missing or no number
  std::optional<std::string> shell{};  // whatever was chosen, nothing when nothing was
  std::optional<std::string> body_style{};
  std::optional<std::string> blade_set{};
};

// The rules of family.json: which airframes there are, and between which limits each number of a design lies.
class DesignFamily {
 public:
  struct Limits {
    std::size_t number{};  // place in DesignNumbers()
    double low{};
    double high{};
    std::string refusal;  // what the designer reads when a value is outside

    // The value as a design keeps it: rounded to six decimals. Throws std::invalid_argument when it is outside.
    [[nodiscard]] double Checked(double value) const;
  };

  explicit DesignFamily(const foundation::records::Json& record);

  [[nodiscard]] const DriveLayout& LayoutOf(std::string_view airframe) const;  // MissingField for one it does not have
  [[nodiscard]] const Limits& LimitsOf(std::string_view number) const;

  [[nodiscard]] ElectricDesign Checked(const DrawnDesign& drawn) const;
  [[nodiscard]] ElectricDesign Checked(const ElectricDesign& changed) const;

 private:
  std::vector<std::pair<std::string, DriveLayout>> layouts_;
  std::vector<Limits> limits_;  // in the order they are looked at
};

struct DesignMotor {
  double x_m{};
  double y_m{};
  double z_m{};
  int spin{};  // 1 or -1
  bool tilt{};
  bool pusher{};
  std::optional<double> shaft_x_m{};  // from the pivot forward to the shaft, KP-2 shells only
  double disk_up_m{};                 // from the pivot up to the propeller disk
};

struct DesignGeometry {
  std::vector<DesignMotor> motors{};  // the lift rotors, those that tilt first, then the pusher
  int lift_count{};
  int tilt_count{};
  bool pusher{};
  bool wing{};
  double height_m{};
  double cg_m{};
  double wing_z_m{};
  double wing_x_m{};
  double arm_m{};       // from the centre of gravity forward to the wing
  double tail_arm_m{};  // and back to the tail
  double chord_m{};
  foundation::math::Vector3 inertia_kgm2{};  // roll, pitch, yaw about the centre of gravity
  double clearance_m{};                      // from the body midpoint down to the skids or wheels
  double span_m{};
  double extent_m{};

  [[nodiscard]] static DesignGeometry FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Of the wing and tail; all zero without a wing.
struct DesignCoefficients {
  double aspect_ratio{};
  double lift_slope{};  // per radian
  double zero_lift_drag{};
  double induced_drag{};  // drag coefficient per lift coefficient squared
  double static_margin{};
  double max_lift{};
  double lift_at_zero_alpha{};

  [[nodiscard]] static DesignCoefficients FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Side force and moments of wing and tail, and the most their surfaces give; all zero without a wing. Coefficients in body
// axes (forward, right, down), moments about the centre of gravity, angles in radians, rates as pb/2V, qc/2V and rb/2V.
struct DesignDerivatives {
  double side_force{};          // against the sideslip
  double roll_damping{};        // against the roll
  double dihedral_effect{};     // roll away from the sideslip
  double roll_by_yaw{};         // roll with the yaw rate
  double pitch_at_zero_lift{};  // with the elevator neutral
  double pitch_damping{};       // against the pitch rate
  double yaw_scale{};           // of the next two
  double yaw_stiffness{};       // yaw into the sideslip
  double yaw_damping{};         // against the yaw rate
  double yaw_by_roll{};         // yaw with the roll rate
  double roll_control{};        // the most the ailerons give
  double pitch_control_m{};     // the most the elevator gives, times the chord
  double yaw_control{};         // the most the rudder gives
};

// What one drive can do.
struct PowerLimits {
  double disk_area_m2{};
  double figure_of_merit{};
  double efficiency{};
  double thrust_n{};
  double watts{};

  [[nodiscard]] static PowerLimits FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// In the order they are told.
enum class DesignWarning { kRotors, kBody, kLoading, kSeats, kHover, kWing, kStall, kTrim, kPower };
[[nodiscard]] std::string_view NameOf(DesignWarning warning);
[[nodiscard]] DesignWarning DesignWarningNamed(std::string_view name);  // std::invalid_argument for any other

// What the parts weigh by rule of thumb.
struct MassBudget {
  double battery_kg{};
  int occupants_kg{};
  double drives_kg{};
  double structure_kg{};
};

// Flight on the wing at the cruise speed.
struct WingborneFlight {
  double stall_mps{};
  double lift_coefficient{};
  double glide_ratio{};
  double trim_alpha_deg{};
};

struct DesignReport {
  DesignGeometry geometry{};
  DesignCoefficients coefficients{};
  DesignDerivatives derivatives{};  // not in the record: whoever reads one asks DerivativesOf again
  double rho_kgpm3{};
  double hover_kw{};
  double hover_min{};
  double thrust_weight{};
  double disk_loading_npm2{};
  double cruise_kw{};
  double range_km{};
  std::optional<WingborneFlight> wingborne{};  // nothing without a wing
  MassBudget mass_budget{};
  double headroom_kg{};
  double oei_ratio{};  // thrust to weight with one engine inoperative
  double drag_area_m2{};
  double gap_m{};  // between the nearest two rotor disks
  std::vector<DesignWarning> warnings{};
  bool ready{};  // every warning but the one about trim keeps an aircraft on the ground

  [[nodiscard]] static DesignReport FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Steady and level after the transition; an aircraft without a wing is carried by its rotors.
struct LevelFlight {
  double lift_coefficient{};  // 0 without a wing
  double drag_n{};
  double power_kw{};
};
// Of the report: geometry, coefficients, rho_kgpm3, hover_kw and drag_area_m2.
[[nodiscard]] LevelFlight LevelFlightOf(const ElectricDesign& design, const DesignReport& report, double speed_mps);

[[nodiscard]] double AirDensity(double altitude_m = 0.0, double temperature_c = 15.0);
[[nodiscard]] DesignGeometry GeometryOf(const ElectricDesign& design);
[[nodiscard]] DesignCoefficients CoefficientsOf(const ElectricDesign& design, const DesignGeometry& geometry);
[[nodiscard]] DesignDerivatives DerivativesOf(const ElectricDesign& design, const DesignGeometry& geometry);
[[nodiscard]] PowerLimits PowerLimitsOf(const ElectricDesign& design, double rho_kgpm3);
[[nodiscard]] DesignReport ReportOf(const ElectricDesign& design, double rho_kgpm3 = kSeaLevelDensity);

}  // namespace aerodt::models::electric_lab
