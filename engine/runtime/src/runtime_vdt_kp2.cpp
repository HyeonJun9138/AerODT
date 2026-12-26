#include "aerodt/engine/runtime/runtime_vdt_kp2.hpp"

#include <algorithm>
#include <cmath>
#include <optional>
#include <stdexcept>
#include <unordered_set>
#include <utility>

#include "aerodt/engine/simulation/rotor_ground.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "runtime_vdt_kp2_channels.hpp"

namespace aerodt::engine::runtime {

using control::kRotorCount;
using foundation::numeric::Degrees;
using foundation::numeric::kPi;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::Sum;

namespace {

constexpr double kSettleS = 1.5;
constexpr double kWgs84E2 = 0.0066943799901413165;
constexpr double kKilogramSquareMetresPerSlugSquareFoot = 1.3558179483314;

[[nodiscard]] std::string DiskPath(std::size_t rotor) { return "external_reactions/disk" + std::to_string(rotor) + "/"; }

[[nodiscard]] std::vector<std::string> MeasuredNames() {
  std::vector<std::string> names{"attitude/phi-rad", "attitude/theta-rad", "attitude/psi-rad", "velocities/p-rad_sec",
                                 "velocities/q-rad_sec", "velocities/r-rad_sec", "velocities/v-north-fps",
                                 "velocities/v-east-fps", "velocities/v-down-fps", "velocities/u-aero-fps",
                                 "velocities/v-aero-fps", "velocities/w-aero-fps", EnginePath(2) + "pitch-angle-rad",
                                 EnginePath(0) + "pitch-angle-rad", "position/h-agl-ft", "position/lat-geod-deg",
                                 "position/long-gc-deg", "gear/wow", "atmosphere/total-wind-north-fps",
                                 "atmosphere/total-wind-east-fps", "atmosphere/total-wind-down-fps", "aero/qbar-psf",
                                 "atmosphere/rho-slugs_ft3", "forces/fbx-aero-lbs", "forces/fby-aero-lbs",
                                 "forces/fbz-aero-lbs", "moments/l-aero-lbsft", "moments/m-aero-lbsft",
                                 "moments/n-aero-lbsft"};
  for (const char* surface : kSurfaceNames) names.push_back(std::string("fcs/") + surface + "-pos-deg");
  for (std::size_t rotor = 0; rotor < kRotorCount; ++rotor) {
    for (const char* name : {"thrust-lbs", "propeller-rpm", "propeller-torque-ftlb"}) names.push_back(EnginePath(rotor) + name);
  }
  return names;
}

}  // namespace

double GeodeticLatitudeDeg(double geocentric_rad, double altitude_m) {
  double latitude = geocentric_rad;
  for (int i = 0; i < 3; ++i) {
    const double normal = foundation::geodesy::kWgs84SemiMajorM / std::sqrt(1 - kWgs84E2 * Power(std::sin(latitude), 2));
    latitude = std::atan2(std::sin(geocentric_rad),
                          std::cos(geocentric_rad) * (1 - kWgs84E2 * normal / (normal + altitude_m)));
  }
  return Degrees(latitude);
}

Kp2Stand SettleOnWheels(Kp2PlantPort& plant, const Kp2Placement& placement, double dt_s) {
  const auto held = plant.Hold();
  plant.Write("ic/lat-geod-deg", placement.latitude_deg);
  plant.Write("ic/long-gc-deg", placement.longitude_deg);
  plant.Write("ic/terrain-elevation-ft", placement.ground_elevation_m / kFoot);
  plant.Write("ic/h-agl-ft", (placement.clearance_m + 0.035) / kFoot);
  plant.Write("ic/psi-true-deg", placement.heading_deg);
  plant.Write("fcs/tilt-left-cmd-rad", kPi / 2);
  plant.Write("fcs/tilt-right-cmd-rad", kPi / 2);
  for (std::size_t rotor = 0; rotor < kRotorCount; ++rotor) plant.Write(EnginePath(rotor) + "constant-speed-mode", 0.0);
  if (!plant.RunInitial()) throw std::runtime_error("KP2 초기 조건을 적용하지 못했습니다.");
  // The initial conditions set up the atmosphere with its wind, so the wind comes after them.
  for (std::size_t axis = 0; axis < kWindNames.size(); ++axis) plant.Write(kWindNames[axis], placement.wind_mps[axis] / kFoot);
  const auto steps = foundation::numeric::RoundToInteger(kSettleS / dt_s);
  for (std::int64_t i = 0; i < steps; ++i) static_cast<void>(plant.Run());

  Kp2Stand stand;
  for (std::size_t i = 0; i < kGearCount; ++i) {
    stand.gear_rest_m[i] = plant.Read("gear/unit[" + std::to_string(i) + "]/compression-ft") * kFoot;
  }
  stand.latitude_deg = plant.Read("position/lat-geod-deg");
  stand.longitude_deg = plant.Read("position/long-gc-deg");
  const auto [latitude_m, longitude_m] = foundation::geodesy::DegreeLengthsAt(stand.latitude_deg);
  stand.metres_per_degree = {latitude_m, longitude_m};
  stand.datum_m = plant.Read("position/h-agl-ft") * kFoot;
  const auto inertia = [&](const char* axes) {
    return plant.Read(std::string("inertia/") + axes + "-slugs_ft2") * kKilogramSquareMetresPerSlugSquareFoot;
  };
  const double xx = inertia("ixx"), yy = inertia("iyy"), zz = inertia("izz");
  const double xy = inertia("ixy"), xz = inertia("ixz"), yz = inertia("iyz");
  stand.inertia_kgm2 = {{xx, xy, xz, xy, yy, yz, xz, yz, zz}};
  return stand;
}

// The first rotor speaks for all: they are built alike.
class Kp2Runtime::Rotors final : public control::DrivenRotors {
 public:
  Rotors(std::shared_ptr<const models::Kp2AircraftModel> aircraft, std::shared_ptr<const simulation::ElectricDrive> drive)
      : DrivenRotors(std::move(aircraft)), drive_(std::move(drive)) {}

