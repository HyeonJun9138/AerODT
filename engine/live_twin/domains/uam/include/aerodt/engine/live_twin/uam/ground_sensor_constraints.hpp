#pragma once

// Ground observations constrain the existing posterior, never simulator truth.
//
// An explicit stop captures a candidate pose immediately and confirms it using advancing observations. Retained
// measurements keep their original sample age.

#include "aerodt/engine/contracts/sensor_estimation.hpp"
#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/models/uam_alignment.hpp"

namespace aerodt::engine::live_twin::uam {

struct GroundConstraint {
  contracts::SensorPosterior state;
  bool stationary{false};           // standing still, confirmed by fresh observations of every sensor
  bool surface_constrained{false};  // on the height of the deck it reports to stand on
};

// `state` is the posterior of this moment, `old` the one before it (null when there is none), and `enabled` whether the
// operator wants the filter to hold anything. Throws std::bad_optional_access when it has to compare the attitude with a
// held one and the variance of an angle cannot be read (see ReceivedSensors).
[[nodiscard]] GroundConstraint Constrain(contracts::SensorPosterior state, const contracts::SensorPosterior* old,
                                         const contracts::ReceivedSensors& received, double target_time, bool enabled,
                                         const models::AlignmentModel& model);

}  // namespace aerodt::engine::live_twin::uam
