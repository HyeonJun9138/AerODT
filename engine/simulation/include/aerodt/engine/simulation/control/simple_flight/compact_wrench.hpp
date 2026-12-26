#pragma once
// The bounded allocation of WrenchMixer for airframes of at most eight rotors and four surfaces. It adds
// and multiplies the terms of WrenchMixer::AllocateInto in the same order, so its answers have the same
// bits, but it takes four controls at a time and does not work out again what the airframe, the nacelles
// or the attitude have fixed already. Every sum starts from +0 and therefore never is -0, which is why
// the sign of a term that is zero cannot reach an answer.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <numbers>
#include <stdexcept>
#include <vector>

#include "aerodt/engine/contracts/wrench.hpp"
#include "aerodt/engine/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/engine/simulation/actuation/settled_nacelle.hpp"
#include "aerodt/engine/simulation/aerodynamics/aerodynamic_model.hpp"
#include "aerodt/engine/simulation/control/simple_flight/lanes.hpp"

namespace aerodt::engine::simulation::control::simple_flight {
struct WrenchMixerModel;
}

namespace aerodt::engine::simulation::control::simple_flight::compact {

using contracts::Wrench;
using foundation::math::Quaternion;
using foundation::math::UnitRotation;
using foundation::math::Vector3;
using lanes::Four;
using lanes::Rotation4;
using lanes::Vector4;
using lanes::Vectors;
namespace settled = actuation::settled;

// Controls are the rotors followed by the surfaces.
inline constexpr std::size_t kRotors = 8, kSurfaces = 4, kControls = kRotors + kSurfaces;
using Six = std::array<double, 6>;

// What the airframe alone fixes.
struct Geometry {
  Geometry() = default;
  Geometry(const WrenchMixerModel& model, const std::vector<actuation::RotorActuator>& actuators);

  bool fits{};  // false: too many controls, or numbers that are out of the ordinary
  std::size_t rotors{}, surfaces{}, controls{}, planes{};
  std::size_t command[kControls]{};
  // Rotors: thrust axis, the hinge of the nacelle, from there to the hub, sea-level thrust and signed
  // torque. A rotor without a hinge has its own hub for one.
  Vectors<kRotors> axis{}, hinge{}, hinge_to_hub{}, upright_hub{};
  alignas(16) double thrust_n[kRotors]{}, torque_nm[kRotors]{};
  bool settles{};  // whether its numbers let Nacelles take hardly tilted rotors as upright
  // Surfaces: one of them for each plane they lie in with its unit vectors in body axes, and their coefficients.
  struct Axes { Vector3 forward{}, upward{}, normal{}; };
  std::size_t plane_of[kSurfaces]{};
  std::array<aerodynamics::LiftingSurface, kSurfaces> plane{};
  std::array<Axes, kSurfaces> axes{};
  // Whether forward and upward are at right angles in every plane. At a slant the angle of the flow jumps where the air
  // comes from straight ahead, and rounding decides on which side it is: Glimpse knows nothing of that jump.
  bool right_angles{true};
  std::array<aerodynamics::LiftDragParameters, kSurfaces> section{};
  Vectors<kSurfaces> center_of_pressure{};
  alignas(16) double area_m2[kSurfaces]{}, lift_per_rad[kSurfaces]{}, moment_per_rad[kSurfaces]{}, rad_per_unit[kSurfaces]{};
  double steepest_per_rad[kSurfaces]{};  // the greatest slopes of the three coefficients, added up
  aerodynamics::DragBody drag_body;
  double force_scale{1.0}, moment_scale{1.0}, vertical_priority{1.0};
};

inline Six Scaled(const Wrench& w, const Geometry& airframe) noexcept {
  return {w.force_ned_n.x / airframe.force_scale, w.force_ned_n.y / airframe.force_scale,
          w.force_ned_n.z / airframe.force_scale * airframe.vertical_priority, w.torque_body_nm.x / airframe.moment_scale,
          w.torque_body_nm.y / airframe.moment_scale, w.torque_body_nm.z / airframe.moment_scale};
}

// What the nacelle angles and the air density fix: the hubs, and every rotor at full power in body axes. Settled
// nacelles are taken as upright (settled_nacelle.hpp). Condition goes back to their exact angle where that may show.
class Nacelles {
 public:
  // Four rotors: force, moment about the hub, moment of the force about the centre of gravity.
  struct Loads { Vector4 force, torque, arm; };
  enum class Angle { upright_if_settled, exact };

