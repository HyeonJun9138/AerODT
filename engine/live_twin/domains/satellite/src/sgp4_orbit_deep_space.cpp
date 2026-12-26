// SGP4 for periods of 225 minutes and more: sun, moon, and the resonance with the earth's rotation.
//
// Ported from python-sgp4 2.27, Copyright © 2012–2016 Brandon Rhodes, MIT licence: the notice and what differs from that
// text are at the top of sgp4_orbit.cpp.

#include <cmath>

#include "sgp4_orbit_model.hpp"

namespace aerodt::engine::live_twin::satellite::sgp4 {
namespace {

constexpr double kSunEccentricity = 0.01675;       // zes
constexpr double kMoonEccentricity = 0.05490;      // zel
constexpr double kSunMotion = 1.19459e-5;          // zns, radians per minute
constexpr double kMoonMotion = 1.5835218e-4;       // znl
constexpr double kEarthRotation = 4.37526908801129966e-3;  // rptim, equates to 7.29211514668855e-5 rad/sec

// The step of the numerical integration of the resonance.
constexpr double kStepMinutes = 720.0;
constexpr double kHalfStepSquared = 259200.0;

// Inclinations within 3 degrees of the equator, either way round.
[[nodiscard]] bool NearEquator(double incl) { return incl < 5.2359877e-2 || incl > kPi - 5.2359877e-2; }

// Which way the sun or the moon lies as seen from the orbit: argument g, inclination i, node h; and its strength.
struct Body {
  double zcosg, zsing, zcosi, zsini, zcosh, zsinh, cc;
};

// The orbit those directions are seen from.
struct Plane {
  double em, emsq, betasq, rtemsq, cosim, sinim, cosomm, sinomm, xnoi;
};

// Pull of one body, summed over one revolution of the satellite.
struct Pull {
  double s1, s2, s3, s4, s5, s6, s7;
  double z1, z2, z3, z11, z12, z13, z21, z22, z23, z31, z32, z33;
};

// The part of dscom that is worked through twice, for the sun and for the moon.
[[nodiscard]] Pull PullOf(const Body& body, const Plane& plane) {
  const auto [zcosg, zsing, zcosi, zsini, zcosh, zsinh, cc] = body;
  const auto [em, emsq, betasq, rtemsq, cosim, sinim, cosomm, sinomm, xnoi] = plane;
  const double a1 = zcosg * zcosh + zsing * zcosi * zsinh;
  const double a3 = -zsing * zcosh + zcosg * zcosi * zsinh;
  const double a7 = -zcosg * zsinh + zsing * zcosi * zcosh;
  const double a8 = zsing * zsini;
  const double a9 = zsing * zsinh + zcosg * zcosi * zcosh;
  const double a10 = zcosg * zsini;
  const double a2 = cosim * a7 + sinim * a8;
  const double a4 = cosim * a9 + sinim * a10;
  const double a5 = -sinim * a7 + cosim * a8;
  const double a6 = -sinim * a9 + cosim * a10;

  const double x1 = a1 * cosomm + a2 * sinomm;
  const double x2 = a3 * cosomm + a4 * sinomm;
  const double x3 = -a1 * sinomm + a2 * cosomm;
  const double x4 = -a3 * sinomm + a4 * cosomm;
  const double x5 = a5 * sinomm;
  const double x6 = a6 * sinomm;
  const double x7 = a5 * cosomm;
  const double x8 = a6 * cosomm;

  Pull pull;
  pull.z31 = 12.0 * x1 * x1 - 3.0 * x3 * x3;
  pull.z32 = 24.0 * x1 * x2 - 6.0 * x3 * x4;
  pull.z33 = 12.0 * x2 * x2 - 3.0 * x4 * x4;
  const double z1 = 3.0 * (a1 * a1 + a2 * a2) + pull.z31 * emsq;
  const double z2 = 6.0 * (a1 * a3 + a2 * a4) + pull.z32 * emsq;
  const double z3 = 3.0 * (a3 * a3 + a4 * a4) + pull.z33 * emsq;
  pull.z11 = -6.0 * a1 * a5 + emsq * (-24.0 * x1 * x7 - 6.0 * x3 * x5);
  pull.z12 = -6.0 * (a1 * a6 + a3 * a5) + emsq * (-24.0 * (x2 * x7 + x1 * x8) - 6.0 * (x3 * x6 + x4 * x5));
  pull.z13 = -6.0 * a3 * a6 + emsq * (-24.0 * x2 * x8 - 6.0 * x4 * x6);
  pull.z21 = 6.0 * a2 * a5 + emsq * (24.0 * x1 * x5 - 6.0 * x3 * x7);
  pull.z22 = 6.0 * (a4 * a5 + a2 * a6) + emsq * (24.0 * (x2 * x5 + x1 * x6) - 6.0 * (x4 * x7 + x3 * x8));
  pull.z23 = 6.0 * a4 * a6 + emsq * (24.0 * x2 * x6 - 6.0 * x4 * x8);
  pull.z1 = z1 + z1 + betasq * pull.z31;
  pull.z2 = z2 + z2 + betasq * pull.z32;
  pull.z3 = z3 + z3 + betasq * pull.z33;
  pull.s3 = cc * xnoi;
  pull.s2 = -0.5 * pull.s3 / rtemsq;
  pull.s4 = pull.s3 * rtemsq;
  pull.s1 = -15.0 * em * pull.s4;
  pull.s5 = x1 * x3 + x2 * x4;
  pull.s6 = x2 * x3 + x1 * x4;
  pull.s7 = x2 * x4 - x1 * x3;
  return pull;
}

}  // namespace

// dscom, then dsinit
DeepSpace::DeepSpace(const DeepSpaceStart& start)
    : argpo(start.argpo), argpdot(start.argpdot), no(start.no), gsto(start.gsto) {
  const auto& [epoch, ecco, argp, inclo, mo, nodeo, nm, mdot, argp_rate, nodedot, greenwich] = start;
  const double snodm = std::sin(nodeo);
  const double cnodm = std::cos(nodeo);
  const double sinim = std::sin(inclo);
  const double cosim = std::cos(inclo);
  const double emsq = ecco * ecco;
  const double betasq = 1.0 - emsq;
  const double rtemsq = std::sqrt(betasq);

  // ----------------- where sun and moon are at the epoch ---------------
  const double day = epoch + 18261.5;
  const double xnodce = std::fmod(4.5236020 - 9.2422029e-4 * day, kTwoPi);
  const double stem = std::sin(xnodce);
  const double ctem = std::cos(xnodce);
  const double zcosil = 0.91375164 - 0.03568096 * ctem;
  const double zsinil = std::sqrt(1.0 - zcosil * zcosil);
  const double zsinhl = 0.089683511 * stem / zsinil;
  const double zcoshl = std::sqrt(1.0 - zsinhl * zsinhl);
  const double gam = 5.8351514 + 0.0019443680 * day;
  double zx = 0.39785416 * stem / zsinil;
  const double zy = zcoshl * ctem + 0.91744867 * zsinhl * stem;
  zx = std::atan2(zx, zy);
  zx = gam + zx - xnodce;

  const Plane plane{ecco, emsq, betasq, rtemsq, cosim, sinim, std::cos(argp), std::sin(argp), 1.0 / nm};
  const Pull sun = PullOf({0.1945905, -0.98088458, 0.91744867, 0.39785416, cnodm, snodm, 2.9864797e-6}, plane);
  const Pull moon = PullOf({std::cos(zx), std::sin(zx), zcosil, zsinil, zcoshl * cnodm + zsinhl * snodm,
                            snodm * zcoshl - cnodm * zsinhl, 4.7968065e-7},
                           plane);

  zmol = std::fmod(4.7199672 + 0.22997150 * day - gam, kTwoPi);
  zmos = std::fmod(6.2565837 + 0.017201977 * day, kTwoPi);

  // ------------------------ periodic solar terms ----------------------
  se2 = 2.0 * sun.s1 * sun.s6;
  se3 = 2.0 * sun.s1 * sun.s7;
  si2 = 2.0 * sun.s2 * sun.z12;
  si3 = 2.0 * sun.s2 * (sun.z13 - sun.z11);
  sl2 = -2.0 * sun.s3 * sun.z2;
  sl3 = -2.0 * sun.s3 * (sun.z3 - sun.z1);
  sl4 = -2.0 * sun.s3 * (-21.0 - 9.0 * emsq) * kSunEccentricity;
  sgh2 = 2.0 * sun.s4 * sun.z32;
  sgh3 = 2.0 * sun.s4 * (sun.z33 - sun.z31);
  sgh4 = -18.0 * sun.s4 * kSunEccentricity;
  sh2 = -2.0 * sun.s2 * sun.z22;
  sh3 = -2.0 * sun.s2 * (sun.z23 - sun.z21);

  // ------------------------ periodic lunar terms ----------------------
  ee2 = 2.0 * moon.s1 * moon.s6;
  e3 = 2.0 * moon.s1 * moon.s7;
  xi2 = 2.0 * moon.s2 * moon.z12;
  xi3 = 2.0 * moon.s2 * (moon.z13 - moon.z11);
  xl2 = -2.0 * moon.s3 * moon.z2;
  xl3 = -2.0 * moon.s3 * (moon.z3 - moon.z1);
  xl4 = -2.0 * moon.s3 * (-21.0 - 9.0 * emsq) * kMoonEccentricity;
  xgh2 = 2.0 * moon.s4 * moon.z32;
  xgh3 = 2.0 * moon.s4 * (moon.z33 - moon.z31);
  xgh4 = -18.0 * moon.s4 * kMoonEccentricity;
  xh2 = -2.0 * moon.s2 * moon.z22;
  xh3 = -2.0 * moon.s2 * (moon.z23 - moon.z21);

  // ------------------------ secular solar terms -------------------
  const double ses = sun.s1 * kSunMotion * sun.s5;
  const double sis = sun.s2 * kSunMotion * (sun.z11 + sun.z13);
  const double sls = -kSunMotion * sun.s3 * (sun.z1 + sun.z3 - 14.0 - 6.0 * emsq);
  const double sghs = sun.s4 * kSunMotion * (sun.z31 + sun.z33 - 6.0);
  double shs = -kSunMotion * sun.s2 * (sun.z21 + sun.z23);
  if (NearEquator(inclo)) shs = 0.0;
  if (sinim != 0.0) shs = shs / sinim;
  const double sgs = sghs - cosim * shs;

  // ------------------------- secular lunar terms ------------------
  dedt = ses + moon.s1 * kMoonMotion * moon.s5;
  didt = sis + moon.s2 * kMoonMotion * (moon.z11 + moon.z13);
  dmdt = sls - kMoonMotion * moon.s3 * (moon.z1 + moon.z3 - 14.0 - 6.0 * emsq);
  const double sghl = moon.s4 * kMoonMotion * (moon.z31 + moon.z33 - 6.0);
  double shll = -kMoonMotion * moon.s2 * (moon.z21 + moon.z23);
  if (NearEquator(inclo)) shll = 0.0;
  domdt = sgs + sghl;
  dnodt = shs;
  if (sinim != 0.0) {
    domdt = domdt - cosim / sinim * shll;
    dnodt = dnodt + shll / sinim;
  }

  // -------------- initialize the resonance terms -------------
  if (0.0034906585 < nm && nm < 0.0052359877) irez = Resonance::kOneDay;
  if (8.26e-3 <= nm && nm <= 9.24e-3 && ecco >= 0.5) irez = Resonance::kHalfDay;
  if (irez == Resonance::kNone) return;
  const double theta = std::fmod(greenwich, kTwoPi);
  const double aonv = std::pow(nm / Xke(), kTwoThirds);

  // ---------- geopotential resonance for 12 hour orbits ------
  if (irez == Resonance::kHalfDay) {
    const double cosisq = cosim * cosim;
    const double em = ecco;
    const double eoc = em * emsq;
    const double g201 = -0.306 - (em - 0.64) * 0.440;
    double g211, g310, g322, g410, g422, g520;
    if (em <= 0.65) {
      g211 = 3.616 - 13.2470 * em + 16.2900 * emsq;
      g310 = -19.302 + 117.3900 * em - 228.4190 * emsq + 156.5910 * eoc;
      g322 = -18.9068 + 109.7927 * em - 214.6334 * emsq + 146.5816 * eoc;
      g410 = -41.122 + 242.6940 * em - 471.0940 * emsq + 313.9530 * eoc;
      g422 = -146.407 + 841.8800 * em - 1629.014 * emsq + 1083.4350 * eoc;
      g520 = -532.114 + 3017.977 * em - 5740.032 * emsq + 3708.2760 * eoc;
    } else {
      g211 = -72.099 + 331.819 * em - 508.738 * emsq + 266.724 * eoc;
      g310 = -346.844 + 1582.851 * em - 2415.925 * emsq + 1246.113 * eoc;
      g322 = -342.585 + 1554.908 * em - 2366.899 * emsq + 1215.972 * eoc;
      g410 = -1052.797 + 4758.686 * em - 7193.992 * emsq + 3651.957 * eoc;
      g422 = -3581.690 + 16178.110 * em - 24462.770 * emsq + 12422.520 * eoc;
      g520 = em > 0.715 ? -5149.66 + 29936.92 * em - 54087.36 * emsq + 31324.56 * eoc : 1464.74 - 4664.75 * em + 3763.64 * emsq;
    }
    double g533, g521, g532;
    if (em < 0.7) {
      g533 = -919.22770 + 4988.6100 * em - 9064.7700 * emsq + 5542.21 * eoc;
      g521 = -822.71072 + 4568.6173 * em - 8491.4146 * emsq + 5337.524 * eoc;
      g532 = -853.66600 + 4690.2500 * em - 8624.7700 * emsq + 5341.4 * eoc;
    } else {
      g533 = -37995.780 + 161616.52 * em - 229838.20 * emsq + 109377.94 * eoc;
      g521 = -51752.104 + 218913.95 * em - 309468.16 * emsq + 146349.42 * eoc;
      g532 = -40023.880 + 170470.89 * em - 242699.48 * emsq + 115605.82 * eoc;
    }

    const double sini2 = sinim * sinim;
    const double f220 = 0.75 * (1.0 + 2.0 * cosim + cosisq);
    const double f221 = 1.5 * sini2;
    const double f321 = 1.875 * sinim * (1.0 - 2.0 * cosim - 3.0 * cosisq);
    const double f322 = -1.875 * sinim * (1.0 + 2.0 * cosim - 3.0 * cosisq);
    const double f441 = 35.0 * sini2 * f220;
    const double f442 = 39.3750 * sini2 * sini2;
    const double f522 = 9.84375 * sinim *
                        (sini2 * (1.0 - 2.0 * cosim - 5.0 * cosisq) + 0.33333333 * (-2.0 + 4.0 * cosim + 6.0 * cosisq));
    const double f523 = sinim * (4.92187512 * sini2 * (-2.0 - 4.0 * cosim + 10.0 * cosisq) +
                                 6.56250012 * (1.0 + 2.0 * cosim - 3.0 * cosisq));
    const double f542 = 29.53125 * sinim * (2.0 - 8.0 * cosim + cosisq * (-12.0 + 8.0 * cosim + 10.0 * cosisq));
    const double f543 = 29.53125 * sinim * (-2.0 - 8.0 * cosim + cosisq * (12.0 + 8.0 * cosim - 10.0 * cosisq));
    const double xno2 = nm * nm;
    const double ainv2 = aonv * aonv;
    double temp1 = 3.0 * xno2 * ainv2;
    double temp = temp1 * 1.7891679e-6;  // root22
    d2201 = temp * f220 * g201;
    d2211 = temp * f221 * g211;
    temp1 = temp1 * aonv;
    temp = temp1 * 3.7393792e-7;  // root32
    d3210 = temp * f321 * g310;
    d3222 = temp * f322 * g322;
    temp1 = temp1 * aonv;
    temp = 2.0 * temp1 * 7.3636953e-9;  // root44
    d4410 = temp * f441 * g410;
    d4422 = temp * f442 * g422;
    temp1 = temp1 * aonv;
    temp = temp1 * 1.1428639e-7;  // root52
    d5220 = temp * f522 * g520;
    d5232 = temp * f523 * g532;
    temp = 2.0 * temp1 * 2.1765803e-9;  // root54
    d5421 = temp * f542 * g521;
    d5433 = temp * f543 * g533;
    xlamo = std::fmod(mo + nodeo + nodeo - theta - theta, kTwoPi);
    xfact = mdot + dmdt + 2.0 * (nodedot + dnodt - kEarthRotation) - no;
  }

  // ---------------- synchronous resonance terms --------------
  if (irez == Resonance::kOneDay) {
    const double g200 = 1.0 + emsq * (-2.5 + 0.8125 * emsq);
    const double g310 = 1.0 + 2.0 * emsq;
    const double g300 = 1.0 + emsq * (-6.0 + 6.60937 * emsq);
    const double f220 = 0.75 * (1.0 + cosim) * (1.0 + cosim);
    const double f311 = 0.9375 * sinim * sinim * (1.0 + 3.0 * cosim) - 0.75 * (1.0 + cosim);
    double f330 = 1.0 + cosim;
    f330 = 1.875 * f330 * f330 * f330;
    del1 = 3.0 * nm * nm * aonv * aonv;
    del2 = 2.0 * del1 * f220 * g200 * 1.7891679e-6;         // q22
    del3 = 3.0 * del1 * f330 * g300 * 2.2123015e-7 * aonv;  // q33
    del1 = del1 * f311 * g310 * 2.1460748e-6 * aonv;        // q31
    xlamo = std::fmod(mo + nodeo + argp - theta, kTwoPi);
    xfact = mdot + (argp_rate + nodedot) - kEarthRotation + dmdt + domdt + dnodt - no;
  }
}

// dspace
void DeepSpace::AddSecular(double t, SecularState& state, ResonanceProgress* progress) const {
  state.em = state.em + dedt * t;
  state.inclm = state.inclm + didt * t;
  state.argpm = state.argpm + domdt * t;
  state.nodem = state.nodem + dnodt * t;
  state.mm = state.mm + dmdt * t;
  if (irez == Resonance::kNone) return;

  // ------------------------- numerical (euler-maclaurin) integration -------------------------
  const double theta = std::fmod(gsto + t * kEarthRotation, kTwoPi);
  const double delt = t > 0.0 ? kStepMinutes : -kStepMinutes;
  auto [atime, xni, xli] = progress ? *progress : ResonanceProgress{};
  // From the epoch, unless the steps taken so far lie on the way.
  if (atime == 0.0 || t * atime <= 0.0 || std::fabs(t) < std::fabs(atime)) {
    atime = 0.0;
    xni = no;
    xli = xlamo;
  }
  double xndt, xldot, xnddt;
  while (true) {
    if (irez == Resonance::kOneDay) {
      constexpr double fasx2 = 0.13130908;
      constexpr double fasx4 = 2.8843198;
      constexpr double fasx6 = 0.37448087;
      xndt = del1 * std::sin(xli - fasx2) + del2 * std::sin(2.0 * (xli - fasx4)) + del3 * std::sin(3.0 * (xli - fasx6));
      xldot = xni + xfact;
      xnddt = del1 * std::cos(xli - fasx2) + 2.0 * del2 * std::cos(2.0 * (xli - fasx4)) +
              3.0 * del3 * std::cos(3.0 * (xli - fasx6));
      xnddt = xnddt * xldot;
    } else {
      constexpr double g22 = 5.7686396;
      constexpr double g32 = 0.95240898;
      constexpr double g44 = 1.8014998;
      constexpr double g52 = 1.0508330;
      constexpr double g54 = 4.4108898;
      const double xomi = argpo + argpdot * atime;
      const double x2omi = xomi + xomi;
      const double x2li = xli + xli;
      xndt = d2201 * std::sin(x2omi + xli - g22) + d2211 * std::sin(xli - g22) + d3210 * std::sin(xomi + xli - g32) +
             d3222 * std::sin(-xomi + xli - g32) + d4410 * std::sin(x2omi + x2li - g44) + d4422 * std::sin(x2li - g44) +
             d5220 * std::sin(xomi + xli - g52) + d5232 * std::sin(-xomi + xli - g52) + d5421 * std::sin(xomi + x2li - g54) +
             d5433 * std::sin(-xomi + x2li - g54);
      xldot = xni + xfact;
      xnddt = d2201 * std::cos(x2omi + xli - g22) + d2211 * std::cos(xli - g22) + d3210 * std::cos(xomi + xli - g32) +
              d3222 * std::cos(-xomi + xli - g32) + d5220 * std::cos(xomi + xli - g52) + d5232 * std::cos(-xomi + xli - g52) +
              2.0 * (d4410 * std::cos(x2omi + x2li - g44) + d4422 * std::cos(x2li - g44) + d5421 * std::cos(xomi + x2li - g54) +
                     d5433 * std::cos(-xomi + x2li - g54));
      xnddt = xnddt * xldot;
    }
    if (!(std::fabs(t - atime) >= kStepMinutes) || std::isinf(t)) break;  // an infinite time has no last step
    xli = xli + xldot * delt + xndt * kHalfStepSquared;
    xni = xni + xndt * delt + xnddt * kHalfStepSquared;
    atime = atime + delt;
  }
  if (progress) *progress = {atime, xni, xli};

  const double ft = t - atime;
  const double nm = xni + xndt * ft + xnddt * ft * ft * 0.5;
  const double xl = xli + xldot * ft + xndt * ft * ft * 0.5;
  state.mm = irez == Resonance::kOneDay ? xl - state.nodem - state.argpm + theta : xl - 2.0 * state.nodem + 2.0 * theta;
  state.nm = no + (nm - no);  // not nm: the published order of operations, and its last bit
}

// dpper
void DeepSpace::AddPeriodic(double t, PeriodicState& state) const {
  auto& [ep, inclp, nodep, argpp, mp] = state;
  double zm = zmos + kSunMotion * t;
  double zf = zm + 2.0 * kSunEccentricity * std::sin(zm);
  double sinzf = std::sin(zf);
  double f2 = 0.5 * sinzf * sinzf - 0.25;
  double f3 = -0.5 * sinzf * std::cos(zf);
  const double ses = se2 * f2 + se3 * f3;
  const double sis = si2 * f2 + si3 * f3;
  const double sls = sl2 * f2 + sl3 * f3 + sl4 * sinzf;
  const double sghs = sgh2 * f2 + sgh3 * f3 + sgh4 * sinzf;
  const double shs = sh2 * f2 + sh3 * f3;
  zm = zmol + kMoonMotion * t;
  zf = zm + 2.0 * kMoonEccentricity * std::sin(zm);
  sinzf = std::sin(zf);
  f2 = 0.5 * sinzf * sinzf - 0.25;
  f3 = -0.5 * sinzf * std::cos(zf);
  const double sel = ee2 * f2 + e3 * f3;
  const double sil = xi2 * f2 + xi3 * f3;
  const double sll = xl2 * f2 + xl3 * f3 + xl4 * sinzf;
  const double sghl = xgh2 * f2 + xgh3 * f3 + xgh4 * sinzf;
  const double shll = xh2 * f2 + xh3 * f3;
  const double pe = ses + sel;
  const double pinc = sis + sil;
  const double pl = sls + sll;
  double pgh = sghs + sghl;
  double ph = shs + shll;

  inclp = inclp + pinc;
  ep = ep + pe;
  const double sinip = std::sin(inclp);
  const double cosip = std::cos(inclp);

  // Strn3 used the original inclination here, gsfc the perturbed one; both are feasible. This is the gsfc
  // choice. 0.2 rad = 11.45916 deg.
  if (inclp >= 0.2) {
    ph /= sinip;
    pgh -= cosip * ph;
    argpp += pgh;
    nodep += ph;
    mp += pl;
    return;
  }
  // ---- apply periodics with lyddane modification ----
  const double sinop = std::sin(nodep);
  const double cosop = std::cos(nodep);
  double alfdp = sinip * sinop;
  double betdp = sinip * cosop;
  const double dalf = ph * cosop + pinc * cosip * sinop;
  const double dbet = -ph * sinop + pinc * cosip * cosop;
  alfdp = alfdp + dalf;
  betdp = betdp + dbet;
  nodep = std::fmod(nodep, kTwoPi);
  double xls = mp + argpp + cosip * nodep;
  xls = xls + (pl + pgh - pinc * nodep * sinip);
  const double xnoh = nodep;
  nodep = std::atan2(alfdp, betdp);
  if (std::fabs(xnoh - nodep) > kPi) nodep = nodep < xnoh ? nodep + kTwoPi : nodep - kTwoPi;
  mp += pl;
  argpp = xls - mp - cosip * nodep;
}

}  // namespace aerodt::engine::live_twin::satellite::sgp4
