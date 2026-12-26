#include "aerodt/engine/dynamics/multirotor/multirotor_plant.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/engine/dynamics/multirotor/rotor.hpp"
#include "aerodt/foundation/math/rotation.hpp"
#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::dynamics::multirotor {
namespace {

using foundation::math::Matrix3;
using foundation::math::Quaternion;
using foundation::math::Vector3;
using foundation::numeric::Dot;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::LargerOf;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::PairwiseSum;
using foundation::numeric::Power;
using foundation::numeric::Quotient;
using foundation::numeric::Radians;
using foundation::numeric::Sum;

// A vector of the ground (NED) in the body frame: the transposed rotation.
[[nodiscard]] Vector3 ToBody(const Matrix3& body_to_ned, const Vector3& ned) {
  return {body_to_ned(0, 0) * ned.x + body_to_ned(1, 0) * ned.y + body_to_ned(2, 0) * ned.z,
          body_to_ned(0, 1) * ned.x + body_to_ned(1, 1) * ned.y + body_to_ned(2, 1) * ned.z,
          body_to_ned(0, 2) * ned.x + body_to_ned(1, 2) * ned.y + body_to_ned(2, 2) * ned.z};
}

[[nodiscard]] double ArcSine(double ratio) { return std::asin(MaxOf(-1.0, MinOf(1.0, ratio))); }

[[nodiscard]] bool PointsUp(const Vector3& axis) {
  const auto close = [](double value, double wanted) { return std::abs(value - wanted) <= 1e-8 + 1e-5 * std::abs(wanted); };
  return close(axis.x, 0.0) && close(axis.y, 0.0) && close(axis.z, -1.0);
}

[[nodiscard]] Matrix3 InverseOf(Matrix3 matrix) {
  Matrix3 inverse = Matrix3::Identity();
  foundation::numeric::SolveByElimination(3, matrix.values, inverse.values);
  return inverse;
}

[[nodiscard]] std::vector<Vector3> ThrustArms(const RotorLayout& layout) {
  std::vector<Vector3> arms;
  for (std::size_t i = 0; i < layout.hubs_m.size(); ++i) arms.push_back(layout.hubs_m[i].Cross(layout.axes[i]));
  return arms;
}

// `to` = `from` + seconds * rate, number by number.
void Advance(const MultirotorState& from, double seconds, const MultirotorState& rate, MultirotorState& to) {
  to.position_ned_m = from.position_ned_m + seconds * rate.position_ned_m;
  to.velocity_ned_mps = from.velocity_ned_mps + seconds * rate.velocity_ned_mps;
  to.attitude = {from.attitude.w + seconds * rate.attitude.w, from.attitude.x + seconds * rate.attitude.x,
                 from.attitude.y + seconds * rate.attitude.y, from.attitude.z + seconds * rate.attitude.z};
  to.rates_radps = from.rates_radps + seconds * rate.rates_radps;
  for (std::size_t i = 0; i < to.rotor_speeds_radps.size(); ++i) {
    to.rotor_speeds_radps[i] = from.rotor_speeds_radps[i] + seconds * rate.rotor_speeds_radps[i];
  }
}

// Six times the mean rate of the four stages; it replaces the first one.
void Weigh(MultirotorState (&stages)[4]) {
  const auto weighed = [&](auto member) {
    return member(stages[0]) + 2.0 * member(stages[1]) + 2.0 * member(stages[2]) + member(stages[3]);
  };
  stages[0].position_ned_m = weighed([](const MultirotorState& k) { return k.position_ned_m; });
  stages[0].velocity_ned_mps = weighed([](const MultirotorState& k) { return k.velocity_ned_mps; });
  stages[0].attitude = {weighed([](const MultirotorState& k) { return k.attitude.w; }),
                        weighed([](const MultirotorState& k) { return k.attitude.x; }),
                        weighed([](const MultirotorState& k) { return k.attitude.y; }),
                        weighed([](const MultirotorState& k) { return k.attitude.z; })};
  stages[0].rates_radps = weighed([](const MultirotorState& k) { return k.rates_radps; });
  for (std::size_t i = 0; i < stages[0].rotor_speeds_radps.size(); ++i) {
    stages[0].rotor_speeds_radps[i] = weighed([i](const MultirotorState& k) { return k.rotor_speeds_radps[i]; });
  }
}

}  // namespace

Matrix3 BodyToNed(const Quaternion& attitude) { return foundation::math::RotationMatrix(attitude); }