 protected:
  [[nodiscard]] double AvailableRps(const simulation::RotorFlow& flow, double bus_v, double duty_limit) const override {
    return drive_->AvailableRps(flow, bus_v, duty_limit);
  }

 private:
  std::shared_ptr<const simulation::ElectricDrive> drive_;
};

Kp2Runtime::Channels Kp2Runtime::ChannelsOf(Kp2PlantPort& plant) {
  Channels channels;
  channels.wind = plant.GroupOf({kWindNames.begin(), kWindNames.end()});
  channels.measured = plant.GroupOf(MeasuredNames());
  std::vector<std::string> surfaces, blades, load, actuators{"fcs/tilt-left-cmd-rad", "fcs/tilt-right-cmd-rad"};
  for (const char* surface : kSurfaceNames) surfaces.push_back(std::string("fcs/") + surface + "-cmd-norm");
  for (std::size_t rotor = 0; rotor < kRotorCount; ++rotor) {
    blades.push_back(EnginePath(rotor) + "blade-angle");
    load.push_back(EnginePath(rotor) + "propeller-rpm");
    load.push_back(EnginePath(rotor) + "propeller-power-ftlbps");
    actuators.push_back("fcs/throttle-cmd-norm[" + std::to_string(rotor) + "]");
    const std::string disk = DiskPath(rotor);
    channels.disks[rotor] = plant.GroupOf({disk + "x", disk + "z", disk + "magnitude"});
  }
  channels.surfaces = plant.GroupOf(surfaces);
  channels.blades = plant.GroupOf(blades);
  channels.load = plant.GroupOf(load);
  channels.actuators = plant.GroupOf(actuators);
  channels.observed = plant.GroupOf(ObservedNames());
  return channels;
}

Kp2Runtime::Kp2Runtime(Kp2FlightSetup setup, const Kp2Stand& stand, std::shared_ptr<Kp2PlantPort> plant,
                       std::shared_ptr<control::Kp2Controller> controller, Kp2Power power, Kp2Wind wind, bool ground_effect)
    : FlownKp2(std::move(setup), std::move(wind)),
      stand_(stand),
      plant_(std::move(plant)),
      channels_(ChannelsOf(*plant_)),
      power_(std::move(power)),
      rotors_(std::make_shared<Rotors>(Setup().aircraft, power_.drives[0])) {
  const auto held = Hold();
  SetController(std::move(controller));
  if (Setup().powertrain == Kp2Powertrain::kPython) cell_reserve_v_ = Setup().profile.RealIf("cell_voltage_reserve_v");

  std::unordered_set<std::string> hidden;
  for (const auto& drive : power_.drives) {
    const auto* const original = dynamic_cast<const simulation::OriginalDrive*>(drive.get());
    if (original == nullptr || original->IsEsc()) continue;
    for (const char* signal : {"voltage-loss", "voltage-input", "PWM"}) hidden.insert(original->InverterPath() + signal);
  }
  std::unordered_set<std::string> known;
  for (const std::string& described : plant_->Catalog()) {
    if (described.find("(R") == std::string::npos) continue;
    std::string name = described.substr(0, described.find(" ("));
    if (!hidden.contains(name) && known.insert(name).second) properties_.push_back(std::move(name));
  }
  ground_effect_ = ground_effect;
  for (std::size_t rotor = 0; rotor < kRotorCount; ++rotor) {
    ground_effect_ = ground_effect_ && known.contains(DiskPath(rotor) + "magnitude");
  }
  GivePlantWind(WindSetting().base_mps);
  Controller().Update(Feedback(), {}, *rotors_, kKp2ControlStepS);
}

std::shared_ptr<void> Kp2Runtime::Hold() const { return plant_->Hold(); }

void Kp2Runtime::SetPlantWind(const WindVelocity& ned_mps) {
  channels_.wind->Write(std::array{ned_mps[0] / kFoot, ned_mps[1] / kFoot, ned_mps[2] / kFoot});
}

double Kp2Runtime::HeightAboveGroundM() const { return plant_->Read("position/h-agl-ft") * kFoot; }

double Kp2Runtime::BusVoltageV() const {
  return std::visit([](const auto& battery) { return battery->VoltageV(); }, power_.battery);
}

double Kp2Runtime::BatteryCharge() const {
  return std::visit([](const auto& battery) { return battery->Charge(); }, power_.battery);
}

void Kp2Runtime::ChargeOnDeck(double charge) {
  // The KFDS pack is read-only. Never change only its displayed charge.
  const auto* const battery = std::get_if<std::shared_ptr<simulation::Battery>>(&power_.battery);
  if (battery == nullptr) throw std::invalid_argument("선택한 전동계는 충전 요청만 지원합니다.");
  using foundation::numeric::MaxOf;
  using foundation::numeric::MinOf;
  (*battery)->SetCharge(MinOf(1.0, MaxOf((*battery)->Charge(), charge)));
}

Kp2Measurement Kp2Runtime::Feedback() const {
  RequireOpen();
  std::array<double, kMeasuredCount> values;
  channels_.measured->Read(values);
  Taken next(values);
  Kp2Measurement s;
  s.attitude_rad = next.Vector();
  s.rates_radps = next.Vector();
  s.north_mps = next.Number() * kFoot;
  s.east_mps = next.Number() * kFoot;
  s.climb_mps = -next.Number() * kFoot;
  s.body_air_mps = next.Vector(kFoot);
  s.forward_mps = s.body_air_mps.x;
  s.front_tilts_deg.left = 90.0 - Degrees(next.Number());
  s.front_tilts_deg.right = 90.0 - Degrees(next.Number());
  s.tilt_deg = Sum({s.front_tilts_deg.left, s.front_tilts_deg.right}) * 0.5;
  s.height_m = next.Number() * kFoot - stand_.datum_m;
  s.north_m = (next.Number() - stand_.latitude_deg) * stand_.metres_per_degree[0];
  s.east_m = std::remainder(next.Number() - stand_.longitude_deg, 360.0) * stand_.metres_per_degree[1];
  s.grounded = next.Number() != 0.0;
  s.wind_mps = next.Vector(kFoot);
  s.dynamic_pressure_pa = next.Number() * kPoundPerSquareFoot;
  s.air_density_kgpm3 = next.Number() * 515.3788184;
  s.aero_force_n = next.Vector(kPoundForce);
  s.aero_moment_nm = next.Vector(simulation::kWattsPerFootPoundPerSecond);
  for (std::size_t i = 0; i < s.surfaces.size(); ++i) {
    s.surfaces[i] = Quotient(next.Number(), Setup().aircraft->surface_limits_deg[i]);
  }
  for (std::size_t rotor = 0; rotor < kRotorCount; ++rotor) {
    s.rotor_thrust_n[rotor] = next.Number() * kPoundForce + ground_force_n_[rotor];
    s.rotor_rpm[rotor] = next.Number();
    s.rotor_drag_nm[rotor] = next.Number() * simulation::kWattsPerFootPoundPerSecond;
  }
  s.bus_v = BusVoltageV();
  return s;
}

void Kp2Runtime::SetDiskForces(const control::Kp2Feedback& s) {
  const models::Kp2AircraftModel& aircraft = *Setup().aircraft;
  const double height = s.height_m + stand_.datum_m;
  const bool pushed = std::ranges::any_of(ground_force_n_, [](double force) { return force != 0.0; });
  if (height > aircraft.span_m + 1.5 * aircraft.rotor_diameter_m && !pushed) return;
  const std::array tilts{Radians(s.front_tilts_deg.right), 0.0, Radians(s.front_tilts_deg.left), 0.0};
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const double forward = std::sin(tilts[i]);
    const double up = std::cos(tilts[i]);
    const double free = s.rotor_thrust_n[i] - ground_force_n_[i];
    const double gain = simulation::DiskGain({.centre_height_m = height,
                                              .roll_rad = s.attitude_rad.x,
                                              .pitch_rad = s.attitude_rad.y,
                                              .arm_m = aircraft.rotor_arms_m[i],
                                              .radius_m = 0.5 * aircraft.rotor_diameter_m,
                                              .axis_forward = forward,
                                              .axis_up = up,
                                              .air_mps = s.body_air_mps,
                                              .rates_radps = s.rates_radps,
                                              .thrust_n = free,
                                              .air_density_kgpm3 = s.air_density_kgpm3});
    if (gain == 1.0 && ground_force_n_[i] == 0.0) continue;
    ground_gain_[i] = gain;
    ground_force_n_[i] = (gain - 1.0) * free;
    channels_.disks[i]->Write(std::array{forward, -up, ground_force_n_[i] / kPoundForce});
  }
}

