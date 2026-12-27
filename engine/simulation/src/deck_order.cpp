#include "aerodt/engine/simulation/deck_order.hpp"

#include <utility>

namespace aerodt::engine::simulation {
namespace {

constexpr double kStillAsksS = 1.5;
constexpr double kStillLeavesS = 10.0;

}  // namespace

void DeckOrder::Ask(const std::string& flight_id, double now_s, WayPtr way) {
  Request& own = requests_.try_emplace(flight_id, Request{.first_s = now_s}).first->second;
  own.last_s = now_s;
  own.way = std::move(way);
}

void DeckOrder::Finish(const std::string& flight_id) {
  requests_.erase(flight_id);
  stops_.erase(flight_id);
  ahead_.erase(flight_id);
  motions_.erase(flight_id);
  goes_first_until_s_.erase(flight_id);
  for (auto& [vertiport, port] : ports_) port.looked_s = -1.0e9;
}

void DeckOrder::Leave(const std::string& flight_id, double now_s) {
  Finish(flight_id);
  leaves_[flight_id] = now_s;
}

bool DeckOrder::GoesFirst(const std::string& flight_id, double now_s) const {
  const auto found = goes_first_until_s_.find(flight_id);
  return found != goes_first_until_s_.end() && now_s < found->second;
}

bool DeckOrder::Asks(const std::string& flight_id, double now_s) const {
  const auto found = requests_.find(flight_id);
  return found != requests_.end() && now_s - found->second.last_s <= kStillAsksS;
}

bool DeckOrder::Leaves(const std::string& flight_id, double now_s) const {
  const auto found = leaves_.find(flight_id);
  return found != leaves_.end() && now_s - found->second <= kStillLeavesS;
}

double DeckOrder::WaitedFor(const std::string& flight_id, double now_s) const {
  const auto found = requests_.find(flight_id);
  return found == requests_.end() ? 0.0 : now_s - found->second.first_s;
}

WayPtr DeckOrder::WayOf(const std::string& flight_id) const {
  const auto found = requests_.find(flight_id);
  return found == requests_.end() ? nullptr : found->second.way;
}

bool DeckOrder::Claims(const std::string& flight_id, double now_s) const {
  const auto found = requests_.find(flight_id);
  return found != requests_.end() && now_s - found->second.claimed_s <= kStillAsksS;
}

void DeckOrder::Claim(const std::string& flight_id, double now_s, double patience_s) {
  if (const auto found = requests_.find(flight_id); found != requests_.end() && now_s - found->second.first_s >= patience_s) {
    found->second.claimed_s = now_s;
  }
}

}  // namespace aerodt::engine::simulation
