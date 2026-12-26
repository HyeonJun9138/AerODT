#include "aerodt/solutions/aam/mission/manual_ground.hpp"

#include <array>
#include <cmath>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/object_text.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::solutions::aam::mission {

using foundation::geodesy::kMetresPerDegree;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::records::Json;
using foundation::records::Number;
using foundation::records::ObjectText;

namespace {

constexpr double kDoorTravelS = 2.0;
constexpr double kConnectS = 4.0;      // the crew at the aircraft, until the cable is in
constexpr double kCrewWalkMps = 0.9;   // with the cable
constexpr double kPortHeightM = 0.85;  // of the aircraft's socket above the deck
constexpr std::size_t kKeptAnswers = 64;

struct PhaseWords {
  std::string_view name;
  std::string_view label;
};
// In the order of GroundPhase.
constexpr std::array<PhaseWords, 12> kPhases{{
    {"idle", ""},
    {"opening", "문 여는 중"},
    {"door_open", "문 열림, 승객 하차 요청 대기"},
    {"closing", "문 닫는 중"},
    {"door_closed", "문 닫힘, 다시 열어 하차할 수 있습니다"},
    {"alighting", "승객 하차, 시설로 이동"},
    {"awaiting_charge", "하차 완료, 충전 연결 요청을 기다립니다"},
    {"connecting", "지상 직원, 케이블 운반 / 연결"},
    {"charging", "충전 중"},
    {"complete", "하차 완료, 충전 시설 없음"},
    {"disconnecting", "충전 케이블 분리 중"},
    {"released", "지상 절차 완료"},
}};
// In the order of DoorState: its names, and the phase of a procedure in which only the door moves.
constexpr std::array<std::string_view, 4> kDoorStates{"opening", "open", "closing", "closed"};
constexpr std::array kDoorPhases{GroundPhase::kDoorOpening, GroundPhase::kDoorOpen, GroundPhase::kDoorClosing,
                                 GroundPhase::kDoorClosed};

[[nodiscard]] LonLat OnMap(const Geodetic& place) { return {place.longitude_deg, place.latitude_deg}; }
[[nodiscard]] Geodetic At(const LonLat& place, double altitude_m) {
  return {.latitude_deg = place.latitude_deg, .longitude_deg = place.longitude_deg, .altitude_m = altitude_m};
}
// As the page has every place.
[[nodiscard]] std::array<double, 3> Listed(const Geodetic& place) {
  return {place.longitude_deg, place.latitude_deg, place.altitude_m};
}

[[nodiscard]] std::string CompactText(const Json& value) { return value.Dump({.ascii_only = false, .compact = true}); }

void AddAltitudes(Json& walk, double deck_altitude_m) {
  Json::List altitudes;
  for (const Json& offset_m : walk.At("path_height_offsets_m").AsList()) {
    altitudes.emplace_back(deck_altitude_m + offset_m.AsReal());
  }
  walk.Set("path_altitudes_m", std::move(altitudes));
}

[[nodiscard]] bool Rests(const GroundSample& sample) {
  return !(sample.airborne || sample.speed_mps > .15 || sample.rotor_radps > 2);
}

[[nodiscard]] bool Neutral(const PilotInput& pilot) {
  return !(pilot.throttle > .001 || std::abs(pilot.roll) > .001 || std::abs(pilot.pitch) > .001 || std::abs(pilot.yaw) > .001);
}

// Whether a line from the point to the north crosses the outline an odd number of times.
[[nodiscard]] bool Covers(const ContactDeck& deck, const LocalPosition& point) {
  bool inside = false;
  for (std::size_t i = 0; i < deck.outline_m.size(); ++i) {
    const auto [north, east] = deck.outline_m[i];
    const auto [next_north, next_east] = deck.outline_m[(i + 1) % deck.outline_m.size()];
    if ((east > point.east_m) != (next_east > point.east_m) &&
        point.north_m < (next_north - north) * (point.east_m - east) / (next_east - east) + north) {
      inside = !inside;
    }
  }
  return inside;
}

// ---- what time does to a procedure ----

// An older cockpit gives the stand back in one go: first the cable comes off, then the door shuts.
[[nodiscard]] double SinceDisconnected(const GroundOperation& operation, double time_s) {
  return time_s - *operation.release_s - operation.DisconnectDuration();
}

[[nodiscard]] double DoorOpen(const GroundOperation& operation, double time_s) {
  if (!operation.release_s) return operation.DoorShare(time_s);
  return MaxOf(0, 1 - MaxOf(0, SinceDisconnected(operation, time_s)) / kDoorTravelS);
}

[[nodiscard]] DoorState DoorStateOf(const GroundOperation& operation, double time_s) {
  const double open = DoorOpen(operation, time_s);
  if (operation.release_s) {
    if (time_s - *operation.release_s < operation.DisconnectDuration()) return DoorState::kOpen;
    return open > 0 ? DoorState::kClosing : DoorState::kClosed;
  }
  if (std::abs(open - operation.door_target) > 1e-6) {
    return operation.door_target > open ? DoorState::kOpening : DoorState::kClosing;
  }
  return open >= .999 ? DoorState::kOpen : DoorState::kClosed;
}

[[nodiscard]] double Elapsed(const GroundOperation& operation, double time_s) { return MaxOf(0, time_s - operation.start_s); }

[[nodiscard]] GroundPhase PhaseOf(const GroundOperation& operation, double time_s) {
  if (operation.release_s) {
    const double since_s = time_s - *operation.release_s;
    const double delay_s = operation.DisconnectDuration();
    if (since_s < delay_s) return GroundPhase::kDisconnecting;
    return since_s < delay_s + kDoorTravelS ? GroundPhase::kDoorClosing : GroundPhase::kReleased;
  }
  if (!operation.alighting_start_s || time_s < *operation.alighting_start_s) {
    return kDoorPhases[static_cast<std::size_t>(DoorStateOf(operation, time_s))];
  }
  if (time_s < *operation.alighting_end_s) return GroundPhase::kAlighting;
  if (!operation.charge_requested_s) return operation.charger ? GroundPhase::kAwaitingCharge : GroundPhase::kComplete;
  return Elapsed(operation, time_s) < operation.charge_at_s ? GroundPhase::kConnecting : GroundPhase::kCharging;
}

// Somebody is in the doorway or on the stair.
[[nodiscard]] bool PassageOccupied(const GroundOperation& operation, double time_s) {
  if (!operation.alighting_start_s || !operation.walk || !operation.walk->schedule.door_clear_s) return false;
  return time_s < *operation.alighting_start_s + *operation.walk->schedule.door_clear_s;
}

// ---- as text ----

// The page gets a whole number where nothing was measured or added.
[[nodiscard]] Number Kept(double value, bool measured) {
  return measured ? Number(value) : Number(static_cast<std::int64_t>(value));
}

void AddOperation(ObjectText& text, const GroundOperation& operation, bool show_crew_path) {
  const auto& charger = operation.charger;
  text.Add("start_s", operation.start_s)
      .Add("position", Listed(operation.position))
      .Add("heading_deg", operation.heading_deg)
      .Add("vertiport", operation.vertiport)
      .Add("gate", operation.gate)
      .Add("door_from", operation.door_from)
      .Add("door_target", operation.door_target)
      .Add("door_motion_s", operation.door_motion_s)
      .AddText("walk", operation.walk ? std::string_view(operation.walk->text) : "null")
      .Add("door_side", operation.door_side)
      .Add("door", Listed(operation.door));
  if (charger && show_crew_path) {
    text.Add("crew_path", std::array{Listed(charger->socket), Listed(charger->port)});
  } else {
    text.AddText("crew_path", "null");
  }
  text.Add("crew_walk_s", Kept(operation.crew_walk_s, charger.has_value()))
      .Add("alighting_start_s", operation.alighting_start_s)
      .Add("alighting_end_s", operation.alighting_end_s)
      .Add("alighting_duration_s", Kept(operation.AlightingDuration(), operation.walk != nullptr))
      .Add("charge_requested_s", operation.charge_requested_s)
      .Add("crew_start_s", Kept(operation.crew_start_s, operation.walk || operation.charge_requested_s))
      .Add("charge_at_s", Kept(operation.charge_at_s, operation.walk || charger));
  if (charger) {
    text.Add("socket", Listed(charger->socket)).Add("charger_id", charger->id);
  } else {
    text.AddText("socket", "null").AddText("charger_id", "null");
  }
  // Never both: nobody gives the stand back while the pilot is outside.
  if (operation.crew_out_s) text.Add("crew_out_s", *operation.crew_out_s);
  if (operation.release_s) text.Add("release_s", *operation.release_s).Add("disconnect_s", operation.DisconnectDuration());
}

}  // namespace

