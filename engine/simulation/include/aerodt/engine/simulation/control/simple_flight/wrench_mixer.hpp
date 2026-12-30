#pragma once

#include <array>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/actuation/rotor_actuator.hpp"
#include "aerodt/engine/simulation/actuation/tilt_actuator.hpp"
#include "aerodt/engine/simulation/actuation/control_surface_actuator.hpp"
#include "aerodt/engine/simulation/aerodynamics/aerodynamic_model.hpp"
#include "aerodt/engine/simulation/control/simple_flight/tiltrotor_mixer.hpp"
#include "aerodt/engine/simulation/control/simple_flight/airframe.hpp"
#include "aerodt/engine/simulation/control/simple_flight/compact_wrench.hpp"

namespace aerodt::engine::simulation::control::simple_flight {

struct MixerRotor {
  std::string id;
  std::size_t command_index{};
  actuation::RotorParameters parameters;
};
struct MixerTilt {
  std::string id;
  std::size_t command_index{};
  std::size_t rotor_index{};
  actuation::TiltParameters parameters;
};
struct MixerSurface {
  std::string id;
  std::size_t command_index{};
  actuation::ControlSurfaceParameters actuator;
  aerodynamics::LiftingSurface surface;
};
struct WrenchMixerModel {
  MixerParameters limits;
  std::vector<MixerRotor> rotors;
  std::vector<MixerTilt> tilts;
  std::vector<MixerSurface> surfaces;
  std::vector<aerodynamics::DragFace> drag_faces;
  aerodynamics::AerodynamicEnvironment environment;
  double force_scale_n{1.0};
  double moment_scale_nm{1.0};
  double moment_priority{1.0};
  double vertical_priority{1.0};
  Airframe airframe{Airframe::vtol_front_tiltrotor};
};
// A transient view of the current actuator state; the runtime retains ownership.
struct MixerFeedback {
  foundation::math::Quaternion body_to_ned;
  foundation::math::Vector3 velocity_ned_mps;
  std::vector<foundation::math::Quaternion> rotor_rotations;
  std::vector<double> surface_angles_rad;
  double fixed_lift_limit{1.0};
};
struct WrenchAllocation {
  std::vector<double> commands;
  contracts::Wrench requested;
  contracts::Wrench predicted;
  contracts::Wrench residual;
  std::vector<bool> lower_saturated;
  std::vector<bool> upper_saturated;
  bool solver_converged{};
};

// Bounded allocation, housed exclusively in the SimpleFlight mixer family.
class WrenchMixer final {
 public:
  explicit WrenchMixer(WrenchMixerModel model);
  // One trim search varies attitude while rotor geometry, air density and
  // the requested wrench stay fixed. The mixer must outlive the search.
  class TrimSweep final {
   public:
    // In which the search compares residuals.
    struct Units { double force_n{1.0}, moment_nm{1.0}; };
    TrimSweep(const WrenchMixer& mixer, const contracts::Wrench& request, const MixerFeedback& measured,
              const aerodynamics::AerodynamicEnvironment& environment, const Units& units);
    TrimSweep(const WrenchMixer& mixer, const contracts::Wrench& request, const MixerFeedback& measured)
        : TrimSweep(mixer, request, measured, mixer.Model().environment, {}) {}
    void At(const foundation::math::Quaternion& attitude, WrenchAllocation& result);

    // Whether the views below tell anything and no attitude can be refused. False with numbers out of the ordinary, units
    // that are not positive among them, and for surfaces whose directions are not at right angles: then every attitude
    // has to be allocated, one after the other.
    [[nodiscard]] bool Judges() const noexcept { return judges_; }
    // An attitude seen from afar. An allocation there leaves a residual whose larger part, |force| / force_n or
    // |moment| / moment_nm, squared, is never below the least one. It is zero where nothing is known.
    struct View {
      foundation::math::Quaternion attitude{};
      double least_residual_squared{};
      foundation::math::UnitRotation body_to_ned{};
      compact::Glimpse glimpse{};
    };
    [[nodiscard]] View LookAt(const foundation::math::Quaternion& attitude) const;
    // The same allocation as above, without its saturation marks. True if it tells more about other attitudes.
    [[nodiscard]] bool At(const View& view, WrenchAllocation& result);
    // Raises the least residual by what the last allocation told.
    void Reconsider(View& view) const;

   private:
    void Judge(View& view, const compact::Miss& miss) const;
    const WrenchMixer& mixer_;
    const contracts::Wrench request_;
    const aerodynamics::AerodynamicEnvironment environment_;
    const Units units_;
    bool compact_{}, judges_{};
    compact::Bounds bounds_;
    compact::Nacelles nacelles_;
    compact::Six request_scaled_{};
    foundation::math::Vector3 relative_velocity_ned_{};
    bool moving_{};
    std::array<compact::Miss, 4> misses_;  // the last directions in which the request was missed
    std::size_t missed_{};                 // how many there have been
    bool telling_{true};                   // false once a small residual turned out to be nothing but damping
    // Only for the general allocation.
    MixerFeedback feedback_;
    std::vector<actuation::RotorOutput> full_power_;
  };
  void SetEnvironment(const aerodynamics::AerodynamicEnvironment& environment) {
    environment.Validate();
    model_.environment = environment;
  }
  [[nodiscard]] WrenchAllocation Allocate(const contracts::Wrench& requested,
      const MixerFeedback& feedback, double tilt_command, bool rotor_cutoff = false) const;
  [[nodiscard]] contracts::Wrench Predict(const std::vector<double>& commands,
      const MixerFeedback& feedback) const;
  [[nodiscard]] const WrenchMixerModel& Model() const noexcept { return model_; }
  // Whether nothing about the airframe itself can be refused, and its controls are few enough for compact_wrench.hpp.
  [[nodiscard]] bool IsOrdinary() const noexcept { return geometry_.fits; }
  // Whether compact_wrench.hpp may answer, which refuses no attitude and no request. Anything else goes to
  // AllocateInto, which also does the refusing.
  [[nodiscard]] bool IsCompact(const contracts::Wrench& requested, const MixerFeedback& feedback,
                               const aerodynamics::AerodynamicEnvironment& environment) const;
 private:
  void LimitLiftRotors(double limit, std::span<double> lower, std::span<double> upper) const;
  void AllocateInto(const contracts::Wrench& requested, const MixerFeedback& feedback,
                    double tilt, bool rotor_cutoff, const aerodynamics::AerodynamicEnvironment& environment,
                    std::span<const actuation::RotorOutput> full_power, WrenchAllocation& out) const;
  void AllocateCompact(const compact::Condition& condition, const contracts::Wrench& requested, const compact::Six& requested_scaled,
                       double tilt, const compact::Bounds& bounds, bool marks, WrenchAllocation& out) const;
  WrenchMixerModel model_;
  std::vector<std::size_t> lift_rotors_;
  std::vector<actuation::RotorActuator> rotors_;
  std::vector<aerodynamics::CheckedSurface> surfaces_;
  compact::Geometry geometry_;
  compact::Bounds bounds_;
};

}  // namespace aerodt::engine::simulation::control::simple_flight
