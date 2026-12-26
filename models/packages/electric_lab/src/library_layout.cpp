#include "aerodt/models/electric_lab/library_layout.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models::electric_lab {

namespace numeric = foundation::numeric;

namespace {

constexpr std::array kShells{
    ShellEntry{LibraryShell::kKp2a, "kp2a", "vtol-front-tiltrotor"},
    ShellEntry{LibraryShell::kKp2aSkid, "kp2a_skid", "vtol-front-tiltrotor"},
    ShellEntry{LibraryShell::kKp2c, "kp2c", "vtol-front-tiltrotor"},
    ShellEntry{LibraryShell::kCamera, "camera", "quadrotor-x"},
    ShellEntry{LibraryShell::kCompact, "compact", "quadrotor-x"},
    ShellEntry{LibraryShell::kHex, "hex", "hexarotor-x"},
};

constexpr MultirotorShell kCamera{.265, .135, .60, .187734, .036, .096};
constexpr MultirotorShell kCompact{.16, .074, .35, .105, .021, .0525};
constexpr MultirotorShell kHex{.410, .292, 1.20, .519615, .067, .28};

constexpr JoinedShell KpA(double belly) {
  return {.span = 7.35188,
          .length = 5.02,
          .beam = 1.162,
          .height = 1.226,
          .center = .162,
          .root = 1.615,
          .belly = belly,
          .front = 2.14694,
          .rear = -1.26346,
          .forward_up = 1.68404,
          .aft_up = 1.75361,
          .boom = 1.6253,
          .shaft = .05713};
}
constexpr JoinedShell kKp2a = KpA(0.);
constexpr JoinedShell kKp2aSkid = KpA(-.00256);
constexpr JoinedShell kKp2c{.span = 2.4,
                            .length = 1.6512,
                            .beam = .381,
                            .height = .389,
                            .center = -.1317,
                            .root = .357,
                            .belly = -.17,
                            .front = .52223,
                            .rear = -.59108,
                            .forward_up = .37975,
                            .aft_up = .40246,
                            .boom = .5306,
                            .shaft = .01865};

const ShellEntry& EntryOf(LibraryShell shell) { return *std::ranges::find(kShells, shell, &ShellEntry::shell); }

std::vector<DesignMotor> MultirotorStations(const ElectricDesign& design, const MultirotorShell& shell, int count) {
  std::vector<DesignMotor> motors;
  for (int i = 0; i < count; ++i) {
    const double a = (i + .5) * 2 * numeric::kPi / count;
    const double fx = count == 6 ? .5 * std::cos(a) : (std::cos(a) > 0 ? 1 : -1) * shell.forward_station / shell.rotor_station;
    const double fy = count == 6 ? .5 * std::sin(a) : (std::sin(a) > 0 ? 1 : -1) * numeric::Power(.25 - fx * fx, .5);
    motors.push_back({.x_m = fx * design.span_m,
                      .y_m = fy * design.span_m,
                      .z_m = shell.mast_height * design.width_m / shell.beam,
                      .spin = i % 2 == 0 ? 1 : -1});
  }
  return motors;
}

}  // namespace

std::span<const ShellEntry> LibraryShells() { return kShells; }

std::optional<LibraryShell> ShellNamed(std::string_view name) {
  const auto found = std::ranges::find(kShells, name, &ShellEntry::name);
  return found == kShells.end() ? std::nullopt : std::optional(found->shell);
}

std::string_view NameOf(LibraryShell shell) { return EntryOf(shell).name; }
std::string_view AirframeOf(LibraryShell shell) { return EntryOf(shell).airframe; }

const MultirotorShell* MultirotorShellOf(LibraryShell shell) {
  switch (shell) {
    case LibraryShell::kCamera:
      return &kCamera;
    case LibraryShell::kCompact:
      return &kCompact;
    case LibraryShell::kHex:
      return &kHex;
    default:
      return nullptr;
  }
}

const JoinedShell* JoinedShellOf(LibraryShell shell) {
  switch (shell) {
    case LibraryShell::kKp2a:
      return &kKp2a;
    case LibraryShell::kKp2aSkid:
      return &kKp2aSkid;
    case LibraryShell::kKp2c:
      return &kKp2c;
    default:
      return nullptr;
  }
}

BoomFit FitBoom(const ElectricDesign& design, double lateral_m) {
  const double span = design.span_m, lateral = std::fabs(lateral_m);
  const double scale = numeric::MinOf(span / kKp2a.span, .5 * design.diameter_m / .83384);
  const double chord = design.area_m2 / span * (1.28 - 1.12 * lateral / span);
  const double camber = .02 * (1. - numeric::Power(.05 / .4, 2)) - .10 * std::sin(numeric::Radians(design.incidence_deg));
  return {scale, lateral * std::tan(numeric::Radians(design.dihedral_deg)) + chord * camber};
}

ShellDimensions DimensionsOf(const ElectricDesign& design, LibraryShell shell) {
  if (const MultirotorShell* small = MultirotorShellOf(shell)) {
    return {design.width_m * .79, small->skid_drop * design.width_m / small->beam};
  }
  const JoinedShell& joined = *JoinedShellOf(shell);
  const double k = design.width_m / joined.beam;
  return {joined.height * k, (joined.root - .43 * joined.height - joined.belly) * k};
}

BoomOffset BoomOffsetOf(const ElectricDesign& design, const JoinedShell& shell) {
  const double station = shell.boom * design.span_m / shell.span;
  const double dx = (.32 - design.wing_pct * .01) * design.length_m -
                    station * (std::tan(numeric::Radians(design.sweep_deg)) - std::tan(numeric::Radians(12)));
  return {dx - numeric::MaxOf(-.258 * design.length_m, numeric::MinOf(.127 * design.length_m, dx)),
          station * std::tan(numeric::Radians(design.dihedral_deg))};
}

std::vector<DesignMotor> StationsOf(const ElectricDesign& design, LibraryShell shell, double wing_z_m) {
  if (const MultirotorShell* small = MultirotorShellOf(shell)) {
    return MultirotorStations(design, *small, shell == LibraryShell::kHex ? 6 : 4);
  }
  const JoinedShell& joined = *JoinedShellOf(shell);
  const bool small = shell == LibraryShell::kKp2c;
  const double scale = design.span_m / joined.span;
  const BoomOffset offset = BoomOffsetOf(design, joined);
  std::vector<DesignMotor> motors;
  for (const bool front : {true, false}) {
    const double up = front ? joined.forward_up : joined.aft_up;
    const double x = (front ? joined.front : joined.rear) - joined.center;
    const double disk = small ? (front ? .121 : .059) : (front ? .40 : .19);
    for (const int side : {-1, 1}) {
      motors.push_back({.x_m = x * design.length_m / joined.length + offset.forward_m,
                        .y_m = side * joined.boom * scale,
                        .z_m = wing_z_m + offset.up_m + (up - joined.root) * scale,
                        .spin = front ? side : -side,
                        .tilt = front,
                        .shaft_x_m = front ? joined.shaft * scale : 0.,
                        .disk_up_m = disk * scale});
    }
  }
  return motors;
}

}  // namespace aerodt::models::electric_lab
