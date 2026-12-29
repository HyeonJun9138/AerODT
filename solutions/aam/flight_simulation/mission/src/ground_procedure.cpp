#include "aerodt/solutions/aam/flight_simulation/ground_procedure.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/control/vdt_controller.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {

namespace simulation = engine::simulation;
using engine::contracts::VelocityCommand;
using engine::runtime::DeckFrame;
using engine::runtime::DeckStand;
using engine::runtime::LevelVector;
using foundation::numeric::Hypot;
using foundation::numeric::MinOf;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::RecordWriter;
using simulation::CarrierPhase;

namespace {

// Stopping in the gate: in the inner part of the stand, clear of the equipment beside it.
constexpr double kDockRadiusM = 4.0;
constexpr double kDockShare = .45;  // of the radius of the stand
constexpr double kTaxiMps = 4.0;    // on its own wheels
constexpr double kFullPct = 99.995;
// An aircraft that moves faster than this has not settled.
constexpr double kSettledMps = .4;
constexpr double kSettledClimbMps = .25;
constexpr double kSameTimeS = 1e-9;

constexpr std::array<std::string_view, 17> kStageNames{
    "gate",    "carrier", "boarding", "boarded", "taxi_out",  "departure", "air",       "settling", "arrival",
    "away",    "taxi_in", "unload",   "alighting", "service", "requested", "charging",  "charged",
};

[[nodiscard]] LevelVector LevelOf(const GroundPoint& point) { return {point.north_m, point.east_m}; }

[[nodiscard]] bool Among(GroundStage stage, std::initializer_list<GroundStage> stages) {
  return std::ranges::find(stages, stage) != stages.end();
}

}  // namespace

std::string_view NameOf(GroundStage stage) { return kStageNames[static_cast<std::size_t>(stage)]; }

GateSite GateSite::FromRecord(const Json& site) {
  const Json& origin = site.At("origin");
  GateSite gates{.origin = {.longitude_deg = origin.At("longitude").AsReal(), .latitude_deg = origin.At("latitude").AsReal()},
                 .decks = {}};
  for (const Json& port : site.At("vertiports").AsList()) {
    const Json* const drawn = port.Find("record");
    if (drawn != nullptr && drawn->Truthy()) gates.decks.push_back(std::make_shared<const DrawnDeck>(DrawnDeck::FromRecord(port)));
  }
  return gates;
}

// ------------------------------------------------------------------------------------------------------ the beginning

GroundProcedure::GroundProcedure(GroundHandled& flight, const GateSite& site, GateService service)
    : flight_(flight), service_(std::move(service)) {
  const bool handed = service_.vertiport || service_.gate;
  if (handed && !(service_.vertiport && service_.gate)) throw std::invalid_argument("출발 게이트를 확인하세요.");
  for (const auto& deck : site.decks) {
    const bool home = handed && deck->id == *service_.vertiport;
    stands_.push_back(std::make_shared<GateStand>(deck, site.origin, home ? service_.gate : std::nullopt));
  }
  const auto begins = std::ranges::find_if(stands_, [&](const auto& stand) {
    return handed ? stand->Deck().id == *service_.vertiport : stand->Deck().role == "origin";
  });
  if (begins == stands_.end()) throw std::invalid_argument("출발 버티포트를 확인하세요.");
  stand_ = *begins;
  if (service_.passengers < 0 || service_.passengers > service_.seats) throw std::invalid_argument("탑승 인원을 확인하세요.");
  if (service_.passengers > 0) {
    for (const auto& stand : stands_) walks_.insert_or_assign(stand->Deck().id, WalksAt(*stand));
  }
  const auto& degree = stand_->DegreeLengths();
  frame_ = std::make_shared<DeckFrame>(stand_->Parked(), std::array{degree.latitude_m, degree.longitude_m});
  flight_.StandOn(frame_);
  pad_id_ = stand_->Pad().id;
  if (service_.on_skids) {
    for (const auto& stand : stands_) {
      const DrawnDeck& deck = stand->Deck();
      bays_.insert_or_assign(deck.id, simulation::CarrierBays(deck.id, {deck.ground, deck.taxiways, deck.place_m}));
    }
    ParkCarrier();
  }
  Enter(GroundStage::kGate);
}

