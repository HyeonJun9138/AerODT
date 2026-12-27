#pragma once

// Observed terminal movements reserve intersecting route volumes.
//
// This is deliberately conservative, independent of ETA. Following arrivals on the same FATO remain under PSU headway/final
// occupancy checks. Other intersecting movements wait until the owner is observed outside its terminal movement.

#include <cstddef>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/simulation/mission_phases.hpp"
#include "aerodt/engine/simulation/route_key.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/foundation/records/part_ptr.hpp"
#include "aerodt/models/terminal_paths.hpp"

namespace aerodt::engine::simulation {

using models::TerminalConflict;
using models::TerminalOperation;

// How close two terminal movements may come, and what a study takes for granted. The three switches may change during a
// run. The two distances may not: what was found for a pair of routes is kept and does not follow them.
struct TerminalRules {
  double horizontal_m{};
  double vertical_m{};
  // Switched off, the movements are still claimed and released - the geometry stays available to whatever else reads it - but
  // nothing is held for crossing a volume somebody else has spoken for. Pads, headway and stand egress go on deciding; only
  // this one reason stops.
  bool enabled{true};
  // Research assumptions: a separation in flight that is assumed, not computed here. Pad and ground checks stay.
  bool assume_mixed_separated{false};           // an arrival and a departure keep right of each other
  bool assume_distinct_fatos_separated{false};  // movements at different pads of one vertiport
  bool departures_in_turn{false};               // turns keep the departures of one vertiport apart, no assumption
};

// One flight leaving or reaching one pad.
struct TerminalMovement {
  std::string flight_id;
  TerminalOperation operation{};
  std::string vertiport;
  std::optional<std::string> fato;

  friend bool operator==(const TerminalMovement&, const TerminalMovement&) = default;
};

// Another flight's claim that a movement would cross.
struct TerminalBlocker {
  TerminalConflict conflict;
  TerminalMovement owner;

  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const TerminalBlocker&, const TerminalBlocker&) = default;
};

struct TerminalClaimKey {
  std::string flight_id;
  TerminalOperation operation{};

  friend bool operator==(const TerminalClaimKey&, const TerminalClaimKey&) = default;
};

struct TerminalClaim {
  foundation::records::PartPtr<const Route> route;
  std::string vertiport;
  std::optional<std::string> fato;
};

}  // namespace aerodt::engine::simulation

template <>
struct std::hash<aerodt::engine::simulation::TerminalClaimKey> {
  std::size_t operator()(const aerodt::engine::simulation::TerminalClaimKey& key) const noexcept {
    return std::hash<std::string>{}(key.flight_id) * 2 + static_cast<std::size_t>(key.operation);
  }
};

namespace aerodt::engine::simulation {

class TerminalReservations {
 public:
  using Claims = foundation::records::OrderedMap<TerminalClaimKey, std::shared_ptr<TerminalClaim>>;

  explicit TerminalReservations(const TerminalRules& given) : rules(given) {}
  virtual ~TerminalReservations() = default;
  [[nodiscard]] virtual bool IsPython() const { return false; }  // some of its answers need the lock of Python
  TerminalReservations(const TerminalReservations&) = delete;
  TerminalReservations& operator=(const TerminalReservations&) = delete;

  // Whose claims this movement would cross on this route, by flight and operation; nobody while the check is switched off.
  [[nodiscard]] virtual std::vector<TerminalBlocker> Blockers(const TerminalMovement& movement,
                                                              const std::shared_ptr<const Route>& route) const;
  // Where two movements come too close, whoever flies them, also while the check is switched off. The one that wants to begin
  // comes first: asked the other way round the answer may name another place.
  [[nodiscard]] std::optional<TerminalConflict> Overlap(const Route& route, TerminalOperation operation, const Route& other,
                                                        TerminalOperation other_operation) const;
  // Claims the volume of the route if nobody is in the way, and says who is. A flight that has it already takes the new route.
  virtual std::vector<TerminalBlocker> Acquire(const TerminalMovement& movement, const std::shared_ptr<const Route>& route);
  // False when there was no such claim.
  bool Release(const std::string& flight_id, TerminalOperation operation);
  [[nodiscard]] const Claims& claims() const { return *claims_; }  // in the order they were made

  TerminalRules rules;
  // How many answers and pairs of routes are remembered before starting over.
  std::size_t blockers_limit{4096};
  std::size_t geometry_limit{8192};

 protected:
  // Written by Acquire and Release, who also forget the answers read from it.
  const std::shared_ptr<Claims> claims_ = std::make_shared<Claims>();

 private:
  // Routes with the same key are the same way through the terminal: what was found for one holds for all of them, also for a
  // route that was built again around another gate or a waiting bay.
  struct Pair {
    RouteKey route;
    TerminalOperation operation;
    RouteKey other;
    TerminalOperation other_operation;
    friend bool operator==(const Pair&, const Pair&) = default;
  };
  struct Question {
    TerminalMovement movement;
    RouteKey route;
    bool assume_mixed_separated;
    bool assume_distinct_fatos_separated;
    bool departures_in_turn;
    friend bool operator==(const Question&, const Question&) = default;
  };
  struct Hash {
    std::size_t operator()(const Pair& pair) const noexcept;
    std::size_t operator()(const Question& question) const noexcept;
  };

  mutable std::unordered_map<Pair, std::optional<TerminalConflict>, Hash> geometry_;
  mutable std::unordered_map<Question, std::vector<TerminalBlocker>, Hash> answers_;
};

}  // namespace aerodt::engine::simulation