void Kp2Runtime::ShareBudget() {
  if (!cell_reserve_v_) return;
  // Rotor power in hover scales with thrust^(3/2). Retain differential thrust authority when the battery cannot supply all
  // four requests.
  control::RotorValues weights;
  for (std::size_t i = 0; i < kRotorCount; ++i) weights[i] = Power(Controller().actuation.thrusts_n[i], 1.5);
  const double total = Sum(weights);
  const double budget_a = std::get<std::shared_ptr<simulation::Battery>>(power_.battery)->DischargeBudgetA(*cell_reserve_v_);
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    power_.drives[i]->SetBusBudgetA(total != 0.0 ? budget_a * weights[i] / total : 0.0);
  }
}

void Kp2Runtime::Control(const control::Kp2Command& command) {
  const Kp2Measurement s = Feedback();
  control::Kp2Controller& controller = Controller();
  controller.Update(s, command, *rotors_, kKp2ControlStepS);
  if (ground_effect_) SetDiskForces(s);
  const auto& actuation = controller.actuation;
  channels_.surfaces->Write(actuation.surfaces);
  ShareBudget();
  const std::array angles{Radians(90.0 - actuation.front_tilts_deg.right), kPi / 2,
                          Radians(90.0 - actuation.front_tilts_deg.left), kPi / 2};
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    simulation::ElectricDrive& drive = *power_.drives[i];
    drive.SetDutyLimit(i % 2 == 1 ? actuation.rear_duty_limit : 1.0);
    const double axial = simulation::RotorAxialSpeed(s.body_air_mps, s.rates_radps, Setup().aircraft->rotor_arms_m[i],
                                                     std::cos(angles[i]), std::sin(angles[i]));
    drive.Demand(Quotient(actuation.thrusts_n[i], ground_gain_[i]), {axial, s.air_density_kgpm3, actuation.blade_deg});
  }
  channels_.blades->Write(std::array{actuation.blade_deg, actuation.blade_deg, actuation.blade_deg, actuation.blade_deg});
}