// ---- places ----

double MetresBetween(const LonLat& a, const LonLat& b) {
  return Hypot((a.longitude_deg - b.longitude_deg) * kMetresPerDegree * std::cos(Radians(b.latitude_deg)),
               (a.latitude_deg - b.latitude_deg) * kMetresPerDegree);
}

Geodetic PlaceBeside(const Geodetic& place, double heading_deg, double forward_m, double right_m, double up_m) {
  const double heading = Radians(heading_deg);
  const double east_m = std::sin(heading) * forward_m + std::cos(heading) * right_m;
  const double north_m = std::cos(heading) * forward_m - std::sin(heading) * right_m;
  return {.latitude_deg = place.latitude_deg + north_m / kMetresPerDegree,
          .longitude_deg = place.longitude_deg + east_m / (kMetresPerDegree * std::cos(Radians(place.latitude_deg))),
          .altitude_m = place.altitude_m + up_m};
}

// ---- what the procedures are told ----

StandPlan StandPlan::FromRecord(const Json& plan) {
  StandPlan stand;
  if (const Json* const arrival = plan.Find("arrival")) {
    stand.arrival = {.vertiport = arrival->TextIf("vertiport"),
                     .name = arrival->TextIf("name"),
                     .gate = arrival->TextIf("gate"),
                     .fato = arrival->TextIf("fato")};
  }
  const Json* const vehicle = plan.Find("vehicle");
  if (!vehicle) {
    stand.passengers = models::StoredField<std::int64_t>("vehicle");
  } else if (const Json* const count = vehicle->Find("passengers"); count && !count->IsNull()) {
    stand.passengers = count->IsReal() ? static_cast<std::int64_t>(count->AsReal()) : count->AsInteger();
  }
  return stand;
}

