#pragma once

// Which stand is taken and which is reserved, as far as the traffic manager (PSU) knows.
//
// With vertiport operators the PSU knows what they report and nothing else: the monitor keeps the last report of every
// vertiport, a reservation is a request to the operator, and what became of it is in the next report. Without operators (a
// sequencer on its own) it keeps the list itself.
//
// Who stands on a stand is an AIRCRAFT, who has reserved it is a FLIGHT.

#include <cstdint>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"
#include "aerodt/engine/contracts/vertiport_resources.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::engine::simulation {

// A pad, stand or charger, and who is on it or has reserved it.
struct HeldResource {
  std::string vertiport;
  std::string resource_id;
  std::string holder;

  friend bool operator==(const HeldResource&, const HeldResource&) = default;
};

// The last report of every vertiport.
//
// Sequence and validity are checked here, so that every decision reads a report the same way. Of a vertiport without a
// valid report nothing is known, and nothing can be used. Not to be asked by several threads at a time.
class VertiportResourceMonitor final : public contracts::VertiportReportListener {
 public:
  using Report = std::shared_ptr<const contracts::VertiportResourceReport>;

  // The time of the questions that do not bring one. It never goes back.
  [[nodiscard]] double Now() const { return now_s_; }
  void Advance(double now_s);

  // Whether it was newer than the one before; an older one changes nothing.
  bool Take(const Report& report);
  void Ingest(const Report& report) override { Take(report); }
  void Clear();
  // Counts the changes: equal numbers, equal reports.
  [[nodiscard]] std::uint64_t Mutations() const { return mutations_; }

  // Null without a report, and after its last valid second.
  [[nodiscard]] Report Latest(const std::string& vertiport, std::optional<double> now_s = std::nullopt) const;
  // Null when there is no such report or the operator does not have such a resource. Belongs to the report.
  [[nodiscard]] const contracts::VertiportResourceState* Resource(const std::string& vertiport, contracts::ResourceType type,
                                                                  const std::string& resource_id,
                                                                  std::optional<double> now_s = std::nullopt) const;
  // Whether its operator has taken it out of service.
  [[nodiscard]] bool OutOfService(const std::string& vertiport, contracts::ResourceType type, const std::string& resource_id,
                                  std::optional<double> now_s) const;
  // It works, and nobody but `owner` is on it or has reserved it.
  [[nodiscard]] bool Usable(const std::string& vertiport, contracts::ResourceType type, const std::string& resource_id,
                            const std::optional<std::string>& owner = std::nullopt,
                            std::optional<double> now_s = std::nullopt) const;
  // In the order the vertiports reported first, and within one in the order of its report.
  [[nodiscard]] std::vector<HeldResource> Occupants(contracts::ResourceType type,
                                                    std::optional<double> now_s = std::nullopt) const;
  [[nodiscard]] std::vector<HeldResource> Reservations(contracts::ResourceType type,
                                                       std::optional<double> now_s = std::nullopt) const;

  [[nodiscard]] const foundation::records::OrderedMap<std::string, Report>& Reports() const { return reports_; }

 private:
  // One answer, kept while the same reports are valid: later than `after_s`, up to `until_s`.
  struct HeldList {
    bool known{};
    double after_s{};
    double until_s{};
    std::vector<HeldResource> rows;
  };
  [[nodiscard]] const HeldList& Held(HeldList& list, contracts::ResourceType type, bool reservations, double now_s) const;
  void ForgetAnswers();

  foundation::records::OrderedMap<std::string, Report> reports_;
  double now_s_{0.0};
  std::uint64_t mutations_{0};
  mutable HeldList occupants_[std::size(contracts::kResourceTypes)];
  mutable HeldList reservations_[std::size(contracts::kResourceTypes)];
};

// The stands of every vertiport. A command that is refused throws std::invalid_argument and has changed nothing.
class StandTable {
 public:
  virtual ~StandTable() = default;

  // None: nobody, or not known.
  [[nodiscard]] virtual std::optional<std::string> Occupant(const std::string& vertiport,
                                                            const std::string& stand) const = 0;
  [[nodiscard]] virtual std::optional<std::string> Reservation(const std::string& vertiport,
                                                               const std::string& stand) const = 0;
  // Nobody but `flight_id` stands there or has reserved it. Its own aircraft counts as somebody else: that is not a flight.
  [[nodiscard]] virtual bool Free(const std::string& vertiport, const std::string& stand,
                                  const std::optional<std::string>& flight_id = std::nullopt) const = 0;
  // The first of `stands` that is free for the flight.
  [[nodiscard]] std::optional<std::string> FirstFree(const std::string& vertiport, std::span<const std::string> stands,
                                                     const std::optional<std::string>& flight_id = std::nullopt) const;

