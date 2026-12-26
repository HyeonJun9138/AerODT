#include "aerodt/solutions/satellite/mission_simulation/orbit.hpp"

#include <cmath>
#include <map>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::satellite::mission_simulation {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::kPi;
using foundation::numeric::MinOf;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::numeric::Sum;
using foundation::records::Json;

// An angle without end is an error, as in Python: as NaN it would keep a search through time from ever ending.
[[nodiscard]] double Sine(double angle_rad) {
  if (std::isinf(angle_rad)) throw std::domain_error("math domain error");
  return std::sin(angle_rad);
}

[[nodiscard]] double Cosine(double angle_rad) {
  if (std::isinf(angle_rad)) throw std::domain_error("math domain error");
  return std::cos(angle_rad);
}

// Lengths and products of vectors are the compensated sums of Python, not plain additions.
[[nodiscard]] double Dot(const Vector& a, const Vector& b) { return Sum({a[0] * b[0], a[1] * b[1], a[2] * b[2]}); }

[[nodiscard]] double Length(const Vector& vector) { return std::sqrt(Dot(vector, vector)); }

[[nodiscard]] Vector Turned(const Vector& vector, double cosine, double sine) {
  return {vector[0] * cosine + vector[1] * sine, -vector[0] * sine + vector[1] * cosine, vector[2]};
}

[[nodiscard]] double DaysSince2000(double unix_s) { return unix_s / 86400.0 + 2440587.5 - 2451545.0; }

// A whole number, or one written with a fraction, which is cut off.
[[nodiscard]] std::int64_t PlaneOf(const Json& value) {
  return value.IsReal() ? static_cast<std::int64_t>(value.AsReal()) : value.AsInteger();
}

}  // namespace

double Orbit::MeanMotionRadS() const {
  const double square = Quotient(kGravitationalParameterM3S2, Power(RadiusM(), 3));
  if (square < 0) throw std::domain_error("math domain error");  // below the centre of the Earth
  return std::sqrt(square);
}

double Orbit::PeriodS() const { return 2 * kPi / MeanMotionRadS(); }

double Orbit::NodeRateRadS() const {
  return -1.5 * kOblatenessJ2 * Power(Quotient(kEarthRadiusM, RadiusM()), 2) * MeanMotionRadS() * Cosine(inclination_rad);
}

ListedOrbit ListedOrbit::FromRecord(const Json& record) {
  ListedOrbit orbit;
  orbit.plane = PlaneOf(record.At("plane"));
  orbit.id = record.At("id").AsText();
  orbit.altitude_km = record.At("altitude_km").AsReal();
  orbit.inclination_deg = record.At("inclination_deg").AsReal();
  orbit.raan_deg = record.At("raan_deg").AsReal();
  orbit.phase_deg = record.At("phase_deg").AsReal();
  orbit.name = record.TextOr("name", "");
  return orbit;
}

Shell Shell::FromRecord(const Json& record) {
  Shell shell;
  const Json* const layout = record.Find("layout");
  if (layout && layout->IsText() && layout->AsText() == "orbits") {
    shell.layout = Layout::kOrbits;
    for (const Json& orbit : record.At("orbits").AsList()) shell.orbits.push_back(ListedOrbit::FromRecord(orbit));
    return shell;
  }
  shell.pattern.altitude_km = record.At("altitude_km").AsReal();
  shell.pattern.inclination_deg = record.At("inclination_deg").AsReal();
  shell.pattern.planes = record.At("planes").AsInteger();
  shell.pattern.per_plane = record.At("per_plane").AsInteger();
  shell.pattern.phasing = record.At("phasing").AsReal();
  shell.pattern.raan_spread_deg = record.At("raan_spread_deg").AsReal();
  shell.pattern.raan_offset_deg = record.At("raan_offset_deg").AsReal();
  return shell;
}

std::string SatelliteId(std::int64_t index) {
  std::string number = std::to_string(index + 1);
  if (number.size() < 2) number.insert(0, "0");
  return "SAT-" + number;
}