  Nacelles() = default;
  Nacelles(const Geometry& airframe, const std::vector<Quaternion>& rotations, double density_ratio)
      : density_ratio_(density_ratio),
        settled_(airframe.settles && settled::PlainDensity(density_ratio) && std::all_of(rotations.begin(), rotations.end(), settled::IsSettled)) {
    const auto of = [&](std::size_t i) { return i < airframe.rotors ? rotations[i] : Quaternion{}; };
    for (std::size_t i = 0; i < airframe.rotors; i += 4) {
      const Quaternion a = of(i), b = of(i + 1), c = of(i + 2), d = of(i + 3);
      Four w = Four::Of(a.w, b.w, c.w, d.w), x = Four::Of(a.x, b.x, c.x, d.x),
           y = Four::Of(a.y, b.y, c.y, d.y), z = Four::Of(a.z, b.z, c.z, d.z);
      if (!settled_) {  // which have length one
        const Four norm = (w * w + x * x + y * y + z * z).Root();
        norm.Store(w_ + i);
        if (*std::min_element(w_ + i, w_ + i + 4) <= 1e-15) throw std::invalid_argument("Quaternion norm must be non-zero.");
        w = w / norm; x = x / norm; y = y / norm; z = z / norm;
      }
      w.Store(w_ + i); x.Store(x_ + i); y.Store(y_ + i); z.Store(z_ + i);
      hub_.Put(i, settled_ ? airframe.upright_hub.At(i) : airframe.hinge.At(i) + Rotation(i).Of(airframe.hinge_to_hub.At(i)));
      const auto full = FullPower(airframe, i, Angle::upright_if_settled);
      force_.Put(i, full.force);
      torque_.Put(i, full.torque + full.arm);
    }
  }

  [[nodiscard]] Loads Load(const Geometry& airframe, std::size_t first, const Four& thrust, const Four& torque, Angle angle) const noexcept {
    const auto axis = airframe.axis.At(first);
    const auto density = Four::All(density_ratio_);
    Vector4 force = axis * thrust * density, about_hub = axis * torque * density;
    if (!settled_ || angle == Angle::exact) {
      const auto rotation = Rotation(first);
      force = rotation.Of(force);
      about_hub = rotation.Of(about_hub);
    }
    return {force, about_hub, hub_.At(first).Cross(force)};
  }
  [[nodiscard]] Loads FullPower(const Geometry& airframe, std::size_t first, Angle angle) const noexcept {
    return Load(airframe, first, Four::Load(airframe.thrust_n + first), Four::Load(airframe.torque_nm + first), angle);
  }
  [[nodiscard]] const Vectors<kRotors>& FullForce() const noexcept { return force_; }
  [[nodiscard]] const Vectors<kRotors>& FullTorque() const noexcept { return torque_; }  // does not depend on the angle of settled ones
  [[nodiscard]] bool Settled() const noexcept { return settled_; }

