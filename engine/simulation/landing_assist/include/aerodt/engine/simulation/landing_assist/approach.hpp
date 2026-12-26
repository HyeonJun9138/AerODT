#pragma once

// The approach a scenario flies: a decelerating glide, a stop over the pad, a vertical descent.
//
// This is a kinematic profile, not FastPhysics (ADR 20261123_uam_landing_assist): the landing display needs a pose and a
// velocity at each moment, and a profile is enough to look at a deck from the way an eVTOL would. Wind pushes the vehicle off
// the line and a correction brings it back, so there is a drift to show. Everything is in the deck frame.

#include <vector>

#include "aerodt/engine/contracts/landing_assist.hpp"

namespace aerodt::engine::simulation::landing_assist {

struct ApproachSettings {
  double course_deg{0.0};           // direction of travel in the deck frame (0 = along +x)
  double start_distance_m{400.0};
  double start_height_m{70.0};
  double start_speed_mps{22.0};
  double decision_height_m{30.0};   // where it stops over the pad and the landing is decided
  double glide_end_m{12.0};         // how short of the pad the glide ends
  double glide_end_speed_mps{2.5};
  double hover_s{4.0};
  double descent_mps{1.5};
  double flare_height_m{5.0};
  double flare_mps{0.6};
  double after_s{2.0};
  double wind_mps{0.0};             // strength of the gusts the hold has to fight
  double wind_phase{0.0};
};

class ApproachProfile {
 public:
  // Refuses a speed of zero, which would never arrive (numeric::ZeroDivision).
  explicit ApproachProfile(const ApproachSettings& settings = {});

  [[nodiscard]] const ApproachSettings& Settings() const { return settings_; }
  [[nodiscard]] double GlideLengthM() const { return glide_length_m_; }
  [[nodiscard]] double GlideS() const { return glide_s_; }
  [[nodiscard]] double RepositionS() const { return reposition_s_; }
  // When it is stopped over the pad at the decision height.
  [[nodiscard]] double DecisionS() const { return decision_s_; }
  [[nodiscard]] double DescentStartS() const { return descent_start_s_; }
  [[nodiscard]] double TouchdownS() const { return touchdown_s_; }
  [[nodiscard]] double DurationS() const { return duration_s_; }

  // The nominal path with what the wind does to it.
  [[nodiscard]] foundation::math::Vector3 PositionAt(double t) const;
  // Position, velocity and attitude (yaw along the course, pitch from deceleration, roll from turns). The rates are taken
  // over `dt` to either side. Before the start and after the end the vehicle is where the approach starts and ends.
  [[nodiscard]] contracts::LandingPose PoseAt(double t, double dt = 0.05) const;
  [[nodiscard]] contracts::LandingPhase PhaseAt(double t) const;
  // The nominal track as points (for the guidance ribbon), every `step_s` and at the touchdown.
  [[nodiscard]] std::vector<foundation::math::Vector3> Path(double step_s = 1.0) const;

 private:
  struct WindOffset {
    double lateral_m{};
    double along_m{};
  };
  [[nodiscard]] foundation::math::Vector3 NominalAt(double t) const;
  // The part of the position the wind has put off the line.
  [[nodiscard]] WindOffset WindAt(double t) const;

  ApproachSettings settings_;
  double course_cos_{};
  double course_sin_{};
  double glide_length_m_{};
  double glide_s_{};
  double reposition_s_{};
  double decision_s_{};
  double descent_start_s_{};
  double fast_descent_s_{};  // from the decision height down to the flare
  double touchdown_s_{};
  double duration_s_{};
};

}  // namespace aerodt::engine::simulation::landing_assist
