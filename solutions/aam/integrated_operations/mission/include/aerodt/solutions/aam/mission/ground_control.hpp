#pragma once

// Central, deterministic ground permissions; never an aircraft motion owner.
//
// Each call reads a complete same-tick local-metre observation batch. Claims protect a swept route prefix, not a guessed
// future position. Their lower bound advances only from the caller's actual route progress. Missing claim owners stay
// protected until observed again or explicitly released by lifecycle handling.

#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/contracts/ground_control_seat.hpp"
#include "aerodt/models/ground_routes.hpp"

namespace aerodt::solutions::aam::mission {

// The stretch of its taxi route an aircraft holds: nobody else gets a permission that comes too close to it. Never changed,
// the next decision makes another one.
struct GroundClaim {
  std::string aircraft_id;
  std::string vertiport_id;
  std::string route_id;
  models::RouteGeometryPtr geometry;
  double radius_m{};
  double start_m{};
  double end_m{};
  std::int64_t sequence{};  // who was granted earlier
  bool entered{};           // the aircraft has moved on it since it was granted
};

// Issue safe prefixes; the existing ground executor integrates movement.
//
// Callers retain aircraft state and enforce braking, route version and clock coherence. A finite stop point is not permission
// to teleport to that point. A blocked physical layout remains blocked, without timeout-based escape.
class VertiportGroundControl final : public engine::contracts::GroundControlSeat {
 public:
  using ReviewStampPtr = std::shared_ptr<const engine::contracts::GroundReviewStamp>;
  using Proposals = std::vector<std::shared_ptr<const engine::contracts::GroundRouteProposal>>;
  using Authorities = foundation::records::OrderedMap<std::string, engine::contracts::MovementAuthority>;
  using Claims = foundation::records::OrderedMap<std::string, std::shared_ptr<const GroundClaim>>;

  VertiportGroundControl();
  ~VertiportGroundControl() override;

  void Reset() override;
  // The vertiport, rather than the simulation engine, derives its shortest and next-shortest alternatives and later attaches
  // live occupancy facts when it proposes a route.
  void ConfigureVertiport(const std::string& vertiport_id, const engine::contracts::TaxiGraph& layout, double radius_m = 7.0,
                          int alternatives = 2) override;
  // Registers possible taxi paths for a port without a graph, before anything is granted there. These paths identify potential
  // conflict zones, not occupied corridors. Opposite directions of an identical path share one static geometry. Radius is
  // the maximum admitted aircraft envelope for this port. Larger requests are rejected, while larger observations remain
  // real obstacles.
  void ConfigureRoutes(const std::string& vertiport_id, std::span<const std::vector<models::GroundPoint>> paths_m,
                       double radius_m = 7.0);
  // A proposal is for PSU comparison, not movement permission. The later Authorize call remains the only route-bound taxi
  // authority.
  [[nodiscard]] Proposals ProposeRoutes(const std::string& vertiport_id, const std::string& start_id, const std::string& goal_id,
                                        const std::optional<std::string>& aircraft_id,
                                        std::span<const engine::contracts::GroundObservation> observations,
                                        double radius_m = 7.0, int limit = 2) override;
  // As long as nothing of a port has changed it is the same object.
  [[nodiscard]] ReviewStampPtr ReviewStamp(const std::string& vertiport_id) const override;
  // Inputs use the same local NE origin within each vertiport. Request progress itself locates a moving aircraft when its
  // separate observation is omitted. Other missing aircraft are not assumed to have departed.
  [[nodiscard]] Authorities Authorize(std::span<const engine::contracts::GroundRequest> requests,
                                      std::span<const engine::contracts::GroundObservation> observations, double now_s) override;
  // Releases a lifecycle-ended route claim, not physical occupancy. Observations supplied to subsequent calls remain obstacles
  // regardless of this operation. A mismatching route cannot release a newer claim.
  void Release(const std::string& aircraft_id, const std::optional<std::string>& route_id = std::nullopt) override;

  // In the order in which they were granted last.
  [[nodiscard]] const Claims& HeldClaims() const { return claims_; }

 private:
  struct Port;
  struct Asking;
  struct Batch;

  [[nodiscard]] Batch Check(std::span<const engine::contracts::GroundRequest> requests,
                            std::span<const engine::contracts::GroundObservation> observations) const;
  [[nodiscard]] const Port* FindPort(const std::string& vertiport_id) const;
  [[nodiscard]] Port& PortAt(const std::string& vertiport_id);  // a new one the first time

  std::unordered_map<std::string, std::unique_ptr<Port>> ports_;
  models::RouteOverlapTable overlaps_;
  Claims claims_;
  std::int64_t sequence_{};
};

}  // namespace aerodt::solutions::aam::mission
