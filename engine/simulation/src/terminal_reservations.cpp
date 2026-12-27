#include "aerodt/engine/simulation/terminal_reservations.hpp"

#include <algorithm>
#include <tuple>
#include <utility>

#include "aerodt/engine/simulation/pad_timeline.hpp"

namespace aerodt::engine::simulation {
namespace {

using foundation::records::Json;
using foundation::records::OrNull;
using models::TerminalSegment;

[[nodiscard]] std::vector<TerminalSegment> SegmentsOf(const Route& route, TerminalOperation operation) {
  std::vector<TerminalSegment> segments;
  for (const auto& phase : route.phases) models::AddTerminalSegments(segments, phase->stage, phase->points, operation);
  return segments;
}

}  // namespace

Json TerminalBlocker::ToRecord() const {
  Json record = conflict.ToRecord();
  auto& members = record.AsRecord();
  members.Set("flight_id", owner.flight_id);
  members.Set("operation", NameOf(owner.operation));
  members.Set("vertiport", owner.vertiport);
  members.Set("fato", OrNull(owner.fato));
  return record;
}

std::size_t TerminalReservations::Hash::operator()(const Pair& pair) const noexcept {
  return MixedHash(MixedHash(pair.route.Hash(), pair.other.Hash()),
             static_cast<std::size_t>(pair.operation) * 2 + static_cast<std::size_t>(pair.other_operation));
}

std::size_t TerminalReservations::Hash::operator()(const Question& question) const noexcept {
  const std::hash<std::string> text;
  const TerminalMovement& movement = question.movement;
  std::size_t seed = MixedHash(text(movement.flight_id), question.route.Hash());
  seed = MixedHash(seed, text(movement.vertiport));
  seed = MixedHash(seed, movement.fato ? text(*movement.fato) : 0);
  return MixedHash(seed, static_cast<std::size_t>(movement.operation) * 4 + (question.assume_mixed_separated ? 2 : 0) +
                             (question.assume_distinct_fatos_separated ? 1 : 0) + (question.departures_in_turn ? 8 : 0));
}

std::optional<TerminalConflict> TerminalReservations::Overlap(const Route& route, TerminalOperation operation,
                                                              const Route& other, TerminalOperation other_operation) const {
  if (rules.assume_mixed_separated && operation != other_operation) return std::nullopt;
  Pair pair{route.key, operation, other.key, other_operation};
  if (const auto known = geometry_.find(pair); known != geometry_.end()) return known->second;
  if (geometry_.size() >= geometry_limit) geometry_.clear();
  return geometry_
      .emplace(std::move(pair), models::FindTerminalConflict(SegmentsOf(route, operation), SegmentsOf(other, other_operation),
                                                             rules.horizontal_m, rules.vertical_m))
      .first->second;
}

std::vector<TerminalBlocker> TerminalReservations::Blockers(const TerminalMovement& movement,
                                                            const std::shared_ptr<const Route>& route) const {
  if (!rules.enabled) return {};
  Question question{movement, route->key, rules.assume_mixed_separated, rules.assume_distinct_fatos_separated,
                    rules.departures_in_turn};
  if (const auto known = answers_.find(question); known != answers_.end()) return known->second;
  std::vector<TerminalBlocker> blockers;
  for (const auto& [key, claim] : *claims_) {
    if (key.flight_id == movement.flight_id) continue;
    const bool same_port = movement.vertiport == claim->vertiport;
    const bool same_pad = same_port && movement.fato == claim->fato;
    if (same_pad && movement.operation == TerminalOperation::kArrival && key.operation == TerminalOperation::kArrival) continue;
    // Same-port distinct pads may share a nominal WP in the research layout. Dynamic traffic and real pad occupancy still
    // arbitrate.
    if (rules.assume_distinct_fatos_separated && same_port && !same_pad) continue;
    if (rules.assume_mixed_separated && movement.operation != key.operation) continue;
    const bool both_leave = movement.operation == TerminalOperation::kDeparture && key.operation == TerminalOperation::kDeparture;
    if (rules.departures_in_turn && same_port && both_leave) continue;
    if (!claim->route) throw foundation::records::MissingField("route");
    if (auto conflict = Overlap(*route, movement.operation, *claim->route, key.operation)) {
      blockers.push_back({*conflict, {key.flight_id, key.operation, claim->vertiport, claim->fato}});
    }
  }
  std::sort(blockers.begin(), blockers.end(), [](const TerminalBlocker& a, const TerminalBlocker& b) {
    return std::tie(a.owner.flight_id, a.owner.operation) < std::tie(b.owner.flight_id, b.owner.operation);
  });
  if (answers_.size() >= blockers_limit) answers_.clear();
  return answers_.emplace(std::move(question), std::move(blockers)).first->second;
}

std::vector<TerminalBlocker> TerminalReservations::Acquire(const TerminalMovement& movement,
                                                           const std::shared_ptr<const Route>& route) {
  std::vector<TerminalBlocker> blockers = Blockers(movement, route);
  if (blockers.empty()) {
    claims_->Set({movement.flight_id, movement.operation},
                 std::make_shared<TerminalClaim>(TerminalClaim{route, movement.vertiport, movement.fato}));
    answers_.clear();
  }
  return blockers;
}

bool TerminalReservations::Release(const std::string& flight_id, TerminalOperation operation) {
  const bool released = claims_->Erase({flight_id, operation});
  if (released) answers_.clear();
  return released;
}

}  // namespace aerodt::engine::simulation