void GroundProcedure::Enter(GroundStage stage, double duration_s) {
  stage_ = stage;
  stage_start_s_ = flight_.GroundTimeS();
  stage_duration_s_ = duration_s;
  send_walk_ = walks_moved_ && Among(stage, {GroundStage::kBoarding, GroundStage::kAlighting});
  flight_.Note("ground_procedure", [this](RecordWriter& data) {
    data.Set("stage", NameOf(stage_));
    data.Set("time_s", stage_start_s_);
    data.Set("vertiport", stand_->Deck().id);
    data.Set("gate", stand_->Gate());
    data.Set("fato", OrNull(pad_id_));
    data.Set("passengers", aboard_);
  });
}

// --------------------------------------------------------------------------------------------------------- the walks

GroundProcedure::Walks GroundProcedure::WalksAt(const GateStand& stand, const DeckStand* stopped) const {
  return {.boarding = stand.Walk(service_.passengers, service_.door, false, stopped),
          .alighting = stand.Walk(service_.passengers, service_.door, true, stopped)};
}

const models::BoardingSchedule& GroundProcedure::Walk(GroundStage stage) const {
  const Walks& walks = walks_.at(stand_->Deck().id);
  return (stage == GroundStage::kAlighting ? walks.alighting : walks.boarding).value();
}

Json GroundProcedure::WalksRecord() const {
  Json::Record record;
  // In the order of the site's ports.
  for (const auto& stand : stands_) {
    const auto walks = walks_.find(stand->Deck().id);
    if (walks == walks_.end()) continue;
    const auto shown = [](const auto& walk) { return walk ? walk->ToRecord() : Json(); };
    Json::Record both;
    both.Set("boarding", shown(walks->second.boarding));
    both.Set("alighting", shown(walks->second.alighting));
    record.Set(walks->first, std::move(both));
  }
  return record;
}

// ----------------------------------------------------------------------------------------------- over the taxiways

std::shared_ptr<simulation::SkidTransfer> GroundProcedure::Transfer(const std::vector<LonLat>& way, bool inbound,
                                                                    double heading_deg) const {
  const DrawnDeck& deck = stand_->Deck();
  std::vector<GroundPoint> line;
  line.reserve(way.size());
  for (const LonLat& place : way) line.push_back(stand_->Local(place));
  std::shared_ptr<SkidTransfer> nearest;
  for (const auto& [equipment, home] : bays_.at(deck.id)) {
    try {
      auto job = std::make_shared<SkidTransfer>(
          simulation::SkidAssignment{equipment, line, inbound, heading_deg, service_.passengers > 0},
          simulation::CarrierDeck{deck.ground, deck.taxiways, deck.place_m}, home, simulation::kManualCarrierSpeeds);
      if (!nearest || job->Run()->Corridor()->LengthM() < nearest->Run()->Corridor()->LengthM()) nearest = std::move(job);
    } catch (const simulation::CarrierRouteUnavailable&) {
      continue;  // another robot may find a way
    }
  }
  if (!nearest) throw simulation::CarrierRouteUnavailable();
  return nearest;
}

void GroundProcedure::ParkCarrier() {
  carrier_ = Transfer(stand_->Outbound(), false, stand_->Parked().heading_deg);
  carrier_->phase = CarrierPhase::kParked;
}

std::vector<LonLat> GroundProcedure::WayOver(const State& state, bool inbound) {
  const GroundPoint here{state.north_m, state.east_m};
  std::vector<LonLat> way;
  if (inbound) {
    const DeckPad* const pad = stand_->PadAt(here);
    const auto route = pad != nullptr ? stand_->Deck().taxiways.Between(pad->id, stand_->Gate()) : std::nullopt;
    if (!route) throw std::invalid_argument("FATO에 착륙한 뒤 게이트로 이동하세요.");
    way = stand_->PlacesOf(*route);
  } else {
    pad_id_ = stand_->Pad().id;
    way = stand_->Outbound();
  }
  way.front() = stand_->Coordinates(here);
  return way;
}

