#pragma once

// Fixed-pitch rotors and their motors. Every function answers for one rotor; the caller goes over the aircraft's rotors.
//
// A rotor is a uniform-inflow blade element with axial momentum theory. What changes its thrust at a given speed is
// the air coming through the disc along its axis (climb, descent, the tilt of the disc in forward flight, the hub's
// motion as the body turns): air from above lowers the blade angle of attack, air from below raises it. Air sliding
// across the disc only adds the classical edgewise terms, small at these advance ratios: the blade sees a little more
// dynamic pressure (thrust term 1/3 + mu^2/2) and a little more profile drag (power term 1 + 4.65 mu^2). Translational
// lift, edgewise air lowering the induced inflow, is left out: the rotors of a dense array ingest each other's wakes in
// forward flight and keep little of it, and leaving it out errs toward more power.
//
// Dimensional form, per rotor (A disc area, V_t tip speed, V_a axial speed of the hub through the air along the thrust
// axis, V_e edgewise speed, s = solidity * lift slope / 2, theta the blade angle at 75 % radius):
//
//     T / (rho A) = 2 v (V_a + v)                                 axial momentum, v the induced velocity
//     T / (rho A) = s theta (V_t^2 / 3 + V_e^2 / 2) - s/2 V_t (V_a + v)   blade element
//     P = kappa v T + V_a T + rho A sigma Cd0 / 8 V_t (V_t^2 + 4.65 V_e^2)
//
// Both thrust relations together are one quadratic in v, so thrust follows from the speed and the speed for a thrust
// in closed form, with no iteration. Deep descent (the vortex ring) is outside the model: the axial speed is held
// above the descent limit (below the hover induced velocity) before the inflow is solved.

namespace aerodt::engine::dynamics::multirotor {

inline constexpr double kEdgewiseMuCap = 0.4;  // The edgewise terms assume a turning rotor; a stopped one gets none of them.

struct RotorLoad {
  double thrust_n{};
  double torque_nm{};    // at the shaft
  double power_w{};      // at the shaft
  double induced_mps{};  // the air the rotor itself draws through its disc
};

// Identical fixed-pitch rotors.
class RotorSet {
 public:
  struct Properties {
    double diameter_m{};
    double solidity{};
    double lift_slope_per_rad{};
    double pitch_75_rad{};
    double profile_drag{};
    double induced_factor{};
    double descent_limit_mps{};
  };

  RotorSet() = default;
  explicit RotorSet(const Properties& properties);

  // The loads at a rotor speed. `axial_mps` is the speed of the hub through the air along its thrust axis, `edge_mps`
  // the speed of the air across the disc.
  [[nodiscard]] RotorLoad Loads(double speed_radps, double axial_mps, double edge_mps, double density_kgm3) const;
  // The rotor speed (rad/s) that gives `thrust_n` in this flow: the same two relations, solved for the speed.
  [[nodiscard]] double SpeedFor(double thrust_n, double axial_mps, double edge_mps, double density_kgm3) const;

  [[nodiscard]] double Radius() const { return radius_m_; }
  [[nodiscard]] double Area() const { return area_m2_; }
  [[nodiscard]] double LiftFactor() const { return lift_factor_; }
  [[nodiscard]] double Pitch() const { return pitch_75_rad_; }
  [[nodiscard]] double InducedFactor() const { return induced_factor_; }
  [[nodiscard]] double ProfileFactor() const { return profile_factor_; }
  [[nodiscard]] double DescentLimit() const { return descent_limit_mps_; }

 private:
  double radius_m_{};
  double area_m2_{};
  double lift_factor_{};     // s
  double pitch_75_rad_{};    // theta
  double induced_factor_{};  // kappa
  double profile_factor_{};  // sigma Cd0 / 8
  double descent_limit_mps_{};
};

// Direct-drive motors with their controllers, holding each rotor at a commanded speed.
//
// The controller's speed loop is a first-order lag (`time_constant_s`) as long as the torque it asks for is
// within what the motor can give: the peak torque (the controller's current limit), and at high speed what the
// bus voltage leaves past the back EMF. A motor never brakes: below its target a rotor slows on its own drag.
struct MotorSet {
  double rotor_inertia_kgm2{};  // everything that turns with the motor
  double time_constant_s{};
  double torque_constant_nm_per_a{};
  double resistance_ohm{};
  double peak_torque_nm{};
  double modulation{};
  double drag_nm_per_radps{};
  double controller_efficiency{};

  // The most torque a motor can give at its speed and the bus voltage.
  [[nodiscard]] double Available(double speed_radps, double bus_v) const;
  // The highest steady speed: where the aerodynamic torque (`aero_coefficient` * speed^2 in still air) and
  // the motor's own drag meet the motor's torque (current limit or bus voltage, whichever binds).
  [[nodiscard]] double TopSpeed(double bus_v, double aero_coefficient) const;
  // Motor torque: the speed loop's demand within what the motor can give, none if unpowered.
  [[nodiscard]] double Torque(double speed_radps, double target_radps, double aero_torque_nm, double bus_v, bool powered) const;
  // Electrical power a motor draws from the bus (W): shaft power, copper loss, controller loss.
  [[nodiscard]] double BusPower(double speed_radps, double torque_nm) const;
};

}  // namespace aerodt::engine::dynamics::multirotor
