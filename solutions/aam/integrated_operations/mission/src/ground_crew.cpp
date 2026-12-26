#include "aerodt/solutions/aam/mission/ground_crew.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <initializer_list>
#include <iterator>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/vertiport_layout.hpp"
#include "ground_crew_walks.hpp"

namespace aerodt::solutions::aam::mission {

using engine::simulation::ChargeState;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using models::CrewRole;
using models::DeckAxes;
using models::DeckPoint;

namespace {

constexpr std::size_t kMostKept = 4096;  // starts and walks

constexpr std::string_view kStair = "stair";
constexpr std::string_view kMarshaller = "marshaller";
constexpr std::string_view kCharger = "charger";

[[nodiscard]] CrewRole RoleOf(std::string_view name) {
  return name == kStair ? CrewRole::kStair : name == kMarshaller ? CrewRole::kMarshaller : CrewRole::kCharger;
}

[[nodiscard]] DeckAxes AxesOf(const CrewDeck& deck) { return DeckAxes(*deck.boarding->frame); }

[[nodiscard]] std::optional<models::CrewStation> StationAt(const CrewDeck* deck, const std::string& stand, std::string_view role) {
  return deck ? models::StationOf(*deck->boarding, stand, RoleOf(role)) : std::nullopt;
}

[[nodiscard]] const models::DeckPlace* GateOf(const CrewDeck& deck, const std::string& stand) {
  const auto& gates = deck.ground->gates;
  const auto gate = std::find_if(gates.begin(), gates.end(), [&](const models::DeckPlace& place) { return *place.id == stand; });
  return gate == gates.end() ? nullptr : &*gate;
}

// The middle of a stand, as every stored place is rounded.
[[nodiscard]] LonLat PlaceOf(const CrewDeck& deck, const models::DeckPlace& gate) {
  const auto place = models::LocalToGlobal(*deck.boarding->frame, gate.center->east_m, gate.center->north_m);
  return {place.longitude_deg, place.latitude_deg};
}

void Append(std::vector<CrewSegment>& segments, std::vector<CrewSegment> more) {
  std::move(more.begin(), more.end(), std::back_inserter(segments));
}

}  // namespace

StandingAircraft StandingOn(CrewDay& day, const CrewDeck& deck) {
  StandingAircraft standing;
  const DeckAxes axes = AxesOf(deck);
  for (const CrewAircraft& other : day.Fleet()) {
    // Parked, or held on its stand for boarding before it taxis (gate_out), or waiting on the deck.
    const bool on_deck = other.vertiport == deck.vertiport_id ||
                         (other.phase == "gate_out" && other.flight && other.flight->origin == deck.vertiport_id);
    if (other.airborne || !on_deck || other.speed_mps > 0.05 ||
        (other.phase != "parked" && other.phase != "gate_out" && other.phase != "gate_in")) {
      continue;
    }
    // The key below rounds positions for the walks that are kept. The footprint itself follows even a sub-centimetre change
    // on the stand.
    std::vector<models::DeckRing> rings = models::ParkedRings(axes, day.DoorOf(other.asset_id), other.place, other.heading_deg);
    std::move(rings.begin(), rings.end(), std::back_inserter(standing.rings));
    standing.key.emplace_back(other.aircraft_id, RoundToDigits(other.place.longitude_deg, 7), RoundToDigits(other.place.latitude_deg, 7),
                              RoundToDigits(other.heading_deg, 1));
  }
  std::sort(standing.key.begin(), standing.key.end());
  return standing;
}

// When the aircraft's present phase began, fixed the first time it is seen: the engine works out a taxi's elapsed time from
// the distance run, so `now - elapsed` wanders by a fraction of a second between answers.
double GroundCrew::StartOf(const CrewAircraft& aircraft, double now_s) {
  auto key = std::make_tuple(aircraft.aircraft_id, aircraft.phase, aircraft.flight ? aircraft.flight->flight_id : std::nullopt);
  const auto known = starts_.find(key);
  if (known != starts_.end()) return known->second;
  if (starts_.size() > kMostKept) starts_.clear();
  return starts_.emplace(std::move(key), RoundToDigits(now_s - aircraft.elapsed_s, 2)).first->second;
}

// ------------------------------------------------------------------------------------------------- the walks

// A member of the crew's walk between their spot in the lounge and a place on the deck.
GroundCrew::Path GroundCrew::Way(const CrewDeck& deck, const std::string& stand, CrewRole role, const DeckPoint& target,
                                 const StandingAircraft* standing, bool reverse) {
  WayKey key{deck.vertiport_id, stand, role, RoundToDigits(target.x_m, 2), RoundToDigits(target.y_m, 2),
             standing ? standing->key : StandingAircraft::Key{}, reverse};
  if (const auto known = ways_.find(key); known != ways_.end()) return known->second;
  const DeckAxes axes = AxesOf(deck);
  const auto station = models::StationOf(*deck.boarding, stand, role);
  std::vector<DeckPoint> points;
  if (station) {
    points = models::CrewWay(*station, target, models::ObstaclesOf(*deck.boarding),
                             standing ? std::span<const models::DeckRing>(standing->rings) : std::span<const models::DeckRing>());
  }
  if (reverse) std::reverse(points.begin(), points.end());
  auto found = std::make_shared<const std::vector<LonLat>>(axes.ToLonLat(points));
  if (ways_.size() + walks_.size() > kMostKept) {
    ways_.clear();
    walks_.clear();
  }
  ways_.emplace(std::move(key), found);
  return found;
}

GroundCrew::Path GroundCrew::Walk(const CrewDeck& deck, const DeckPoint& start, const DeckPoint& end, const StandingAircraft& standing) {
  WalkKey key{deck.layout_id, RoundToDigits(start.x_m, 2), RoundToDigits(start.y_m, 2), RoundToDigits(end.x_m, 2),
              RoundToDigits(end.y_m, 2), standing.key};
  if (const auto known = walks_.find(key); known != walks_.end()) return known->second;
  const std::vector<DeckPoint> points = models::FindWalk(start, end, models::ObstaclesOf(*deck.boarding), standing.rings);
  auto found = std::make_shared<const std::vector<LonLat>>(AxesOf(deck).ToLonLat(points));
  walks_.emplace(std::move(key), found);
  return found;
}

// -------------------------------------------------------------------------------------------------- the jobs

std::optional<GroundCrew::Job> GroundCrew::Marshal(CrewDay& day, const CrewAircraft& aircraft, const CrewDeck& deck,
                                                   const std::string& stand, double now_s, const Standing& standing) {
  const models::DeckPlace* const gate = GateOf(deck, stand);
  if (!gate) return std::nullopt;
  const double radius = MaxOf(day.GroundRadiusM(aircraft), deck.ground->vehicle_d_m / 2);
  const auto post = MarshallerPost(*deck.ground, *deck.boarding, *gate, radius);
  if (!post) return std::nullopt;  // no safe place on this deck: nobody stands in traffic
  const DeckAxes axes = AxesOf(deck);
  const DeckPoint target = axes.ToDeck(*post);
  const LonLat place = axes.ToLonLat(target);
  for (const CrewAircraft& other : day.Fleet()) {  // another aircraft (manual taxi too) standing on the post
    if (&other == &aircraft || other.airborne || (other.vertiport && *other.vertiport != deck.vertiport_id)) continue;
    if (crew_walks::Metres(place, other.place) < MaxOf(radius, day.GroundRadiusM(other)) + 2) return std::nullopt;
  }
  const double t0 = StartOf(aircraft, now_s);
  const Path path = Way(deck, stand, CrewRole::kMarshaller, target, standing.get());
  if (path->empty()) return std::nullopt;
  CrewSegment out = crew_walks::Moving("out", t0, *path, models::kCrewMps);
  const bool near = crew_walks::Metres(aircraft.place, PlaceOf(deck, *gate)) <= kMarshalRangeM;
  const bool signalling = near && (aircraft.speed_mps > 0.1 || aircraft.waits_on_ground);
  const LonLat at = out.path.back();
  Job job;
  job.segments.push_back(std::move(out));
  job.segments.push_back(crew_walks::Standing(signalling ? "signal" : "idle", *job.segments.front().t1_s, std::nullopt, at,
                                              crew_walks::Bearing(at, aircraft.place)));
  job.aircraft_id = aircraft.aircraft_id;
  if (aircraft.flight) job.flight_id = aircraft.flight->flight_id;
  job.standing = standing;
  return job;
}

std::optional<GroundCrew::Job> GroundCrew::ChargeJob(CrewDay& day, const CrewAircraft& aircraft, const CrewDeckPtr& deck, double now_s,
                                                     const Standing& standing, const Job* held) {
  const auto socket = day.ConnectionOf(aircraft);
  if (!socket) return std::nullopt;
  const auto& chargers = deck->ground->chargers;
  const auto charger = std::find_if(chargers.begin(), chargers.end(),
                                    [&](const models::DeckPlace& place) { return *place.id == socket->charger_id; });
  if (charger == chargers.end()) throw foundation::records::MissingField(socket->charger_id);
  const std::string& stand = *aircraft.stand;
  const DeckAxes axes = AxesOf(*deck);
  const models::DeckObstacles obstacles = models::ObstaclesOf(*deck->boarding);
  // Where the hand stands at the cabinet: in front of its face toward the stand, clear of its box.
  const DeckPoint centre = axes.ToDeck(*charger->center);
  const DeckPoint aircraft_at = axes.FromLonLat(aircraft.place);
  DeckPoint toward{aircraft_at.x_m - centre.x_m, aircraft_at.y_m - centre.y_m};
  const double away = Hypot(toward.x_m, toward.y_m);
  const double length = away != 0.0 ? away : 1.0;
  toward = {toward.x_m / length, toward.y_m / length};
  const DeckPoint cabinet = models::ClearOf(centre, toward, obstacles.boxes, {});
  // Where the hand stands to plug in: beside the port on the cabinet's side, outside the aircraft.
  const double heading = Radians(aircraft.heading_deg);
  const DeckPoint forward = axes.ToDeck(models::EastNorth{std::sin(heading), std::cos(heading)});
  const DeckPoint right{forward.y_m, -forward.x_m};
  const DeckPoint outlet = axes.FromLonLat({socket->longitude_deg, socket->latitude_deg});
  const double beside_right = foundation::numeric::Sum({(outlet.x_m - aircraft_at.x_m) * right.x_m, (outlet.y_m - aircraft_at.y_m) * right.y_m});
  const double side = beside_right >= 0 ? 1.0 : -1.0;
  const DeckPoint outward{right.x_m * side, right.y_m * side};
  const DeckPoint port{aircraft_at.x_m + forward.x_m * socket->port_forward_m + outward.x_m * socket->port_right_m,
                       aircraft_at.y_m + forward.y_m * socket->port_forward_m + outward.y_m * socket->port_right_m};
  // The rings already include walking clearance. Stand at their edge to reach the inlet.
  const double approach = day.WorkerForwardM(aircraft.asset_id);
  const DeckPoint beside{port.x_m + forward.x_m * approach + outward.x_m * .4, port.y_m + forward.y_m * approach + outward.y_m * .4};
  const DeckPoint plug = models::ClearOf(beside, outward, obstacles.boxes, standing->rings, 4.0, 0.0);
  const LonLat port_at = axes.ToLonLat(port);
  const LonLat plug_at = axes.ToLonLat(plug);
  const double face_port = crew_walks::Bearing(plug_at, port_at);
  const Path out_way = Way(*deck, stand, CrewRole::kCharger, cabinet, standing.get());
  const Path cable_way = Walk(*deck, cabinet, plug, *standing);
  const Path back_way = Way(*deck, stand, CrewRole::kCharger, plug, standing.get(), true);
  if (out_way->empty() || cable_way->empty() || back_way->empty()) return std::nullopt;
  const double cable_s = crew_walks::LengthOf(*cable_way) / kCableMps;
  const double out_s = crew_walks::LengthOf(*out_way) / models::kCrewMps;
  const Parking parking{aircraft.aircraft_id, *aircraft.parked_at_s};
  double eligible = *aircraft.parked_at_s + aircraft.connect_delay_s;
  if (aircraft.unloading) eligible = MaxOf(eligible, aircraft.unloading->from_s + aircraft.unloading->duration_s);
  if (held && held->charge && held->charge->parking == parking) {
    // Clearing the unloading schedule must not move an already announced job into the past.
    eligible = MaxOf(eligible, held->charge->eligible_s);
  }
  const double begin = eligible - cable_s - out_s;
  Job job;
  job.segments = {crew_walks::Moving("out", begin, *out_way, models::kCrewMps),
                  crew_walks::Moving("walk", begin + out_s, *cable_way, kCableMps, true),
                  crew_walks::Standing("plug", eligible, eligible + kPlugS, plug_at, face_port),
                  crew_walks::Moving("back", eligible + kPlugS, *back_way, models::kCrewMps)};
  job.aircraft_id = aircraft.aircraft_id;
  const bool complete = aircraft.charge_state == ChargeState::kComplete;
  job.charge = Charge{parking, eligible,
                      {{socket->longitude_deg, socket->latitude_deg}, port_at, *socket, aircraft.charge_state},
                      !complete,
                      {deck, stand, plug_at, cabinet, plug, face_port, standing}};
  if (complete) {
    const auto [seen, first] = completed_.try_emplace(parking, now_s);
    if (seen->second > now_s) seen->second = now_s;
    Append(job.segments, Unplug(job.charge->plug, MaxOf(seen->second, *job.segments.back().t1_s)));
  }
  return job;
}

// Charged (or leaving): out again to the port, unplug, the cable back to the cabinet, back in.
std::vector<CrewSegment> GroundCrew::Unplug(const Plug& plug, double from_s) {
  const Path to_port = Way(*plug.deck, plug.stand, CrewRole::kCharger, plug.plug, plug.standing.get());
  const Path from_cabinet = Walk(*plug.deck, plug.cabinet, plug.plug, *plug.standing);
  const Path to_lounge = Way(*plug.deck, plug.stand, CrewRole::kCharger, plug.cabinet, plug.standing.get(), true);
  if (to_port->empty() || from_cabinet->empty() || to_lounge->empty()) return {};
  CrewSegment go = crew_walks::Moving("return", from_s, *to_port, models::kCrewMps);
  CrewSegment unplug = crew_walks::Standing("unplug", *go.t1_s, *go.t1_s + kPlugS, plug.plug_at, plug.face_port_deg);
  CrewSegment stow = crew_walks::Moving("stow", *unplug.t1_s, {from_cabinet->rbegin(), from_cabinet->rend()}, kCableMps, true);
  CrewSegment home = crew_walks::Moving("home", *stow.t1_s, *to_lounge, models::kCrewMps);
  return {std::move(go), std::move(unplug), std::move(stow), std::move(home)};
}

// ----------------------------------------------------------------------------------------------------- the deck

// What each member of the crew is doing, from what every aircraft is doing now.
GroundCrew::Jobs GroundCrew::JobsOf(CrewDay& day, double now_s) {
  Jobs jobs;
  std::map<std::string, Standing> standing_by_deck;
  const auto standing_on = [&](const CrewDeck& deck) -> const Standing& {
    Standing& standing = standing_by_deck[deck.vertiport_id];
    if (!standing) standing = std::make_shared<const StandingAircraft>(StandingOn(day, deck));
    return standing;
  };
  const auto stair_job = [&jobs](const CrewAircraft& aircraft, const std::string& vertiport, const std::string& stand,
                                 std::vector<CrewSegment> segments, Standing standing = nullptr) {
    if (segments.empty()) return;
    Job job;
    job.segments = std::move(segments);
    job.aircraft_id = aircraft.aircraft_id;
    job.standing = std::move(standing);
    jobs.insert_or_assign({vertiport, stand, kStair}, std::move(job));
  };
  for (const CrewAircraft& aircraft : day.Fleet()) {
    if ((aircraft.phase == "gate_out" || aircraft.phase == "gate_in") && aircraft.flight) {
      const bool departing = aircraft.phase == "gate_out";
      const std::string& vertiport = departing ? aircraft.flight->origin : aircraft.flight->destination;
      const std::optional<std::string>& stand =
          departing ? aircraft.stand
                    : aircraft.cleared_stand && !aircraft.cleared_stand->empty() ? aircraft.cleared_stand : aircraft.flight->arrival_stand;
      const CrewDeckPtr deck = vertiport.empty() ? nullptr : day.DeckAt(vertiport);
      if (!stand || !StationAt(deck.get(), *stand, kMarshaller)) continue;
      const Standing& standing = standing_on(*deck);
      if (auto marshal = Marshal(day, aircraft, *deck, *stand, now_s, standing)) {
        jobs.insert_or_assign({vertiport, *stand, kMarshaller}, std::move(*marshal));
      }
      const double t0 = StartOf(aircraft, now_s);
      if (!aircraft.has_passengers) continue;
      if (departing && aircraft.boarding) {
        stair_job(aircraft, vertiport, *stand, crew_walks::StairSegments(*aircraft.boarding, t0));
      } else if (!departing && aircraft.alighting) {
        if (const models::DeckPlace* const gate = GateOf(*deck, *stand)) {
          stair_job(aircraft, vertiport, *stand, crew_walks::StairWait(*aircraft.alighting, t0, PlaceOf(*deck, *gate)), standing);
        }
      }
      continue;
    }
    if (aircraft.phase != "parked" || !aircraft.vertiport || !aircraft.stand || aircraft.stand->empty()) continue;
    const std::string& vertiport = *aircraft.vertiport;
    const std::string& stand = *aircraft.stand;
    const CrewDeckPtr deck = day.DeckAt(vertiport);
    if (!StationAt(deck.get(), stand, kCharger)) continue;
    if (aircraft.unloading && aircraft.unloading->stair) {
      stair_job(aircraft, vertiport, stand, crew_walks::StairSegments(*aircraft.unloading->stair, aircraft.unloading->from_s));
    }
    const ChargeState state = aircraft.charge_state;
    if (aircraft.parked_at_s && (state == ChargeState::kConnecting || state == ChargeState::kCharging || state == ChargeState::kComplete)) {
      const StandKey key{vertiport, stand, kCharger};
      const auto held = memory_.find(key);
      auto job = ChargeJob(day, aircraft, deck, now_s, standing_on(*deck), held == memory_.end() ? nullptr : &held->second);
      if (job) jobs.insert_or_assign(key, std::move(*job));
    }
  }
  return jobs;
}

// A job that has just stopped being one: whatever was open-ended ends now, followed by the walk back in (and, for a charging
// hand whose cable is still in, unplugging it first).
std::vector<CrewSegment> GroundCrew::Finish(const Job& held) {
  std::vector<CrewSegment> segments = held.segments;
  CrewSegment& last = segments.back();
  if (held.charge && held.charge->plugged) {
    Append(segments, Unplug(held.charge->plug, MaxOf(held.seen_s, last.t1_s.value_or(held.seen_s))));
    return segments;
  }
  if (!last.t1_s) {
    const double end = RoundToDigits(MaxOf(held.seen_s, last.t0_s), 2);
    last.t1_s = end;
    if (held.home && !held.home->empty()) segments.push_back(crew_walks::Moving("home", end, *held.home, models::kCrewMps));
  }
  return segments;
}

std::vector<CrewRow> GroundCrew::Rows(CrewDay& day, double now_s) {
  if (clock_s_ && now_s < *clock_s_ - 1.0) {  // the day was moved back: start again
    memory_.clear();
    completed_.clear();
    starts_.clear();
  }
  clock_s_ = now_s;
  Jobs jobs = JobsOf(day, now_s);
  std::vector<StandKey> keys;
  for (const auto& entry : jobs) keys.push_back(entry.first);
  for (const auto& entry : memory_) {
    if (!jobs.contains(entry.first)) keys.push_back(entry.first);
  }
  std::sort(keys.begin(), keys.end());
  std::vector<CrewRow> rows;
  for (const StandKey& key : keys) {
    const auto& [vertiport, stand, role] = key;
    const CrewDeckPtr deck = day.DeckAt(vertiport);
    const auto station = StationAt(deck.get(), stand, role);
    if (!station) {
      memory_.erase(key);
      continue;
    }
    const DeckAxes axes = AxesOf(*deck);
    if (const auto found = jobs.find(key); found != jobs.end()) {
      Job& job = found->second;
      job.seen_s = now_s;
      if (!job.segments.back().t1_s) {  // open-ended: the way back in from where they stand
        job.home = Way(*deck, stand, RoleOf(role), axes.FromLonLat(job.segments.back().path.back()), job.standing.get(), true);
      }
      memory_.insert_or_assign(key, std::move(job));
    }
    Job& job = memory_.at(key);
    if (!jobs.contains(key)) {
      if (!job.finished) job.finished = Finish(job);
      const std::optional<double>& end = job.finished->back().t1_s;
      if (end && *end < now_s - kCrewKeepS) {
        memory_.erase(key);
        continue;
      }
    }
    // The whole job, finished parts too (a few segments): the display may first hear of it after its walk out is over, and
    // still has to draw that walk rather than put them at its end.
    CrewRow row;
    row.role = role;
    row.vertiport_id = vertiport;
    row.stand = stand;
    row.spot = crew_walks::Rounded(axes.ToLonLat(station->spot));
    row.heading_deg = station->bearing_deg;
    row.deck_m = RoundToDigits(day.DeckHeightM(vertiport), 2);
    row.segments = job.finished ? *job.finished : job.segments;
    row.aircraft_id = job.aircraft_id;
    row.flight_id = job.flight_id;
    if (job.charge) row.charging = job.charge->shown;
    rows.push_back(std::move(row));
  }
  return rows;
}

const CrewStations& GroundCrew::Stations(CrewDay& day) {
  auto decks = day.Decks();
  std::vector<std::pair<std::string, std::uintptr_t>> sorted = decks;
  std::sort(sorted.begin(), sorted.end());
  if (stations_of_ == sorted) return stations_;
  CrewStations stations;
  for (const auto& entry : decks) {
    const std::string& vertiport = entry.first;
    const CrewDeckPtr deck = day.DeckAt(vertiport);
    if (!deck) continue;
    CrewStands stands;
    for (const auto& point : deck->boarding->boarding_points) {
      if (!point.gate) continue;
      const auto first = StationAt(deck.get(), *point.gate, kStair);
      const auto second = StationAt(deck.get(), *point.gate, kMarshaller);
      if (!first || !second) continue;
      const DeckAxes axes = AxesOf(*deck);
      const LonLat a = axes.ToLonLat(first->spot);
      const LonLat b = axes.ToLonLat(second->spot);
      stands.stands.Set(*point.gate, CrewStand{crew_walks::Rounded(a),
                                               {RoundToDigits(b.longitude_deg - a.longitude_deg, 9), RoundToDigits(b.latitude_deg - a.latitude_deg, 9)},
                                               first->bearing_deg});
    }
    if (stands.stands.empty()) continue;
    stands.deck_m = RoundToDigits(day.DeckHeightM(vertiport), 2);
    stations.Set(vertiport, std::move(stands));
  }
  stations_ = std::move(stations);
  stations_of_ = std::move(sorted);
  return stations_;
}

// --------------------------------------------------------------------------------------------------- the records

namespace {

using foundation::records::Json;
using foundation::records::OrNull;

[[nodiscard]] Json PairOf(const LonLat& place) { return Json::List{Json(place.longitude_deg), Json(place.latitude_deg)}; }

}  // namespace

Json CrewSegment::ToRecord() const {
  Json::Record record;
  record.Append("action", action);
  record.Append("t0", t0_s);
  record.Append("t1", OrNull(t1_s));
  Json::List places;
  for (const LonLat& place : path) places.push_back(PairOf(place));
  record.Append("path", std::move(places));
  record.Append("d", Json::List(marks_m.begin(), marks_m.end()));
  if (cable) record.Append("cable", *cable);
  if (heading_deg) record.Append("heading", *heading_deg);
  return Json(std::move(record));
}

Json CrewRow::ToRecord() const {
  Json::Record record;
  record.Append("role", role);
  record.Append("vertiport", vertiport_id);
  record.Append("stand", stand);
  record.Append("owner", std::string(role) + ":" + vertiport_id + ":" + stand);
  record.Append("spot", PairOf(spot));
  record.Append("heading", heading_deg);
  record.Append("deck_m", deck_m);
  Json::List timeline;
  for (const CrewSegment& segment : segments) timeline.push_back(segment.ToRecord());
  record.Append("segments", std::move(timeline));
  record.Append("aircraft_id", aircraft_id);
  if (flight_id) record.Append("flight_id", *flight_id);
  if (charging) {
    record.Append("cabinet", PairOf(charging->cabinet));
    record.Append("port", PairOf(charging->port));
    record.Append("connection", charging->connection.ToRecord());
    record.Append("charger_id", charging->connection.charger_id);
    record.Append("state", NameOf(charging->state));
  }
  return Json(std::move(record));
}

Json ToRecord(const CrewStations& stations) {
  Json::Record record;
  for (const auto& [vertiport, deck] : stations) {
    Json::Record stands;
    for (const auto& [stand, place] : deck.stands) {
      stands.Append(stand, Json::List{Json(place.first.longitude_deg), Json(place.first.latitude_deg), Json(place.step.longitude_deg),
                                      Json(place.step.latitude_deg), Json(place.bearing_deg)});
    }
    record.Append(vertiport, Json::Object({{"deck_m", deck.deck_m}, {"stands", Json(std::move(stands))}}));
  }
  return Json(std::move(record));
}

}  // namespace aerodt::solutions::aam::mission