void GroundProcedure::Drive(const State& state, bool inbound) {
  const std::vector<LonLat> way = WayOver(state, inbound);
  flight_.ReleaseSticks();
  // On the pad it stops where it is touched down on, not anywhere inside the pad or its safety area.
  const double radius_m = inbound ? MinOf(kDockRadiusM, stand_->Deck().gate_radius_m.at(stand_->Gate()) * kDockShare)
                                  : MinOf(stand_->Pad().radius_m, stand_->Pad().tlof_radius_m);
  std::vector<LevelVector> line;
  line.reserve(way.size());
  for (const LonLat& place : way) line.push_back(LevelOf(stand_->Local(place)));
  frame_->Drive(std::move(line), state.heading_deg, OnSkids() ? simulation::kManualCarrierSpeeds.loaded_mps : kTaxiMps, radius_m);
  Enter(inbound ? GroundStage::kTaxiIn : GroundStage::kTaxiOut);
}

engine::runtime::DeckGuidance GroundProcedure::DriveGuidance(const State& state) const {
  engine::runtime::DeckGuidance drive = frame_->Guidance();
  // The edge of the taxiway can stop an aircraft with the stick still held.
  drive.can_dock = drive.can_dock && !flight_.Sticks().Any() && state.grounded && flight_.WaitsOnGround();
  return drive;
}

GroundStage GroundProcedure::AfterTransport(bool inbound) const {
  if (!inbound) return GroundStage::kDeparture;
  return aboard_ > 0 ? GroundStage::kUnload : GroundStage::kService;
}

void GroundProcedure::Dock() {
  if (flight_.Sticks().Any()) throw std::invalid_argument("조종 입력을 놓고 정지한 뒤 진행하세요.");
  const bool inbound = stage_ == GroundStage::kTaxiIn;
  frame_->Park();
  flight_.ReleaseSticks();
  const DeckStand stopped = frame_->Stand().value();
  if (inbound && service_.passengers > 0) {
    walks_.insert_or_assign(stand_->Deck().id, WalksAt(*stand_, &stopped));
    walks_moved_ = true;
  }
  if (OnSkids()) {
    carrier_->Unload(stopped.heading_deg, GroundPoint{stopped.place_m.north, stopped.place_m.east});
    Enter(GroundStage::kCarrier, carrier_->DurationS());
  } else {
    Enter(AfterTransport(inbound));
  }
}

// ------------------------------------------------------------------------------------------------------ the buttons

void GroundProcedure::TakeOff(const std::function<void()>& take_off) {
  const bool from_taxi = stage_ == GroundStage::kTaxiOut && !OnSkids();
  if (from_taxi) {
    if (!DriveGuidance(flight_.Look()).can_dock) {
      throw std::invalid_argument("배정된 FATO 안에서 조종 입력을 놓고 정지한 뒤 이륙하세요.");
    }
  } else if (!Among(stage_, {GroundStage::kDeparture, GroundStage::kAway})) {
    throw std::invalid_argument("게이트 지상 절차를 마치고 FATO에서 이륙하세요.");
  }
  take_off();
  if (from_taxi) frame_->Park();
  if (from_taxi || stage_ == GroundStage::kDeparture) flight_.LeaveDeck();
  Enter(GroundStage::kAir);
}

