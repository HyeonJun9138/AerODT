#pragma once

// What SGP4 derives from the elements of one satellite, for sgp4_orbit.cpp and sgp4_orbit_deep_space.cpp only.
//
// The names (cc1, xlcof, d2201, ...) are those of the published algorithm, not the ones this repository would
// choose: they are how a line here is found in "Revisiting Spacetrack Report #3" and in every other
// implementation. Angles are radians, times minutes, lengths earth radii.

#include <optional>

#include "aerodt/engine/live_twin/satellite/sgp4_orbit.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::live_twin::satellite {
namespace sgp4 {

inline constexpr double kPi = foundation::numeric::kPi;
inline constexpr double kTwoPi = 2.0 * kPi;
inline constexpr double kTwoThirds = 2.0 / 3.0;

// Square root of the earth's gravity in earth radii and minutes, WGS72.
[[nodiscard]] double Xke();

// Mean elements carried to a moment by gravity and drag, still without the periodic terms.
struct SecularState {
  double em, argpm, inclm, mm, nodem, nm;
};

// The same with the periodic pull of sun and moon.
struct PeriodicState {
  double ep, xincp, nodep, argpp, mp;
};

// What the terms of sun, moon and resonance start from.
struct DeepSpaceStart {
  double epoch, ecco, argpo, inclo, mo, nodeo;  // the elements
  double no;                                    // mean motion without the Kozai correction
  double mdot, argpdot, nodedot;                // drift of anomaly, perigee and node
  double gsto;                                  // Greenwich at the epoch
};

enum class Resonance { kNone = 0, kOneDay = 1, kHalfDay = 2 };

// Orbits with a period of 225 minutes and more.
class DeepSpace {
 public:
  explicit DeepSpace(const DeepSpaceStart& start);
  // Drift by sun and moon, and what the uneven earth does to orbits that keep meeting the same places (dspace).
  void AddSecular(double t, SecularState& state, ResonanceProgress* progress) const;
  // Long periods of sun and moon (dpper). They count from zero at the epoch.
  void AddPeriodic(double t, PeriodicState& state) const;

 private:
  double argpo, argpdot, no, gsto;
  // sun and moon, periodic
  double se2, se3, si2, si3, sl2, sl3, sl4, sgh2, sgh3, sgh4, sh2, sh3;
  double ee2, e3, xi2, xi3, xl2, xl3, xl4, xgh2, xgh3, xgh4, xh2, xh3;
  double zmol, zmos;
  // sun and moon, secular
  double dedt, didt, dmdt, dnodt, domdt;
  // resonance
  Resonance irez{Resonance::kNone};
  double d2201{}, d2211{}, d3210{}, d3222{}, d4410{}, d4422{}, d5220{}, d5232{}, d5421{}, d5433{};
  double del1{}, del2{}, del3{};
  double xfact{}, xlamo{};
};

}  // namespace sgp4

struct Sgp4Orbit::Model {
  explicit Model(const MeanElements& elements);
  [[nodiscard]] Sgp4State At(double t, ResonanceProgress* progress) const;

  double bstar, ecco, argpo, inclo, mo, nodeo;
  double no{};         // mean motion without the Kozai correction
  bool isimp{};        // perigee under 220 km: drag with fewer terms
  double mdot{}, argpdot{}, nodedot{}, nodecf{};
  double cc1{}, cc4{}, cc5{}, d2{}, d3{}, d4{}, t2cof{}, t3cof{}, t4cof{}, t5cof{};
  double eta{}, omgcof{}, xmcof{}, delmo{}, sinmao{};
  double con41{}, x1mth2{}, x7thm1{}, aycof{}, xlcof{};
  std::optional<sgp4::DeepSpace> deep_space;
};

}  // namespace aerodt::engine::live_twin::satellite