CabinDoor CabinDoor::FromRecord(const Json& ground_door) {
  CabinDoor door;
  door.shape = models::AircraftDoor::FromRecord(ground_door);
  if (const Json* const forward = ground_door.Find("forward_m")) door.forward_m = forward->AsReal();
  if (const Json* const right = ground_door.Find("right_m")) door.right_m = right->AsReal();
  door.text = CompactText(ground_door);
  return door;
}

CabinDoor CabinDoor::OfAsset(const Json& asset) {
  const Json* const cockpit = asset.Find("cockpit");
  const Json* const measured = cockpit ? cockpit->Find("ground_door") : nullptr;
  if (measured && measured->Truthy()) return FromRecord(*measured);
  Json door = Json::Object({{"forward_m", .3}, {"right_m", 1.1}, {"height_m", .8}});
  if (cockpit && cockpit->Truthy()) door.Set("walk_visible", false);
  return FromRecord(door);
}

// ---- a procedure ----

std::optional<GroundAction> GroundActionOf(std::string_view name) {
  constexpr std::array<std::pair<std::string_view, GroundAction>, 8> kNames{{
      {"open_door", GroundAction::kOpenDoor},
      {"reopen", GroundAction::kOpenDoor},
      {"disembark", GroundAction::kDisembark},
      {"charge", GroundAction::kCharge},
      {"crew_out", GroundAction::kLeaveAircraft},
      {"crew_in", GroundAction::kReturnToSeat},
      {"close_door", GroundAction::kCloseDoor},
      {"release", GroundAction::kRelease},
  }};
  for (const auto& [known, action] : kNames) {
    if (known == name) return action;
  }
  return std::nullopt;
}

