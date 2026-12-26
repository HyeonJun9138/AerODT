#include <array>
#include <cmath>
#include <cstddef>
#include <limits>
#include <memory_resource>
#include <optional>
#include <span>
#include <utility>

#include "aerodt/engine/simulation/control/simple_flight/bounded_wrench.hpp"
#include "vdt_controller_step.hpp"

// The control law's last part: what each rotor and each surface contributes, and how far each of them goes.

namespace aerodt::engine::control {

using foundation::numeric::CompensatedSum;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using models::Limit;

namespace {

constexpr double kInfinity = std::numeric_limits<double>::infinity();
constexpr std::size_t kAxisCount = std::tuple_size_v<Wrench>;
constexpr std::size_t kYawAxis = 5;

constexpr ActuatorValues kLowest{0.0, 0.0, 0.0, 0.0, -1.0, -1.0, -1.0};
constexpr ActuatorValues kHighest{1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0};

// The yaw the rotors make with their diagonal pairs against each other, as a share of what their torque alone would give: 1
// in the hover, 0 at the nacelle angle where the thrust of the tilted front pair cancels it (about 14 deg on KP-2A), negative
// beyond. Below the first number of a window the split is damped in full (SplitForYaw), from the second it is as the solver
// has it. Past the cancelling angle the thrust answers later than the torque, so the first answer to a split is the wrong
// way: the wider span there (measured 2026-11-30, see data/workspace/logs/runs/20261130-vdt-yaw-cycle).
constexpr FadeWindow kYawSplitNear{0.15, 0.5};
constexpr FadeWindow kYawSplitFar{0.15, 0.9};
// Tail surfaces with this share of that yaw leave the solver as it is: it then turns the aircraft with them.
constexpr double kYawSplitSurfaces = 0.5;

// Fades the differential authority of a pair to zero while its collective stays.
void ShareCollective(double& first, double& second, double share) {
  const double transfer = 0.5 * share * (second - first);
  first += transfer;
  second -= transfer;
}

template <std::size_t N>
[[nodiscard]] double LargestMagnitude(const std::array<double, N>& values) {
  double largest = std::abs(values[0]);
  for (const double value : values) largest = MaxOf(largest, std::abs(value));
  return largest;
}

template <std::size_t N>
[[nodiscard]] double Along(const std::array<double, N>& a, const std::array<double, N>& b) {
  CompensatedSum sum;
  for (std::size_t i = 0; i < N; ++i) sum.Add(a[i] * b[i]);
  return sum.Value();
}

// What the actuators make about one axis.
[[nodiscard]] double Made(const ActuatorEffects& effects, const ActuatorValues& actuators, std::size_t axis) {
  CompensatedSum sum;
  for (std::size_t i = 0; i < kActuatorCount; ++i) sum.Add(effects[i][axis] * actuators[i]);
  return sum.Value();
}

// Directions of the actuators, each of length 1 and square to the others.
struct Directions {
  std::array<ActuatorValues, kActuatorCount> vectors;
  std::size_t count{0};

