#include "aerodt/engine/simulation/scenario_state.hpp"

#include <string_view>
#include <utility>
#include <variant>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::records::OrNull;

// The track of one flight, for whoever looks at it. A point counts when the aircraft has moved this far or when this much time
// has passed, so that a wait does not fill the track with one place; the oldest go first.
constexpr std::size_t kTrailPoints = 900;
constexpr double kTrailStepM = 40.0;
constexpr double kTrailStepS = 4.0;

constexpr std::array<std::string_view, 4> kGroundPhases{"gate_out", "gate_in", "charge", Aircraft::kParked};

// A record in which only those names stand that have a value.
struct Members {
  Json::Record record;

  template <typename Value>
  void Add(const char* name, const std::optional<Value>& value) {
    if (value) record.Append(name, Json(*value));
  }
  void Add(const char* name, const std::optional<Geodetic>& place) {
    if (place) record.Append(name, PlaceOf(*place));
  }
  void Add(const char* name, const std::optional<std::vector<std::string>>& names) {
    if (names) record.Append(name, Json::List(names->begin(), names->end()));
  }
  template <typename Told>
  void Add(const char* name, const std::shared_ptr<const Told>& told) {
    if (told) record.Append(name, told->ToRecord());
  }
  void AddIf(const char* name, bool set) {
    if (set) record.Append(name, true);
  }
};

[[nodiscard]] Json SlotOf(const HoldPlace& place) {
  if (const auto* const bay = std::get_if<std::string>(&place)) return *bay;
  if (const auto* const slot = std::get_if<HoldSlot>(&place)) return Json::Array({slot->bearing, slot->tier, slot->ring});
  return nullptr;
}

}  // namespace

Json Hold::ToRecord() const {
  Members members;
  members.Add("fix", fix);
  members.record.Append("slot", SlotOf(slot));
  members.record.Append("entered_s", entered_s);
  members.Add("separation_checked_s", separation_checked_s);
  members.AddIf("separation", separation);
  members.AddIf("psu_queue", psu_queue);
  members.AddIf("manual", manual);
  members.Add("rejoin", rejoin);
  if (seconds) {
    members.record.Append("seconds", *seconds);
    members.record.Append("sequence", OrNull(sequence));
  }
  return std::move(members.record);
}

Json Instruction::ToRecord() const {
  Members members;
  members.Add("action", action);
  members.Add("right_m", right_m);
  members.Add("speed_factor", speed_factor);
  members.Add("traffic_id", traffic_id);
  members.Add("cpa_s", cpa_s);
  members.Add("miss_m", miss_m);
  members.Add("observed_s", observed_s);
  members.Add("reason", reason);
  members.Add("traffic_order", traffic_order);
  members.Add("arrival_readback", arrival_readback);
  members.Add("blocked_by", blocked_by);
  members.Add("merge_traffic", merge_traffic);
  members.Add("entry_s", entry_s);
  members.Add("ready_s", ready_s);
  members.Add("soc_pct", soc_pct);
  members.Add("required_soc_pct", required_soc_pct);
  members.Add("charge_state", charge_state);
  members.Add("stop_distance_m", stop_distance_m);
  members.Add("distance_m", distance_m);
  members.Add("wait_seconds", wait_seconds);
  members.Add("route_id", route_id);
  members.Add("updated_s", updated_s);
  if (clearance) {
    members.record.Append("clearance", *clearance);
    members.record.Append("clearance_reason", OrNull(clearance_reason));
  }
  members.Add("holding_slot", holding_slot);
  members.Add("holding_target", holding_target);
  members.Add("holding_state", holding_state);
  for (const auto& [name, value] : others.Members()) members.record.Append(name, value);
  return std::move(members.record);
}

void GroundJob::SetPath(std::vector<models::GroundPoint> path) {
  geometry_ = path.empty() ? nullptr : models::MakeRoute(path);
  path_m = std::move(path);
}