std::vector<Member> Walker(const WalkerPattern& pattern) {
  const auto planes = static_cast<double>(pattern.planes);
  const auto per_plane = static_cast<double>(pattern.per_plane);
  const auto total = static_cast<double>(pattern.planes * pattern.per_plane);
  std::vector<Member> members;
  for (std::int64_t plane = 0; plane < pattern.planes; ++plane) {
    const auto of_plane = static_cast<double>(plane);
    const double raan = Radians(pattern.raan_offset_deg) + Radians(pattern.raan_spread_deg) * of_plane / planes;
    for (std::int64_t slot = 0; slot < pattern.per_plane; ++slot) {
      const double phase = 2 * kPi * (static_cast<double>(slot) / per_plane + pattern.phasing * of_plane / total);
      members.push_back({SatelliteId(plane * pattern.per_plane + slot), plane, slot,
                         {pattern.altitude_km * 1000.0, Radians(pattern.inclination_deg), FloorModulo(raan, 2 * kPi),
                          FloorModulo(phase, 2 * kPi)}});
    }
  }
  return members;
}

std::vector<Member> Explicit(std::span<const ListedOrbit> orbits) {
  std::vector<Member> members;
  std::map<std::int64_t, std::int64_t> taken;
  for (const ListedOrbit& orbit : orbits) {
    const std::int64_t plane = orbit.plane - 1;
    members.push_back({orbit.id,
                       plane,
                       taken[plane]++,
                       {orbit.altitude_km * 1000.0, Radians(orbit.inclination_deg),
                        FloorModulo(Radians(orbit.raan_deg), 2 * kPi), FloorModulo(Radians(orbit.phase_deg), 2 * kPi)}});
  }
  return members;
}

std::vector<Member> MembersOf(const Shell& shell) {
  return shell.layout == Shell::Layout::kOrbits ? Explicit(shell.orbits) : Walker(shell.pattern);
}

Propagator::Propagator(const Orbit& orbit)
    : raan_rad_(orbit.raan_rad),
      phase_rad_(orbit.phase_rad),
      node_rate_rad_s_(orbit.NodeRateRadS()),
      mean_motion_rad_s_(orbit.MeanMotionRadS()),
      radius_m_(orbit.RadiusM()),
      speed_mps_(radius_m_ * mean_motion_rad_s_),
      cos_inclination_(Cosine(orbit.inclination_rad)),
      sin_inclination_(Sine(orbit.inclination_rad)) {}

Propagator::Angles Propagator::At(double seconds) const {
  const double node = raan_rad_ + node_rate_rad_s_ * seconds;
  const double along = phase_rad_ + mean_motion_rad_s_ * seconds;
  return {Cosine(node), Sine(node), Cosine(along), Sine(along)};
}

Vector Propagator::Position(const Angles& at) const {
  const auto [cn, sn, cu, su] = at;
  return {radius_m_ * (cn * cu - sn * su * cos_inclination_), radius_m_ * (sn * cu + cn * su * cos_inclination_),
          radius_m_ * su * sin_inclination_};
}

Motion Propagator::InertialState(double seconds) const {
  const Angles at = At(seconds);
  const auto [cn, sn, cu, su] = at;
  return {Position(at),
          {speed_mps_ * (-cn * su - sn * cu * cos_inclination_), speed_mps_ * (-sn * su + cn * cu * cos_inclination_),
           speed_mps_ * cu * sin_inclination_}};
}

EarthFixedMotion Propagator::EarthFixedState(double epoch_unix_s, double seconds) const {
  const Motion inertial = InertialState(seconds);
  const double angle = GreenwichAngle(epoch_unix_s + seconds);
  const double cosine = Cosine(angle);
  const double sine = Sine(angle);
  const Vector fixed = Turned(inertial.position_m, cosine, sine);
  const Vector moving = Turned(inertial.velocity_mps, cosine, sine);
  // The frame itself turns: subtract omega x r.
  return {
      fixed, {moving[0] + kEarthRateRadS * fixed[1], moving[1] - kEarthRateRadS * fixed[0], moving[2]}, inertial.position_m};
}

Vector Propagator::EarthFixedPosition(double epoch_unix_s, double seconds) const {
  return RotateToEarth(Position(At(seconds)), GreenwichAngle(epoch_unix_s + seconds));
}

Motion InertialState(const Orbit& orbit, double seconds) { return Propagator(orbit).InertialState(seconds); }

EarthFixedMotion EarthFixedState(const Orbit& orbit, double epoch_unix_s, double seconds) {
  return Propagator(orbit).EarthFixedState(epoch_unix_s, seconds);
}