AlightingWalk::AlightingWalk(models::BoardingSchedule made, double deck_altitude_m) : schedule(std::move(made)) {
  Json record = schedule.ToRecord();
  AddAltitudes(record, deck_altitude_m);
  if (Json* const routes = record.Find("passenger_routes")) {
    for (Json& route : routes->AsList()) AddAltitudes(route, deck_altitude_m);
  }
  text = CompactText(record);
}

double GroundOperation::DoorShare(double time_s) const {
  const double share = MaxOf(0, MinOf(1, (time_s - door_motion_s) / kDoorTravelS));
  return door_from + (door_target - door_from) * share;
}

void GroundOperation::MoveDoor(bool open, double time_s) {
  door_from = DoorShare(time_s);
  door_target = open ? 1.0 : 0.0;
  door_motion_s = time_s;
}

std::string GroundOperation::Text() const {
  ObjectText text;
  AddOperation(text, *this, true);
  return text.Finish();
}

// ---- what the page sees ----

std::string_view NameOf(DoorState state) { return kDoorStates[static_cast<std::size_t>(state)]; }
std::string_view NameOf(GroundPhase phase) { return kPhases[static_cast<std::size_t>(phase)].name; }

std::string GroundState::Text() const {
  ObjectText text;
  if (progress) {
    const GroundOperation& operation = progress->operation;
    AddOperation(text, operation, operation.charge_requested_s.has_value());
    text.Add("elapsed_s", Kept(progress->elapsed_s, progress->elapsed_s > 0))
        .Add("phase", NameOf(phase))
        .Add("label", progress->label)
        .Add("crew_outside", progress->crew_outside)
        .Add("crew_can_leave", progress->crew_can_leave)
        .Add("reopen_allowed", phase == GroundPhase::kReleased)
        .Add("door_control_available", !progress->passage_occupied)
        .Add("door_state", NameOf(progress->door_state))
        .Add("door_passage_occupied", progress->passage_occupied)
        .Add("alight_allowed", phase == GroundPhase::kDoorOpen)
        .Add("alighting_done", progress->alighting_done)
        .Add("turnaround_complete", TurnaroundComplete())
        // Where a person steps down to, in the aircraft's own frame, as the asset record of the airframe has it.
        .AddText("crew_door_m", progress->door->text)
        .Add("available", false)
        .Add("locked", locked)
        .Add("door_open", Kept(progress->door_open, !operation.release_s || progress->door_open > 0))
        .Add("passengers_remaining", progress->passengers_remaining);
  } else {
    text.Add("phase", NameOf(phase)).Add("available", available).Add("reason", reason).Add("locked", locked);
  }
  if (next_flight) {
    text.Add("next_flight", *next_flight);
  } else {
    text.AddText("next_flight", "null");
  }
  return text.Add("remaining_flights", remaining_flights).Add("flight_completed", flight_completed).Finish();
}

// ---- the procedures ----

ManualGround::ManualGround(StandPlan plan, std::shared_ptr<const StandDrawings> drawings, std::vector<ContactDeck> decks,
                           std::optional<Geodetic> origin, std::shared_ptr<const CabinDoor> door)
    : plan_(std::move(plan)),
      drawings_(std::move(drawings)),
      decks_(std::move(decks)),
      origin_(origin),
      door_(std::move(door)) {}

void ManualGround::SyncPsu(const StandAdvice& advice) {
  gate_reported_ = advice.gate_reported;
  next_flight_ = advice.next_flight;
  remaining_flights_ = advice.remaining_flights;
  flight_completed_ = advice.flight_completed;
  if (operation_ || advice.destination.value_or("").empty()) return;
  // The stand a pilot is expected on can be re-sequenced under them at any moment, and this used to rewrite the plan without
  // a word. The refusal they then met named the new stand, but nothing said it had changed, so flying to the stand they were
  // briefed on read as the aircraft being wrong rather than the assignment having moved. Stamped at the next snapshot, which
  // is where the clock is.
  const std::string before = plan_.arrival.gate.value_or("");
  const std::string now = advice.gate.value_or("");
  if (!before.empty() && !now.empty() && before != now) {
    notice_ = Message{std::nullopt, "배정 STAND 변경, " + before + " → " + now};
  }
  plan_.arrival.vertiport = advice.destination;
  plan_.arrival.gate = advice.gate;
  plan_.arrival.fato = advice.fato;
  reassigned_ = true;
}