  [[nodiscard]] std::span<const ActuatorValues> All() const { return {vectors.data(), count}; }
};

// The directions that change none of the six weighted forces and moments.
[[nodiscard]] Directions SameWrenchDirections(const ActuatorEffects& effects) {
  constexpr double kTolerance = 1e-9;
  std::array<ActuatorValues, kAxisCount> rows;
  double top = std::abs(effects[0][0]);
  for (std::size_t axis = 0; axis < kAxisCount; ++axis) {
    for (std::size_t i = 0; i < kActuatorCount; ++i) {
      rows[axis][i] = effects[i][axis];
      top = MaxOf(top, std::abs(rows[axis][i]));
    }
  }

  // Reduce to the actuators that are needed (`pivots`), and the rest expressed by them.
  std::array<std::size_t, kAxisCount> pivots;
  std::size_t rank = 0;
  std::array<bool, kActuatorCount> needed{};
  for (std::size_t c = 0; c < kActuatorCount && rank < kAxisCount && top != 0.0; ++c) {
    std::size_t best = rank;
    for (std::size_t k = rank + 1; k < kAxisCount; ++k)
      if (std::abs(rows[k][c]) > std::abs(rows[best][c])) best = k;
    if (std::abs(rows[best][c]) <= kTolerance * top) continue;
    std::swap(rows[rank], rows[best]);
    const double divisor = rows[rank][c];
    for (double& value : rows[rank]) value /= divisor;
    for (std::size_t k = 0; k < kAxisCount; ++k) {
      const double factor = rows[k][c];
      if (k == rank || factor == 0.0) continue;
      for (std::size_t i = 0; i < kActuatorCount; ++i) rows[k][i] -= factor * rows[rank][i];
    }
    needed[c] = true;
    pivots[rank++] = c;
  }

  Directions basis;
  for (std::size_t c = 0; c < kActuatorCount; ++c) {
    if (needed[c]) continue;
    ActuatorValues direction{};
    direction[c] = 1.0;
    for (std::size_t k = 0; k < rank; ++k) direction[pivots[k]] = -rows[k][c];
    for (const ActuatorValues& other : basis.All()) {
      const double along = Along(direction, other);
      for (std::size_t i = 0; i < kActuatorCount; ++i) direction[i] -= along * other[i];
    }
    const double length = std::sqrt(Along(direction, direction));
    if (length > 1e-12) {
      for (double& value : direction) value /= length;
      basis.vectors[basis.count++] = direction;
    }
  }
  return basis;
}

// The point nearest zero among those that differ from `start` only along `basis` and stay within the limits.
//
// Dykstra's alternating projections: onto the answers that make the same wrench, onto the box.
[[nodiscard]] ActuatorValues SmallestWithin(const ActuatorValues& start, const Directions& basis, const ActuatorValues& low,
                                            const ActuatorValues& high) {
  constexpr int kRounds = 80;
  ActuatorValues x{}, p{}, q{};
  for (int round = 0; round < kRounds; ++round) {
    ActuatorValues off;
    for (std::size_t i = 0; i < kActuatorCount; ++i) off[i] = x[i] + p[i] - start[i];
    ActuatorValues y = start;
    for (const ActuatorValues& direction : basis.All()) {
      const double along = Along(direction, off);
      for (std::size_t i = 0; i < kActuatorCount; ++i) y[i] += along * direction[i];
    }
    ActuatorValues moved;
    for (std::size_t i = 0; i < kActuatorCount; ++i) {
      p[i] = x[i] + p[i] - y[i];
      const double wide = y[i] + q[i];
      const double inside = Limit(wide, low[i], high[i]);
      q[i] = wide - inside;
      moved[i] = inside - x[i];
      x[i] = inside;
    }
    if (LargestMagnitude(moved) < 1e-10) break;
  }
  return x;
}

[[nodiscard]] double Determinant(const std::array<double, 3>& a, const std::array<double, 3>& b,
                                 const std::array<double, 3>& c) {
  return a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
}

}  // namespace

// ---- what the plant can give --------------------------------------------------------------------------------------------

RotorAuthority::Point RotorAuthority::PointOf(std::size_t, const Point& scheduled) const { return scheduled; }

double DrivenRotors::ThrustLimitN(std::size_t, const simulation::RotorFlow& flow, double bus_v, double duty_limit) const {
  const double diameter = aircraft_->rotor_diameter_m;
  const double speed = MaxOf(0.01, AvailableRps(flow, bus_v, duty_limit));
  return flow.air_density_kgpm3 * Power(speed, 2) * Power(diameter, 4) *
         aircraft_->thrust_coefficient->At(flow.axial_mps / (speed * diameter), flow.blade_deg);
}

// ---- what the actuators do ----------------------------------------------------------------------------------------------

SurfaceSlopes SurfaceProjection::InBodyAxes(const Vector3& air_mps, const SurfaceSlopes& neutral) const {
  const double speed = Hypot(air_mps.x, air_mps.z);
  const double ca = speed != 0.0 ? air_mps.x / speed : 1.0;
  const double sa = speed != 0.0 ? air_mps.z / speed : 0.0;
  const auto& [x, y, z] = reference_arm_m;
  SurfaceSlopes projected;
  for (std::size_t i = 0; i < neutral.size(); ++i) {
    const auto& [drag, side, lift, roll, pitch, yaw] = neutral[i];
    const double fx = -ca * drag + sa * lift;
    const double fz = -sa * drag - ca * lift;
    projected[i] = {-fx,
                    side,
                    -fz,
                    ca * roll - sa * yaw + (y * fz - z * side) / span_m,
                    pitch + (z * fx - x * fz) / chord_m,
                    sa * roll + ca * yaw + (x * side - y * fx) / span_m};
  }
  return projected;
}

Kp2Controller::RotorEffects Kp2Controller::RotorEffectsOf(const Step& step) {
  const Kp2Feedback& s = step.feedback;
  const models::Kp2AircraftModel& m = *aircraft_;
  const double diameter = m.rotor_diameter_m;
  const double weight = m.mass_kg * kGravity;
  // The variable-pitch blade schedule keeps the airframe's own speed scale: a preset that flies faster keeps the blade angle
  // each speed had.
  const double blade_fraction = Limit((Quotient(s.forward_mps * step.sin_tilt, pace_.blade_reference_mps) - 0.5) * 1.7, 0.0,
                                      tuning_.limits.blade_fraction_max);
  const double blade = m.blade_min_deg + (m.blade_max_deg - m.blade_min_deg) * blade_fraction;
  actuation.blade_deg = blade;

  RotorEffects rotors;
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const auto& [x, y, z] = m.rotor_arms_m[i];
    const double sense = m.rotor_senses[i];
    // The first rotor is the front right one, the third the front left one.
    const double tilt = i == kForwardPair.first    ? Radians(actuation.front_tilts_deg.right)
                        : i == kForwardPair.second ? Radians(actuation.front_tilts_deg.left)
                                                   : 0.0;
    const double sn = std::sin(tilt), cs = std::cos(tilt);
    const double inflow = simulation::RotorAxialSpeed(s.body_air_mps, s.rates_radps, m.rotor_arms_m[i], sn, cs);
    const RotorAuthority::Point point = step.rotors.PointOf(i, {inflow, blade});
    const double duty_limit = i == kLiftPair.first || i == kLiftPair.second ? actuation.rear_duty_limit : 1.0;
    double limit = 0.0;
    if (duty_limit > 0.0) {
      limit = MaxOf(weight * 0.01 * Power(duty_limit, 2),
                    step.rotors.ThrustLimitN(i, {point.axial_mps, s.air_density_kgpm3, blade}, s.bus_v, duty_limit));
    }
    // Measured prop torque per thrust with a static table estimate at low thrust.
    const models::CoefficientTable& thrust = *m.thrust_coefficient;
    const models::CoefficientTable& power = *m.power_coefficient;
    const double static_power = power.At(0.0, point.blade_deg);
    double arm = diameter * static_power / (2.0 * kPi * MaxOf(0.01, thrust.At(0.0, point.blade_deg)));
    const double turning = MaxOf(m.hover_rps * 0.6, s.rotor_rpm[i] / 60.0);
    const double advance = Quotient(point.axial_mps, turning * diameter);
    if (const double ct = thrust.At(advance, point.blade_deg); ct > 0.03) {
      arm = Limit(diameter * power.At(advance, point.blade_deg) / (2.0 * kPi * ct), 0.0, diameter);
    }
    rotors.thrust_limit_n[i] = limit;
    rotors.torque_yaw_nm[i] = sense * arm * cs * limit;
    rotors.effects[i] = {sn * limit,
                         0.0 * limit,
                         -cs * limit,
                         (-y * cs - sense * arm * sn) * limit,
                         (z * sn + x * cs) * limit,
                         (-y * sn + sense * arm * cs) * limit};
  }
  return rotors;
}