  virtual void Reserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) = 0;
  // For the successor of an aircraft that stands there still: it does not remove the one who is there.
  virtual void ReserveFuture(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                             const std::optional<std::string>& expected_departure) = 0;
  // Only a reservation of its own.
  virtual void Unreserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) = 0;
  virtual void Occupy(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) = 0;
  // The aircraft of the flight has arrived.
  virtual void OccupyReserved(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                              const std::string& aircraft_id) = 0;
  // Only when `aircraft_id` is the one who stands there, or whoever it is.
  virtual void Leave(const std::string& vertiport, const std::string& stand,
                     const std::optional<std::string>& aircraft_id = std::nullopt) = 0;

  [[nodiscard]] virtual std::vector<HeldResource> Occupants() const = 0;
  [[nodiscard]] virtual std::vector<HeldResource> Reservations() const = 0;
};

// Observed occupants and future reservations, without conflating the two.
class LocalStandTable final : public StandTable {
 public:
  using StandKey = std::pair<std::string, std::string>;  // vertiport and stand
  struct StandKeyHash {
    [[nodiscard]] std::size_t operator()(const StandKey& key) const noexcept {
      const std::hash<std::string> text;
      return text(key.first) * 31 + text(key.second);
    }
  };
  using Holders = foundation::records::OrderedMap<StandKey, std::string, StandKeyHash>;

  [[nodiscard]] std::optional<std::string> Occupant(const std::string& vertiport, const std::string& stand) const override;
  [[nodiscard]] std::optional<std::string> Reservation(const std::string& vertiport, const std::string& stand) const override;
  [[nodiscard]] bool Free(const std::string& vertiport, const std::string& stand,
                          const std::optional<std::string>& flight_id = std::nullopt) const override;
  void Reserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) override;
  void ReserveFuture(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                     const std::optional<std::string>& expected_departure) override;
  void Unreserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) override;
  void Occupy(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) override;
  void OccupyReserved(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                      const std::string& aircraft_id) override;
  void Leave(const std::string& vertiport, const std::string& stand,
             const std::optional<std::string>& aircraft_id = std::nullopt) override;
  [[nodiscard]] std::vector<HeldResource> Occupants() const override;
  [[nodiscard]] std::vector<HeldResource> Reservations() const override;

  Holders by_stand;
  Holders reserved;
};

// Stands of vertiports that have an operator. Every question is answered from the reports, every command is a request that
// the operator grants or refuses; its new report has arrived when the command returns.
class ReportedStandTable final : public StandTable {
 public:
  ReportedStandTable(std::shared_ptr<const VertiportResourceMonitor> monitor,
                     std::shared_ptr<contracts::VertiportOperatorSeat> operators)
      : monitor_(std::move(monitor)), operators_(std::move(operators)) {}

  [[nodiscard]] std::optional<std::string> Occupant(const std::string& vertiport, const std::string& stand) const override;
  [[nodiscard]] std::optional<std::string> Reservation(const std::string& vertiport, const std::string& stand) const override;
  [[nodiscard]] bool Free(const std::string& vertiport, const std::string& stand,
                          const std::optional<std::string>& flight_id = std::nullopt) const override;
  void Reserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) override;
  void ReserveFuture(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                     const std::optional<std::string>& expected_departure) override;
  void Unreserve(const std::string& vertiport, const std::string& stand, const std::string& flight_id) override;
  void Occupy(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) override;
  void OccupyReserved(const std::string& vertiport, const std::string& stand, const std::string& flight_id,
                      const std::string& aircraft_id) override;
  void Leave(const std::string& vertiport, const std::string& stand,
             const std::optional<std::string>& aircraft_id = std::nullopt) override;
  [[nodiscard]] std::vector<HeldResource> Occupants() const override;
  [[nodiscard]] std::vector<HeldResource> Reservations() const override;

  [[nodiscard]] contracts::VertiportOperatorSeat& Operators() const { return *operators_; }

 private:
  [[nodiscard]] const contracts::VertiportResourceState* Find(const std::string& vertiport, const std::string& stand) const;
  // Throws when the state of the stand is not known.
  [[nodiscard]] std::int64_t RevisionOf(const std::string& vertiport, const std::string& stand) const;

  std::shared_ptr<const VertiportResourceMonitor> monitor_;
  std::shared_ptr<contracts::VertiportOperatorSeat> operators_;
};

}  // namespace aerodt::engine::simulation