Vector3 EulerAngles(const Quaternion& q) {
  return {std::atan2(2.0 * (q.w * q.x + q.y * q.z), 1.0 - 2.0 * (q.x * q.x + q.y * q.y)),
          ArcSine(2.0 * (q.w * q.y - q.z * q.x)),
          std::atan2(2.0 * (q.w * q.z + q.x * q.y), 1.0 - 2.0 * (q.y * q.y + q.z * q.z))};
}

MultirotorPlant::Columns::Columns(const std::vector<Vector3>& rows) {
  for (const Vector3& row : rows) {
    x.push_back(row.x);
    y.push_back(row.y);
    z.push_back(row.z);
  }
}

MultirotorPlant::MultirotorPlant(const std::shared_ptr<const Airframe>& airframe, double step_s)
    : MultirotorPlant(airframe, step_s, Battery(BatteryProperties::FromRecord(airframe->data.At("battery")))) {}

MultirotorPlant::MultirotorPlant(std::shared_ptr<const Airframe> airframe, double step_s, Battery battery)
    : airframe_(std::move(airframe)),
      rotor_count_(airframe_->RotorCount()),
      hubs_(airframe_->layout.hubs_m),
      axes_(airframe_->layout.axes),
      arms_(ThrustArms(airframe_->layout)),
      vertical_(std::all_of(airframe_->layout.axes.begin(), airframe_->layout.axes.end(), PointsUp)),
      inverse_inertia_(InverseOf(airframe_->inertia_kgm2)),
      step_s_(step_s),
      battery_(std::move(battery)) {
  for (const Vector3& point : airframe_->contacts_m) {
    reach_m_ = MaxOf(reach_m_, std::sqrt(Sum({point.x * point.x, point.y * point.y, point.z * point.z})));
  }
  reach_m_ += 0.05;
  const foundation::records::Json& skids = airframe_->data.At("skids");
  skid_stiffness_n_m_ = skids.At("stiffness_n_m").AsReal();
  skid_damping_n_s_m_ = skids.At("damping_n_s_m").AsReal();
  skid_friction_ = skids.At("friction").AsReal();
  skid_slip_mps_ = skids.At("slip_regularisation_mps").AsReal();

  for (MultirotorState* state : {&state_, &stage_, &rates_[0], &rates_[1], &rates_[2], &rates_[3]}) {
    state->rotor_speeds_radps.resize(rotor_count_);
  }
  for (MultirotorLoads* loads : {&loads_, &stage_loads_}) {
    for (auto* values : {&loads->thrust_n, &loads->torque_nm, &loads->induced_mps, &loads->motor_torque_nm}) {
      values->resize(rotor_count_);
    }
  }
  by_rotor_.resize(rotor_count_);
  Reset();
}

void MultirotorPlant::Reset(const MultirotorStart& start) {
  const bool grounded = start.altitude_m <= 0.0;
  // The skids start as far compressed as the weight presses them.
  const double settled =
      grounded ? Quotient(airframe_->Weight(), static_cast<double>(airframe_->contacts_m.size()) * skid_stiffness_n_m_) : 0.0;
  const double height = airframe_->CentreHeight() + MaxOf(0.0, start.altitude_m) - settled;
  std::vector<double> speeds =
      start.rotor_speeds_radps ? ForEveryRotor(*start.rotor_speeds_radps)
                               : std::vector<double>(rotor_count_, grounded ? 0.0 : airframe_->HoverSpeed(start.density_kgm3));
  battery_.Reset(start.soc);
  time_s_ = 0.0;
  density_kgm3_ = start.density_kgm3;
  wind_ned_mps_ = start.wind_ned_mps;
  failed_.assign(rotor_count_, false);
  seized_.assign(rotor_count_, false);
  targets_ = speeds;
  state_ = {.position_ned_m = {start.north_m, start.east_m, -height},
            .velocity_ned_mps = start.velocity_ned_mps,
            .attitude = Quaternion::FromRollPitchYaw(0.0, 0.0, Radians(start.heading_deg)),
            .rates_radps = {},
            .rotor_speeds_radps = std::move(speeds)};
  loads_known_ = false;
}

std::vector<double> MultirotorPlant::ForEveryRotor(std::span<const double> values) const {
  if (values.size() == 1) return std::vector<double>(rotor_count_, values.front());
  if (values.size() != rotor_count_) {
    throw std::invalid_argument("the aircraft has " + std::to_string(rotor_count_) + " rotors, not " +
                                std::to_string(values.size()));
  }
  return {values.begin(), values.end()};
}

