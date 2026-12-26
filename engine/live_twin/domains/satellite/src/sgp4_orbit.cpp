// The SGP4 orbit model: the elements prepared once, then any moment.
//
// This file and sgp4_orbit_deep_space.cpp follow the text of python-sgp4 2.27 (sgp4/propagation.py and model.py,
// https://github.com/brandon-rhodes/python-sgp4), itself a translation of the C++ code that David Vallado
// published with "Revisiting Spacetrack Report #3" (Vallado, Crawford, Hujsak, Kelso; AIAA 2006-6753).
//
//   The MIT License (MIT)
//   Copyright © 2012–2016 Brandon Rhodes
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
//   to permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions of
//   the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
//   THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
//   IN THE SOFTWARE.
//
// The program used the compiled library of that package. Where the text and that library part in the last bit, this
// follows the library: angles are reduced with fmod, which keeps their sign, the longitude of the Lyddane branch is
// added up in two steps, and the position is scaled to kilometres last. Powers are the C library's, which answer NaN
// where numeric::Power would throw: elements that make no sense lead to an error code, not to an exception.
// Left out, because the program has no use for it: other gravity models, the "a" mode of operation, mean elements at
// the asked moment, and the periodics of sun and moon at the epoch, which are zero by definition.

#include "aerodt/engine/live_twin/satellite/sgp4_orbit.hpp"

#include <cmath>
#include <limits>

#include "sgp4_orbit_model.hpp"