 private:
  [[nodiscard]] Rotation4 Rotation(std::size_t first) const noexcept {
    return {Four::Load(w_ + first), Four::Load(x_ + first), Four::Load(y_ + first), Four::Load(z_ + first)};
  }
  alignas(16) double w_[kRotors], x_[kRotors], y_[kRotors], z_[kRotors];
  Vectors<kRotors> hub_, force_, torque_;
  double density_ratio_{};
  bool settled_{};
};

// The least and the greatest command of every control.
struct Bounds { double lower[kControls]{}, upper[kControls]{}; };

// Gaussian elimination with the pivots of bounded_wrench::Solve and, in every entry, its operations. Here a matrix is
// a[column][row], so that four rows are eliminated at a time. Rows from n up to a multiple of four hold zeros.
inline bool Solve(double (*a)[kControls], double* b, double* x, std::size_t n) noexcept {
  static constexpr double kBelow[4][4] = {{0., 1., 1., 1.}, {0., 0., 1., 1.}, {0., 0., 0., 1.}, {1., 1., 1., 1.}};
  alignas(16) double ratio[kControls];
  for (std::size_t k = 0; k < n; ++k) {
    double* const column = a[k];
    std::size_t pivot = k;
    double largest = std::abs(column[k]);
    for (std::size_t j = k + 1; j < n; ++j)
      if (const double value = std::abs(column[j]); value > largest) { pivot = j; largest = value; }
    if (largest < 1e-14) return false;
    if (pivot != k) {
      for (std::size_t l = k; l < n; ++l) std::swap(a[l][pivot], a[l][k]);
      std::swap(b[pivot], b[k]);
    }
    // The ratio is zero for the rows that are finished: they stay as they are.
    const std::size_t first = (k + 1) / 4 * 4;
    const Four top = Four::All(column[k]);
    for (std::size_t j = first; j < n; j += 4) {
      const Four below = Four::Load(column + j) / top;
      (j == first ? below * Four::Load(kBelow[k % 4]) : below).Store(ratio + j);
    }
    const auto eliminate = [&](double* of) {
      const Four value = Four::All(of[k]);
      for (std::size_t j = first; j < n; j += 4) (Four::Load(of + j) - Four::Load(ratio + j) * value).Store(of + j);
    };
    for (std::size_t l = k + 1; l < n; ++l) eliminate(a[l]);
    eliminate(b);
  }
  for (std::size_t k = n; k-- > 0;) {
    double value = b[k];
    for (std::size_t j = k + 1; j < n; ++j) value -= a[j][k] * x[j];
    x[k] = value / a[k][k];
  }
  return true;
}

// bounded_wrench::Allocate for at most twelve controls. `columns` holds one row of controls for each axis,
// zeros behind the last one.
inline bool Allocate(const double (&columns)[6][kControls], const Six& target, const Bounds& bounds, double* u, std::size_t n) noexcept {
  const double *const lower = bounds.lower, *const upper = bounds.upper;
  alignas(16) double h[kControls][kControls], matrix[kControls][kControls], b[kControls], rhs[kControls], x[kControls];
  int active[kControls]{};
  std::size_t free[kControls], held[kControls];
  for (std::size_t j = 0; j < n; j += 4) {
    Four sum = Four::All(0.0);
    for (std::size_t k = 0; k < 6; ++k) sum = sum + Four::Load(columns[k] + j) * Four::All(target[k]);
    sum.Store(b + j); sum.Store(rhs + j);
  }
  for (std::size_t i = 0; i < n; ++i) {
    free[i] = i;
    u[i] = std::clamp(0.0, lower[i], upper[i]);
    for (std::size_t j = 0; j < n; j += 4) {
      Four sum = Four::All(0.0);
      for (std::size_t k = 0; k < 6; ++k) sum = sum + Four::All(columns[k][i]) * Four::Load(columns[k] + j);
      sum.Store(h[i] + j); sum.Store(matrix[i] + j);
    }
    h[i][i] += 1e-10; matrix[i][i] = h[i][i];
  }
  // From here on as in bounded_wrench::Allocate. The matrix is symmetric until its elimination.
  std::size_t count = n;
  for (int iteration = 0; iteration < 100; ++iteration) {
    if (iteration > 0) {
      std::size_t holds = 0;
      count = 0;
      for (std::size_t i = 0; i < n; ++i) (active[i] ? held[holds++] : free[count++]) = i;
      for (std::size_t i = 0; i < count; ++i) {
        const double* const row = h[free[i]];
        double value = b[free[i]];
        for (std::size_t j = 0; j < holds; ++j) value -= row[held[j]] * u[held[j]];
        rhs[i] = value;
        for (std::size_t j = 0; j < count; ++j) matrix[i][j] = row[free[j]];
        for (std::size_t j = count; j % 4; ++j) matrix[i][j] = 0.0;
      }
      for (std::size_t j = count; j % 4; ++j) rhs[j] = 0.0;
    }
    if (!Solve(matrix, rhs, x, count)) return false;
    double fraction = 1.0;
    std::size_t hit = n;
    int hit_side = 0;
    for (std::size_t k = 0; k < count; ++k) {
      const auto i = free[k];
      const int side = x[k] < lower[i] ? -1 : x[k] > upper[i] ? 1 : 0;
      if (!side) continue;
      const double alpha = ((side < 0 ? lower[i] : upper[i]) - u[i]) / (x[k] - u[i]);
      if (alpha < fraction) { fraction = std::max(0.0, alpha); hit = i; hit_side = side; }
    }
    for (std::size_t k = 0; k < count; ++k) {
      const auto i = free[k];
      u[i] = std::clamp(u[i] + fraction * (x[k] - u[i]), lower[i], upper[i]);
    }
    if (hit != n) { active[hit] = hit_side; continue; }
    double worst = 1e-10;
    std::size_t release = n;
    for (std::size_t i = 0; i < n; ++i) {
      if (!active[i]) continue;
      double gradient = -b[i];
      for (std::size_t j = 0; j < n; ++j) gradient += h[i][j] * u[j];
      const double violation = active[i] * gradient;
      if (violation > worst) { worst = violation; release = i; }
    }
    if (release == n) return true;
    active[release] = 0;
  }
  return false;
}

inline double Size(const Vector3& v) noexcept { return std::abs(v.x) + std::abs(v.y) + std::abs(v.z); }

// The airframe at one attitude in body axes, to judge whether the attitude is worth an allocation. This is the
// arithmetic of the flight model but not its bits; the doubts are far more than the two can differ by.
struct Glimpse {
  Glimpse() = default;
  Glimpse(const Geometry& airframe, const Wrench& request, const Vector3& relative_velocity_ned, bool moving,
          const aerodynamics::AerodynamicEnvironment& environment, const UnitRotation& body_to_ned) {
    const UnitRotation to_body = body_to_ned.Inverse();
    const Vector3 air = to_body.Of(relative_velocity_ned);
    const auto drag = airframe.drag_body.InBodyAxes(air, environment.IsWet() ? to_body.Of({0., 0., 1.}) : Vector3{}, environment);
    force = to_body.Of(request.force_ned_n) - drag.force_n;
    torque = request.torque_body_nm - drag.torque_nm;
    force_doubt = 1e-12 * (Size(request.force_ned_n) + Size(drag.force_n));
    torque_doubt = 1e-12 * (Size(request.torque_body_nm) + Size(drag.torque_nm));
    for (std::size_t p = 0; moving && p < airframe.planes; ++p) {
      const auto& axes = airframe.axes[p];
      const double ahead = axes.forward.Dot(air), close = 1e-9 * (1. + Size(air));
      const Vector3 in_plane = air - axes.normal * air.Dot(axes.normal);
      const double speed = in_plane.Norm();
      if (std::abs(ahead) < close || std::abs(speed - aerodynamics::kMinimumAerodynamicSpeedMps) < close) reliable = false;
      if (ahead <= 0. || speed <= aerodynamics::kMinimumAerodynamicSpeedMps) continue;
      const Vector3 lift_direction = axes.normal.Cross(in_plane) / speed, drag_direction = in_plane / -speed;
      const double pressure = .5 * environment.air_density_kgpm3 * speed * speed;
      const double angle = std::acos(std::clamp(lift_direction.Dot(axes.upward), -1., 1.)), sine = lift_direction.Dot(axes.forward);
      // An arc cosine is as good as its argument over the sine of the angle, but near zero to 1e-7 only.
      const double angle_doubt = 4e-14 * Size(air) / (speed * std::max(std::abs(sine), 1e-7));
      for (std::size_t i = 0; i < airframe.surfaces; ++i)
        if (airframe.plane_of[i] == p) Add(airframe, i, lift_direction, drag_direction, pressure, sine < 0. ? -angle : angle, angle_doubt);
    }
  }