std::optional<SurfaceSlopes> Kp2Controller::ProjectedSlopes(const Kp2Feedback& feedback) const {
  if (request.cruise) return std::nullopt;
  const Vector3& air = feedback.body_air_mps;
  if (memory.returning_to_hover && profile_.conversion_support) {
    // The heavy airframe still carries most of its weight on the wing with both hinges upright. Even at nominal incidence the
    // projected V-tail lift changes axial force while the aircraft is braking.
    const double idle = profile_.surface_motion->load_ratio.start;
    if (feedback.dynamic_pressure_pa * aircraft_->wing_area_m2 > idle * aircraft_->mass_kg * kGravity) {
      return projection_->InBodyAxes(air, slopes_);
    }
    return std::nullopt;
  }
  if (!profile_.rotor_crossflow) return std::nullopt;
  // Near a standstill a tiny reversal can turn the reported incidence through 180 degrees in one tick. Fade the rotation with
  // flow speed.
  const FadeWindow& flow = profile_.rotor_crossflow->flow_mps;
  const double speed = Hypot(air.x, air.y, air.z);
  if (speed <= flow.start) return std::nullopt;
  const FadeWindow& window = projection_->incidence_deg;
  const double incidence = std::abs(foundation::numeric::Degrees(std::atan2(air.z, air.x)));
  if (incidence <= window.start) return std::nullopt;
  SurfaceSlopes projected = projection_->InBodyAxes(air, slopes_);
  if (incidence >= window.full && speed >= flow.full) return projected;
  const double share = window.Share(incidence) * flow.Share(speed);
  for (std::size_t i = 0; i < projected.size(); ++i) {
    for (std::size_t axis = 0; axis < projected[i].size(); ++axis) {
      const double neutral = slopes_[i][axis];
      projected[i][axis] = neutral + share * (projected[i][axis] - neutral);
    }
  }
  return projected;
}