void ManualGround::NextPlan(StandPlan plan) {
  plan_ = std::move(plan);
  reassigned_ = false;
  operation_.reset();
  released_ = false;
  answers_.Clear();
  notice_.reset();
  gate_reported_.reset();
  next_flight_.reset();
  remaining_flights_.reset();
  flight_completed_ = false;
}

std::optional<std::string> ManualGround::Notice() const {
  return notice_ ? std::optional(notice_->text) : std::nullopt;
}

std::optional<std::string> ManualGround::Misplaced(const GroundSample& sample) const {
  const std::optional<DrawnStand> stand = drawings_->Find(plan_.arrival);
  if (!stand) return "도착 GATE 도면 미수신";
  if (MetresBetween(OnMap(sample.position), stand->center) > MinOf(4, MaxOf(2, stand->radius_m * .45))) {
    const std::string name = plan_.arrival.name.value_or("");
    return (name.empty() ? plan_.arrival.vertiport.value_or("") : name) + " " + stand->gate + " 중심에 정차하세요";
  }
  // Matching horizontal coordinates under a roof are not a deck contact.
  std::optional<double> gap_m;  // to the nearest deck that reaches under the middle of the stand
  if (origin_) {
    const LocalPosition center = LocalPositionOf(At(stand->center, origin_->altitude_m), *origin_);
    for (const ContactDeck& deck : decks_) {
      if (!Covers(deck, center)) continue;
      const double off_m = std::abs(sample.position.altitude_m - (origin_->altitude_m - deck.down_m));
      gap_m = gap_m ? MinOf(*gap_m, off_m) : off_m;
    }
  }
  if (!gap_m || *gap_m > 1.5) return "도착 버티포트 상면 접촉을 확인하세요";
  return std::nullopt;
}

GroundReply ManualGround::Eligibility(const GroundSample* sample, const PilotInput& pilot) const {
  // A finished turnaround must not be the last one of the flight: only one that is still going on stands in the way of the
  // next.
  if (operation_ && !released_) return {false, "이미 지상 절차를 진행했습니다"};
  if (gate_reported_ && !*gate_reported_) return {false, "PSU GATE 도착 보고 접수 후 하차할 수 있습니다"};
  if (!sample || sample->airborne) return {false, "착륙 후 도착 GATE에 정차하세요"};
  if (sample->speed_mps > .15) return {false, "기체가 정지한 뒤 하차할 수 있습니다"};
  if (!Neutral(pilot)) return {false, "스로틀 0, 스틱 중립으로 놓으세요"};
  if (sample->rotor_radps > 2) return {false, "로터가 완전히 멈추기를 기다리세요"};
  if (auto reason = Misplaced(*sample)) return {false, std::move(*reason)};
  return {true, "GATE 정차 확인, 하차 가능"};
}

bool ManualGround::Strayed(const GroundSample* sample) const {
  return sample && MetresBetween(OnMap(sample->position), OnMap(operation_->position)) > kStrayM;
}

GroundPhase ManualGround::Follow(const GroundSample* sample) {
  // The walk, the cable run and the open door are all drawn from the pose the procedure began at, and nothing read the
  // aircraft again afterwards. Flown away mid-turnaround, the passengers went on walking to an empty stand, the crew went on
  // carrying a cable to a socket no longer beside anything, and the battery went on charging three hundred metres from it,
  // none of which the pilot was told. A procedure whose aircraft has gone ends, and says why.
  if (operation_ && !operation_->release_s && Strayed(sample)) {
    operation_.reset();
    released_ = false;
    notice_ = Message{sample->time_s, "GATE를 벗어나 지상 절차를 중단했습니다. 다시 정차한 뒤 요청하세요"};
  }
  if (notice_ && !notice_->at_s) notice_->at_s = sample ? sample->time_s : 0.0;
  if (!operation_) return GroundPhase::kIdle;
  if (!sample) throw std::invalid_argument("a procedure on the stand needs the sample of its aircraft");
  const GroundPhase phase = PhaseOf(*operation_, sample->time_s);
  if (operation_->release_s) released_ = phase == GroundPhase::kReleased;
  return phase;
}