void GroundProcedure::Act(std::string_view request) {
  using enum GroundStage;
  const State state = flight_.Look();
  if (!flight_.WaitsOnGround() || !state.grounded) throw std::invalid_argument("기체가 지상에 정지한 후 진행하세요.");
  const bool passengers = service_.passengers > 0;
  const bool may_leave = stage_ == kBoarded || (stage_ == kGate && !passengers);
  const bool on_pad = Among(stage_, {kArrival, kDeparture});
  const bool taxi_in = request == "taxi_in";
  const bool taxi = taxi_in || request == "taxi_out";
  if (request == "call_carrier" && OnSkids() && (stage_ == kGate || on_pad)) {
    if (carrier_->phase == CarrierPhase::kClear) throw std::invalid_argument("장비 복귀 후 다시 호출하세요.");
    carrier_ = Transfer(WayOver(state, on_pad), on_pad, state.heading_deg);
    Enter(kCarrier, carrier_->DurationS());
  } else if (request == "board" && passengers && Among(stage_, {kGate, kCarrier})) {
    if (OnSkids() && (stage_ != kCarrier || carrier_->phase != CarrierPhase::kSecured)) {
      throw std::invalid_argument("지상 이동장비를 호출하고 스키드 체결 후 탑승하세요.");
    }
    Enter(kBoarding, Walk(kBoarding).duration_s);
  } else if (taxi && OnSkids()) {
    if (stage_ != kCarrier || carrier_->phase != CarrierPhase::kLoaded || carrier_->Inbound() != taxi_in) {
      throw std::invalid_argument("KADA 지상 이동장비를 호출한 뒤 인양이 끝날 때까지 기다리세요.");
    }
    Drive(state, carrier_->Inbound());
  } else if (taxi && (taxi_in ? on_pad : may_leave)) {
    Drive(state, taxi_in);
  } else if (request == "dock" && Among(stage_, {kTaxiOut, kTaxiIn})) {
    Dock();
  } else if (request == "alight" && stage_ == kUnload) {
    Enter(kAlighting, Walk(kAlighting).duration_s);
  } else if (request == "charge" && stage_ == kService && flight_.Charging() != DeckCharging::kNone) {
    Enter(flight_.Charging() == DeckCharging::kByPlant ? kRequested : kCharging);
  } else if (request == "disconnect" && Among(stage_, {kCharging, kRequested, kCharged})) {
    Enter(kService);
  } else if (request == "next" && stage_ == kService) {
    Enter(kGate);
  } else {
    throw std::invalid_argument("현재 게이트 절차와 요청을 확인하세요.");
  }
}

// --------------------------------------------------------------------------------------------------------- the steps

// As on a day of operations: from the request on it takes that long to bring the cable and plug it in.
bool GroundProcedure::Plugged() const {
  return stage_ == GroundStage::kCharging && flight_.GroundTimeS() >= stage_start_s_ + service_.battery->connect_delay_s;
}

VelocityCommand GroundProcedure::Before(const VelocityCommand& command, double elapsed_s) {
  // The empty robot goes on along its way after the take-off too.
  if (carrier_ && carrier_->phase == CarrierPhase::kClear && stage_ != GroundStage::kCarrier) carrier_->Advance(elapsed_s);
  if (frame_->Driving()) {
    const PilotInput& sticks = flight_.Sticks();
    frame_->Advance(elapsed_s, sticks.forward + sticks.climb, sticks.yaw + sticks.right);
  }
  if (Plugged()) {
    flight_.ChargeTo(models::ChargeStep(*service_.battery, flight_.ChargePct(), elapsed_s, 100.0).soc_pct / 100.0);
  }
  const LevelVector turned = frame_->ToNative({command.north_mps, command.east_mps});
  return {.north_mps = turned.north, .east_mps = turned.east, .climb_mps = command.climb_mps, .yaw_rate_deg_s = command.yaw_rate_deg_s};
}

void GroundProcedure::FindPad(const State& state) {
  pad_id_.reset();
  for (const auto& stand : stands_) {
    const DeckPad* const pad = stand->PadAt({state.north_m, state.east_m});
    if (pad == nullptr) continue;
    stand_ = stand;
    pad_id_ = pad->id;
    if (OnSkids() && carrier_->phase != CarrierPhase::kClear) ParkCarrier();
    break;
  }
  Enter(pad_id_ ? GroundStage::kArrival : GroundStage::kAway);
}