Kp2Controller::SurfaceEffects Kp2Controller::SurfaceEffectsOf(const Step& step, bool converting) const {
  const Kp2Feedback& s = step.feedback;
  const models::Kp2AircraftModel& m = *aircraft_;
  const double pressure_force = s.dynamic_pressure_pa * m.wing_area_m2;
  // At low dynamic pressure, a large surface deflection barely affects the wrench. Keep travel for the handover when the tail
  // has authority.
  double range = 1.0;
  if (step.transitioning) {
    range = 0.24 + 0.76 * SmoothProgress((Quotient(s.forward_mps, step.speeds.full_tilt_mps) - 0.26) / 0.60);
    const TransitionMethod method = transition_->Method();
    if (!request.cruise && (method == TransitionMethod::kHoldAttitude || method == TransitionMethod::kClimb)) {
      const double reserve = 0.09 * (1.0 - SmoothProgress((std::abs(s.climb_mps - step.climb_mps) - 0.3) / 0.4));
      range = MinOf(1.0 - reserve, range);
    }
    const double yaw_error = std::abs(s.rates_radps.z - step.body_yaw_rate_radps);
    range += (1.0 - range) * SmoothProgress((yaw_error - Radians(4.0)) / Radians(12.0));
  }
  // The allocator can trade surface motion for rotor thrust while the hinges rotate. Solve over travel reachable in this tick
  // so a tail reversal cannot precede the rotor response.
  double slew = converting ? profile_.surface_slew_deg_s : kInfinity;
  if (profile_.surface_motion) {
    slew = MinOf(slew, profile_.surface_motion->rate_deg_s);
    // Below useful dynamic pressure let the rotors do the work. Otherwise the inverse solve can cycle the tail for negligible
    // pitch authority.
    range = MinOf(range, profile_.surface_motion->load_ratio.Share(pressure_force / (m.mass_kg * kGravity)));
  }

  const SurfaceSlopes slopes = ProjectedSlopes(s).value_or(slopes_);
  SurfaceEffects surfaces;
  for (std::size_t i = 0; i < slopes.size(); ++i) {
    const auto& [drag, side, lift, roll, pitch, yaw] = slopes[i];
    // Outside the cruise the side force is the bank's: surfaces asked for it deflect for a few newtons and the rotors, near
    // zero thrust once the wing carries the weight, cancel their moments one at a time (KP-2A spun single rotors up to 800 rpm
    // in turn through the return to the hover until 2026-11-30).
    surfaces.effects[i] = {pressure_force * -drag,
                           pressure_force * (request.cruise ? side : 0.0),
                           pressure_force * -lift,
                           pressure_force * (roll * m.span_m),
                           pressure_force * (pitch * m.chord_m),
                           pressure_force * (yaw * m.span_m)};
    const double deflection = s.surfaces[i];
    const double travel = MinOf(2.0, slew * step.dt_s / m.surface_limits_deg[i]);
    const double low = Limit(-range, deflection - travel, deflection + travel);
    const double high = Limit(range, deflection - travel, deflection + travel);
    surfaces.windows[i] = {.centre = 0.5 * (high + low), .half_range = 0.5 * (high - low)};
  }
  return surfaces;
}

