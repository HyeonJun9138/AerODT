// Where the motors sit, and what the masses do to the turning of the aircraft.

#include <algorithm>
#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/electric_lab/design.hpp"
#include "aerodt/models/electric_lab/library_layout.hpp"

namespace aerodt::models::electric_lab {

using foundation::records::Json;
namespace numeric = foundation::numeric;
using numeric::MaxOf;
using numeric::MinOf;
using numeric::Radians;

namespace {

// Where a pair of motors sits: share of the length forward of the middle, share of the span to either side.
struct PairPlace {
  double along{};
  double across{};
};

std::vector<PairPlace> PairPlaces(const ElectricDesign& design) {
  if (design.drives.lift_count == 6) {
    // Two pairs in front, a single pair on the aft booms. During conversion the rear propellers sweep aft and down. Offset
    // their stations laterally beyond the horizontal tail.
    const double half_tail = .5 * std::sqrt(design.area_m2 * design.tail_ratio * 4.1);
    const double aft = MinOf(.34, MaxOf(.202, (half_tail + .53 * design.diameter_m) / design.span_m));
    return {{.24, .202}, {.185, .43}, {-.275, aft}};
  }
  if (design.drives.lift_count == 8) return {{.24, .185}, {.24, .416}, {-.24, .185}, {-.24, .416}};
  return {{.23, .295}, {-.23, .295}};
}

// How far ahead of (`edge` .25) or behind (-.75) its boom a tilting drive has to sit. Size the longitudinal boom against the
// swept planform over the entire disk width, not just the wing at its centreline.
std::pair<double, double> SweptEdges(const ElectricDesign& design, double lateral, double radius, double edge) {
  const double span = design.span_m;
  const auto at = [&](double s) {
    return (.5 - .01 * design.wing_pct) * design.length_m - s * std::tan(Radians(design.sweep_deg)) +
           edge * design.area_m2 / span * (1.28 - 1.12 * s / span);
  };
  return {at(MaxOf(0., lateral - radius)), at(MinOf(.5 * span, lateral + radius))};
}

// The motors of an airframe with a wing, without the ones of a library shell. `z` is the height of the wing root.
std::vector<DesignMotor> WingMotors(const ElectricDesign& design, double height, double clearance, double z) {
  const double length = design.length_m, span = design.span_m, radius = design.diameter_m * .5;
  const JoinedShell& reference = *JoinedShellOf(LibraryShell::kKp2a);
  std::vector<DesignMotor> motors;
  int j = 0;
  for (const PairPlace& place : PairPlaces(design)) {
    const double x = place.along, y = place.across;
    const bool tilting = static_cast<int>(motors.size()) < design.drives.tilt_count;
    // The forward pairs pull above the boom. A rear tilting pair pushes from beneath the boom, keeping its disk clear
    // through conversion. Both thrust lines still pass through their pivots.
    const auto [scale, rail] = FitBoom(design, y * span);
    // Retain the original end bearing and upper fixed motor seats. A rear tilting drive hangs from the opposite face of the
    // rail.
    const bool drop = tilting && x < 0;
    const double seat = (tilting ? reference.forward_up : reference.aft_up) - reference.root;
    const double mount = rail + (drop ? -seat : seat) * scale;
    double offset = (tilting ? .40 : .19) * scale;
    const double local_chord = design.area_m2 / span * (1.28 - 1.12 * y);
    const double shoulder = MinOf(.019 * span, radius * .164);
    const double rise = y * span * std::tan(Radians(design.dihedral_deg));
    double drive_x = x * length;
    if (tilting) {
      const auto [inner, outer] = SweptEdges(design, y * span, radius, x > 0 ? .25 : -.75);
      drive_x = x > 0 ? MaxOf(drive_x, MaxOf(inner, outer) + .05 * radius) : MinOf(drive_x, MinOf(inner, outer) - .05 * radius);
    }
    if (drop) {
      double underside = rise - MaxOf(.063 * local_chord, 1.04 * shoulder);
      const double tail_span = std::sqrt(design.area_m2 * design.tail_ratio * 4.1);
      if (y * span - radius < tail_span * .50) underside = MinOf(underside, .21 * height - z - .063 * tail_span / 4.1);
      offset = MinOf(MinOf(-offset, -.29 * radius), underside - mount - .057 * radius);
    } else {
      // Resolve any extra tip clearance on the shaft alone.
      const double top = rise + MaxOf(.08 * local_chord, 1.10 * shoulder);
      offset = MaxOf(offset, top + .05 * radius - mount);
    }
    for (const int side : {-1, 1}) {
      motors.push_back({.x_m = drive_x,
                        .y_m = side * y * span,
                        .z_m = z + mount,
                        .spin = side * (j % 2 == 0 ? 1 : -1),
                        .tilt = tilting,
                        .disk_up_m = offset});
    }
    ++j;
  }
  if (design.drives.pusher) {
    // A fixed tail propeller is aft of its mount, with tip clearance above the skid/wheel contact plane even at full diameter.
    motors.push_back({.x_m = -.539 * length,
                      .y_m = 0.,
                      .z_m = MaxOf(.14 * height, 1.09 * radius - clearance),
                      .spin = 1,
                      .pusher = true,
                      .disk_up_m = -.36 * radius});
  }
  return motors;
}

std::vector<DesignMotor> RingMotors(const ElectricDesign& design, double z) {
  std::vector<DesignMotor> motors;
  const int count = design.drives.lift_count;
  for (int i = 0; i < count; ++i) {
    const double a = (i + .5) * 2 * numeric::kPi / count;
    motors.push_back({.x_m = .5 * design.span_m * std::cos(a),
                      .y_m = .5 * design.span_m * std::sin(a),
                      .z_m = z + .08 * design.span_m,
                      .spin = i % 2 == 0 ? 1 : -1,
                      .disk_up_m = .055 * design.diameter_m});
  }
  return motors;
}

// Concentrated drive masses and a wing beam plus a uniform core, parallel axes about the centre of gravity.
foundation::math::Vector3 InertiaOf(const ElectricDesign& design, const DesignGeometry& geometry) {
  const double m = design.mtow_kg, l = design.length_m, w = design.width_m, b = design.span_m, h = geometry.height_m;
  const double arm = geometry.arm_m, chord = geometry.chord_m;
  const double fraction = geometry.wing ? .17 : .24;
  const double wing_fraction = geometry.wing ? .14 : 0.;
  const double body = m * (1 - fraction - wing_fraction) / 12;
  double ix = body * (w * w + h * h), iy = body * (l * l + h * h), iz = body * (l * l + w * w);
  ix += wing_fraction * m * b * b / 12;
  iy += wing_fraction * m * (arm * arm + chord * chord / 12);
  iz += wing_fraction * m * (b * b / 12 + arm * arm);
  for (const DesignMotor& motor : geometry.motors) {
    const double x = motor.x_m - geometry.cg_m, y = motor.y_m, a = motor.z_m;
    const double dm = fraction * m / static_cast<double>(geometry.motors.size());
    ix += dm * (y * y + a * a);
    iy += dm * (x * x + a * a);
    iz += dm * (x * x + y * y);
  }
  return {ix, iy, iz};
}

}  // namespace

DesignGeometry GeometryOf(const ElectricDesign& design) {
  const double l = design.length_m, w = design.width_m, b = design.span_m;
  DesignGeometry geometry{.lift_count = design.drives.lift_count,
                          .tilt_count = design.drives.tilt_count,
                          .pusher = design.drives.pusher,
                          .wing = design.area_m2 > 0,
                          .span_m = b};
  const bool wing = geometry.wing;
  double h = w * (design.seats ? .94 : .79);
  double clearance = .825 * h;
  if (design.shell) {
    const ShellDimensions shell = DimensionsOf(design, *design.shell);
    h = shell.height_m;
    clearance = shell.clearance_m;
  }
  geometry.height_m = h;
  geometry.clearance_m = clearance;
  geometry.cg_m = wing ? (.5 - design.cg_pct / 100) * l : (.43 - design.cg_pct / 100) * l;
  const double z = wing ? (design.wing_height - .5) * h : .14 * h;
  geometry.wing_z_m = z;
  geometry.motors = design.shell ? StationsOf(design, *design.shell, z)
                    : wing       ? WingMotors(design, h, clearance, z)
                                 : RingMotors(design, z);
  geometry.chord_m = design.area_m2 / b;
  geometry.wing_x_m = (.5 - design.wing_pct / 100) * l;
  geometry.arm_m = geometry.wing_x_m - .215 * b * std::tan(Radians(design.sweep_deg)) - geometry.cg_m;
  geometry.tail_arm_m = geometry.cg_m + .39 * l;
  geometry.inertia_kgm2 = InertiaOf(design, geometry);
  double widest = std::fabs(geometry.motors.front().y_m) * 2 + design.diameter_m;
  for (const DesignMotor& motor : geometry.motors) widest = MaxOf(widest, std::fabs(motor.y_m) * 2 + design.diameter_m);
  geometry.extent_m = MaxOf(MaxOf(widest, b), l);
  return geometry;
}

DesignGeometry DesignGeometry::FromRecord(const Json& record) {
  DesignGeometry geometry{.lift_count = static_cast<int>(record.At("lift_count").AsInteger()),
                          .tilt_count = static_cast<int>(record.At("tilt_count").AsInteger()),
                          .pusher = record.At("pusher").AsBool(),
                          .wing = record.At("wing").AsBool(),
                          .height_m = record.At("height_m").AsReal(),
                          .cg_m = record.At("cg_m").AsReal(),
                          .wing_z_m = record.At("wing_z_m").AsReal(),
                          .wing_x_m = record.At("wing_x_m").AsReal(),
                          .arm_m = record.At("arm_m").AsReal(),
                          .tail_arm_m = record.At("tail_arm_m").AsReal(),
                          .chord_m = record.At("chord_m").AsReal(),
                          .clearance_m = record.At("clearance_m").AsReal(),
                          .span_m = record.At("span_m").AsReal(),
                          .extent_m = record.At("extent_m").AsReal()};
  for (const Json& drive : record.At("motors").AsList()) {
    geometry.motors.push_back({.x_m = drive.At("x").AsReal(),
                               .y_m = drive.At("y").AsReal(),
                               .z_m = drive.At("z").AsReal(),
                               .spin = static_cast<int>(drive.At("spin").AsInteger()),
                               .tilt = drive.At("tilt").AsBool(),
                               .pusher = drive.At("pusher").AsBool(),
                               .shaft_x_m = drive.RealIf("shaft_x_m"),
                               .disk_up_m = drive.At("disk_up_m").AsReal()});
  }
  const Json& inertia = record.At("inertia");
  geometry.inertia_kgm2 = {inertia.At(std::size_t{0}).AsReal(), inertia.At(std::size_t{1}).AsReal(),
                           inertia.At(std::size_t{2}).AsReal()};
  return geometry;
}

Json DesignGeometry::ToRecord() const {
  Json::List drives;
  drives.reserve(motors.size());
  for (const DesignMotor& motor : motors) {
    Json::Record drive;
    drive.Append("x", motor.x_m);
    drive.Append("y", motor.y_m);
    drive.Append("z", motor.z_m);
    drive.Append("spin", motor.spin);
    drive.Append("tilt", motor.tilt);
    drive.Append("pusher", motor.pusher);
    if (motor.shaft_x_m) drive.Append("shaft_x_m", *motor.shaft_x_m);
    drive.Append("disk_up_m", motor.disk_up_m);
    drives.emplace_back(std::move(drive));
  }
  Json::Record record;
  record.Append("motors", std::move(drives));
  record.Append("lift_count", lift_count);
  record.Append("tilt_count", tilt_count);
  record.Append("pusher", pusher);
  record.Append("wing", wing);
  record.Append("height_m", height_m);
  record.Append("cg_m", cg_m);
  record.Append("wing_z_m", wing_z_m);
  record.Append("wing_x_m", wing_x_m);
  record.Append("arm_m", arm_m);
  record.Append("tail_arm_m", tail_arm_m);
  record.Append("chord_m", chord_m);
  record.Append("inertia", Json::Array({inertia_kgm2.x, inertia_kgm2.y, inertia_kgm2.z}));
  record.Append("clearance_m", clearance_m);
  record.Append("span_m", span_m);
  record.Append("extent_m", extent_m);
  return record;
}

}  // namespace aerodt::models::electric_lab