std::shared_ptr<Instruction> Instruction::Of(const contracts::PilotInstruction& answer) {
  auto instruction = std::make_shared<Instruction>();
  if (answer.traffic) {
    const contracts::TrafficCommand& traffic = *answer.traffic;
    instruction->action = std::string(NameOf(traffic.action));
    instruction->right_m = traffic.right_m;
    instruction->speed_factor = traffic.speed_factor;
    instruction->traffic_id = traffic.traffic_id;
    instruction->cpa_s = traffic.cpa_s;
    instruction->miss_m = traffic.miss_m;
    instruction->observed_s = traffic.observed_s;
    instruction->reason = traffic.reason;
    if (traffic.traffic_order) {
      instruction->traffic_order = std::make_shared<const contracts::TrafficOrder>(*traffic.traffic_order);
    }
  }
  if (answer.arrival_readback) {
    instruction->arrival_readback = std::make_shared<const contracts::ArrivalReadback>(*answer.arrival_readback);
  }
  return instruction;
}

Aircraft::Aircraft(const models::FleetRow& row, std::shared_ptr<BatteryState> battery)
    : aircraft_id(row.aircraft_id),
      seats(row.seats),
      asset_id(row.asset_id),
      type_id(row.type_id),
      vertiport(row.home),
      stand(row.stand),
      flights(std::make_shared<std::vector<std::string>>(row.flights)),
      energy(std::move(battery)),
      telemetry(std::make_shared<contracts::Telemetry>()),
      trail(std::make_shared<std::vector<TrailPoint>>()),
      instruction(std::make_shared<Instruction>()) {
  const models::SeatClass& cabin = models::SeatClassFor(seats);
  seat_class = cabin.seats;
  if (asset_id.empty()) asset_id = cabin.asset_id;
  label = cabin.label;
}

void Aircraft::Place(const Geodetic& place, std::optional<double> heading_deg, std::optional<double> step_s) {
  // An extrapolation of the aircraft is level unless the rate is told: a climb is in the path the engine walks and in nothing
  // else the aircraft carries.
  if (step_s && *step_s > 0.0 && placed_altitude) climb_mps = (place.altitude_m - *placed_altitude) / *step_s;
  latitude = place.latitude_deg;
  longitude = place.longitude_deg;
  altitude = place.altitude_m;
  placed_altitude = place.altitude_m;
  if (heading_deg) heading = heading_deg;
}

void Aircraft::Remember(double now_s) {
  if (!flight) return;
  std::vector<TrailPoint>& points = *trail;
  if (!points.empty()) {
    const TrailPoint& last = points.back();
    const double moved_m = foundation::geodesy::GreatCircleDistance(last.latitude, last.longitude, latitude, longitude);
    if (moved_m < kTrailStepM && now_s - last.time_s < kTrailStepS) return;
  }
  points.push_back({foundation::numeric::RoundToDigits(now_s, 1), latitude, longitude, altitude});
  if (points.size() > kTrailPoints) points.erase(points.begin(), points.end() - static_cast<std::ptrdiff_t>(kTrailPoints));
}

void Aircraft::Reset(std::shared_ptr<BatteryState> battery, double opens_s) {
  telemetry = std::make_shared<contracts::Telemetry>();
  pilot_active = failed = false;
  ground.reset();
  gate_revision = 0;
  instruction = std::make_shared<Instruction>();
  external.reset();
  phase = kParked;
  flight.reset();
  route.reset();
  index = 0;
  elapsed = 0.0;
  next_flight = completed = cancelled = 0;
  clearance.reset();
  hold.reset();
  hold_seconds = 0.0;
  hold_slot = {};
  ready_s = opens_s;
  energy = std::move(battery);
  passengers = 0;
  speed_mps = climb_mps = 0.0;
  trail = std::make_shared<std::vector<TrailPoint>>();
  trail_flight.reset();
  unloading.reset();
  departed_s.reset();
}

bool Aircraft::IsAirborne() const {
  for (const std::string_view name : kGroundPhases) {
    if (phase == name) return false;
  }
  return true;
}

std::size_t ReviewedRouteKeyHash::operator()(const ReviewedRouteKey& key) const noexcept {
  std::size_t seed = MixedHash(std::hash<std::string>{}(key.fato), std::hash<std::string>{}(key.stand));
  for (const std::array<double, 3>* const place : {&key.rejoin, &key.descent_start}) {
    for (const double value : *place) seed = MixedHash(seed, std::hash<double>{}(value));
  }
  for (const std::array<double, 3>& place : key.kept) {
    for (const double value : place) seed = MixedHash(seed, std::hash<double>{}(value));
  }
  return seed;
}

}  // namespace aerodt::engine::simulation