// ---- how far each goes --------------------------------------------------------------------------------------------------

void Kp2Controller::DriveActuators(Step& step) {
  const Kp2Feedback& s = step.feedback;
  const models::Kp2AircraftModel& m = *aircraft_;
  const auto& [cr, sr, cp, sp] = std::array{step.cos_roll, step.sin_roll, step.cos_pitch, step.sin_pitch};
  const double weight = m.mass_kg * kGravity;
  const double along = step.along_mps2;
  const double down = -(kGravity + step.up_mps2);
  // In a coordinated turn, banked lift supplies the centripetal acceleration. Solve for the horizontal acceleration that gives
  // zero body side force at the current bank, while preserving the requested vertical acceleration.
  const double coordinated_side = -(sp * along + cp * down) * sr / MaxOf(0.7, cr);
  const double side = step.side_mps2 + step.wing_blend * (coordinated_side - step.side_mps2);
  // Heading frame to body FRD. Weights prioritize vertical load and moments.
  const Vector3 force{m.mass_kg * (cp * along - sp * down),
                      m.mass_kg * (sp * sr * along + cr * side + sr * cp * down),
                      m.mass_kg * (sp * cr * along - sr * side + cr * cp * down)};
  const Wrench wanted{force.x, force.y, force.z, step.torque_nm.x, step.torque_nm.y, step.torque_nm.z};
  // Only with cruise requested; rotor-borne flight with a manual tilt keeps 3.
  double vertical_weight = 3.0;
  if (request.cruise) vertical_weight += (tuning_.limits.wing_vertical_weight - 3.0) * step.wing_blend;
  // As the lift pair powers down, incidence supplies normal load. Asking the V-tail for direct lift here would oppose its pitch
  // command in a bank. Restore direct lift authority as the rear pair and upright front pair return.
  vertical_weight *= 1.0 - (1.0 - actuation.rear_duty_limit) * step.sin_tilt;
  // The wing-borne front pair controls airspeed. Keep forward force as high a priority as the baseline vertical force when
  // rolling out of a bank.
  const double forward_weight = 1.0 + 2.0 * step.surface_share;
  const double moment_weight = 15.0 / (weight * m.span_m * 0.5);
  const Wrench scale{forward_weight / weight, 0.45 / weight, vertical_weight / weight,
                     moment_weight,           moment_weight, moment_weight};

  RotorEffects rotors = RotorEffectsOf(step);
  // Use the same mixing in the solver and at the actuators. At full wing authority each rotor pair supplies collective, leaving
  // lateral moments to the aileron and differential V-tail while preserving their pitch trim.
  if (step.surface_share != 0.0) {
    for (const auto& [first, second] : {kForwardPair, kLiftPair}) {
      for (std::size_t axis = 0; axis < kAxisCount; ++axis) {
        ShareCollective(rotors.effects[first][axis], rotors.effects[second][axis], step.surface_share);
      }
    }
  }
  const bool converting = request.cruise ? s.tilt_deg < 88.0 : s.tilt_deg > 0.01 || memory.returning_to_hover;
  const SurfaceEffects surfaces = SurfaceEffectsOf(step, converting);

  // What the air already does, with each surface in the middle of its window.
  Wrench base{s.aero_force_n.x,   s.aero_force_n.y,   s.aero_force_n.z,
              s.aero_moment_nm.x, s.aero_moment_nm.y, s.aero_moment_nm.z};
  ActuatorEffects effects;
  Wrench target;
  for (std::size_t axis = 0; axis < kAxisCount; ++axis) {
    for (std::size_t i = 0; i < kRotorCount; ++i) effects[i][axis] = rotors.effects[i][axis] * scale[axis];
    for (std::size_t i = 0; i < surfaces.effects.size(); ++i) {
      const auto& [centre, half_range] = surfaces.windows[i];
      const double effect = surfaces.effects[i][axis];
      effects[kRotorCount + i][axis] = effect * half_range * scale[axis];
      base[axis] += effect * (centre - s.surfaces[i]);
    }
    target[axis] = (wanted[axis] - base[axis]) * scale[axis];
  }

  // During conversion the pilot's slew schedule deliberately favours small increments. In hover a finite servo speed is only a
  // bound.
  const TravelWindows* const windows = profile_.surface_motion && !converting ? &surfaces.windows : nullptr;
  SplitSolution solution{.wrench = Allocate(effects, target, windows)};
  if (step.surface_share == 0.0) {
    RotorValues torque_yaw = rotors.torque_yaw_nm;
    for (double& value : torque_yaw) value *= scale[kYawAxis];
    solution = SplitForYaw(effects, target, solution.wrench, torque_yaw, windows);
  }
  const ActuatorValues& result = solution.wrench.actuators;

  RotorValues share{result[0], result[1], result[2], result[3]};
  if (step.surface_share != 0.0) {
    for (const auto& [first, second] : {kForwardPair, kLiftPair}) {
      ShareCollective(share[first], share[second], step.surface_share);
    }
  } else if (memory.returning_to_hover) {
    // In fast inflow even a tiny positive thrust asks for the zero-thrust advance RPM. Keep the unloaded front pair on a common
    // command as it coasts through that point.
    const auto& [first, second] = kForwardPair;
    const double peak = MaxOf(share[first], share[second]);
    ShareCollective(share[first], share[second], step.fraction * (1.0 - SmoothProgress(peak / 0.01)));
  }
  if (profile_.wing_control && request.cruise && step.wing_blend > 0.65 && actuation.rear_duty_limit > 0.0) {
    // The V-tail corrects pitch directly. Once the wing carries the load, keep the slower lift pair from chasing the same
    // corrections and drawing current on each reversal.
    const double hold = SmoothProgress((step.wing_blend - 0.65) / 0.35) *
                        std::exp(-step.dt_s / profile_.wing_control->rear_collective_filter_s);
    for (const std::size_t i : {kLiftPair.first, kLiftPair.second}) {
      const double previous = Limit(Quotient(actuation.thrusts_n[i], rotors.thrust_limit_n[i]), 0.0, 1.0);
      share[i] += hold * (previous - share[i]);
    }
  }
  for (std::size_t i = 0; i < kRotorCount; ++i) actuation.thrusts_n[i] = share[i] * rotors.thrust_limit_n[i];
  for (std::size_t i = 0; i < surfaces.windows.size(); ++i) {
    actuation.surfaces[i] = surfaces.windows[i].centre + surfaces.windows[i].half_range * result[kRotorCount + i];
  }

  // Report the residual of the bounded solve; the rotor fractions are the command sent to the drives.
  CompensatedSum squares;
  for (std::size_t axis = 0; axis < kAxisCount; ++axis) {
    squares.Add(Power(Made(effects, result, axis) - target[axis], 2));
  }
  using foundation::numeric::Degrees;
  report_ = ControlReport{.preset = preset_name_,
                          .roll_deg = Degrees(step.attitude.bank_rad),
                          .sideslip_deg = request.cruise && step.fraction > 0.0
                                              ? std::optional<double>(Degrees(step.sideslip_rad))
                                              : std::nullopt,
                          .pitch_deg = Degrees(step.attitude.pitch_rad),
                          .heading_deg = foundation::numeric::FloorModulo(Degrees(memory.heading_rad), 360.0),
                          .climb_mps = step.climb_mps,
                          .speed_mps = step.speed_mps,
                          .tilt = step.tilt_target,
                          .solved = solution.wrench.solved,
                          .residual = Power(squares.Value(), 0.5),
                          .rotor_yaw_share = solution.yaw_share,
                          .allocation = ControlReport::Allocation{.torque_nm = step.torque_nm,
                                                                  .force_n = force,
                                                                  .thrust_limit_n = rotors.thrust_limit_n,
                                                                  .rotor_fraction = share,
                                                                  .surfaces = actuation.surfaces}};
}

