#pragma once

// Satellite orbit propagation: the satellites of a live tick, and the bounded path drawn for one of them.
//
// Positions are earth-fixed (WGS84/ECEF), times are Unix seconds (UTC). The orbit model answers in the frame of
// the equator and equinox of the date; the turn of the earth to that frame is the mean sidereal time only: a
// visualization-grade approximation without UT1 or polar motion.

#include <cstddef>
#include <functional>
#include <optional>
#include <span>
#include <vector>

#include "aerodt/engine/live_twin/satellite/sgp4_orbit.hpp"
#include "aerodt/engine/live_twin/satellite/visibility.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::live_twin::satellite {

inline constexpr double kOrbitEarthRadiusKm = 6378.137;
inline constexpr double kEarthMuKm3S2 = 398600.4418;
inline constexpr double kEarthRotationRadS = 7.29211514670698e-5;
inline constexpr std::size_t kMaxPathPoints = 600;
inline constexpr int kMaxPathSpanS = 6 * 3600;
inline constexpr int kDenseWindowS = 240;
inline constexpr int kDenseStepS = 2;

struct EcefState {
  foundation::geodesy::Ecef position_m{};
  foundation::geodesy::Ecef velocity_mps{};
};

// A moment as the orbit model wants it, with the angle the earth has turned to. Every satellite of a tick
// shares one, so the sidereal time is worked out once and not for each of them.
struct OrbitMoment {
  double julian_day{};       // whole days
  double julian_fraction{};  // the rest, in [0, 1)
  double sidereal_cosine{};
  double sidereal_sine{};

  // Throws std::invalid_argument for NaN and std::overflow_error for an infinite time.
  [[nodiscard]] static OrbitMoment At(double unix_time_s);
};

// Earth-fixed position and velocity; nothing when the model failed.
[[nodiscard]] std::optional<EcefState> ToEarthFixed(const Sgp4State& state, const OrbitMoment& moment);
[[nodiscard]] std::optional<EcefState> PropagateEcef(const Sgp4Orbit& orbit, const OrbitMoment& moment,
                                                    ResonanceProgress* progress = nullptr);
[[nodiscard]] std::optional<EcefState> PropagateEcef(const Sgp4Orbit& orbit, double unix_time_s);

// ---------------------------------------------------------------- all satellites of one tick

// How far from the moment an element set may lie, from the settings of the satellite model.
struct ElementAgeLimits {
  double max_future_epoch_s{};  // elements from further ahead than this are not used
  double max_epoch_age_s{};     // nor extrapolated beyond this: the satellite is frozen at that edge
};

// What a tick makes of one satellite.
struct TickState {
  enum class Status {
    kUnavailable,  // elements from the future, or the model fails
    kOutOfView,    // not above the horizon of the view: the motion and the place are left empty
    kCarried,
  };
  Status status{Status::kUnavailable};
  EcefState motion;
  foundation::geodesy::Geodetic place;
  double valid_until_s{};
};

// One answer for each orbit, in their order. Without a view every satellite is carried. A time that is not a number
// throws like OrbitMoment::At; long after the last epoch, even at infinity, every satellite is frozen.
[[nodiscard]] std::vector<TickState> SatelliteStates(std::span<const Sgp4Orbit* const> orbits, double target_s,
                                                     const ElementAgeLimits& limits, const std::optional<ViewBox>& view,
                                                     double margin_deg);

// ---------------------------------------------------------------- the drawn path of one satellite

// Shape of an orbit from the mean elements, not from sampled points.
struct OrbitShape {
  double period_min{};
  double semi_major_axis_km{};
  double apogee_km{};   // above the equatorial radius
  double perigee_km{};  // above the equatorial radius
  double inclination_deg{};
  double eccentricity{};

  // From the mean motion, the eccentricity and the inclination; nothing when the first is not a positive number.
  // Throws foundation::numeric::ZeroDivision and std::overflow_error for one so small or large that its square is none.
  [[nodiscard]] static std::optional<OrbitShape> FromElements(const MeanElements& elements);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Coarse over the whole arc, dense around the current position, in order.
[[nodiscard]] std::vector<double> SampleTimes(double target_s, double start_s, double end_s, int coarse_samples);

struct SatellitePath {
  struct Point {
    double time_s{};
    foundation::geodesy::Ecef position_m{};
  };
  std::vector<Point> points;
  double span_s{};
  double valid_until_s{};
  std::optional<OrbitShape> shape;
  double orbit_epoch_s{};
  double epoch_age_h{};
  bool truncated{};  // the span is less than one revolution

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

inline constexpr int kPathSamples = 181;

// One orbit around the current time, truncated at the catalogue validity edge. Nothing when no point of it can be
// propagated.
[[nodiscard]] std::optional<SatellitePath> SatelliteTrajectory(const Sgp4Orbit& orbit, double epoch_s, double target_s,
                                                               double valid_until_s, int samples = kPathSamples);

// The same for a model that is not an Sgp4Orbit: anything that tells where the satellite is at a Unix time.
using StateAt = std::function<std::optional<EcefState>(double unix_time_s)>;
[[nodiscard]] std::optional<SatellitePath> SatelliteTrajectory(const StateAt& state_at, const std::optional<OrbitShape>& shape,
                                                               double epoch_s, double target_s, double valid_until_s,
                                                               int samples = kPathSamples);

}  // namespace aerodt::engine::live_twin::satellite