void Kp2Runtime::StepPlant(int substep) {
  const double dt_s = Setup().dt_s;
  const auto [left, right] = Controller().Nacelles().AnglesDeg()[static_cast<std::size_t>(substep)];
  const double supply_v =
      std::visit([](const auto& battery) { return battery->Enabled() ? battery->VoltageV() : 0.0; }, power_.battery);
  std::array<double, 2 * kRotorCount> load;  // speed and power of each propeller after the last step
  channels_.load->Read(load);
  std::array<double, 2 + kRotorCount> commands{Radians(90.0 - left), Radians(90.0 - right)};
  for (std::size_t i = 0; i < kRotorCount; ++i) {
    const double load_w = load[2 * i + 1] * simulation::kWattsPerFootPoundPerSecond;
    commands[2 + i] = power_.drives[i]->Advance(load[2 * i], load_w, supply_v, dt_s);
  }
  channels_.actuators->Write(commands);
  if (!plant_->Run()) throw std::runtime_error("KP2 적분이 중단됐습니다.");
  if (const auto* const own = std::get_if<std::shared_ptr<simulation::Battery>>(&power_.battery)) {
    const double drawn_a = foundation::numeric::SumOf(power_.drives, [](const auto& drive) { return drive->BusCurrentA(); });
    (*own)->Advance(drawn_a, dt_s, (plant_->Read("atmosphere/T-R") - 491.67) * 5 / 9);
  } else {
    std::get<std::shared_ptr<simulation::OriginalBattery>>(power_.battery)->Advance(dt_s);
  }
}

}  // namespace aerodt::engine::runtime