  Vector3 force{}, torque{};  // what is left of the request to rotors and deflections
  std::array<Vector3, kSurfaces> more_force{}, more_torque{};  // by each surface at unit command
  double force_doubt{}, torque_doubt{};
  bool reliable{true};  // false so close to a jump of the flight model that it may be on the other side

 private:
  void Add(const Geometry& airframe, std::size_t i, const Vector3& lift_direction, const Vector3& drag_direction, double pressure,
           double flow_angle, double angle_doubt) {
    const auto& section = airframe.section[i];
    const double alpha = aerodynamics::AngleOfAttack(section, flow_angle), steep = std::abs(alpha);
    if (std::abs(steep - section.alpha_stall_rad) < 1e-6 || steep > .5 * std::numbers::pi - 1e-6) reliable = false;
    const auto coefficients = aerodynamics::CoefficientsAt(section, alpha);
    const Vector3& normal = airframe.axes[airframe.plane_of[i]].normal;
    const Vector3 at = airframe.center_of_pressure[i];
    const double load = pressure * airframe.area_m2[i], unit = load * airframe.rad_per_unit[i];
    const Vector3 own_force = lift_direction * (coefficients.lift * load) + drag_direction * (coefficients.drag * load);
    const Vector3 own_torque = at.Cross(own_force) + normal * (coefficients.moment * load);
    more_force[i] = lift_direction * (airframe.lift_per_rad[i] * unit);
    more_torque[i] = at.Cross(more_force[i]) + normal * (airframe.moment_per_rad[i] * unit);
    force = force - own_force;
    torque = torque - own_torque;
    const double by_angle = angle_doubt * airframe.steepest_per_rad[i] * load;
    force_doubt += by_angle + 1e-12 * (Size(own_force) + Size(more_force[i]));
    torque_doubt += by_angle * (1. + Size(at)) + 1e-12 * (Size(own_torque) + Size(more_torque[i]) + Size(at) * (Size(own_force) + Size(more_force[i])));
  }
};

// A residual as a direction in body axes, without what the controls between their limits could still take away. Only the
// damping of the least squares problem keeps them from it, but of a small residual that is the larger part. Dividing by the
// sum of their squares makes it vanish against the rest. A bound holds along any direction; along this one it says most.
inline void DropDamping(const Geometry& airframe, const Nacelles& nacelles, const Bounds& bounds, const Glimpse& at,
                        const std::vector<double>& commands, Vector3& force, Vector3& torque) noexcept {
  const double force_scale = airframe.force_scale, moment_scale = airframe.moment_scale;
  alignas(16) double squares[6][kControls]{}, x[kControls];
  for (std::size_t k = 0; k < 6; ++k) squares[k][k] = 1e-12;
  for (std::size_t i = 0; i < airframe.controls; ++i) {
    const double command = commands[airframe.command[i]];
    if (command <= bounds.lower[i] + 1e-9 || command >= bounds.upper[i] - 1e-9) continue;
    const bool rotor = i < airframe.rotors;
    const Vector3 f = (rotor ? nacelles.FullForce()[i] : at.more_force[i - airframe.rotors]) / force_scale;
    const Vector3 t = (rotor ? nacelles.FullTorque()[i] : at.more_torque[i - airframe.rotors]) / moment_scale;
    const double own[8] = {f.x, f.y, f.z, t.x, t.y, t.z, 0., 0.};
    for (std::size_t k = 0; k < 6; ++k)
      for (std::size_t j = 0; j < 8; j += 4) (Four::Load(squares[k] + j) + Four::Load(own + j) * Four::All(own[k])).Store(squares[k] + j);
  }
  const Vector3 f = force * force_scale, t = torque * moment_scale;
  alignas(16) double wanted[kControls] = {f.x, f.y, f.z, t.x, t.y, t.z};
  if (!Solve(squares, wanted, x, 6)) return;
  force = Vector3{x[0], x[1], x[2]} / force_scale;
  torque = Vector3{x[3], x[4], x[5]} / moment_scale;
}

// A direction in which a request was missed at some attitude, in body axes. Along it every control can add only so
// much, the rotors at all attitudes the same: at most `most` and at least `least`, whatever their commands.
class Miss {
 public:
  Miss() = default;
  Miss(const Geometry& airframe, const Nacelles& nacelles, const Bounds& bounds, const Vector3& force_body, const Vector3& torque_body)
      : force_(force_body), torque_(torque_body), force_length_(force_.Norm()), torque_length_(torque_.Norm()) {
    double size = 0.0;
    for (std::size_t i = 0; i < airframe.rotors; ++i) {
      const Vector3 f = nacelles.FullForce()[i], t = nacelles.FullTorque()[i];
      const double along = force_.Dot(f) + torque_.Dot(t);
      most_ += std::max(bounds.lower[i] * along, bounds.upper[i] * along);
      least_ += std::min(bounds.lower[i] * along, bounds.upper[i] * along);
      size += Size(f) + Size(t);
    }
    doubt_ = 1e-12 * size * (force_length_ + torque_length_);
  }