namespace aerodt::engine::live_twin::satellite {
namespace {

using sgp4::kPi;
using sgp4::kTwoPi;
using sgp4::kTwoThirds;

// WGS72, the gravity model the published elements are fitted with.
constexpr double kWgs72MuKm3S2 = 398600.8;
constexpr double kWgs72RadiusKm = 6378.135;
constexpr double kJ2 = 0.001082616;
constexpr double kJ3 = -0.00000253881;
constexpr double kJ4 = -0.00000165597;
constexpr double kJ3OverJ2 = kJ3 / kJ2;

constexpr double kMinutesPerDay = 1440.0;
constexpr double kEpochZeroJulianDay = 2433281.5;  // 1949-12-31 00:00 UTC

// (1 + cos i) this close to zero is an inclination of 180 degrees, where the term below would divide by zero.
constexpr double kRetrogradeEquatorial = 1.5e-12;

[[nodiscard]] double LongPeriodLongitude(double sini, double cosi) {
  const double divisor = std::fabs(cosi + 1.0) > kRetrogradeEquatorial ? 1.0 + cosi : kRetrogradeEquatorial;
  return -0.25 * kJ3OverJ2 * sini * (3.0 + 5.0 * cosi) / divisor;
}

[[nodiscard]] Sgp4State Failed(Sgp4Error error) {
  constexpr double kNan = std::numeric_limits<double>::quiet_NaN();
  return {error, {kNan, kNan, kNan}, {kNan, kNan, kNan}};
}

}  // namespace

double sgp4::Xke() {
  static const double xke = 60.0 / std::sqrt(kWgs72RadiusKm * kWgs72RadiusKm * kWgs72RadiusKm / kWgs72MuKm3S2);
  return xke;
}

double GreenwichSiderealRad(double julian_date) {
  const double tut1 = (julian_date - 2451545.0) / 36525.0;  // Julian centuries from 2000-01-01 12:00
  double temp = -6.2e-6 * tut1 * tut1 * tut1 + 0.093104 * tut1 * tut1 + (876600.0 * 3600 + 8640184.812866) * tut1 + 67310.54841;
  temp = std::fmod(temp * (kPi / 180.0) / 240.0, kTwoPi);  // seconds of time -> degrees -> radians
  return temp < 0.0 ? temp + kTwoPi : temp;
}

Sgp4Orbit::Sgp4Orbit(const MeanElements& elements) : elements_(elements), model_(std::make_shared<const Model>(elements)) {
  // An epoch without digits past the eight decimals of a TLE is meant as that decimal fraction exactly.
  double whole = 0.0;
  epoch_fraction_ = std::modf(elements.epoch_days, &whole);
  epoch_day_ = whole + kEpochZeroJulianDay;
  const double scaled = elements.epoch_days * 1e8;
  if (std::round(scaled) == scaled) epoch_fraction_ = std::round(epoch_fraction_ * 1e8) / 1e8;
}

Sgp4State Sgp4Orbit::At(double julian_day, double julian_fraction, ResonanceProgress* progress) const {
  return model_->At((julian_day - epoch_day_) * kMinutesPerDay + (julian_fraction - epoch_fraction_) * kMinutesPerDay, progress);
}

// initl and sgp4init
Sgp4Orbit::Model::Model(const MeanElements& elements)
    : bstar(elements.bstar),
      ecco(elements.eccentricity),
      argpo(elements.argument_of_perigee_rad),
      inclo(elements.inclination_rad),
      mo(elements.mean_anomaly_rad),
      nodeo(elements.ascending_node_rad) {
  const double xke = sgp4::Xke();

  // ------------- auxiliary epoch quantities ----------
  const double eccsq = ecco * ecco;
  const double omeosq = 1.0 - eccsq;
  const double rteosq = std::sqrt(omeosq);
  const double cosio = std::cos(inclo);
  const double cosio2 = cosio * cosio;

  // ------------------ un-kozai the mean motion -----------------
  const double ak = std::pow(xke / elements.mean_motion_rad_min, kTwoThirds);
  const double d1 = 0.75 * kJ2 * (3.0 * cosio2 - 1.0) / (rteosq * omeosq);
  double del = d1 / (ak * ak);
  const double adel = ak * (1.0 - del * del - del * (1.0 / 3.0 + 134.0 * del * del / 81.0));
  del = d1 / (adel * adel);
  no = elements.mean_motion_rad_min / (1.0 + del);

  const double ao = std::pow(xke / no, kTwoThirds);
  const double sinio = std::sin(inclo);
  const double po = ao * omeosq;
  const double con42 = 1.0 - 5.0 * cosio2;
  con41 = -con42 - cosio2 - cosio2;
  const double posq = po * po;
  const double rp = ao * (1.0 - ecco);  // radius of the perigee

  // An orbit that starts under the surface is let through: At() notices a satellite that has decayed.
  if (!(omeosq >= 0.0 || no >= 0.0)) return;

  isimp = rp < 220.0 / kWgs72RadiusKm + 1.0;

  // For a perigee under 156 km the density function starts lower (s and qoms2t).
  double sfour = 78.0 / kWgs72RadiusKm + 1.0;
  const double qzms2ttemp = (120.0 - 78.0) / kWgs72RadiusKm;
  double qzms24 = qzms2ttemp * qzms2ttemp * qzms2ttemp * qzms2ttemp;
  const double perige = (rp - 1.0) * kWgs72RadiusKm;
  if (perige < 156.0) {
    sfour = perige - 78.0;
    if (perige < 98.0) sfour = 20.0;
    const double qzms24temp = (120.0 - sfour) / kWgs72RadiusKm;
    qzms24 = qzms24temp * qzms24temp * qzms24temp * qzms24temp;
    sfour = sfour / kWgs72RadiusKm + 1.0;
  }

  const double pinvsq = 1.0 / posq;
  const double tsi = 1.0 / (ao - sfour);
  eta = ao * ecco * tsi;
  const double etasq = eta * eta;
  const double eeta = ecco * eta;
  const double psisq = std::fabs(1.0 - etasq);
  const double coef = qzms24 * std::pow(tsi, 4.0);
  const double coef1 = coef / std::pow(psisq, 3.5);
  const double cc2 = coef1 * no *
                     (ao * (1.0 + 1.5 * etasq + eeta * (4.0 + etasq)) +
                      0.375 * kJ2 * tsi / psisq * con41 * (8.0 + 3.0 * etasq * (8.0 + etasq)));
  cc1 = bstar * cc2;
  const double cc3 = ecco > 1.0e-4 ? -2.0 * coef * tsi * kJ3OverJ2 * no * sinio / ecco : 0.0;
  x1mth2 = 1.0 - cosio2;
  cc4 = 2.0 * no * coef1 * ao * omeosq *
        (eta * (2.0 + 0.5 * etasq) + ecco * (0.5 + 2.0 * etasq) -
         kJ2 * tsi / (ao * psisq) *
             (-3.0 * con41 * (1.0 - 2.0 * eeta + etasq * (1.5 - 0.5 * eeta)) +
              0.75 * x1mth2 * (2.0 * etasq - eeta * (1.0 + etasq)) * std::cos(2.0 * argpo)));
  cc5 = 2.0 * coef1 * ao * omeosq * (1.0 + 2.75 * (etasq + eeta) + eeta * etasq);
  const double cosio4 = cosio2 * cosio2;
  const double temp1 = 1.5 * kJ2 * pinvsq * no;
  const double temp2 = 0.5 * temp1 * kJ2 * pinvsq;
  const double temp3 = -0.46875 * kJ4 * pinvsq * pinvsq * no;
  mdot = no + 0.5 * temp1 * rteosq * con41 + 0.0625 * temp2 * rteosq * (13.0 - 78.0 * cosio2 + 137.0 * cosio4);
  argpdot = -0.5 * temp1 * con42 + 0.0625 * temp2 * (7.0 - 114.0 * cosio2 + 395.0 * cosio4) +
            temp3 * (3.0 - 36.0 * cosio2 + 49.0 * cosio4);
  const double xhdot1 = -temp1 * cosio;
  nodedot = xhdot1 + (0.5 * temp2 * (4.0 - 19.0 * cosio2) + 2.0 * temp3 * (3.0 - 7.0 * cosio2)) * cosio;
  omgcof = bstar * cc3 * std::cos(argpo);
  xmcof = ecco > 1.0e-4 ? -kTwoThirds * coef * bstar / eeta : 0.0;
  nodecf = 3.5 * omeosq * xhdot1 * cc1;
  t2cof = 1.5 * cc1;
  xlcof = LongPeriodLongitude(sinio, cosio);
  aycof = -0.5 * kJ3OverJ2 * sinio;
  const double delmotemp = 1.0 + eta * std::cos(mo);
  delmo = delmotemp * delmotemp * delmotemp;
  sinmao = std::sin(mo);
  x7thm1 = 7.0 * cosio2 - 1.0;

  // --------------- deep space initialization -------------
  if (2 * kPi / no >= 225.0) {
    isimp = true;
    deep_space.emplace(sgp4::DeepSpaceStart{elements.epoch_days, ecco, argpo, inclo, mo, nodeo, no, mdot, argpdot, nodedot,
                                            GreenwichSiderealRad(elements.epoch_days + kEpochZeroJulianDay)});
  }

  // ----------- set variables if not deep space -----------
  if (!isimp) {
    const double cc1sq = cc1 * cc1;
    d2 = 4.0 * ao * tsi * cc1sq;
    const double temp = d2 * tsi * cc1 / 3.0;
    d3 = (17.0 * ao + sfour) * temp;
    d4 = 0.5 * temp * ao * tsi * (221.0 * ao + 31.0 * sfour) * cc1;
    t3cof = d2 + 2.0 * cc1sq;
    t4cof = 0.25 * (3.0 * d3 + cc1 * (12.0 * d2 + 10.0 * cc1sq));
    t5cof = 0.2 * (3.0 * d4 + 12.0 * cc1 * d3 + 6.0 * d2 * d2 + 15.0 * cc1sq * (2.0 * d2 + cc1sq));
  }
}

// sgp4
Sgp4State Sgp4Orbit::Model::At(double t, ResonanceProgress* progress) const {
  const double xke = sgp4::Xke();
  const double vkmpersec = kWgs72RadiusKm * xke / 60.0;

  // ------- update for secular gravity and atmospheric drag -----
  const double xmdf = mo + mdot * t;
  const double argpdf = argpo + argpdot * t;
  const double nodedf = nodeo + nodedot * t;
  const double t2 = t * t;
  double tempa = 1.0 - cc1 * t;
  double tempe = bstar * cc4 * t;
  double templ = t2cof * t2;
  sgp4::SecularState mean{ecco, argpdf, inclo, xmdf, nodedf + nodecf * t2, no};

  if (!isimp) {
    const double delomg = omgcof * t;
    const double delmtemp = 1.0 + eta * std::cos(xmdf);
    const double delm = xmcof * (delmtemp * delmtemp * delmtemp - delmo);
    const double temp = delomg + delm;
    mean.mm = xmdf + temp;
    mean.argpm = argpdf - temp;
    const double t3 = t2 * t;
    const double t4 = t3 * t;
    tempa = tempa - d2 * t2 - d3 * t3 - d4 * t4;
    tempe = tempe + bstar * cc5 * (std::sin(mean.mm) - sinmao);
    templ = templ + t3cof * t3 + t4 * (t4cof + t * t5cof);
  }
  if (deep_space) deep_space->AddSecular(t, mean, progress);

  auto [em, argpm, inclm, mm, nodem, nm] = mean;
  if (nm <= 0.0) return Failed(Sgp4Error::kMeanMotion);
  const double am = std::pow(xke / nm, kTwoThirds) * tempa * tempa;
  nm = xke / std::pow(am, 1.5);
  em = em - tempe;
  if (em >= 1.0 || em < -0.001) return Failed(Sgp4Error::kEccentricity);
  if (em < 1.0e-6) em = 1.0e-6;  // no division by zero for a circle
  mm = mm + no * templ;
  double xlm = mm + argpm + nodem;

  nodem = std::fmod(nodem, kTwoPi);
  argpm = std::fmod(argpm, kTwoPi);
  xlm = std::fmod(xlm, kTwoPi);
  mm = std::fmod(xlm - argpm - nodem, kTwoPi);

  // -------------------- add lunar-solar periodics --------------
  sgp4::PeriodicState moved{em, inclm, nodem, argpm, mm};
  double sinip = std::sin(inclm);
  double cosip = std::cos(inclm);
  double aycofp = aycof;
  double xlcofp = xlcof;
  double con41p = con41;
  double x1mth2p = x1mth2;
  double x7thm1p = x7thm1;
  if (deep_space) {
    deep_space->AddPeriodic(t, moved);
    if (moved.xincp < 0.0) {
      moved.xincp = -moved.xincp;
      moved.nodep = moved.nodep + kPi;
      moved.argpp = moved.argpp - kPi;
    }
    if (moved.ep < 0.0 || moved.ep > 1.0) return Failed(Sgp4Error::kPerturbedEccentricity);

    // The inclination has moved, and what was worked out from it once moves along.
    sinip = std::sin(moved.xincp);
    cosip = std::cos(moved.xincp);
    aycofp = -0.5 * kJ3OverJ2 * sinip;
    xlcofp = LongPeriodLongitude(sinip, cosip);
    const double cosisq = cosip * cosip;
    con41p = 3.0 * cosisq - 1.0;
    x1mth2p = 1.0 - cosisq;
    x7thm1p = 7.0 * cosisq - 1.0;
  }
  const auto [ep, xincp, nodep, argpp, mp] = moved;

  // -------------------- long period periodics ------------------
  const double axnl = ep * std::cos(argpp);
  double temp = 1.0 / (am * (1.0 - ep * ep));
  const double aynl = ep * std::sin(argpp) + temp * aycofp;
  const double xl = mp + argpp + nodep + temp * xlcofp * axnl;

  // --------------------- solve kepler's equation ---------------
  const double u = std::fmod(xl - nodep, kTwoPi);
  double eo1 = u;
  double tem5 = 9999.9;
  double sineo1 = 0.0;
  double coseo1 = 0.0;
  for (int ktr = 1; std::fabs(tem5) >= 1.0e-12 && ktr <= 10; ++ktr) {
    sineo1 = std::sin(eo1);
    coseo1 = std::cos(eo1);
    tem5 = 1.0 - coseo1 * axnl - sineo1 * aynl;
    tem5 = (u - aynl * coseo1 + axnl * sineo1 - eo1) / tem5;
    if (std::fabs(tem5) >= 0.95) tem5 = tem5 > 0.0 ? 0.95 : -0.95;
    eo1 = eo1 + tem5;
  }

  // ------------- short period preliminary quantities -----------
  const double ecose = axnl * coseo1 + aynl * sineo1;
  const double esine = axnl * sineo1 - aynl * coseo1;
  const double el2 = axnl * axnl + aynl * aynl;
  const double pl = am * (1.0 - el2);
  if (pl < 0.0) return Failed(Sgp4Error::kSemiLatusRectum);

  const double rl = am * (1.0 - ecose);
  const double rdotl = std::sqrt(am) * esine / rl;
  const double rvdotl = std::sqrt(pl) / rl;
  const double betal = std::sqrt(1.0 - el2);
  temp = esine / (1.0 + betal);
  const double sinu = am / rl * (sineo1 - aynl - axnl * temp);
  const double cosu = am / rl * (coseo1 - axnl + aynl * temp);
  double su = std::atan2(sinu, cosu);
  const double sin2u = (cosu + cosu) * sinu;
  const double cos2u = 1.0 - 2.0 * sinu * sinu;
  temp = 1.0 / pl;
  const double temp1 = 0.5 * kJ2 * temp;
  const double temp2 = temp1 * temp;

  // -------------- update for short period periodics ------------
  const double mrt = rl * (1.0 - 1.5 * temp2 * betal * con41p) + 0.5 * temp1 * x1mth2p * cos2u;
  su = su - 0.25 * temp2 * x7thm1p * sin2u;
  const double xnode = nodep + 1.5 * temp2 * cosip * sin2u;
  const double xinc = xincp + 1.5 * temp2 * cosip * sinip * cos2u;
  const double mvt = rdotl - nm * temp1 * x1mth2p * sin2u / xke;
  const double rvdot = rvdotl + nm * temp1 * (x1mth2p * cos2u + 1.5 * con41p) / xke;

  // --------------------- orientation vectors -------------------
  const double sinsu = std::sin(su);
  const double cossu = std::cos(su);
  const double snod = std::sin(xnode);
  const double cnod = std::cos(xnode);
  const double sini = std::sin(xinc);
  const double cosi = std::cos(xinc);
  const double xmx = -snod * cosi;
  const double xmy = cnod * cosi;
  const double ux = xmx * sinsu + cnod * cossu;
  const double uy = xmy * sinsu + snod * cossu;
  const double uz = sini * sinsu;
  const double vx = xmx * cossu - cnod * sinsu;
  const double vy = xmy * cossu - snod * sinsu;
  const double vz = sini * cossu;

  // --------- position and velocity (in km and km/sec) ----------
  return {mrt < 1.0 ? Sgp4Error::kDecayed : Sgp4Error::kNone,
          {mrt * ux * kWgs72RadiusKm, mrt * uy * kWgs72RadiusKm, mrt * uz * kWgs72RadiusKm},
          {(mvt * ux + rvdot * vx) * vkmpersec, (mvt * uy + rvdot * vy) * vkmpersec, (mvt * uz + rvdot * vz) * vkmpersec}};
}

}  // namespace aerodt::engine::live_twin::satellite
