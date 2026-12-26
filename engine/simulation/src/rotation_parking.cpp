#include "aerodt/engine/simulation/rotation_parking.hpp"

#include <algorithm>
#include <cstddef>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::simulation {

namespace {

using foundation::records::MissingField;
using models::DaySchedule;
using models::FleetRow;
using models::FlightRow;
using models::PlanningExclusion;

// Where every aircraft is when the day is over.
class Closing {
 public:
  Closing(const DaySchedule& day, const StandCounts& stands) : stands_(stands) {
    for (const auto& flight : day.flights) flights_[flight->flight_id] = flight.get();
    for (const auto& aircraft : day.aircraft) {
      ++demand_[aircraft->flights.empty() ? aircraft->home : Flight(aircraft->flights.back()).destination];
    }
  }

  [[nodiscard]] const FlightRow& Flight(const std::string& flight_id) const {
    const auto found = flights_.find(flight_id);
    if (found == flights_.end()) throw MissingField(flight_id);
    return *found->second;
  }
  [[nodiscard]] std::int64_t Demand(const std::string& port) const {
    const auto found = demand_.find(port);
    return found == demand_.end() ? 0 : found->second;
  }
  // How many stands are missing, by the id of the port.
  [[nodiscard]] std::map<std::string, std::int64_t> Shortage() const {
    std::map<std::string, std::int64_t> missing;
    for (const auto& [port, count] : stands_) {
      if (Demand(port) > count) missing.emplace(port, Demand(port) - count);
    }
    return missing;
  }
  void Move(const std::string& from, const std::string& to) {
    --demand_[from];
    ++demand_[to];
  }
  [[nodiscard]] const StandCounts& Stands() const { return stands_; }

 private:
  const StandCounts& stands_;
  std::unordered_map<std::string_view, const FlightRow*> flights_;
  std::unordered_map<std::string, std::int64_t> demand_;
};

[[nodiscard]] std::int64_t Total(const std::map<std::string, std::int64_t>& shortage) {
  std::int64_t total = 0;
  for (const auto& [port, count] : shortage) total += count;
  return total;
}

// Tries last flights to leave out, always at the first port with too many aircraft.
class Exclusions {
 public:
  using Legs = std::vector<std::string>;  // what is left of the day of an aircraft

  Exclusions(const DaySchedule& day, Closing& closing) : closing_(closing) {
    for (const auto& aircraft : day.aircraft) legs_.push_back(aircraft->flights);
  }

  // Which flights, at most `limit`; nothing when that is not enough.
  [[nodiscard]] std::optional<std::vector<PlanningExclusion>> Choose(std::int64_t limit) {
    const auto shortage = closing_.Shortage();
    if (shortage.empty()) return std::vector<PlanningExclusion>();
    if (Total(shortage) > limit) return std::nullopt;
    const std::string& full = shortage.begin()->first;
    for (const auto& [flight, legs] : LastFlightsTo(full)) {
      const std::string& origin = flight->origin;
      if (!closing_.Stands().Contains(origin) || origin == full) continue;
      // Never break a rotation in the middle.
      if (legs->size() > 1 && closing_.Flight((*legs)[legs->size() - 2]).destination != origin) continue;
      PlanningExclusion exclusion{"final_stand_capacity", flight->flight_id,     flight->aircraft_id,        origin,
                                  full,                   closing_.Demand(full), closing_.Stands().At(full)};
      legs->pop_back();
      closing_.Move(full, origin);
      if (auto rest = Choose(limit - 1)) {
        rest->insert(rest->begin(), std::move(exclusion));
        return rest;
      }
      legs->push_back(flight->flight_id);
      closing_.Move(origin, full);
    }
    return std::nullopt;
  }

  [[nodiscard]] const std::vector<Legs>& Remaining() const { return legs_; }  // in the order of the aircraft

 private:
  struct Candidate {
    const FlightRow* flight;
    Legs* legs;  // it is the last one of these
  };

  // Prefer a spare stand at the origin, then an unconfirmed arrival and the latest departure within that class.
  [[nodiscard]] std::vector<Candidate> LastFlightsTo(const std::string& port) {
    std::vector<Candidate> found;
    for (Legs& legs : legs_) {
      if (legs.empty()) continue;
      const FlightRow& last = closing_.Flight(legs.back());
      if (last.destination == port) found.push_back({&last, &legs});
    }
    std::ranges::stable_sort(found, {}, [&](const Candidate& candidate) {
      const FlightRow& flight = *candidate.flight;
      const std::int64_t* const stands = closing_.Stands().Find(flight.origin);
      const bool origin_is_full = closing_.Demand(flight.origin) >= (stands ? *stands : 0);
      return std::tuple(origin_is_full, flight.resolved, -flight.off_block_s, std::string_view(flight.flight_id));
    });
    return found;
  }

  Closing& closing_;
  std::vector<Legs> legs_;
};

[[nodiscard]] std::shared_ptr<const DaySchedule> Without(const DaySchedule& day, const Exclusions& kept,
                                                         std::vector<PlanningExclusion> excluded) {
  auto plan = std::make_shared<DaySchedule>(day);
  std::erase_if(plan->flights, [&](const std::shared_ptr<FlightRow>& flight) {
    return std::ranges::find(excluded, flight->flight_id, &PlanningExclusion::flight_id) != excluded.end();
  });
  if (plan->flights.empty()) throw std::invalid_argument("도착 주기장 부족으로 편성 가능한 운항이 없습니다.");
  for (std::size_t at = 0; at < plan->aircraft.size(); ++at) {
    auto changed = std::make_shared<FleetRow>(*plan->aircraft[at]);
    changed->flights = kept.Remaining()[at];
    plan->aircraft[at] = std::move(changed);
  }
  plan->planning_exclusions = std::move(excluded);
  return plan;
}

}  // namespace

bool HasParking(const DaySchedule& day, const StandCounts& stands) { return Closing(day, stands).Shortage().empty(); }

std::shared_ptr<const DaySchedule> FitParking(std::shared_ptr<const DaySchedule> day, const StandCounts& stands) {
  Closing closing(*day, stands);
  const auto shortage = closing.Shortage();
  if (shortage.empty()) return day;
  Exclusions exclusions(*day, closing);
  for (std::int64_t size = Total(shortage); size <= kMostParkingExclusions; ++size) {
    if (auto excluded = exclusions.Choose(size)) return Without(*day, exclusions, std::move(*excluded));
  }
  std::string detail;
  for (const auto& [port, count] : shortage) detail += (detail.empty() ? "" : ", ") + port + ' ' + std::to_string(count) + "곳 부족";
  throw std::invalid_argument("최종 주기장 부족 (" + detail + "). 최대 " + std::to_string(kMostParkingExclusions) +
                              "편 제외로 해결되지 않아 계획을 변경하지 않았습니다. 기체 배치나 도착지를 조정하세요.");
}

void RequireParking(const DaySchedule& day, const StandCounts& stands) {
  const Closing closing(day, stands);
  for (const auto& [port, count] : stands) {
    if (closing.Demand(port) > count) {
      throw std::invalid_argument(port + " 주기장 " + std::to_string(count) + "곳에 " + std::to_string(closing.Demand(port)) +
                                  "대가 예정되어 있습니다. 편성을 확인하세요.");
    }
  }
}

}  // namespace aerodt::engine::simulation
