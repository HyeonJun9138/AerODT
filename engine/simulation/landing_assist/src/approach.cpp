#include "aerodt/engine/simulation/landing_assist/approach.hpp"

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation::landing_assist {
namespace {

using contracts::LandingPhase;
using contracts::LandingPose;
using foundation::math::Vector3;
using foundation::numeric::Degrees;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;

constexpr double kGravityMps2 = 9.81;

double Smooth(double k) {
  k = MinOf(MaxOf(k, 0.0), 1.0);
  return k * k * (3 - 2 * k);
}

}  // namespace

ApproachProfile::ApproachProfile(const ApproachSettings& settings)
    : settings_(settings),
      course_cos_(std::cos(Radians(settings.course_deg))),
      course_sin_(std::sin(Radians(settings.course_deg))) {
  const ApproachSettings& s = settings_;
  glide_length_m_ = foundation::numeric::Hypot(s.start_distance_m - s.glide_end_m, s.start_height_m - s.decision_height_m);
  glide_s_ = Quotient(2 * glide_length_m_, s.start_speed_mps + s.glide_end_speed_mps);
  reposition_s_ = Quotient(2 * s.glide_end_m, s.glide_end_speed_mps);
  decision_s_ = glide_s_ + reposition_s_;
  descent_start_s_ = decision_s_ + s.hover_s;
  fast_descent_s_ = Quotient(MaxOf(s.decision_height_m - s.flare_height_m, 0.0), s.descent_mps);
  touchdown_s_ = descent_start_s_ + fast_descent_s_ + Quotient(s.flare_height_m, s.flare_mps);
  duration_s_ = touchdown_s_ + s.after_s;
}

Vector3 ApproachProfile::NominalAt(double t) const {
  const ApproachSettings& s = settings_;
  double along = 0.0;
  double height = 0.0;
  if (t <= glide_s_) {
    const double deceleration =
        Quotient(s.start_speed_mps - s.glide_end_speed_mps, glide_s_);  // refused when there is no glide to be on
    const double k = (s.start_speed_mps * t - 0.5 * deceleration * t * t) / glide_length_m_;
    along = -s.start_distance_m + (s.start_distance_m - s.glide_end_m) * k;
    height = s.start_height_m + (s.decision_height_m - s.start_height_m) * k;
  } else if (t <= decision_s_) {
    const double k = (t - glide_s_) / reposition_s_;
    // Decelerating from the glide's end speed to a stop: s(k) = 2k - k^2 of the distance.
    along = -s.glide_end_m + s.glide_end_m * (2 * k - k * k);
    height = s.decision_height_m;
  } else if (t <= descent_start_s_) {
    height = s.decision_height_m;
  } else {
    const double fall_s = t - descent_start_s_;
    if (fall_s <= fast_descent_s_) {
      height = s.decision_height_m - s.descent_mps * fall_s;
    } else {
      height = MaxOf(s.flare_height_m - s.flare_mps * (fall_s - fast_descent_s_), 0.0);
    }
  }
  return {along * course_cos_, along * course_sin_, height};
}

ApproachProfile::WindOffset ApproachProfile::WindAt(double t) const {
  if (settings_.wind_mps <= 0) return {};
  // Gusts matter most once slow; on the glide the vehicle crabs and holds the line well.
  const double slow = Smooth((t - glide_s_ * 0.7) / (glide_s_ * 0.3 + 1e-9));
  const double settled = 1 - Smooth((t - touchdown_s_ + 1.5) / 1.5);
  const double amplitude = 0.45 * settings_.wind_mps * slow * settled;
  const double phase = settings_.wind_phase;
  return {amplitude * (std::sin(0.21 * t + phase) + 0.45 * std::sin(0.57 * t + 2.1 * phase)),
          0.5 * amplitude * std::sin(0.33 * t + 1.3 * phase + 0.7)};
}

Vector3 ApproachProfile::PositionAt(double t) const {
  const Vector3 nominal = NominalAt(t);
  const auto [lateral, along] = WindAt(t);
  return {nominal.x + along * course_cos_ - lateral * course_sin_, nominal.y + along * course_sin_ + lateral * course_cos_,
          nominal.z};
}

LandingPose ApproachProfile::PoseAt(double t, double dt) const {
  t = MinOf(MaxOf(t, 0.0), duration_s_);
  const Vector3 here = PositionAt(t);
  const double before_s = MaxOf(t - dt, 0.0);
  const double after_s = MinOf(t + dt, duration_s_);
  const Vector3 before = PositionAt(before_s);
  const Vector3 after = PositionAt(after_s);
  const double span = MaxOf(after_s - before_s, 1e-6);
  const Vector3 long_before = PositionAt(MaxOf(t - 2 * dt, 0.0));
  const Vector3 long_after = PositionAt(MinOf(t + 2 * dt, duration_s_));
  const double ax = Quotient(long_after.x - 2 * here.x + long_before.x, 4 * dt * dt);
  const double ay = Quotient(long_after.y - 2 * here.y + long_before.y, 4 * dt * dt);
  const double along_accel = ax * course_cos_ + ay * course_sin_;
  const double side_accel = -ax * course_sin_ + ay * course_cos_;

  LandingPose pose;
  pose.t = t;
  pose.x = here.x;
  pose.y = here.y;
  pose.z = here.z;
  pose.yaw_deg = settings_.course_deg;
  pose.phase = PhaseAt(t);
  pose.grounded = t >= touchdown_s_ - 1e-6;
  if (!pose.grounded) {
    pose.vx = (after.x - before.x) / span;
    pose.vy = (after.y - before.y) / span;
    pose.vz = (after.z - before.z) / span;
    pose.pitch_deg = MaxOf(MinOf(-Degrees(std::atan2(along_accel, kGravityMps2)) * 1.2, 12.0), -8.0);
    pose.roll_deg = MaxOf(MinOf(Degrees(std::atan2(side_accel, kGravityMps2)) * 1.2, 15.0), -15.0);
  }
  return pose;
}

// At the very moment a phase ends its name is already the next one's, while the position (NominalAt) is still the old one's.
LandingPhase ApproachProfile::PhaseAt(double t) const {
  if (t < glide_s_) return LandingPhase::kApproach;
  if (t < decision_s_) return LandingPhase::kReposition;
  if (t < descent_start_s_) return LandingPhase::kDecision;
  if (t < touchdown_s_) return LandingPhase::kDescent;
  return LandingPhase::kLanded;
}

std::vector<Vector3> ApproachProfile::Path(double step_s) const {
  if (!(step_s > 0.0)) throw std::invalid_argument("the step between two points of the path must be positive");
  std::vector<Vector3> points;
  for (double t = 0.0; t < touchdown_s_; t += step_s) points.push_back(NominalAt(t));
  points.push_back(NominalAt(touchdown_s_));
  return points;
}

}  // namespace aerodt::engine::simulation::landing_assist