WrenchSolution SolveWrench(const ActuatorEffects& effects, const Wrench& target) {
  std::array<std::byte, 16384> storage;
  std::pmr::monotonic_buffer_resource scratch(storage.data(), storage.size());
  WrenchSolution solution;
  solution.solved = engine::simulation::control::simple_flight::bounded_wrench::Allocate(
      effects, target, kLowest, kHighest, solution.actuators, scratch);
  return solution;
}

WrenchSolution Kp2Controller::Allocate(const ActuatorEffects& effects, const Wrench& target,
                                       const TravelWindows* windows) const {
  // Seven actuators answer six rows, fewer where an actuator has no effect, so many answers make the same forces and moments.
  // The solver's ridge is too small to choose among them once an actuator is at a limit: from a symmetric request it gave one
  // rotor nothing, the other three more and the aileron the difference, and a different such answer a tick later (KP-2C rocked
  // its rotor pairs by 60 to 90 % through the return to the hover until 2026-11-30). The cruise keeps the solver's own answer,
  // as flown and tested.
  const WrenchSolution solution = SolveWrench(effects, target);
  if (request.cruise) return solution;

  constexpr double kNarrow = 1e-8;  // a window without room
  ActuatorEffects effect = effects;
  ActuatorValues effort = solution.actuators;
  ActuatorValues low = kLowest;
  ActuatorValues high = kHighest;
  if (windows) {
    // The bounded solve uses [-1, 1] inside each reachable window. Zero in that coordinate is the moving midpoint. Minimising
    // it repeatedly can hold 15 degrees of tail trim in a steady hover. Choose among equivalent wrenches in physical stop
    // fractions.
    for (std::size_t i = 0; i < windows->size(); ++i) {
      const auto& [centre, half_range] = (*windows)[i];
      const std::size_t actuator = kRotorCount + i;
      for (double& value : effect[actuator]) value = half_range > kNarrow ? value / half_range : 0.0;
      effort[actuator] = centre + half_range * effort[actuator];
      low[actuator] = centre - half_range;
      high[actuator] = centre + half_range;
    }
  }
  const Directions basis = SameWrenchDirections(effect);
  if (basis.count == 0) return solution;
  double freedom = std::abs(Along(basis.vectors[0], effort));
  for (const ActuatorValues& direction : basis.All()) freedom = MaxOf(freedom, std::abs(Along(direction, effort)));
  if (freedom < 1e-9) return solution;

  WrenchSolution small{.actuators = SmallestWithin(effort, basis, low, high), .solved = solution.solved};
  if (windows) {
    for (std::size_t i = 0; i < windows->size(); ++i) {
      const auto& [centre, half_range] = (*windows)[i];
      double& value = small.actuators[kRotorCount + i];
      value = half_range > kNarrow ? Limit((value - centre) / half_range, -1.0, 1.0) : solution.actuators[kRotorCount + i];
    }
  }
  // Dykstra ends inside the limits; it is taken only if it ended on the same wrench as well.
  ActuatorValues change;
  for (std::size_t i = 0; i < kActuatorCount; ++i) change[i] = small.actuators[i] - solution.actuators[i];
  Wrench drift;
  for (std::size_t axis = 0; axis < kAxisCount; ++axis) drift[axis] = Made(effects, change, axis);
  return LargestMagnitude(drift) < 1e-6 ? small : solution;
}