  // At the attitude of the glimpse no command leaves a residual whose larger part, |force| / force_unit or
  // |moment| / moment_unit, is shorter than the root of this: a residual is at least as long as its share along
  // this direction.
  [[nodiscard]] double LeastResidualSquared(const Geometry& airframe, const Bounds& bounds, const Glimpse& at, double force_unit, double moment_unit) const noexcept {
    if (!at.reliable) return 0.0;
    double most = most_, least = least_;
    for (std::size_t i = 0, k = airframe.rotors; i < airframe.surfaces; ++i, ++k) {
      const double along = force_.Dot(at.more_force[i]) + torque_.Dot(at.more_torque[i]);
      most += std::max(bounds.lower[k] * along, bounds.upper[k] * along);
      least += std::min(bounds.lower[k] * along, bounds.upper[k] * along);
    }
    const double wanted = force_.Dot(at.force) + torque_.Dot(at.torque);
    const double missed = std::max(wanted - most, least - wanted) - doubt_ - force_length_ * at.force_doubt - torque_length_ * at.torque_doubt;
    if (!(missed > 0.0)) return 0.0;
    const double root = missed / (force_length_ * force_unit + torque_length_ * moment_unit);
    return root * root * (1.0 - 1e-9);
  }

 private:
  Vector3 force_{}, torque_{};
  double force_length_{}, torque_length_{}, most_{}, least_{}, doubt_{};
};

// The airframe at one attitude in the air. Without thrust and with neutral surfaces it feels `base_`;
// every control adds its own wrench to that, in proportion to its command.
class Condition {
 public:
  Condition(const Geometry& airframe, const Nacelles& nacelles, const Vector3& relative_velocity_ned, bool moving,
            const aerodynamics::AerodynamicEnvironment& environment, const Quaternion& attitude, const UnitRotation& body_to_ned)
      : airframe_(airframe), nacelles_(nacelles), body_to_ned_(body_to_ned), ned_to_body_(body_to_ned_.Inverse()), to_body_(ned_to_body_) {
    aerodynamics::PlaneFlow flow[kSurfaces];
    double lift[kSurfaces]{}, drag[kSurfaces]{}, moment[kSurfaces]{};
    if (moving) {
      for (std::size_t p = 0; p < airframe.planes; ++p)
        flow[p] = aerodynamics::MeetPlane(airframe.plane[p], attitude, relative_velocity_ned, environment.air_density_kgpm3);
      for (std::size_t i = 0; i < airframe.surfaces; ++i) {
        const auto& section = airframe.section[i];
        const auto at = aerodynamics::CoefficientsAt(section, aerodynamics::AngleOfAttack(section, flow[airframe.plane_of[i]].angle_rad));
        lift[i] = at.lift; drag[i] = at.drag; moment[i] = at.moment;
      }
    }
    const auto &a = flow[airframe.plane_of[0]], &b = flow[airframe.plane_of[1]], &c = flow[airframe.plane_of[2]], &d = flow[airframe.plane_of[3]];
    lift_direction_ = Vector4::Of(a.lift_direction_ned, b.lift_direction_ned, c.lift_direction_ned, d.lift_direction_ned);
    plane_normal_ = Vector4::Of(a.plane_normal_ned, b.plane_normal_ned, c.plane_normal_ned, d.plane_normal_ned);
    pressure_ = Four::Of(a.dynamic_pressure, b.dynamic_pressure, c.dynamic_pressure, d.dynamic_pressure);
    lift_ = Four::Of(lift[0], lift[1], lift[2], lift[3]);
    moment_ = Four::Of(moment[0], moment[1], moment[2], moment[3]);
    // The same at every deflection: WrenchMixer refuses surfaces with control drag.
    drag_ = Vector4::Of(a.drag_direction_ned, b.drag_direction_ned, c.drag_direction_ned, d.drag_direction_ned) *
            (Four::Of(drag[0], drag[1], drag[2], drag[3]) * pressure_ * Four::Load(airframe.area_m2));
    neutral_ = At(Four::All(0.0));
    unit_ = At(Four::Load(airframe.rad_per_unit));
    body_drag_ = airframe.drag_body.Load(relative_velocity_ned, body_to_ned_, environment);
    ahead_[0] = {};
    for (std::size_t i = 0; i < airframe.surfaces; ++i) { ahead_[i + 1] = ahead_[i]; neutral_.AddTo(ahead_[i + 1], i); }
    base_ = Combine({}, ahead_[airframe.surfaces]);
  }