GroundState ManualGround::Snapshot(const GroundSample* sample, const PilotInput& pilot) {
  GroundState state;
  state.phase = Follow(sample);
  state.locked = Locked();
  state.next_flight = next_flight_;
  state.remaining_flights = remaining_flights_;
  state.flight_completed = flight_completed_;
  const double now_s = sample ? sample->time_s : 0.0;
  if (!operation_) {
    GroundReply eligible = Eligibility(sample, pilot);
    state.available = eligible.accepted;
    const bool recent = notice_ && std::abs(now_s - *notice_->at_s) < kNoticeS;
    state.reason = recent ? notice_->text : std::move(eligible.message);
    return state;
  }
  const GroundOperation& operation = *operation_;
  GroundState::Progress& progress = state.progress.emplace();
  progress.operation = operation;
  progress.elapsed_s = Elapsed(operation, now_s);
  progress.crew_outside = CrewOutside();
  progress.label = kPhases[static_cast<std::size_t>(state.phase)].label;
  if (progress.crew_outside) progress.label = "데크에 내려 있음, " + progress.label;
  progress.crew_can_leave =
      (state.phase == GroundPhase::kCharging || state.phase == GroundPhase::kComplete) && !progress.crew_outside;
  progress.door_state = DoorStateOf(operation, now_s);
  progress.door_open = DoorOpen(operation, now_s);
  progress.passage_occupied = PassageOccupied(operation, now_s);
  progress.alighting_done = operation.alighting_start_s && now_s >= *operation.alighting_end_s;
  progress.door = door_;
  if (operation.walk && operation.alighting_start_s) {
    for (const double release_s : operation.walk->schedule.release_s) {
      progress.passengers_remaining += now_s - *operation.alighting_start_s < release_s;
    }
  } else {
    progress.passengers_remaining = *plan_.passengers;
  }
  return state;
}

std::shared_ptr<GroundOperation> ManualGround::Begin(const GroundSample& sample) const {
  const DrawnStand stand = drawings_->Find(plan_.arrival).value();  // where the aircraft stands, as Eligibility has seen
  const Geodetic& place = sample.position;
  const LonLat here = OnMap(place);
  const std::int64_t count = *plan_.passengers;

  auto operation = std::make_shared<GroundOperation>();
  operation->start_s = sample.time_s;
  operation->door_motion_s = sample.time_s;
  operation->position = place;
  operation->heading_deg = sample.heading_deg;
  operation->vertiport = *plan_.arrival.vertiport;
  operation->gate = stand.gate;

  if (count != 0) {
    const models::BoardingRequest request{
        .gate = stand.gate,
        .count = static_cast<int>(count),
        .alighting = true,
        .taxi = {.from = OnMap(PlaceBeside(place, sample.heading_deg, -1, 0)),
                 .to = here,
                 .datum = "deck:" + operation->vertiport},
        .stand_position = here,
        .parked_heading_deg = std::nullopt,
    };
    const auto deck = drawings_->DeckAt(plan_.arrival);
    auto schedule = deck ? models::PrepareBoarding(*deck, door_->shape, request) : std::nullopt;
    if (!schedule) throw std::invalid_argument("탑승 시설 동선 없음");
    operation->walk = std::make_shared<const AlightingWalk>(std::move(*schedule), place.altitude_m);
  }

  const double forward_m = *door_->forward_m;
  const double right_m = *door_->right_m;
  if (operation->walk) {
    const models::BoardingSchedule& schedule = operation->walk->schedule;
    operation->door_side = schedule.door_side;
    operation->door = At(schedule.path.front(), place.altitude_m);
  } else {
    // Out on the side of the stand's middle.
    const double heading = Radians(sample.heading_deg);
    const double to_the_right =
        (stand.center.longitude_deg - here.longitude_deg) * std::cos(Radians(here.latitude_deg)) * std::cos(heading) -
        (stand.center.latitude_deg - here.latitude_deg) * std::sin(heading);
    operation->door_side = to_the_right >= 0 ? 1 : -1;
    operation->door = PlaceBeside(place, sample.heading_deg, forward_m, operation->door_side * right_m);
  }

  const double people_s = operation->AlightingDuration();
  operation->crew_start_s = 2 + people_s;
  operation->charge_at_s = 2 + people_s;
  if (const auto drawn = drawings_->ChargerAt(plan_.arrival)) {
    GroundOperation::Charger charger;
    charger.socket = At(*drawn->place, place.altitude_m);
    charger.port = PlaceBeside(place, sample.heading_deg, forward_m, operation->door_side * right_m, kPortHeightM);
    charger.id = *drawn->id;
    operation->crew_walk_s = MetresBetween(OnMap(charger.socket), OnMap(charger.port)) / kCrewWalkMps;
    operation->charge_at_s = 2 + people_s + (operation->crew_walk_s + kConnectS);
    operation->charger = std::move(charger);
  }
  return operation;
}

