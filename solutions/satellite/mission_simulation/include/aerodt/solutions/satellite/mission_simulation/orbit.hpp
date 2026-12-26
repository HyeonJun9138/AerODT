#pragma once

// Orbit geometry for the SDC twin's stand-in satellite model and for orbit design.
//
// Design level only: circular orbits, two-body motion with the J2 drift of the node, a
// low-precision Sun and a spherical Earth for visibility. It lays out a constellation and
// counts contacts; it is not an orbit determination tool, and nothing here is fitted to a
// tracked object (the live satellite view keeps using SGP4 on published elements).

#include <array>
#include <cstdint>
#include <span>
#include <string>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::satellite::mission_simulation {

// The same numbers stand in orbit.py, where the orbit viewer's test reads them.
inline constexpr double kGravitationalParameterM3S2 = 3.986004418e14;
inline constexpr double kEarthRadiusM = 6378137.0;
inline constexpr double kOblatenessJ2 = 1.08262668e-3;
inline constexpr double kEarthRateRadS = 7.2921150e-5;
inline constexpr double kLightSpeedMps = 299792458.0;
// Rays that graze the atmosphere are not links: a line of sight must clear this height.
inline constexpr double kGrazingHeightM = 80e3;

// x, y, z of a place, a velocity or a direction. Inertial or Earth-fixed: each function says which.
using Vector = std::array<double, 3>;
using Geodetic = foundation::geodesy::Geodetic;

// A circular orbit and where on it the satellite is at the epoch.
struct Orbit {
  double altitude_m{};
  double inclination_rad{};
  double raan_rad{};
  double phase_rad{};  // argument of latitude at the epoch

  [[nodiscard]] double RadiusM() const { return kEarthRadiusM + altitude_m; }
  [[nodiscard]] double MeanMotionRadS() const;
  [[nodiscard]] double PeriodS() const;
  // Secular drift of the ascending node from the Earth's oblateness.
  [[nodiscard]] double NodeRateRadS() const;

  friend bool operator==(const Orbit&, const Orbit&) = default;
};

// ---- a constellation

struct Member {
  std::string id;
  std::int64_t plane{};  // counted from 0
  std::int64_t slot{};   // its place among the satellites of the plane
  Orbit orbit;
};

// A Walker constellation. `phasing` is Walker's F: satellites in the next plane are advanced by
// F/(planes*per_plane) of a revolution. A spread of 360 degrees is the delta pattern, 180 the
// star pattern. `raan_offset_deg` is where the first plane's ascending node lies.
struct WalkerPattern {
  double altitude_km{};
  double inclination_deg{};
  std::int64_t planes{};
  std::int64_t per_plane{};
  double phasing{1.0};
  double raan_spread_deg{360.0};
  double raan_offset_deg{0.0};
};

// One satellite as a configuration lists it. Planes count from 1 there, as they are shown.
struct ListedOrbit {
  std::string id;
  std::string name;  // empty when it has none of its own
  std::int64_t plane{1};
  double altitude_km{};
  double inclination_deg{};
  double raan_deg{};
  double phase_deg{};

  [[nodiscard]] static ListedOrbit FromRecord(const foundation::records::Json& record);
};

// The satellites a configuration's constellation describes: a Walker pattern, or orbits given
// one by one (a close cluster, which no Walker pattern can draw).
struct Shell {
  enum class Layout { kWalker, kOrbits };
  Layout layout{Layout::kWalker};
  WalkerPattern pattern;            // read for Layout::kWalker only
  std::vector<ListedOrbit> orbits;  // read for Layout::kOrbits only

  [[nodiscard]] static Shell FromRecord(const foundation::records::Json& record);
};

[[nodiscard]] std::string SatelliteId(std::int64_t index);
// Numbered plane by plane.
[[nodiscard]] std::vector<Member> Walker(const WalkerPattern& pattern);
// The slot is the satellite's place among those of its plane, in the order listed, which is
// what the inter-satellite link rule goes by.
[[nodiscard]] std::vector<Member> Explicit(std::span<const ListedOrbit> orbits);
[[nodiscard]] std::vector<Member> MembersOf(const Shell& shell);

// ---- motion

struct Motion {
  Vector position_m{};
  Vector velocity_mps{};
};

struct EarthFixedMotion {
  Vector position_m{};
  Vector velocity_mps{};
  Vector inertial_position_m{};  // for sunlight
};

// An orbit that is asked for many moments: what stays the same along it is worked out once.
class Propagator {
 public:
  explicit Propagator(const Orbit& orbit);

  // Position and velocity in the inertial frame `seconds` after the epoch.
  [[nodiscard]] Motion InertialState(double seconds) const;
  [[nodiscard]] EarthFixedMotion EarthFixedState(double epoch_unix_s, double seconds) const;
  // The place alone, for looking ahead along the orbit.
  [[nodiscard]] Vector EarthFixedPosition(double epoch_unix_s, double seconds) const;

 private:
  // Where the node lies and how far along the satellite is, as cosines and sines.
  struct Angles {
    double cos_node, sin_node, cos_along, sin_along;
  };
  [[nodiscard]] Angles At(double seconds) const;
  [[nodiscard]] Vector Position(const Angles& at) const;

  double raan_rad_;
  double phase_rad_;
  double node_rate_rad_s_;
  double mean_motion_rad_s_;
  double radius_m_;
  double speed_mps_;
  double cos_inclination_;
  double sin_inclination_;
};

[[nodiscard]] Motion InertialState(const Orbit& orbit, double seconds);
[[nodiscard]] EarthFixedMotion EarthFixedState(const Orbit& orbit, double epoch_unix_s, double seconds);

// The whole orbit as it lies at one moment, in the Earth-fixed frame of that moment: the ring a
// drawing shows the satellite on, to a tenth of a metre. The last point closes the ring.
[[nodiscard]] std::vector<Vector> RingPoints(const Orbit& orbit, double epoch_unix_s, double seconds, std::int64_t count = 73);

// ---- the Earth and the Sun

// Earth rotation angle (GMST, mean) in radians; visualization grade.
[[nodiscard]] double GreenwichAngle(double unix_s);
// Unit vector to the Sun in the inertial frame, good to about a hundredth of a radian.
[[nodiscard]] Vector SunDirectionEci(double unix_s);
// An inertial vector seen in the Earth-fixed frame turned by `angle`.
[[nodiscard]] Vector RotateToEarth(const Vector& vector, double angle);

// Over a spherical Earth, unlike foundation/geodesy.
[[nodiscard]] Geodetic GeodeticOf(const Vector& position);
[[nodiscard]] Vector SurfacePoint(double latitude_deg, double longitude_deg, double height_m = 0.0);

[[nodiscard]] double DistanceM(const Vector& a, const Vector& b);
// Angle of the satellite above the local horizon of a point on the ground.
[[nodiscard]] double ElevationDeg(const Vector& ground, const Vector& satellite);
// Whether the straight line between two points stays clear of the Earth and its air.
[[nodiscard]] bool LineOfSight(const Vector& a, const Vector& b, double clearance_m = kGrazingHeightM);
// Outside the Earth's shadow, taken as a cylinder behind the Earth.
[[nodiscard]] bool Sunlit(const Vector& position_eci, const Vector& sun);
// How high the Sun stands over a place on the ground.
[[nodiscard]] double SunElevationDeg(double latitude_deg, double longitude_deg, double unix_s);
// Great-circle distance between two places.
[[nodiscard]] double GroundDistanceM(double latitude_a, double longitude_a, double latitude_b, double longitude_b);

}  // namespace aerodt::solutions::satellite::mission_simulation