void MultirotorPlant::SetWind(const Vector3& wind_ned_mps) {
  if (!wind_ned_mps.IsFinite()) throw std::invalid_argument(kThreeWindsNeeded);
  wind_ned_mps_ = wind_ned_mps;
}

void MultirotorPlant::SetFailedRotors(std::span<const int> rotors, bool seized) {
  std::vector<bool> failing(rotor_count_, false);
  for (const int rotor : rotors) {
    if (rotor < 0 || static_cast<std::size_t>(rotor) >= rotor_count_) {
      throw std::invalid_argument("로터 번호는 0~" + std::to_string(rotor_count_ - 1) + "입니다.");
    }
    failing[static_cast<std::size_t>(rotor)] = true;
  }
  if (seized) {
    Vector3 momentum;  // of the rotors that stop now, body frame
    for (std::size_t i = 0; i < rotor_count_; ++i) {
      if (!failing[i] || seized_[i]) continue;
      momentum = momentum + airframe_->motors.rotor_inertia_kgm2 * airframe_->layout.spin[i] * state_.rotor_speeds_radps[i] *
                                airframe_->layout.axes[i];
      state_.rotor_speeds_radps[i] = 0.0;
      seized_[i] = true;
    }
    // From zero, so that a body at rest is not left turning at -0.0.
    state_.rates_radps = state_.rates_radps + (Vector3{} + inverse_inertia_ * momentum);
  } else {
    for (std::size_t i = 0; i < rotor_count_; ++i) seized_[i] = seized_[i] && failing[i];
  }
  failed_ = std::move(failing);
  loads_known_ = false;
}

void MultirotorPlant::SetTargets(std::span<const double> speeds_radps) { targets_ = ForEveryRotor(speeds_radps); }

void MultirotorPlant::Command(std::span<const double> speeds_radps) {
  SetTargets(speeds_radps);
  for (double& target : targets_) target = LargerOf(target, 0.0);
}

void MultirotorPlant::SetMotion(MultirotorState state) {
  state.rotor_speeds_radps = ForEveryRotor(state.rotor_speeds_radps);
  state_ = std::move(state);
}

// ---- the equations

void MultirotorPlant::ReadFlow(const MultirotorState& state, MultirotorFlow& flow) const {
  flow.body_to_ned = BodyToNed(state.attitude);
  const Vector3 air = ToBody(flow.body_to_ned, state.velocity_ned_mps - wind_ned_mps_);
  flow.air_body_mps = air;
  flow.axial_mps.resize(rotor_count_);
  flow.edge_mps.resize(rotor_count_);
  const auto [p, q, r] = state.rates_radps;
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    const double hx = air.x + q * hubs_.z[i] - r * hubs_.y[i];
    const double hy = air.y + r * hubs_.x[i] - p * hubs_.z[i];
    const double hz = air.z + p * hubs_.y[i] - q * hubs_.x[i];
    if (vertical_) {
      flow.axial_mps[i] = -hz;
      flow.edge_mps[i] = std::sqrt(hx * hx + hy * hy);
    } else {
      const double axial = hx * axes_.x[i] + hy * axes_.y[i] + hz * axes_.z[i];
      flow.axial_mps[i] = axial;
      flow.edge_mps[i] = std::sqrt(LargerOf(hx * hx + hy * hy + hz * hz - axial * axial, 0.0));
    }
  }
}