  // The commands of the bounded least squares problem; false if its solver gave up.
  bool Solve(const Six& request_scaled, const Bounds& bounds, double* commands) const noexcept {
    const auto base = Scaled(base_, airframe_);
    auto target = request_scaled;
    for (std::size_t k = 0; k < 6; ++k) target[k] -= base[k];
    // A column is the change of the scaled wrench by one control at full power or unit deflection.
    alignas(16) double columns[6][kControls];
    const auto put = [&](std::size_t first, const Vector4& force, const Vector4& torque) {
      const Four force_scale = Four::All(airframe_.force_scale), moment_scale = Four::All(airframe_.moment_scale);
      (force.x / force_scale - Four::All(base[0])).Store(columns[0] + first);
      (force.y / force_scale - Four::All(base[1])).Store(columns[1] + first);
      (force.z / force_scale * Four::All(airframe_.vertical_priority) - Four::All(base[2])).Store(columns[2] + first);
      (torque.x / moment_scale - Four::All(base[3])).Store(columns[3] + first);
      (torque.y / moment_scale - Four::All(base[4])).Store(columns[4] + first);
      (torque.z / moment_scale - Four::All(base[5])).Store(columns[5] + first);
    };
    const auto& wing = ahead_[airframe_.surfaces];
    const Rotation4 to_ned(body_to_ned_);
    for (std::size_t i = 0; i < airframe_.rotors; i += 4)
      put(i, FullForceNed(to_ned, i) + Vector4::All(wing.force_ned_n) + Vector4::All(body_drag_.force_ned_n),
          nacelles_.FullTorque().At(i) + Vector4::All(wing.torque_body_nm) + Vector4::All(body_drag_.torque_body_nm));
    if (airframe_.surfaces) {
      Wrench deflected[kSurfaces]{};
      for (std::size_t i = 0; i < airframe_.surfaces; ++i) {
        deflected[i] = ahead_[i];
        unit_.AddTo(deflected[i], i);
        for (std::size_t j = i + 1; j < airframe_.surfaces; ++j) neutral_.AddTo(deflected[i], j);
      }
      const auto &a = deflected[0], &b = deflected[1], &c = deflected[2], &d = deflected[3];
      put(airframe_.rotors, Vector4::Of(a.force_ned_n, b.force_ned_n, c.force_ned_n, d.force_ned_n) + Vector4::All(body_drag_.force_ned_n),
          Vector4::Of(a.torque_body_nm, b.torque_body_nm, c.torque_body_nm, d.torque_body_nm) + Vector4::All(body_drag_.torque_body_nm));
    }
    for (auto& row : columns) std::fill(row + airframe_.controls, row + kControls, 0.0);
    return Allocate(columns, target, bounds, commands, airframe_.controls);
  }

