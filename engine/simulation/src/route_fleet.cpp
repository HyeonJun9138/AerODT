#include "aerodt/engine/simulation/route_fleet.hpp"

#include <algorithm>
#include <tuple>

#include "aerodt/engine/simulation/route_surface.hpp"
#include "aerodt/foundation/text/refusal.hpp"

namespace aerodt::engine::simulation {

using foundation::records::Json;
using foundation::text::Refusal;

namespace {

[[nodiscard]] std::string AircraftName(std::size_t number) {
  std::string digits = std::to_string(number);
  digits.insert(0, digits.size() < 4 ? 4 - digits.size() : 0, '0');
  return "AC" + digits;
}

[[nodiscard]] std::int64_t PlacedAtFirst(const StudyAircraftType& type) {
  std::int64_t placed = 0;
  for (const auto& [vertiport, count] : type.initial) placed += count;
  return placed;
}

}  // namespace

StudyAircraftType StudyAircraftType::FromRecord(const Json& record) {
  StudyAircraftType type;
  type.id = record.At("id").AsText();
  type.name = record.At("name").AsText();
  type.count = record.At("count").AsInteger();
  for (const auto& [vertiport, count] : record.At("initial").AsRecord().Members()) type.initial[vertiport] = count.AsInteger();
  type.seats = static_cast<int>(record.At("seats").AsInteger());
  type.cruise_mps = record.At("cruise_mps").AsReal();
  type.asset_id = record.TextIf("asset_id");
  return type;
}

Json StudyAircraftType::ToRecord() const {
  Json::Record places;
  for (const auto& [vertiport, number] : initial) places.Append(vertiport, number);
  Json::Record record;
  record.Append("id", id);
  record.Append("name", name);
  record.Append("count", count);
  record.Append("initial", std::move(places));
  record.Append("seats", seats);
  record.Append("cruise_mps", cruise_mps);
  if (asset_id) record.Append("asset_id", *asset_id);
  return record;
}

std::vector<FleetPort> FleetPortsOf(const models::StudyNetwork& network) {
  std::vector<FleetPort> ports;
  for (const models::StudyVertiport& port : network.vertiports) ports.push_back({port.id, StandNames(port)});
  return ports;
}

StudyFleet::StudyFleet(const std::vector<FleetPort>& ports, const std::optional<std::vector<StudyAircraftType>>& types,
                       int seats, double cruise_mps) {
  std::int64_t room = 0;
  for (const FleetPort& port : ports) {
    Stands stands;
    for (const std::string& gate : port.stands) {
      all_stands_.push_back(std::make_unique<StudyStand>(StudyStand{port.id + ":" + gate, port.id, gate, nullptr, 0.0}));
      stands.push_back(all_stands_.back().get());
    }
    stands_.Set(port.id, std::move(stands));
  }
  for (const auto& [vertiport, stands] : stands_) room += std::ssize(stands);

  std::vector<std::shared_ptr<const StudyAircraftType>> kinds;
  if (types) {
    for (const StudyAircraftType& type : *types) kinds.push_back(std::make_shared<StudyAircraftType>(type));
  } else {
    auto cabin = std::make_shared<StudyAircraftType>();
    cabin->id = "airtaxi";
    cabin->name = "Air Taxi";
    cabin->seats = seats;
    cabin->cruise_mps = cruise_mps;
    for (const auto& [vertiport, stands] : stands_)
      if (!stands.empty()) cabin->initial[vertiport] = std::max<std::int64_t>(1, std::ssize(stands) / 2);
    cabin->count = PlacedAtFirst(*cabin);
    kinds.push_back(std::move(cabin));
  }
  std::int64_t wanted = 0;
  for (const auto& kind : kinds) wanted += kind->count;
  if (wanted > room) throw Refusal("fleet.count: more aircraft than physical stands");

  for (const auto& kind : kinds) {
    for (const auto& [vertiport, count] : kind->initial) {
      if (!stands_.Contains(vertiport)) throw Refusal("fleet.initial: unknown vertiport " + vertiport);
      for (std::int64_t i = 0; i < count; ++i) Place(kind, vertiport);
    }
  }
  for (const auto& kind : kinds) {
    for (std::int64_t left = kind->count - PlacedAtFirst(*kind); left > 0; --left) {
      // Prefer the least occupied port, keeping the input order for ties.
      const std::string* least = nullptr;
      double least_taken = 0.0;
      for (const auto& [vertiport, stands] : stands_) {
        if (stands.empty()) continue;
        const auto taken =
            std::count_if(stands.begin(), stands.end(), [](const StudyStand* stand) { return stand->aircraft != nullptr; });
        const double share = static_cast<double>(taken) / static_cast<double>(stands.size());
        if (least && !(share < least_taken)) continue;
        least = &vertiport;
        least_taken = share;
      }
      Place(kind, *least);  // there is one: they are not more than the stands
    }
  }
}

void StudyFleet::Place(const std::shared_ptr<const StudyAircraftType>& type, const std::string& vertiport) {
  StudyStand* const stand = FreeStand(vertiport);
  if (!stand) throw Refusal("fleet.initial: not enough stands at " + vertiport);
  aircraft_.push_back(
      std::make_unique<StudyAircraft>(StudyAircraft{AircraftName(aircraft_.size() + 1), type, stand, stand, 0.0, 0}));
  stand->aircraft = aircraft_.back().get();
}

StudyStand* StudyFleet::FreeStand(const std::string& vertiport) const {
  StudyStand* first = nullptr;
  for (StudyStand* const stand : stands_.At(vertiport))
    if (!stand->aircraft && (!first || stand->free_s < first->free_s)) first = stand;
  return first;
}

std::vector<StudyStand*> StudyFleet::FreeStands(const std::string& vertiport) const {
  std::vector<StudyStand*> free;
  for (StudyStand* const stand : stands_.At(vertiport))
    if (!stand->aircraft) free.push_back(stand);
  std::stable_sort(free.begin(), free.end(), [](const auto* a, const auto* b) { return a->free_s < b->free_s; });
  return free;
}

std::vector<StudyAircraft*> StudyFleet::Candidates(const std::string& vertiport) const {
  std::vector<StudyAircraft*> aircraft;
  for (StudyStand* const stand : stands_.At(vertiport))
    if (stand->aircraft) aircraft.push_back(stand->aircraft);
  std::stable_sort(aircraft.begin(), aircraft.end(),
                   [](const auto* a, const auto* b) { return std::tie(a->ready_s, a->id) < std::tie(b->ready_s, b->id); });
  return aircraft;
}

void StudyFleet::Dispatch(std::span<const StudyMove> moves, double turnaround_s) {
  // Release both origins before assigning destinations in a reciprocal exchange.
  for (const StudyMove& move : moves) {
    if (!move.aircraft->stand) continue;  // taken out before
    move.aircraft->stand->aircraft = nullptr;
    move.aircraft->stand->free_s = move.stand_release_s;
  }
  for (const StudyMove& move : moves) {
    move.aircraft->stand = move.stand;
    move.stand->aircraft = move.aircraft;
    move.aircraft->ready_s = move.at_stand_s + turnaround_s;
    ++move.aircraft->flights;
  }
}

Json StudyFleet::ToRecord() const {
  Json::List records;
  for (const auto& aircraft : aircraft_) {
    const StudyStand* const stand = aircraft->stand;
    records.push_back(Json::Object({{"id", aircraft->id},
                                    {"type_id", aircraft->type->id},
                                    {"type_name", aircraft->type->name},
                                    {"seats", aircraft->type->seats},
                                    {"cruise_mps", aircraft->type->cruise_mps},
                                    {"initial_vertiport", aircraft->initial_stand->vertiport},
                                    {"initial_stand", aircraft->initial_stand->id},
                                    {"final_vertiport", stand ? Json(stand->vertiport) : Json()},
                                    {"final_stand", stand ? Json(stand->id) : Json()},
                                    {"flights", aircraft->flights}}));
  }
  return records;
}

}  // namespace aerodt::engine::simulation