std::optional<GroundReply> ManualGround::TryToBegin(const GroundSample* sample, const PilotInput& pilot,
                                                    std::string_view failed) {
  GroundReply eligible = Eligibility(sample, pilot);
  if (!eligible.accepted) return eligible;
  const auto refused = [failed](const std::string& why) { return GroundReply{false, std::string(failed) + ": " + why}; };
  try {
    operation_ = Begin(*sample);
  } catch (const foundation::records::MissingField& missing) {  // a drawing or an asset record of an earlier day
    return refused("'" + missing.Name() + "'");
  } catch (const std::invalid_argument& problem) {
    return refused(problem.what());
  } catch (const std::out_of_range& problem) {
    return refused(problem.what());
  }
  released_ = false;
  notice_.reset();
  return std::nullopt;
}

GroundReply ManualGround::Request(std::optional<GroundAction> action, const std::string& request_id, const GroundSample* sample,
                                  const PilotInput& pilot) {
  const std::size_t length = foundation::text::CharacterCount(request_id);
  if (length < 1 || length > 80) throw std::invalid_argument("request_id");
  if (const GroundReply* const known = answers_.Find(request_id)) return *known;
  GroundReply reply = Answer(action, sample, pilot);
  answers_.Set(request_id, reply);
  if (answers_.Size() > kKeptAnswers) {
    const std::string oldest = answers_.begin()->first;
    answers_.Erase(oldest);
  }
  return reply;
}

GroundReply ManualGround::Answer(std::optional<GroundAction> action, const GroundSample* sample, const PilotInput& pilot) {
  if (action) {
    switch (*action) {
      case GroundAction::kOpenDoor: return OpenDoor(sample, pilot);
      case GroundAction::kDisembark: return Disembark(sample, pilot);
      case GroundAction::kCharge: return Charge(sample, pilot);
      case GroundAction::kLeaveAircraft: return LeaveAircraft(sample);
      case GroundAction::kReturnToSeat: return ReturnToSeat();
      case GroundAction::kCloseDoor: return CloseDoor(sample);
      case GroundAction::kRelease: return Release(sample);
    }
  }
  return {false, "지원하지 않는 지상 명령"};
}

// Door motion is not procedure release. An existing passenger or charging operation stays exactly where it is while the door
// is opened and closed; in particular opening never recreates people.
GroundReply ManualGround::OpenDoor(const GroundSample* sample, const PilotInput& pilot) {
  Follow(sample);
  if (!operation_) {
    if (auto refusal = TryToBegin(sample, pilot, "출입문 준비 실패")) return *refusal;
  } else {
    if (!Rests(*sample)) return {false, "기체가 GATE에 정지하고 로터가 멈춘 뒤 문을 여세요"};
    // Recovers an old close or release as well, so a pilot is never left with a dead panel after pressing the door button.
    operation_->release_s.reset();
    released_ = false;
    notice_.reset();
    operation_->MoveDoor(true, sample->time_s);
  }
  return {true, "문을 엽니다. 진행 중인 하차와 충전 상태는 유지됩니다"};
}

