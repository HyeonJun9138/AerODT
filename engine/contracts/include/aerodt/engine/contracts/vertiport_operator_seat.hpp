#pragma once

// The seat of the vertiport operators: whoever knows which pad, stand and charger is usable, taken or reserved, and says so
// in dated reports. The engine tells them what it observes, the traffic manager (PSU) sends them its reservations and
// decides from their reports alone.
//
// One seat serves every port. It is asked by one thread at a time. A command that is refused throws std::invalid_argument
// with the sentence for the user and has changed nothing; an unknown port or resource is a foundation::records::MissingField.
// When a Python object sits here, both arrive as foundation::records::Problem: ask foundation::records::IsOneOf for kValue and
// kMissingKey, which is true for either.
// Where a time may be left out, the port's own clock counts, which the heartbeat moves on.

#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>

#include "aerodt/engine/contracts/vertiport_resources.hpp"

namespace aerodt::models {
struct TaxiRoute;  // models/vertiport_layout.hpp. An offer passes one on, nobody here looks into it.
}

namespace aerodt::engine::contracts {

// Whether somebody is in the way between the pad and the stand, and minus the metres that are free until there (0 when all
// of them are). The smaller one is the better one.
struct ExitAccess {
  bool blocked{};
  double lost_m{};

  friend auto operator<=>(const ExitAccess&, const ExitAccess&) = default;
};

// One free stand an aircraft that has just landed could taxi to.
struct ArrivalGateOffer {
  std::string stand;
  std::shared_ptr<const models::TaxiRoute> proposal;  // the flight takes it as it is when the stand is chosen
  ExitAccess exit_access;
  double expected_taxi_s{};
  std::optional<std::string> charger_id;  // a charger that is free there and fits
};

struct ArrivalGateChoice {
  std::size_t offer{};         // its place in the list that was given
  std::string service_reason;  // for the user; empty when it is simply the first one
};

// Whoever wants to hear every new report. It arrives inside the call that caused it, before that call returns.
class VertiportReportListener {
 public:
  virtual ~VertiportReportListener() = default;
  virtual void Ingest(const std::shared_ptr<const VertiportResourceReport>& report) = 0;
  // Whether both bring a report to the same place, so that it would arrive there twice.
  [[nodiscard]] virtual bool IsSame(const VertiportReportListener& other) const { return this == &other; }
};

// What the one in the seat can do. The engine takes the first offer when there is no recommendation.
struct VertiportOperatorAbilities {
  bool recommend_arrival_gate{true};
};

class VertiportOperatorSeat {
 public:
  virtual ~VertiportOperatorSeat() = default;

  [[nodiscard]] virtual VertiportOperatorAbilities Abilities() const { return {}; }
  [[nodiscard]] virtual bool IsPython() const { return false; }  // its answers need the lock of Python

  // The start of a day: nobody stands anywhere and nothing is reserved. What is closed stays closed.
  virtual void ResetObservations(double now_s) = 0;
  // Every tick. A port that has been silent for some seconds repeats its report, or it would expire.
  virtual void Heartbeat(double now_s) = 0;
  // Who is there now: a flight on a pad, an aircraft on a stand. Nothing: it is free.
  virtual void ObserveOccupancy(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                                const std::optional<std::string>& occupant_id, std::optional<double> now_s = std::nullopt) = 0;
  // Which of the offers, best first and never none, serves the port best. `reserve_arrivals` more arrivals will need a charger.
  [[nodiscard]] virtual ArrivalGateChoice RecommendArrivalGate(const std::string& vertiport_id,
                                                               std::span<const ArrivalGateOffer> offers, bool needs_charge,
                                                               bool wants_charge, int reserve_arrivals) = 0;

  // The listener hears of every port from now on. One that listens already is not added again.
  virtual void Subscribe(std::shared_ptr<VertiportReportListener> listener) = 0;
  virtual void PublishAll(double now_s) = 0;
  // `expected_occupant` is the aircraft that stands there still and will have left before the flight arrives.
  // `expected_revision` is that of the report the decision was made from.
  virtual void Reserve(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                       const std::string& flight_id, const std::optional<std::string>& expected_occupant = std::nullopt,
                       std::optional<std::int64_t> expected_revision = std::nullopt,
                       std::optional<double> now_s = std::nullopt) = 0;
  // Only the reservation of `flight_id`, or whosever it is.
  virtual void ReleaseReservation(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                                  const std::optional<std::string>& flight_id = std::nullopt,
                                  std::optional<double> now_s = std::nullopt) = 0;
  // The aircraft of the flight has arrived: its reservation becomes its place.
  virtual void OccupyReserved(const std::string& vertiport_id, ResourceType type, const std::string& resource_id,
                              const std::string& flight_id, const std::string& occupant_id,
                              std::optional<std::int64_t> expected_revision = std::nullopt,
                              std::optional<double> now_s = std::nullopt) = 0;
};

}  // namespace aerodt::engine::contracts