void MultirotorPlant::Derive(const MultirotorState& state, MultirotorLoads& loads, MultirotorState& rate) {
  const Airframe& aircraft = *airframe_;
  const std::vector<double>& spin = aircraft.layout.spin;
  const double rotor_inertia = aircraft.motors.rotor_inertia_kgm2;
  const double bus_v = battery_.State().voltage_v;
  const std::vector<double>& speeds = state.rotor_speeds_radps;
  ReadFlow(state, loads.flow);
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    const RotorLoad load = aircraft.rotors.Loads(speeds[i], loads.flow.axial_mps[i], loads.flow.edge_mps[i], density_kgm3_);
    const double motor = aircraft.motors.Torque(speeds[i], targets_[i], load.torque_nm, bus_v, !failed_[i]);
    loads.thrust_n[i] = load.thrust_n;
    loads.torque_nm[i] = load.torque_nm;
    loads.induced_mps[i] = load.induced_mps;
    loads.motor_torque_nm[i] = motor;
    rate.rotor_speeds_radps[i] =
        seized_[i] ? 0.0 : (motor - load.torque_nm - aircraft.motors.drag_nm_per_radps * speeds[i]) / rotor_inertia;
  }

  // The rotors: thrust, the motors' reaction torque, the angular momentum that turns with the body.
  const double lift = PairwiseSum(loads.thrust_n);
  std::vector<double>& spin_torque = by_rotor_;
  for (std::size_t i = 0; i < rotor_count_; ++i) spin_torque[i] = spin[i] * loads.motor_torque_nm[i];
  Vector3 force;
  Vector3 moment;
  Vector3 momentum;
  if (vertical_) {
    force.z = -lift;
    moment.z = PairwiseSum(spin_torque);
    momentum.z = -rotor_inertia * Dot(spin, speeds);
  } else {
    force = {Dot(loads.thrust_n, axes_.x), Dot(loads.thrust_n, axes_.y), Dot(loads.thrust_n, axes_.z)};
    moment = {-Dot(spin_torque, axes_.x), -Dot(spin_torque, axes_.y), -Dot(spin_torque, axes_.z)};
    std::vector<double>& turning = by_rotor_;
    for (std::size_t i = 0; i < rotor_count_; ++i) turning[i] = rotor_inertia * spin[i] * speeds[i];
    momentum = {Dot(turning, axes_.x), Dot(turning, axes_.y), Dot(turning, axes_.z)};
  }
  moment = Vector3{Dot(loads.thrust_n, arms_.x), Dot(loads.thrust_n, arms_.y), Dot(loads.thrust_n, arms_.z)} + moment;

  // Airframe drag at its centre, and the wake's download on the airframe.
  const Vector3& air = loads.flow.air_body_mps;
  const double pressure = -0.5 * density_kgm3_ * air.Norm();
  Vector3 drag{pressure * aircraft.drag_area_m2.x * air.x, pressure * aircraft.drag_area_m2.y * air.y,
               pressure * aircraft.drag_area_m2.z * air.z};
  loads.download_n =
      aircraft.download_share * lift / (1.0 + (air.x * air.x + air.y * air.y) / Power(aircraft.download_fade_mps, 2));
  drag.z += loads.download_n;
  loads.drag_body_n = {drag.x, drag.y, drag.z - loads.download_n};
  moment = moment + aircraft.drag_centre_m.Cross(drag);
  force = force + drag;

  Vector3 acceleration = loads.flow.body_to_ned * force / aircraft.mass_kg;
  acceleration.z += kGravityMps2;
  loads.contact_n = 0.0;
  if (-state.position_ned_m.z < reach_m_) {
    const GroundLoad ground = SkidLoad(state, loads.flow.body_to_ned);
    acceleration = acceleration + ground.force_ned_n / aircraft.mass_kg;
    moment = moment + ground.moment_body_nm;
    loads.contact_n = ground.normal_n;
  }
  loads.acceleration_ned_mps2 = acceleration;

  // Body rates: I dw/dt = M - w x (I w + H_rotors).
  const Vector3& rates = state.rates_radps;
  const Vector3 excess = moment - rates.Cross(aircraft.inertia_kgm2 * rates + momentum);
  const Quaternion& a = state.attitude;
  rate.position_ned_m = state.velocity_ned_mps;
  rate.velocity_ned_mps = acceleration;
  rate.attitude = {-0.5 * (a.x * rates.x + a.y * rates.y + a.z * rates.z),  //
                   0.5 * (a.w * rates.x + a.y * rates.z - a.z * rates.y),   //
                   0.5 * (a.w * rates.y - a.x * rates.z + a.z * rates.x),   //
                   0.5 * (a.w * rates.z + a.x * rates.y - a.y * rates.x)};
  rate.rates_radps = inverse_inertia_ * excess;

  std::vector<double>& bus_power = by_rotor_;
  for (std::size_t i = 0; i < rotor_count_; ++i) bus_power[i] = aircraft.motors.BusPower(speeds[i], loads.motor_torque_nm[i]);
  loads.bus_power_w = PairwiseSum(bus_power);
}