// An older cockpit opens the door and lets the passengers out with this one request. A newer one opens the door first.
GroundReply ManualGround::Disembark(const GroundSample* sample, const PilotInput& pilot) {
  double start_s = 0.0;
  if (!operation_ || released_) {
    if (auto refusal = TryToBegin(sample, pilot, "하차 동선 준비 실패")) return *refusal;
    start_s = sample->time_s + kDoorTravelS;
  } else {
    if (operation_->alighting_start_s) return {false, "승객 하차를 이미 요청했습니다"};
    if (Follow(sample) != GroundPhase::kDoorOpen) return {false, "문이 열린 뒤 승객 하차를 요청하세요"};
    start_s = sample->time_s;
  }
  operation_->alighting_start_s = start_s;
  operation_->alighting_end_s = start_s + operation_->AlightingDuration();
  return {true, "문을 열고 하차를 시작합니다"};
}

GroundReply ManualGround::Charge(const GroundSample* sample, const PilotInput& pilot) {
  // A stand without a charger never waits for one, it is complete.
  if (Follow(sample) != GroundPhase::kAwaitingCharge) return {false, "문 열기와 하차 완료 후 충전을 요청하세요"};
  if (!Rests(*sample)) return {false, "정차와 로터 정지 후 충전을 요청하세요"};
  if (!Neutral(pilot)) return {false, "스로틀 0, 스틱 중립으로 놓으세요"};
  if (Misplaced(*sample)) return {false, "배정 GATE 상면 정차를 확인하세요"};
  const double elapsed_s = sample->time_s - operation_->start_s;
  operation_->charge_requested_s = sample->time_s;
  operation_->crew_start_s = elapsed_s;
  operation_->charge_at_s = elapsed_s + operation_->crew_walk_s + kConnectS;
  return {true, "충전 연결 요청 접수, 직원 이동 후 케이블을 연결합니다"};
}

// Once the cable is on and the battery is taking it, the aircraft is doing nothing that needs a person in the seat: the stick
// is dead for the whole procedure. So this is the one moment it is safe to step out onto the deck.
GroundReply ManualGround::LeaveAircraft(const GroundSample* sample) {
  const GroundPhase phase = Follow(sample);
  if (phase != GroundPhase::kCharging && phase != GroundPhase::kComplete) return {false, "충전이 시작된 뒤 내릴 수 있습니다"};
  if (CrewOutside()) return {false, "이미 기체 밖에 있습니다"};
  operation_->crew_out_s = sample->time_s;
  return {true, "문으로 내려 데크에 섭니다"};
}

GroundReply ManualGround::ReturnToSeat() {
  if (!CrewOutside()) return {false, "기체 안에 있습니다"};
  operation_->crew_out_s.reset();
  return {true, "조종석으로 돌아왔습니다"};
}

GroundReply ManualGround::CloseDoor(const GroundSample* sample) {
  Follow(sample);
  if (!operation_) return {false, "먼저 문을 여세요"};
  if (CrewOutside()) return {false, "조종석으로 돌아온 뒤 문을 닫으세요"};
  if (PassageOccupied(*operation_, sample->time_s)) return {false, "승객이 출입구와 계단을 벗어난 뒤 문을 닫으세요"};
  operation_->MoveDoor(false, sample->time_s);
  return {true, "문을 닫습니다. 충전 연결과 지상 절차는 유지됩니다"};
}

GroundReply ManualGround::Release(const GroundSample* sample) {
  const GroundPhase phase = Follow(sample);
  // Closing the door and giving the stick back to an empty seat is how an aircraft leaves without its pilot.
  if (CrewOutside()) return {false, "조종석으로 돌아온 뒤 해제하세요"};
  if (phase != GroundPhase::kDoorOpen && phase != GroundPhase::kAwaitingCharge && phase != GroundPhase::kCharging &&
      phase != GroundPhase::kComplete) {
    return {false, "문이 완전히 열린 상태에서 닫을 수 있습니다"};
  }
  operation_->release_s = sample->time_s;
  return {true, operation_->charge_requested_s ? "충전 케이블 분리, 문 닫기" : "문을 닫습니다"};
}

}  // namespace aerodt::solutions::aam::mission
