#pragma once

// SGP4: where a satellite is at a moment, from the mean elements that are published for it (TLE, OMM).
//
// Mean elements only mean something to the model they were fitted with, so this is that model, not an
// approximation of it: gravity WGS72, the "improved" mode of operation, with the terms of the sun, the moon
// and the resonance with the earth's rotation for periods of 225 minutes and more.
//
// Ported from python-sgp4 (MIT licence; the notice is in src/sgp4_orbit.cpp and in NOTICE.txt). The answers
// are those of the compiled library of that package, bit for bit.

#include <array>
#include <memory>

namespace aerodt::engine::live_twin::satellite {

// In the units SGP4 works in. The two rates of the mean motion an element set also carries are not used by the model.
struct MeanElements {
  double epoch_days{};  // since 1949-12-31 00:00 UTC
  double bstar{};       // drag, per earth radius
  double eccentricity{};
  double argument_of_perigee_rad{};
  double inclination_rad{};
  double mean_anomaly_rad{};
  double mean_motion_rad_min{};  // as published, with the Kozai correction in it
  double ascending_node_rad{};
};

// Numbered as every implementation of SGP4 numbers them. 5 is no longer in use.
enum class Sgp4Error {
  kNone = 0,
  kEccentricity = 1,           // mean eccentricity outside [-0.001, 1): drag has used the orbit up
  kMeanMotion = 2,             // mean motion not above zero
  kPerturbedEccentricity = 3,  // eccentricity outside [0, 1] once sun and moon are added
  kSemiLatusRectum = 4,        // below zero
  kDecayed = 6,                // under the surface; the position is given all the same
};

// In the TEME frame: true equator, mean equinox of the date. Not a number for errors 1 to 4.
struct Sgp4State {
  Sgp4Error error{Sgp4Error::kNone};
  std::array<double, 3> position_km{};
  std::array<double, 3> velocity_km_s{};
};

// How far the integration of the resonance with the earth's rotation has come, in steps of 720 minutes from the
// epoch. Whoever asks one orbit for many moments in their order keeps one of these and hands it in each time:
// the integration goes on from there. The steps are the same as from the epoch, and so are the answers.
struct ResonanceProgress {
  double time_min{};  // since the epoch; zero before the first moment
  double mean_motion_rad_min{};
  double longitude_rad{};
};

// Asking never changes an orbit. Any order of moments and any number of threads get the same answers: the
// numerical integration of the resonance starts at the epoch each time (six steps at most in the three days an
// element set is used), or where the caller's own ResonanceProgress stands.
class Sgp4Orbit {
 public:
  explicit Sgp4Orbit(const MeanElements& elements);

  [[nodiscard]] const MeanElements& Elements() const { return elements_; }
  // The epoch as a Julian date in two parts, so that no digits are lost: the day, which ends in .5, and the rest.
  [[nodiscard]] double EpochDay() const { return epoch_day_; }
  [[nodiscard]] double EpochFraction() const { return epoch_fraction_; }
  [[nodiscard]] double EpochUnixS() const { return (epoch_day_ + epoch_fraction_ - 2440587.5) * 86400; }

  // At a Julian date (UTC) in two parts, whichever way it is split.
  [[nodiscard]] Sgp4State At(double julian_day, double julian_fraction, ResonanceProgress* progress = nullptr) const;

 private:
  struct Model;  // what follows from the elements once: src/sgp4_orbit_model.hpp

  MeanElements elements_;
  double epoch_day_{};
  double epoch_fraction_{};
  std::shared_ptr<const Model> model_;  // never changes, so copies of an orbit share it
};

// Angle of Greenwich from the mean equinox at a Julian date (UT1), radians in [0, 2 pi).
[[nodiscard]] double GreenwichSiderealRad(double julian_date);

}  // namespace aerodt::engine::live_twin::satellite
