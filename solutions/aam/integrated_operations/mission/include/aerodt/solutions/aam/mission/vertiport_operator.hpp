#pragma once

// Per-facility resource authority and its PSU reporting boundary.
//
// Each VertiportOperator knows only its own facility. The simulation feeds it observed occupancy, operator actions feed it
// availability changes, and every accepted command produces the same typed report that a remote ICD adapter can serialize
// later. It never reads aircraft geometry and never sequences traffic.

#include <cstddef>
#include <cstdint>
#include <limits>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::solutions::aam::mission {

inline constexpr double kReportTtlS = 10.0;  // a report nobody renews is worth nothing after that
inline constexpr double kHeartbeatS = 5.0;

// What a port has to give, by identifier.
struct VertiportFacility {
  std::string vertiport_id;
  std::vector<std::string> fatos;
  std::vector<std::string> stands;
  std::vector<std::string> chargers;
};

// Resource authority for one and only one vertiport. Every command that is accepted gives the report that all listeners have
// heard by then, also when it has changed nothing. A refused one throws and changes nothing. What a command means is said at
// the seat (vertiport_operator_seat.hpp).
class VertiportOperator {
 public:
  using ResourceType = engine::contracts::ResourceType;
  using OperationalState = engine::contracts::OperationalState;
  using Resource = engine::contracts::VertiportResourceState;
  using Report = std::shared_ptr<const engine::contracts::VertiportResourceReport>;
  using Listener = std::shared_ptr<engine::contracts::VertiportReportListener>;

  // Without an `operator_id` it is "vertiport:VP001". std::invalid_argument without the name of a port.
  explicit VertiportOperator(const VertiportFacility& facility, std::string operator_id = {}, double report_ttl_s = kReportTtlS);

  [[nodiscard]] const std::string& VertiportId() const { return vertiport_id_; }
  [[nodiscard]] const std::string& OperatorId() const { return operator_id_; }
  [[nodiscard]] double ReportTtlS() const { return report_ttl_s_; }
  [[nodiscard]] std::vector<std::string> ResourceIds(ResourceType type) const;
  // Throws foundation::records::MissingField for something this port does not have.
  [[nodiscard]] const Resource& Find(ResourceType type, std::string_view resource_id) const {
    return resources_[IndexOf(type, resource_id)];
  }

  void Subscribe(Listener listener);
  Report Publish(std::optional<double> now_s = std::nullopt);
  // Null while the last report is young enough.
  Report Heartbeat(double now_s);
  Report ResetObservations(double now_s);

  // Every change of a resource gives it another revision; one that is closed keeps its occupant and its reservation.
  Report SetOperationalState(ResourceType type, std::string_view resource_id, OperationalState state,
                             std::optional<double> now_s = std::nullopt);
  Report ObserveOccupancy(ResourceType type, std::string_view resource_id, const std::optional<std::string>& occupant_id,
                          std::optional<double> now_s = std::nullopt);
  Report Reserve(ResourceType type, std::string_view resource_id, const std::string& flight_id,
                 const std::optional<std::string>& expected_occupant = std::nullopt,
                 std::optional<std::int64_t> expected_revision = std::nullopt, std::optional<double> now_s = std::nullopt);
  Report ReleaseReservation(ResourceType type, std::string_view resource_id,
                            const std::optional<std::string>& flight_id = std::nullopt, std::optional<double> now_s = std::nullopt);
  // Without a flight only where nothing is reserved.
  Report OccupyReserved(ResourceType type, std::string_view resource_id, const std::optional<std::string>& flight_id,
                        const std::string& occupant_id, std::optional<std::int64_t> expected_revision = std::nullopt,
                        std::optional<double> now_s = std::nullopt);

  // Of equally accessible exits, send a low-reserve aircraft to working power.
  //
  // The engine supplies available routes in ascending unimpeded taxi time. Offers in a worse clearance tier cannot displace
  // the best accessible exit.
  [[nodiscard]] static engine::contracts::ArrivalGateChoice RecommendArrivalGate(
      std::span<const engine::contracts::ArrivalGateOffer> offers, bool needs_charge, bool wants_charge, int reserve_arrivals);

 private:
  [[nodiscard]] std::size_t IndexOf(ResourceType type, std::string_view resource_id) const;
  // Throws std::invalid_argument unless the resource works and is still what the caller has seen.
  void RequireUsable(const Resource& resource, std::optional<std::int64_t> expected_revision) const;
  [[noreturn]] void Refuse(const Resource& resource, const char* reason) const;

  std::string vertiport_id_;
  std::string operator_id_;
  double report_ttl_s_;
  std::vector<Resource> resources_;  // as they are reported: by type, then by identifier
  std::vector<Listener> listeners_;
  std::int64_t sequence_{};  // never goes back, not even for a new day
  double last_report_s_{-std::numeric_limits<double>::infinity()};
  double now_s_{};
};

// Directory that routes every command to the named facility operator.
class VertiportOperators final : public engine::contracts::VertiportOperatorSeat {
 public:
  using ResourceType = engine::contracts::ResourceType;
  // In the order in which the ports were given.
  using Directory = foundation::records::OrderedMap<std::string, std::shared_ptr<VertiportOperator>>;

  explicit VertiportOperators(std::span<const VertiportFacility> vertiports, double report_ttl_s = kReportTtlS);

  [[nodiscard]] const Directory& All() const { return operators_; }
  // Throws foundation::records::MissingField for an unknown port.
  [[nodiscard]] const std::shared_ptr<VertiportOperator>& Operator(const std::string& vertiport_id) const;

  void ResetObservations(double now_s) override;
  void Heartbeat(double now_s) override;
  void ObserveOccupancy(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                        const std::optional<std::string>& occupant_id, std::optional<double> now_s = std::nullopt) override;
  [[nodiscard]] engine::contracts::ArrivalGateChoice RecommendArrivalGate(
      const std::string& vertiport_id, std::span<const engine::contracts::ArrivalGateOffer> offers, bool needs_charge,
      bool wants_charge, int reserve_arrivals) override;

  void Subscribe(std::shared_ptr<engine::contracts::VertiportReportListener> listener) override;
  void PublishAll(double now_s) override;
  void Reserve(const std::string& vertiport_id, ResourceType type, const std::string& resource_id, const std::string& flight_id,
               const std::optional<std::string>& expected_occupant = std::nullopt,
               std::optional<std::int64_t> expected_revision = std::nullopt,
               std::optional<double> now_s = std::nullopt) override;
  void ReleaseReservation(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                          const std::optional<std::string>& flight_id = std::nullopt,
                          std::optional<double> now_s = std::nullopt) override;
  void OccupyReserved(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                      const std::string& flight_id, const std::string& occupant_id,
                      std::optional<std::int64_t> expected_revision = std::nullopt,
                      std::optional<double> now_s = std::nullopt) override;

 private:
  Directory operators_;
};

}  // namespace aerodt::solutions::aam::mission
