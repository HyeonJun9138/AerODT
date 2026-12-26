#pragma once

// How an aircraft state is carried forward between observations.
//
// This is the kinematics the Data Alignment / State Estimation step uses, on its own so both the current state and a
// predicted path are produced by the same arithmetic rather than by two similar-looking pieces of code.
//
// Two models are offered. Constant velocity keeps the observed velocity vector, which is a straight line through space.
// A coordinated turn keeps the observed turn rate as well: the horizontal velocity is rotated about the local vertical
// while it is integrated, so an aircraft in a turn is carried around the turn instead of flying out of it. Both are
// estimates from what a surveillance feed reports, never a filed route.
//
// Pure functions in ECEF metres: no storage, transport or rendering here.

#include <optional>

#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::engine::live_twin {

using foundation::geodesy::Ecef;

// Positive heading grows clockwise from north, and a right-handed rotation about the local vertical turns
// counter-clockwise seen from above, so a right turn is a negative rotation about "up".
inline constexpr double kTurnSign = -1.0;
// Below this the arc and the straight line differ by less than a millimetre over a minute, so the simpler form is used
// and no division by zero can happen.
inline constexpr double kNegligibleRateRadS = 1e-9;

struct Motion {
  Ecef position_m{};
  Ecef velocity_mps{};
};

// The local vertical (geodetic normal) as a unit vector in ECEF.
[[nodiscard]] Ecef UpAt(double latitude_deg, double longitude_deg);

// Degrees per second between two ground tracks, along the shorter arc.
//
// Nothing when it cannot be measured. The limit is what an airliner actually flies, a standard rate turn, so a jump in
// a noisy track report becomes a firm turn rather than an impossible one.
[[nodiscard]] std::optional<double> TurnRateBetween(std::optional<double> previous_heading_deg,
                                                    std::optional<double> heading_deg, double gap_s, double limit_dps);

// Take part of a newly measured turn rate, keeping the rest of the old one.
[[nodiscard]] std::optional<double> BlendTurnRate(std::optional<double> previous_dps, std::optional<double> measured_dps,
                                                  double gain);

// Position and velocity `dt_s` seconds on, turning about the local vertical.
//
// With no turn rate this is the straight line the constant-velocity model draws. With one it is the exact arc of a
// constant-rate turn: the vertical part of the velocity is untouched, so a climbing turn still climbs.
[[nodiscard]] Motion AdvanceState(const Ecef& position_m, const Ecef& velocity_mps, const Ecef& up,
                                  std::optional<double> turn_rate_dps, double dt_s);

// The ground track after turning at that rate, or the old one when it cannot turn.
[[nodiscard]] std::optional<double> HeadingAfter(std::optional<double> heading_deg, std::optional<double> turn_rate_dps,
                                                 double dt_s);

}  // namespace aerodt::engine::live_twin