  [[nodiscard]] Wrench Predict(const double* commands) const noexcept {
    auto rotors = Rotors(commands, Nacelles::Angle::upright_if_settled);
    if (nacelles_.Settled() && !(settled::IsCertain(rotors, body_to_ned_.Unit()) &&
                                 std::all_of(commands, commands + airframe_.rotors, settled::PlainCommand)))
      rotors = Rotors(commands, Nacelles::Angle::exact);
    alignas(16) double angle[kSurfaces]{};
    for (std::size_t i = 0; i < airframe_.surfaces; ++i) angle[i] = commands[airframe_.rotors + i] * airframe_.rad_per_unit[i];
    const auto solved = At(Four::Load(angle));
    Wrench wing{};
    for (std::size_t i = 0; i < airframe_.surfaces; ++i) solved.AddTo(wing, i);
    return Combine(rotors, wing);
  }

  [[nodiscard]] const UnitRotation& NedToBody() const noexcept { return ned_to_body_; }

 private:
  [[nodiscard]] Vector4 FullForceNed(const Rotation4& to_ned, std::size_t first) const noexcept {
    const auto force = to_ned.Of(nacelles_.FullForce().At(first));
    if (!nacelles_.Settled()) return force;
    Vectors<4> each;
    each.Put(0, force);
    bool certain = settled::Plain(body_to_ned_.Unit());
    for (std::size_t j = 0; j < 4 && first + j < airframe_.rotors; ++j) certain = certain && settled::HasNoZero(each[j]);
    return certain ? force : to_ned.Of(nacelles_.FullPower(airframe_, first, Nacelles::Angle::exact).force);
  }
  [[nodiscard]] Wrench Rotors(const double* commands, Nacelles::Angle angle) const noexcept {
    Vector3 force{}, torque{};
    for (std::size_t i = 0; i < airframe_.rotors; i += 4) {
      const Four command = Four::Load(commands + i);
      const auto four = nacelles_.Load(airframe_, i, command * Four::Load(airframe_.thrust_n + i), command * Four::Load(airframe_.torque_nm + i), angle);
      Vectors<4> forces, torques, arms;
      forces.Put(0, four.force); torques.Put(0, four.torque); arms.Put(0, four.arm);
      for (std::size_t j = 0; j < 4 && i + j < airframe_.rotors; ++j) {
        force = force + forces[j];
        torque = torque + torques[j] + arms[j];
      }
    }
    return {body_to_ned_.Of(force), torque};
  }
  // The surfaces at given deflections: force, its moment about the centre of gravity, own moment.
  struct Loads {
    Vectors<kSurfaces> force, arm, twist;
    void AddTo(Wrench& total, std::size_t i) const noexcept {
      total.force_ned_n = total.force_ned_n + force[i];
      total.torque_body_nm = total.torque_body_nm + arm[i] + twist[i];
    }
  };
  [[nodiscard]] Loads At(const Four& angle) const noexcept {
    const Four area = Four::Load(airframe_.area_m2);
    const Four lift = (lift_ + Four::Load(airframe_.lift_per_rad) * angle) * pressure_ * area;
    const Four moment = (moment_ + Four::Load(airframe_.moment_per_rad) * angle) * pressure_ * area;
    const Vector4 force = lift_direction_ * lift + drag_;
    Loads loads;
    loads.force.Put(0, force);
    loads.arm.Put(0, airframe_.center_of_pressure.At(0).Cross(to_body_.Of(force)));
    loads.twist.Put(0, to_body_.Of(plane_normal_ * moment));
    return loads;
  }
  // Rotors, surfaces and body in the order of the flight model.
  [[nodiscard]] Wrench Combine(const Wrench& rotors, const Wrench& surfaces) const noexcept {
    return {rotors.force_ned_n + surfaces.force_ned_n + body_drag_.force_ned_n,
            rotors.torque_body_nm + surfaces.torque_body_nm + body_drag_.torque_body_nm};
  }

  const Geometry& airframe_;
  const Nacelles& nacelles_;
  UnitRotation body_to_ned_, ned_to_body_;
  Rotation4 to_body_;
  Vector4 lift_direction_, plane_normal_, drag_;
  Four pressure_, lift_, moment_;
  Loads neutral_, unit_;
  Wrench ahead_[kSurfaces + 1];  // the neutral surfaces ahead of each one, and all of them
  Wrench body_drag_, base_;
};

}  // namespace aerodt::engine::simulation::control::simple_flight::compact