bool GroundProcedure::After(const State& state, double elapsed_s) {
  using enum GroundStage;
  walk_to_send_.reset();
  if (std::exchange(send_walk_, false)) walk_to_send_ = Walk(stage_).ToRecord();
  if (!flight_.WaitsOnGround() || !state.grounded) return false;
  if (stage_ == kCarrier) {
    const CarrierPhase before = carrier_->phase;
    carrier_->Advance(elapsed_s);
    const CarrierPhase now = carrier_->phase;
    // The aircraft waits until the robot has gone straight out from under its skids.
    if (now == CarrierPhase::kParked || (now == CarrierPhase::kClear && carrier_->elapsed_s + kSameTimeS >= carrier_->Run()->DockS())) {
      Enter(AfterTransport(carrier_->Inbound()));
    } else if (now != before) {
      Enter(kCarrier, now == CarrierPhase::kClear ? carrier_->Run()->DockS() : carrier_->DurationS());
    }
  } else if (stage_ == kAir) {
    Enter(kSettling, engine::control::kGroundLowerS + engine::control::kGroundIdleS);
  } else if (stage_ == kCharging && flight_.ChargePct() >= kFullPct) {
    Enter(kCharged);
  } else if (stage_duration_s_ != 0.0 && state.time_s >= stage_start_s_ + stage_duration_s_) {
    if (stage_ == kSettling) {
      if (Hypot(state.north_mps, state.east_mps) > kSettledMps || std::fabs(state.climb_mps) > kSettledClimbMps) return false;
      FindPad(state);
    } else if (stage_ == kBoarding) {
      aboard_ = service_.passengers;
      if (OnSkids()) {
        carrier_->phase = CarrierPhase::kLift;
        Enter(kCarrier, carrier_->DurationS());
      } else {
        Enter(kBoarded);
      }
    } else if (stage_ == kAlighting) {
      aboard_ = 0;
      Enter(kService);
    }
  } else {
    return false;
  }
  walk_to_send_.reset();  // the new record has none
  return true;
}

// -------------------------------------------------------------------------------------------------------- the screen

Json GroundProcedure::Shown(const State& state) const {
  using enum GroundStage;
  const int people = Among(stage_, {kBoarding, kAlighting}) ? Walk(stage_).Aboard(state.time_s - stage_start_s_) : aboard_;
  Json::Record shown;
  shown.Set("stage", NameOf(stage_));
  shown.Set("start_s", stage_start_s_);
  shown.Set("duration_s", stage_duration_s_);
  shown.Set("vertiport", stand_->Deck().id);
  shown.Set("gate", stand_->Gate());
  shown.Set("fato", OrNull(pad_id_));
  shown.Set("charger", flight_.Charging() != DeckCharging::kNone ? Json(stand_->Charger()) : Json());
  if (stage_ == kCharging) shown.Set("plugged", Plugged());
  shown.Set("passengers", service_.passengers);
  shown.Set("on_board", people);
  if (frame_->Driving()) {
    const engine::runtime::DeckGuidance drive = DriveGuidance(state);
    Json::Record guidance;
    guidance.Set("north_m", drive.next_corner_m.north);
    guidance.Set("east_m", drive.next_corner_m.east);
    guidance.Set("bearing_deg", drive.bearing_deg);
    guidance.Set("next_m", drive.next_m);
    guidance.Set("remaining_m", drive.remaining_m);
    guidance.Set("speed_mps", drive.speed_mps);
    guidance.Set("blocked", drive.blocked);
    guidance.Set("dock_radius_m", drive.dock_radius_m);
    guidance.Set("can_dock", drive.can_dock);
    shown.Set("drive", std::move(guidance));
  }
  if (OnSkids() && (carrier_->phase == CarrierPhase::kClear || !Among(stage_, {kAir, kAway, kSettling}))) {
    const double carried_m = frame_->Driving() ? frame_->TravelM() : 0.0;
    const auto pose = carrier_->Sample({state.north_m, state.east_m}, state.heading_deg, carried_m);
    Json::Record robot;
    robot.Set("equipment", pose.equipment);
    robot.Set("phase", pose.phase);
    robot.Set("north_m", pose.north_m.Real());
    robot.Set("east_m", pose.east_m.Real());
    robot.Set("heading_deg", pose.heading_deg.Real());
    robot.Set("reverse", pose.reverse);
    robot.Set("lift_m", pose.lift_m.Real());
    robot.Set("grip", pose.grip.Real());
    robot.Set("travel_m", pose.travel_m.Real());
    robot.Set("inbound", carrier_->Inbound());
    shown.Set("carrier", std::move(robot));
  }
  return shown;
}

}  // namespace aerodt::solutions::aam::flight_simulation
