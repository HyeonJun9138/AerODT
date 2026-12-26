#pragma once

// Versioned analytical model definition and bounded operator preferences of the filter that turns received sensors into
// one navigation state (engine/live_twin/domains/uam).

#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

// What an operator may choose. The numbers stay as they were given, 2 or 2.0: they are saved, shown, and part of the text
// a display context is named after.
struct AlignmentSettings {
  using Number = foundation::records::Number;

  bool enabled{true};           // false: every fix is taken as it is
  Number coast_seconds;         // how long a state may be predicted without a fix
  Number gate_sigma;            // a fix farther from the prediction than this is an outlier
  Number attitude_seconds;      // time constant of the attitude
  Number max_sigma_m;           // prediction stops before the uncertainty exceeds this
  Number max_alignment_skew_s;  // GNSS and barometer this far apart in time are not merged

  // These settings with an operator's changes. Throws std::invalid_argument, with the text the operator reads, for a name
  // nobody knows, a value of the wrong kind or one outside its bounds.
  [[nodiscard]] AlignmentSettings With(const foundation::records::Json& changes) const;
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The lowest and highest value of every setting that has bounds.
struct AlignmentBounds {
  std::string_view name;
  foundation::records::Number AlignmentSettings::*setting;
  foundation::records::Number low;
  foundation::records::Number high;
};
[[nodiscard]] const std::vector<AlignmentBounds>& BoundsOfAlignment();

// How much an aircraft may change its velocity in each phase of flight: variance of the acceleration.
class ProcessVariance {
 public:
  [[nodiscard]] static ProcessVariance FromRecord(const foundation::records::Json& record);
  // Of a phase the model does not name: the default.
  [[nodiscard]] double Of(std::string_view phase) const;

 private:
  std::vector<std::pair<std::string, double>> by_phase_;
  double default_{};
};

// When an aircraft on its deck counts as standing still, and when it no longer does.
struct GroundConstraints {
  double acquire_seconds{};
  double acquire_speed_mps{};
  double release_speed_mps{};
  double max_angular_rate_radps{};
  double max_sample_age_s{};
  double hold_grace_s{};
  double surface_gate_m{};
  double attitude_gate_deg{};
  double attitude_gate_sigma{};
  std::int64_t motion_confirm_samples{};
  double position_gate_sigma{};
  double minimum_position_gate_m{};

  [[nodiscard]] static GroundConstraints FromRecord(const foundation::records::Json& record);
};

// The filter's own constants (models/packages/uam_sensor_alignment).
struct AlignmentModel {
  AlignmentSettings defaults;
  ProcessVariance process_variance;
  std::int64_t reacquire_samples{};  // fixes that agree with each other after an outage
  GroundConstraints ground_constraints;
  double attitude_max_rate_dps{};
  double expiry_seconds{};  // a state without a fix for this long is gone

  [[nodiscard]] static AlignmentModel FromRecord(const foundation::records::Json& model);
};

}  // namespace aerodt::models