Kp2Controller::SplitSolution Kp2Controller::SplitForYaw(const ActuatorEffects& effects, const Wrench& target,
                                                        const WrenchSolution& solution, const RotorValues& torque_yaw,
                                                        const TravelWindows* windows) const {
  // Where the rotors alone cannot turn the aircraft, their turning split is set here, not by the solver.
  //
  // One direction of the four rotor thrusts changes neither the vertical force nor the roll and pitch moments: the diagonal
  // pairs against each other. The solver takes whatever it needs of it for the yaw moment, which costs it nothing else. Where
  // that direction makes almost no yaw, it drove the pairs to their limits for a few newton metres and swapped them with every
  // change of sign (KP-2A hunted through the first eleven seconds of every conversion until 2026-11-30). There the split is
  // damped by the yaw it can make, kept within the room the rotors have, and the rest is solved again without it. The damping
  // is a share of the demand: a small one hunting about zero hardly moves the split, a held pedal still gets what the rotors
  // have room for.
  const auto rotors_of = [](const ActuatorValues& values) { return RotorValues{values[0], values[1], values[2], values[3]}; };
  const SplitSolution as_solved{.wrench = solution, .yaw_share = 1.0};

  RotorValues split;
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    std::array<std::array<double, 3>, 3> others;  // the vertical force and both moments of the other three
    for (std::size_t row = 0; row < 3; ++row) {
      for (std::size_t j = 0, at = 0; j < kRotorCount; ++j)
        if (j != i) others[row][at++] = effects[j][row + 2];
    }
    const double volume = Determinant(others[0], others[1], others[2]);
    split[i] = i % 2 == 0 ? volume : -volume;
  }
  double top = LargestMagnitude(split);
  if (top < 1e-12) return as_solved;
  RotorValues senses;
  for (std::size_t i = 0; i < kRotorCount; ++i) senses[i] = aircraft_->rotor_senses[i];
  if (Along(split, senses) < 0.0) top = -top;
  for (double& value : split) value /= top;

  Wrench effect;
  for (std::size_t axis = 0; axis < kAxisCount; ++axis) {
    effect[axis] = Along(split, {effects[0][axis], effects[1][axis], effects[2][axis], effects[3][axis]});
  }
  const double gain = effect[kYawAxis];
  const double by_torque = Along(split, torque_yaw);
  if (by_torque <= 0.0) return as_solved;
  const double measure = gain / by_torque;
  FadeWindow window = measure >= 0.0 ? kYawSplitNear : kYawSplitFar;
  if (measure < 0.0 && request.cruise && profile_.yaw_bandwidth) {
    window.full = profile_.yaw_bandwidth->full_reverse_authority;
  }
  const double by_surfaces =
      (std::abs(effects[kRotorCount + 1][kYawAxis]) + std::abs(effects[kRotorCount + 2][kYawAxis])) / by_torque;
  const double share = MaxOf(window.Share(std::abs(measure)), SmoothProgress(by_surfaces / kYawSplitSurfaces));
  if (share >= 1.0) return as_solved;

  const double square = Along(split, split);
  const double given = Along(split, rotors_of(solution.actuators)) / square;
  const double rest = Made(effects, solution.actuators, kYawAxis) - gain * given;
  const double price = (1.0 - share) * by_torque;
  const double damping = gain * gain / (gain * gain + price * price);
  double wanted = gain != 0.0 ? (target[kYawAxis] - rest) * damping / gain : 0.0;

  ActuatorEffects held = effects;
  Wrench left = target;
  for (std::size_t axis = 0; axis < kAxisCount; ++axis) {
    for (std::size_t i = 0; i < kRotorCount; ++i) held[i][axis] -= split[i] * effect[axis] / square;
    left[axis] -= wanted * effect[axis];
  }
  const WrenchSolution again = Allocate(held, left, windows);
  const double drift = Along(split, rotors_of(again.actuators)) / square;
  RotorValues level;
  for (std::size_t i = 0; i < kRotorCount; ++i) level[i] = again.actuators[i] - drift * split[i];
  // A rotor pushed to its limit would drop the lift or the roll the others were solved for.
  std::optional<double> room;
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const bool rises = (split[i] > 0.0) == (wanted > 0.0);
    const double own = split[i] != 0.0 ? (rises ? 1.0 - level[i] : level[i]) / std::abs(split[i]) : 1.0;
    room = room ? MinOf(*room, own) : own;
  }
  const double reach = MaxOf(0.0, *room);
  wanted = Limit(wanted, -reach, reach);

  SplitSolution damped{.wrench = again, .yaw_share = damping};
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    damped.wrench.actuators[i] = Limit(level[i] + wanted * split[i], 0.0, 1.0);
  }
  return damped;
}

}  // namespace aerodt::engine::control
