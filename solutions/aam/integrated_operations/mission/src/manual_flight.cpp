#include "aerodt/solutions/aam/mission/manual_flight.hpp"

#include <cmath>
#include <initializer_list>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/object_text.hpp"

namespace aerodt::solutions::aam::mission {

using communication::python::CockpitOutput;
using foundation::geodesy::kSphereRadiusM;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::records::Json;
using foundation::records::ObjectText;

namespace {

// How long a command stays good after it was given: for each tick it is flown, and at least.
constexpr double kValidPerTickS = 0.02;
constexpr double kShortestValidityS = 0.25;

// Disclosure: a representative estimate of the energy, not the battery of a particular aircraft. Percent of a full one per
// second.
constexpr double kStandbyPctPerS = .01;
constexpr double kFullLeverPctPerS = .035;
constexpr double kLowBatteryPct = 20.0;

// Python's max(0, x) and min(100, x): a battery that is exactly empty or full is a whole number on the page.
[[nodiscard]] Number NotBelowEmpty(double pct) { return pct > 0 ? Number(pct) : Number(0); }
[[nodiscard]] Number NotAboveFull(double pct) { return pct < 100 ? Number(pct) : Number(100); }

[[nodiscard]] FlightMode ModeAt(double tilt_deg) {
  return tilt_deg > 80 ? FlightMode::kFixedWing : tilt_deg > 1 ? FlightMode::kTransition : FlightMode::kMultirotor;
}

[[nodiscard]] GroundSample AsSeenFromTheStand(const CockpitSample& sample) {
  return {.time_s = sample.time_s,
          .position = sample.motion.position,
          .heading_deg = sample.motion.heading_deg,
          .airborne = sample.motion.airborne,
          .speed_mps = sample.motion.speed_mps,
          .rotor_radps = sample.rotor_radps};
}

[[nodiscard]] std::string NameIn(const Json& member) { return member.IsText() ? member.AsText() : member.Dump(); }

// The first of these members that names something.
[[nodiscard]] std::string FirstName(std::initializer_list<const Json*> members, std::string otherwise) {
  for (const Json* const member : members) {
    if (member && member->Truthy()) return NameIn(*member);
  }
  return otherwise;
}

[[nodiscard]] std::optional<Number> NumberIn(const Json& member) {
  return member.IsNull() ? std::nullopt : std::optional(member.AsNumber());
}

// How many a plan says there are, without a fraction; none when it does not say.
[[nodiscard]] Number WholeCount(const models::StoredField<std::optional<Number>>& count) {
  return count && *count ? static_cast<std::int64_t>((*count)->Real()) : 0;
}

[[nodiscard]] double RealOrUsual(const Json* record, std::string_view name, double usual) {
  const Json* const value = record ? record->Find(name) : nullptr;
  return value && value->Truthy() ? value->AsReal() : usual;
}

[[nodiscard]] engine::runtime::WindProgram::Wind DepartureWind(const Json* request) {
  const auto* weather = request ? request->Find("flight_weather") : nullptr;
  if (!weather || !weather->Truthy()) return {};
  const auto station = engine::contracts::FlightWeather::FromRecord(*weather);
  return {station.wind_north_mps, station.wind_east_mps, 0.};
}

}  // namespace

// ---- the plan ----

CockpitPlan CockpitPlan::FromRecord(std::shared_ptr<const Json> plan) {
  const Json* const vehicle = plan->Find("vehicle");
  const Json* const flight = plan->Find("flight");
  const Json* const aircraft = plan->Find("aircraft");
  const Json* const totals = plan->Find("totals");
  const auto in = [](const Json* part, std::string_view name) { return part ? part->Find(name) : nullptr; };

  CockpitPlan read;
  if (!totals) {
    read.battery_start_pct = models::StoredField<double>("totals");
  } else if (const Json* const start = totals->Find("battery_start_pct")) {
    read.battery_start_pct = start->AsReal();
  }
  read.pilot_id = FirstName({plan->Find("pilot_id"), in(vehicle, "pilot_id")}, "manual-pilot");
  read.vehicle_id = FirstName({in(vehicle, "id"), in(vehicle, "aircraft_id")}, "manual-aircraft");
  const Json* named = in(flight, "flight_id");
  if (!named || !named->Truthy()) named = plan->Find("flight_id");
  if (named && !named->IsNull()) read.flight_id = NameIn(*named);
  if (!vehicle) {
    read.passengers = models::StoredField<std::optional<Number>>("vehicle");
    read.capacity = models::StoredField<std::optional<Number>>("vehicle");
  } else {
    if (const Json* const count = vehicle->Find("passengers")) read.passengers = NumberIn(*count);
    if (const Json* const seats = vehicle->Find("capacity")) read.capacity = NumberIn(*seats);
  }
  read.battery_capacity_kwh = RealOrUsual(aircraft, "battery_capacity_kwh", read.battery_capacity_kwh);
  read.charge_power_kw = RealOrUsual(aircraft, "charge_power_kw", read.charge_power_kw);
  read.stand = StandPlan::FromRecord(*plan);
  read.record = std::move(plan);
  return read;
}

// ---- the sample as text ----

std::string TextOf(const AutopilotState& state) {
  return ObjectText()
      .Add("enabled", state.enabled)
      .Add("mode", "NAV_ALT_SPEED")
      .Add("autothrottle", true)
      .Add("target_speed_mps", state.target_speed_mps)
      .Add("waypoint", state.waypoint)
      .Add("message", state.message)
      .Finish();
}

std::string TextOf(const ManualHoldState& state) {
  return ObjectText()
      .Add("mode", NameOf(state.mode))
      .Add("engaged", state.Engaged())
      .Add("message", state.message)
      .Add("altitude_m", state.altitude_m)
      .Finish();
}

std::string CockpitSample::Text() const {
  const std::string position = ObjectText()
                                   .Add("longitude", motion.position.longitude_deg)
                                   .Add("latitude", motion.position.latitude_deg)
                                   .Add("altitude_m", motion.position.altitude_m)
                                   .Finish();
  ObjectText text;
  text.Add("time_s", time_s)
      .AddText("position", position)
      .Add("heading_deg", motion.heading_deg)
      .Add("pitch_deg", pitch_deg)
      .Add("roll_deg", roll_deg)
      .Add("tilt_deg", motion.tilt_deg)
      .Add("rotor_radps", rotor_radps)
      .Add("speed_mps", motion.speed_mps)
      .Add("velocity_ned_mps", motion.velocity_ned_mps)
      .Add("battery_pct", battery_pct)
      .Add("stage", models::NameOf(stage))
      .Add("mode", models::NameOf(motion.mode))
      .Add("airborne", motion.airborne)
      .Add("passengers", passengers)
      .Add("capacity", capacity)
      .Add("remaining_s", 0)
      .Add("done", false)
      .Add("manual", true)
      .Add("energy_estimated", true)
      .Add("stage_label", stage_label)
      .AddText("autopilot", TextOf(autopilot))
      .AddText("hold", TextOf(hold));
  if (actuator_observation) text.AddText("actuator_observation", *actuator_observation);
  if (wind_ned_mps) text.Add("wind_ned_mps", *wind_ned_mps);
  text.Add("throttle", throttle);
  if (control_surface_deg) text.Add("control_surface_deg", *control_surface_deg);
  return text.AddText("ground_handling", ground ? ground->Text() : "null").Finish();
}

// ---- the flight ----

ManualFlight::ManualFlight(CockpitPlan plan, const Geodetic& origin, std::shared_ptr<CockpitPhysics> aircraft,
                           std::shared_ptr<ManualGround> ground, const std::vector<ContactDeck>& decks, TerrainHeight terrain)
    : plan_(std::move(plan)),
      origin_(origin),
      aircraft_(std::move(aircraft)),
      ground_(std::move(ground)),
      terrain_(std::move(terrain)),
      autopilot_(*plan_.record, origin_),
      battery_pct_(*plan_.battery_start_pct) {
  if (!decks.empty()) aircraft_->SetGround(origin_.altitude_m);
  for (const ContactDeck& deck : decks) aircraft_->AddDeck(deck.outline_m, deck.down_m);
  const auto* request = plan_.record->Find("request");
  const auto* profile = request ? request->Find("wind_profile") : nullptr;
  if (profile && profile->IsText() && profile->AsText() != "steady") {
    const auto kind = engine::runtime::GustProfileNamed(profile->AsText());
    if (!kind || !aircraft_->CanOverrideWind()) throw std::invalid_argument("이 기체에서 지원하지 않는 바람입니다.");
    wind_.emplace(DepartureWind(request), *kind);
  }
}

void ManualFlight::KeepLog(std::string run_id, FlightLog log) {
  run_id_ = std::move(run_id);
  log_ = std::move(log);
}

void ManualFlight::Log(std::string_view event, std::string_view message, std::string data) const {
  if (log_) log_({.event = event, .message = message, .data = std::move(data)});
}

void ManualFlight::WarnOfLowBattery() {
  if (low_battery_ || !(battery_pct_ <= kLowBatteryPct)) return;
  low_battery_ = true;
  if (log_) log_({.event = "battery_low", .message = "배터리 부족 기록 — 강제 추락 없음", .data = {}, .warning = true});
}

std::shared_ptr<CockpitSample> ManualFlight::CopyOfLast() const {
  return sample_ ? std::make_shared<CockpitSample>(*sample_) : nullptr;
}

PilotInput ManualFlight::LastStick() const { return pilot_.value_or(PilotInput{.throttle = 1.0}); }

std::shared_ptr<CockpitSample> ManualFlight::InitializeGrounded() {
  for (const int ticks : {1, 25, 25, 25, 25, 25}) {
    auto sample = Fly(PilotInput{}, ticks, true);
    if (!sample->motion.airborne) return sample;
  }
  throw std::runtime_error("초기 지상 접촉을 확인하지 못했습니다. 출발 GATE와 데크 높이를 확인하세요");
}

std::shared_ptr<CockpitSample> ManualFlight::Step(const PilotInput& pilot, int ticks) { return Fly(pilot, ticks, false); }

void ManualFlight::ChangeWind(double north, double east, const std::string& profile) {
  if (!aircraft_->CanOverrideWind()) throw std::invalid_argument("이 비행에서는 바람을 변경할 수 없습니다.");
  if (!wind_) {
    const auto base = DepartureWind(plan_.record->Find("request"));
    engine::runtime::WindProgram program(base, engine::runtime::GustProfile::kSteady);
    program.Change(time_s_, north, east, profile);
    wind_ = std::move(program);
  } else {
    wind_->Change(time_s_, north, east, profile);
  }
  Log("wind_change", "비행 중 바람 변경", ObjectText().Add("time_s", time_s_).Add("north_mps", north)
      .Add("east_mps", east).Add("profile", profile).Finish());
}

PilotVehicleCommand ManualFlight::CommandOf(const PilotInput& flown, const std::optional<PilotGuidanceGoal>& goal, bool held,
                                            int ticks) {
  const double issued_s = sample_ ? sample_->time_s : time_s_;
  ++commands_;
  PilotVehicleCommand command{
      .command_id = run_id_ + ":pilot-command:" + std::to_string(commands_),
      .pilot_id = plan_.pilot_id,
      .vehicle_id = plan_.vehicle_id,
      .source = goal ? "automatic" : held ? "assisted" : "manual",
      .sequence = commands_,
      .issued_at_s = issued_s,
      .expires_at_s = issued_s + MaxOf(kShortestValidityS, static_cast<double>(ticks) * kValidPerTickS),
      .throttle = flown.throttle,
      .roll = flown.roll,
      .pitch = flown.pitch,
      .yaw = flown.yaw,
      .flight_mode = flown.flight_mode,
      .direct_power = flown.direct_power,
      .flight_id = plan_.flight_id,
      .guidance = goal,
  };
  command.Validate();
  return command;
}

void ManualFlight::FollowTerrain() const {
  if (!terrain_) return;
  const Geodetic& place = sample_ ? sample_->motion.position : origin_;
  const std::optional<double> height_m = terrain_({place.longitude_deg, place.latitude_deg});
  if (height_m) aircraft_->SetGround(origin_.altitude_m - *height_m);
}

std::shared_ptr<CockpitSample> ManualFlight::SampleOf(const CockpitOutput& output) const {
  const bool grounded = output.grounded != 0;
  auto sample = std::make_shared<CockpitSample>();
  sample->time_s = time_s_;
  sample->wind_ned_mps = applied_wind_;
  sample->motion = {
      .position = {.latitude_deg = origin_.latitude_deg + output.north_m / kSphereRadiusM * 180 / kPi,
                   .longitude_deg = origin_.longitude_deg +
                                    output.east_m / (kSphereRadiusM * std::cos(Radians(origin_.latitude_deg))) * 180 / kPi,
                   .altitude_m = origin_.altitude_m - output.down_m},
      .airborne = !grounded,
      .mode = ModeAt(output.tilt_deg),
      .tilt_deg = output.tilt_deg,
      .heading_deg = FloorModulo(output.heading_deg, 360),
      .speed_mps = Hypot(output.north_mps, output.east_mps, output.down_mps),
      .velocity_ned_mps = {output.north_mps, output.east_mps, output.down_mps},
  };
  sample->pitch_deg = output.pitch_deg;
  sample->roll_deg = output.roll_deg;
  sample->rotor_radps = output.rotor_radps;
  sample->battery_pct = battery_pct_;
  sample->stage = grounded ? FlightStage::kGateOut : FlightStage::kCruise;
  sample->stage_label = grounded ? "지상" : "수동 비행";
  sample->passengers = *plan_.passengers;
  sample->capacity = *plan_.capacity;
  sample->autopilot = autopilot_.State();
  sample->hold = hold_.State();
  if (const auto measured = aircraft_->ActuatorObservation()) {
    // In the program's own way of writing numbers, not the library's.
    sample->actuator_observation =
        std::make_shared<const std::string>(Json::Parse(*measured).Dump({.ascii_only = false, .compact = true}));
  }
  sample->throttle = aircraft_->Collective();
  sample->control_surface_deg = aircraft_->ControlSurfaces();
  return sample;
}

void ManualFlight::LookAtStand(CockpitSample& sample, const PilotInput& pilot) {
  const GroundSample seen = AsSeenFromTheStand(sample);
  sample.ground = std::make_shared<const GroundState>(ground_->Snapshot(&seen, pilot));
  if (sample.ground->progress) sample.passengers = sample.ground->progress->passengers_remaining;
  if (sample.ground->locked) {
    sample.stage = FlightStage::kCharge;
    sample.stage_label = sample.ground->progress->label;
  }
}

std::shared_ptr<CockpitSample> ManualFlight::Fly(const PilotInput& asked, int ticks, bool initializing) {
  if (wind_) {
    const auto wind = wind_->AtFlight(time_s_);
    if (!applied_wind_ || *applied_wind_ != wind) {
      aircraft_->OverrideWind(wind);
      const auto mean = wind_->Mean(time_s_);
      autopilot_.SetWind(mean[0], mean[1]);
      applied_wind_ = wind;
    }
  }
  // What the pilot asked for is kept as it arrived: a hold reads it to know when they have taken the aircraft back, and the
  // requests of the ground and the autopilot read it to know whether the stick is neutral.
  pilot_ = ground_->Locked() ? PilotInput{} : asked;
  const AircraftMotion* const last = LastMotion();
  const std::optional<HoldStick> held = initializing ? std::nullopt : hold_.Update(last, *pilot_, last_step_s_);
  const PilotInput flown = held ? held->Over(*pilot_) : *pilot_;
  std::optional<PilotGuidanceGoal> goal = last ? autopilot_.Update(*last, flown) : std::nullopt;
  if (goal) goal = PilotGuidanceGoal::Of(goal->heading_deg, goal->down_m, goal->speed_mps);
  const PilotVehicleCommand command = CommandOf(flown, goal, held.has_value(), ticks);
  FollowTerrain();

  const CockpitOutput output = aircraft_->Fly(command, ticks);
  const double elapsed_s = output.physics_time_s + time_on_stand_s_ - time_s_;
  time_s_ = output.physics_time_s + time_on_stand_s_;
  if (elapsed_s != 0) last_step_s_ = elapsed_s;
  const double lever = aircraft_->Collective().value_or(flown.throttle);
  battery_pct_ = NotBelowEmpty(battery_pct_ - elapsed_s * (kStandbyPctPerS + kFullLeverPctPerS * lever));

  auto sample = SampleOf(output);
  LookAtStand(*sample, flown);
  if (sample->ground->phase == GroundPhase::kCharging) {
    const double charge_pct_per_s = plan_.charge_power_kw / plan_.battery_capacity_kwh / 36;
    battery_pct_ = NotAboveFull(battery_pct_ + elapsed_s * (charge_pct_per_s + kStandbyPctPerS));
    sample->battery_pct = battery_pct_;
  }
  sample_ = sample;
  if (log_) {
    Log(initializing ? "manual_initialization_sample" : "manual_sample",
        initializing ? "초기 지상 접촉 확인" : "수동 비행 상태",
        ObjectText().Add("pilot_command", command.ToRecord()).AddText("sample", sample->Text()).Finish());
  }
  WarnOfLowBattery();
  return sample;
}

std::shared_ptr<CockpitSample> ManualFlight::AdvanceGround(double seconds) {
  if (seconds <= 0 || !sample_ || !ground_->Locked()) return nullptr;
  const double start_s = time_s_;
  const double end_s = time_s_ + seconds;
  const GroundOperation& operation = *ground_->Operation();
  double charging_s = 0.0;
  double before_charge_s = seconds;
  double after_charge_s = 0.0;
  if (operation.charge_requested_s && operation.charger) {
    const double connected_s = operation.start_s + operation.charge_at_s;
    const double disconnected_s = operation.release_s.value_or(end_s);
    charging_s = MaxOf(0.0, MinOf(end_s, disconnected_s) - MaxOf(start_s, connected_s));
    if (charging_s != 0) {
      before_charge_s = MaxOf(0.0, MinOf(end_s, connected_s) - start_s);
      after_charge_s = MaxOf(0.0, seconds - before_charge_s - charging_s);
    }
  }
  // The same estimate as in flight, split where the cable came and went, so that a long gap in the background never credits
  // minutes before the cable arrived.
  battery_pct_ = MaxOf(0.0, battery_pct_ - kStandbyPctPerS * before_charge_s);
  WarnOfLowBattery();
  if (charging_s != 0) {
    battery_pct_ = MinOf(100.0, battery_pct_ + charging_s * plan_.charge_power_kw / plan_.battery_capacity_kwh / 36);
  }
  battery_pct_ = MaxOf(0.0, battery_pct_ - kStandbyPctPerS * after_charge_s);
  WarnOfLowBattery();

  time_on_stand_s_ += seconds;
  time_s_ = end_s;
  auto sample = CopyOfLast();
  sample->time_s = end_s;
  sample->battery_pct = battery_pct_;
  LookAtStand(*sample, LastStick());
  if (!sample->ground->locked) {
    sample->stage = FlightStage::kGateOut;
    sample->stage_label = "지상";
  }
  sample_ = sample;
  if (log_) {
    Log("manual_ground_elapsed", "지상 절차 시간 경과",
        ObjectText().Add("elapsed_s", seconds).Add("charged_s", charging_s).AddText("sample", sample->Text()).Finish());
  }
  return sample;
}

// ---- requests ----

FlightReply ManualFlight::RequestAutopilot(const Json& enabled) {
  FlightReply reply;
  try {
    if (!enabled.IsBool()) throw std::invalid_argument("AP enabled must be boolean");
    if (enabled.AsBool()) {
      if (!aircraft_->CanGuide()) throw std::invalid_argument("서버 재시작 및 AP 엔진 빌드가 필요합니다");
      if (ground_->Locked()) throw std::invalid_argument("지상 작업 중에는 AP를 켤 수 없습니다");
      const PilotInput stick = LastStick();
      if (MaxOf(MaxOf(std::abs(stick.pitch), std::abs(stick.roll)), std::abs(stick.yaw)) > kStickRelease) {
        throw std::invalid_argument("스틱을 중립으로 놓은 뒤 AP를 켜세요");
      }
      autopilot_.Engage(LastMotion());
      // One at a time. The route autopilot flies the plan and a hold stops the aircraft where it is; both write the same stick.
      hold_.Disable("AP 사용, 유지 해제");
    } else {
      autopilot_.Disable();
    }
    reply = {.accepted = true, .message = autopilot_.Reason(), .sample = nullptr};
  } catch (const std::invalid_argument& refusal) {
    reply.message = refusal.what();
  }
  if (auto sample = CopyOfLast()) {
    // Report the release in this reply only if a hold was actually on.
    if (sample->hold.Engaged()) sample->hold = hold_.State();
    sample->autopilot = autopilot_.State();
    sample_ = std::move(sample);
  }
  Log("manual_autopilot_request", "Autopilot",
      ObjectText().Add("enabled", enabled).Add("accepted", reply.accepted).Add("message", reply.message).Finish());
  reply.sample = sample_;
  return reply;
}

FlightReply ManualFlight::RequestHold(const Json& mode) {
  FlightReply reply;
  try {
    if (!mode.IsText()) throw std::invalid_argument("유지 모드가 필요합니다");
    if (mode.AsText() == "off") {
      hold_.Disable();
    } else {
      hold_.Engage(HoldModeOf(mode.AsText()), LastMotion(), LastStick(), ground_->Locked());
      if (autopilot_.Enabled()) autopilot_.Disable("유지 사용, AP 해제");
    }
    reply = {.accepted = true, .message = hold_.Reason(), .sample = nullptr};
  } catch (const std::invalid_argument& refusal) {
    reply.message = refusal.what();
  }
  if (auto sample = CopyOfLast()) {
    sample->hold = hold_.State();
    sample->autopilot = autopilot_.State();
    sample_ = std::move(sample);
  }
  Log("manual_hold_request", "유지 요청",
      ObjectText().Add("mode", mode).Add("accepted", reply.accepted).Add("message", reply.message).Finish());
  reply.sample = sample_;
  return reply;
}

FlightReply ManualFlight::RequestGround(const Json& action, const Json& request_id) {
  if (!request_id.IsText()) throw std::invalid_argument("request_id");
  const auto wanted = action.IsText() ? GroundActionOf(action.AsText()) : std::nullopt;
  std::optional<GroundSample> seen;
  if (sample_) seen = AsSeenFromTheStand(*sample_);
  const GroundReply reply = ground_->Request(wanted, request_id.AsText(), seen ? &*seen : nullptr, LastStick());
  Log("manual_ground_request", "수동 지상 절차 요청",
      ObjectText()
          .Add("action", action)
          .Add("request_id", request_id)
          .Add("accepted", reply.accepted)
          .Add("message", reply.message)
          .Finish());
  if (auto sample = CopyOfLast()) {
    sample->ground = std::make_shared<const GroundState>(ground_->Snapshot(&*seen, LastStick()));
    sample_ = std::move(sample);
  }
  return {.accepted = reply.accepted, .message = reply.message, .sample = sample_};
}

std::shared_ptr<CockpitSample> ManualFlight::ContinuePlan(CockpitPlan next, const StandAdvice* advice) {
  std::optional<GroundSample> seen;
  if (sample_) seen = AsSeenFromTheStand(*sample_);
  if (!seen || !ground_->Snapshot(&*seen, LastStick()).TurnaroundComplete()) {
    throw std::invalid_argument("지상 절차를 완료하고 문을 닫은 뒤 다음 비행을 준비하세요");
  }
  plan_ = std::move(next);
  autopilot_ = ManualAutopilot(*plan_.record, origin_, autopilot_.Turn());
  hold_.Disable("다음 비행 준비, 유지 해제");
  ground_->NextPlan(plan_.stand);
  if (advice) ground_->SyncPsu(*advice);

  auto sample = CopyOfLast();
  sample->passengers = WholeCount(plan_.passengers);
  sample->capacity = WholeCount(plan_.capacity);
  sample->ground = std::make_shared<const GroundState>(ground_->Snapshot(&*seen, LastStick()));
  sample->autopilot = autopilot_.State();
  sample->hold = hold_.State();
  sample->stage = FlightStage::kGateOut;
  sample->stage_label = "다음 비행 출발 준비";
  sample_ = sample;
  Log("manual_next_flight", "다음 예정 비행 준비",
      ObjectText().Add("flight_id", advice ? advice->flight_id : std::nullopt).Add("plan", *plan_.record).Finish());
  return sample;
}

}  // namespace aerodt::solutions::aam::mission