std::vector<Vector> RingPoints(const Orbit& orbit, double epoch_unix_s, double seconds, std::int64_t count) {
  const double angle = GreenwichAngle(epoch_unix_s + seconds);
  const double cosine = Cosine(angle);
  const double sine = Sine(angle);
  Orbit at = orbit;
  at.raan_rad = orbit.raan_rad + orbit.NodeRateRadS() * seconds;
  std::vector<Vector> points;
  for (std::int64_t index = 0; index < count; ++index) {
    at.phase_rad = Quotient(2 * kPi * static_cast<double>(index), static_cast<double>(count - 1));
    Vector point = Turned(InertialState(at, 0.0).position_m, cosine, sine);
    for (double& value : point) value = RoundToDigits(value, 1);
    points.push_back(point);
  }
  return points;
}

double GreenwichAngle(double unix_s) {
  return Radians(FloorModulo(280.46061837 + 360.98564736629 * DaysSince2000(unix_s), 360.0));
}

Vector SunDirectionEci(double unix_s) {
  const double days = DaysSince2000(unix_s);
  const double anomaly = Radians(FloorModulo(357.528 + 0.9856003 * days, 360.0));
  const double longitude = Radians(FloorModulo(280.460 + 0.9856474 * days, 360.0)) + Radians(1.915) * Sine(anomaly) +
                           Radians(0.020) * Sine(2 * anomaly);
  const double tilt = Radians(23.439 - 0.0000004 * days);
  return {Cosine(longitude), Cosine(tilt) * Sine(longitude), Sine(tilt) * Sine(longitude)};
}

Vector RotateToEarth(const Vector& vector, double angle) { return Turned(vector, Cosine(angle), Sine(angle)); }

Geodetic GeodeticOf(const Vector& position) {
  const double radius = Length(position);
  return {Degrees(std::asin(ClampOf(Quotient(position[2], radius), -1.0, 1.0))), Degrees(std::atan2(position[1], position[0])),
          radius - kEarthRadiusM};
}

Vector SurfacePoint(double latitude_deg, double longitude_deg, double height_m) {
  const double latitude = Radians(latitude_deg);
  const double longitude = Radians(longitude_deg);
  const double radius = kEarthRadiusM + height_m;
  return {radius * Cosine(latitude) * Cosine(longitude), radius * Cosine(latitude) * Sine(longitude),
          radius * Sine(latitude)};
}

double DistanceM(const Vector& a, const Vector& b) {
  return std::sqrt(Power(a[0] - b[0], 2) + Power(a[1] - b[1], 2) + Power(a[2] - b[2], 2));
}

double ElevationDeg(const Vector& ground, const Vector& satellite) {
  const Vector to{satellite[0] - ground[0], satellite[1] - ground[1], satellite[2] - ground[2]};
  const double reach = Length(to);
  const double height = Length(ground);
  if (reach == 0 || height == 0) return 90.0;
  return Degrees(std::asin(ClampOf(Dot(to, ground) / (reach * height), -1.0, 1.0)));
}

bool LineOfSight(const Vector& a, const Vector& b, double clearance_m) {
  const Vector along{b[0] - a[0], b[1] - a[1], b[2] - a[2]};
  const double length_squared = Dot(along, along);
  if (length_squared == 0) return true;
  const double at = ClampOf(-Dot(a, along) / length_squared, 0.0, 1.0);
  const Vector nearest{a[0] + along[0] * at, a[1] + along[1] * at, a[2] + along[2] * at};
  return Length(nearest) >= kEarthRadiusM + clearance_m;
}

bool Sunlit(const Vector& position_eci, const Vector& sun) {
  const double toward = Dot(position_eci, sun);
  if (toward >= 0) return true;
  const double across_squared = Dot(position_eci, position_eci) - toward * toward;
  return across_squared > Power(kEarthRadiusM, 2);
}

double SunElevationDeg(double latitude_deg, double longitude_deg, double unix_s) {
  const Vector ground = SurfacePoint(latitude_deg, longitude_deg);
  const Vector sun = RotateToEarth(SunDirectionEci(unix_s), GreenwichAngle(unix_s));
  return Degrees(std::asin(ClampOf(Dot(ground, sun) / kEarthRadiusM, -1.0, 1.0)));
}

double GroundDistanceM(double latitude_a, double longitude_a, double latitude_b, double longitude_b) {
  const double a = Radians(latitude_a);
  const double b = Radians(latitude_b);
  const double half = Power(Sine((b - a) / 2), 2) +
                      Cosine(a) * Cosine(b) * Power(Sine(Radians(longitude_b - longitude_a) / 2), 2);
  return 2 * kEarthRadiusM * std::asin(MinOf(1.0, std::sqrt(half)));
}

}  // namespace aerodt::solutions::satellite::mission_simulation