MultirotorPlant::GroundLoad MultirotorPlant::SkidLoad(const MultirotorState& state, const Matrix3& body_to_ned) const {
  GroundLoad ground;
  const Matrix3& m = body_to_ned;
  const Vector3& v = state.velocity_ned_mps;
  for (const Vector3& c : airframe_->contacts_m) {
    const double depth = state.position_ned_m.z + m(2, 0) * c.x + m(2, 1) * c.y + m(2, 2) * c.z;
    if (depth <= 0.0) continue;
    // Velocity of the point: v + R (w x c).
    const Vector3 w = state.rates_radps.Cross(c);
    const double north = v.x + m(0, 0) * w.x + m(0, 1) * w.y + m(0, 2) * w.z;
    const double east = v.y + m(1, 0) * w.x + m(1, 1) * w.y + m(1, 2) * w.z;
    const double down = v.z + m(2, 0) * w.x + m(2, 1) * w.y + m(2, 2) * w.z;
    const double normal = skid_stiffness_n_m_ * depth + skid_damping_n_s_m_ * down;
    if (normal <= 0.0) continue;
    const double grip = -skid_friction_ * normal / MaxOf(Hypot(north, east), skid_slip_mps_);
    const Vector3 push{grip * north, grip * east, -normal};
    ground.force_ned_n = ground.force_ned_n + push;
    ground.moment_body_nm = ground.moment_body_nm + c.Cross(ToBody(m, push));
    ground.normal_n += normal;
  }
  return ground;
}

// ---- stepping

void MultirotorPlant::Step() {
  Derive(state_, loads_, rates_[0]);
  loads_known_ = true;
  double energy_rate = loads_.bus_power_w;
  Advance(state_, 0.5 * step_s_, rates_[0], stage_);
  Derive(stage_, stage_loads_, rates_[1]);
  energy_rate += 2.0 * stage_loads_.bus_power_w;
  Advance(state_, 0.5 * step_s_, rates_[1], stage_);
  Derive(stage_, stage_loads_, rates_[2]);
  energy_rate += 2.0 * stage_loads_.bus_power_w;
  Advance(state_, step_s_, rates_[2], stage_);
  Derive(stage_, stage_loads_, rates_[3]);
  energy_rate += stage_loads_.bus_power_w;

  Weigh(rates_);
  Advance(state_, step_s_ / 6.0, rates_[0], state_);
  Quaternion& a = state_.attitude;
  const double size = std::sqrt(a.w * a.w + a.x * a.x + a.y * a.y + a.z * a.z);
  a = {a.w / size, a.x / size, a.y / size, a.z / size};
  for (double& speed : state_.rotor_speeds_radps) speed = LargerOf(speed, 0.0);
  battery_.Draw(energy_rate / 6.0 + airframe_->hotel_load_w, step_s_);
  time_s_ += step_s_;
}

// ---- reading

const MultirotorLoads& MultirotorPlant::Loads() {
  if (!loads_known_) {
    Derive(state_, loads_, rates_[0]);
    loads_known_ = true;
  }
  return loads_;
}

FlightState MultirotorPlant::State() const {
  const Matrix3 body_to_ned = BodyToNed(state_.attitude);
  const Vector3 air = ToBody(body_to_ned, state_.velocity_ned_mps - wind_ned_mps_);
  const double speed = air.Norm();
  return {.time_s = time_s_,
          .position_ned_m = state_.position_ned_m,
          .velocity_ned_mps = state_.velocity_ned_mps,
          .velocity_body_mps = ToBody(body_to_ned, state_.velocity_ned_mps),
          .attitude_rad = Attitude(),
          .rates_radps = state_.rates_radps,
          .airspeed_mps = speed,
          .alpha_rad = std::abs(air.x) > 1e-9 || std::abs(air.z) > 1e-9 ? std::atan2(air.z, air.x) : 0.0,
          .beta_rad = speed > 1e-9 ? ArcSine(air.y / speed) : 0.0,
          .on_ground = OnGround()};
}

MultirotorTelemetry MultirotorPlant::Telemetry() {
  const MultirotorLoads& loads = Loads();
  MultirotorTelemetry telemetry;
  for (std::size_t i = 0; i < rotor_count_; ++i) {
    const double speed = state_.rotor_speeds_radps[i];
    telemetry.rotor_rpm.push_back(speed * 30.0 / kPi);
    telemetry.target_rpm.push_back(targets_[i] * 30.0 / kPi);
    telemetry.motor_bus_power_w.push_back(airframe_->motors.BusPower(speed, loads.motor_torque_nm[i]));
  }
  telemetry.thrust_total_n = PairwiseSum(loads.thrust_n);
  return telemetry;
}

}  // namespace aerodt::engine::dynamics::multirotor
