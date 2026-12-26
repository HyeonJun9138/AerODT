#pragma once

// The seat of whoever gives taxi permissions at the vertiports. The engine knows only this class: the program's own ground
// control sits here, or one written by somebody else, in C++ or in Python.
//
// One seat serves every port. It is asked by one thread at a time.
//
// When a Python object sits here, its errors arrive as foundation::records::Problem with the same text. Whoever wants to know
// of a port that has not been configured therefore asks foundation::records::IsOneOf(error, {ProblemKind::kMissingKey}), which
// is true for both.

#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/ground_operations.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::engine::contracts {

struct TaxiNode {
  std::string id;
  GroundPoint point_m;
};

struct TaxiEdge {
  std::string from;
  std::string to;
  std::optional<double> length_m;  // the distance between the nodes when it is missing or 0
  bool forward_only{};
};

// The taxiways of one deck, everything in the order of its layout. The last of several nodes with one name counts; a stand
// or pad without a node of its name is not connected.
struct TaxiGraph {
  std::vector<TaxiNode> nodes;
  std::vector<TaxiEdge> edges;
  std::vector<std::string> gate_ids;
  std::vector<std::string> fato_ids;
};

// Everything a proposal at one port depends on besides the observations it is given: which layout is configured, and the
// taxi claims held there. Equal stamps and equal observations have the same proposals, so a caller that kept the last ones
// may go on with them.
struct GroundReviewStamp {
  struct Claim {
    std::string aircraft_id;
    std::string route_id;
    double radius_m{};
    double start_m{};
    double end_m{};

    friend auto operator<=>(const Claim&, const Claim&) = default;
  };
  std::int64_t configuration{};  // how many times the port was configured
  std::vector<Claim> claims;     // sorted

  friend bool operator==(const GroundReviewStamp&, const GroundReviewStamp&) = default;
};

// What the one in the seat can do. The engine has another way for each of them.
struct GroundControlAbilities {
  bool configure_vertiport{true};
  bool propose_routes{true};
  bool review_stamp{true};
  // Whether proposals change only with the review stamp and the observations, so that a dispatch pass may keep them.
  bool steady_proposals{true};
};

class GroundControlSeat {
 public:
  virtual ~GroundControlSeat() = default;

  [[nodiscard]] virtual GroundControlAbilities Abilities() const { return {}; }
  [[nodiscard]] virtual bool IsPython() const { return false; }  // its answers need the lock of Python

  // Forgets permissions and layouts. The engine configures its ports again.
  virtual void Reset() = 0;
  // `radius_m` is the largest aircraft that will ask, `alternatives` how many routes are offered between two places.
  // Throws std::invalid_argument for values no port has.
  virtual void ConfigureVertiport(const std::string& vertiport_id, const TaxiGraph& layout, double radius_m = 7.0,
                                  int alternatives = 2) = 0;

  // The shortest taxi routes from start to goal, each with what blocks it now for everybody but `aircraft_id`. Nothing when
  // one of the places is unknown or they are not connected. A port that has not been configured is a missing key: configure
  // it and ask again.
  [[nodiscard]] virtual std::vector<std::shared_ptr<const GroundRouteProposal>> ProposeRoutes(
      const std::string& vertiport_id, const std::string& start_id, const std::string& goal_id,
      const std::optional<std::string>& aircraft_id, std::span<const GroundObservation> observations, double radius_m = 7.0,
      int limit = 2) = 0;
  // Null when it cannot say. Then ask for proposals every time.
  [[nodiscard]] virtual std::shared_ptr<const GroundReviewStamp> ReviewStamp(const std::string& vertiport_id) const = 0;

  // Every request of every port in one call, together with everybody who is on a deck. An aircraft that is neither observed
  // nor asking any more keeps its place until it is released. The answers are sorted by aircraft. Throws
  // std::invalid_argument, and has changed nothing then, when requests and observations contradict each other or a claim.
  [[nodiscard]] virtual foundation::records::OrderedMap<std::string, MovementAuthority> Authorize(
      std::span<const GroundRequest> requests, std::span<const GroundObservation> observations, double now_s) = 0;
  // The end of a taxi job. Nothing happens when the aircraft holds another route than `route_id`.
  virtual void Release(const std::string& aircraft_id, const std::optional<std::string>& route_id = std::nullopt) = 0;
};

}  // namespace aerodt::engine::contracts
