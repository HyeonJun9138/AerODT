#pragma once

// The seat of the traffic manager (PSU): whoever decides who lands next, who has to wait and who may leave.
//
// The engine puts its questions here and nowhere else, so another way of deciding can take the seat. The one in it does not
// know where an aircraft is and cannot move one: the engine measures and flies, the PSU answers with permits and times.
//
// Asked by one thread at a time. What refuses a stand throws std::invalid_argument with the sentence for the user.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/vertiport_operator_seat.hpp"
#include "aerodt/engine/simulation/deck_order.hpp"
#include "aerodt/engine/simulation/holding_queue.hpp"
#include "aerodt/engine/simulation/pad_timeline.hpp"
#include "aerodt/engine/simulation/psu_permits.hpp"
#include "aerodt/engine/simulation/reserve_priority.hpp"
#include "aerodt/engine/simulation/stand_tables.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::engine::simulation {

// The calendars of the pads somebody has asked for so far. An address stays good until the next day begins.
using PadCalendars = foundation::records::OrderedMap<PadKey, std::shared_ptr<PadTimeline>>;

enum class PermitScope {
  kAll,         // of the whole day
  kUnreleased,  // until the pad is clear of the flight
  kActive,      // of these, the ones that were not refused
};

class PsuSeat {
 public:
  // Whether something is in the way of a candidate: the engine's observation, made when the seat asks.
  using IsBlocked = std::function<bool(std::size_t candidate)>;
  // How long a candidate that leaves the pad at `leave_s` would wait for its place in the arrival stream.
  using EntryWait = std::function<double(std::size_t candidate, double leave_s)>;
  // Gives an arrival its new route. False, or whatever it throws, when that was not possible; nothing has changed then.
  using ApplyRoute = std::function<bool()>;

  virtual ~PsuSeat() = default;

  [[nodiscard]] virtual bool IsPython() const { return false; }  // some of its answers need the lock of Python
  // Before every run of the day, as ScenarioEngine::LookAtSeats: Python may have changed the operators since the last one.
  virtual void LookAtSeats() {}

  // ---- the day ----
  // From now on pads and stands are known from the reports of the operators alone.
  virtual void AttachVertiports(std::shared_ptr<contracts::VertiportOperatorSeat> operators, double now_s) = 0;
  virtual void Reset() = 0;
  [[nodiscard]] virtual HoldStatistics Statistics() const = 0;
  // The permits whose wait was long enough to count as a hold, in the order they were asked for.
  [[nodiscard]] virtual std::vector<Permit> Holds() const = 0;

  // ---- permits ----
  // Null when the flight has none.
  [[nodiscard]] virtual Permit FindClearance(const std::string& flight_id,
                                             PadOperation operation = PadOperation::kArrival) const = 0;
  // In the order they were asked for, both kinds together when none is named.
  [[nodiscard]] virtual std::vector<Permit> Clearances(std::optional<PadOperation> operation = std::nullopt,
                                                       PermitScope scope = PermitScope::kAll) const = 0;
  // The take-off has begun, or the aircraft has touched down.
  virtual void MarkUsed(const std::string& flight_id, PadOperation operation, double now_s) = 0;
  // The pad is clear of it. Null when there was no permit.
  virtual Permit Complete(const std::string& flight_id, PadOperation operation, double now_s) = 0;
  // As if the flight had never asked.
  virtual void Forget(const std::string& flight_id) = 0;

  // ---- departures ----
  [[nodiscard]] virtual std::vector<PermitBlocker> DepartureBlockers(const DepartureSituation& situation) const = 0;
  // The answer before a slot is asked for.
  [[nodiscard]] virtual DepartureDecision AssessDeparture(std::span<const PermitBlocker> blockers) const = 0;
  // `committed_arrival`: a landing that nothing can stop any more needs the space first (CommittedArrivalConflict).
  virtual DepartureDecision AuthorizeDeparture(const DepartureRequest& request, std::span<const PermitBlocker> blockers,
                                               bool committed_arrival) = 0;
  virtual Permit RequestDeparture(const DepartureRequest& request) = 0;
  // Gives back a slot that was not used. False when there is none.
  virtual bool DeferDeparture(const std::string& flight_id, const std::string& reason) = 0;
  // The best of the candidates, of which there is at least one. Asks candidate by candidate: first for the wait, then
  // whether it is blocked.
  [[nodiscard]] virtual PlanChoice SelectDeparturePlan(std::span<const PlanCandidate> candidates, double now_s,
                                                       std::span<const ArrivalEta> arrivals, const IsBlocked& is_blocked,
                                                       const EntryWait& entry_wait) = 0;
  // The flights that have to move together so that this one finds a stand, itself first; none when that is not possible.
  [[nodiscard]] virtual std::vector<std::string> DepartureBundle(const std::string& flight_id,
                                                                 std::span<const BundleCandidate> candidates,
                                                                 const ParkingBalances& parking) const = 0;
  [[nodiscard]] virtual ArrivalCapacityDecision ProtectDepartureCapacity(const CapacityQuestion& question) const = 0;

  // ---- arrivals ----
  virtual Permit RequestArrival(const ArrivalRequest& request) = 0;
  // Books every arrival anew from how it flies now. Whatever has been promised for good stays.
  virtual void RefreshArrivals(const ArrivalObservations& observations, double now_s, double buffer_s) = 0;
  // Looks again for a stand when the permit has none.
  virtual Permit ReconsiderArrival(const std::string& flight_id, double now_s) = 0;
  virtual bool BeginApproach(const std::string& flight_id, double now_s, double headway_s, std::int64_t capacity) = 0;
  // From here on the pad is kept for this landing.
  virtual bool CommitFinalArrival(const std::string& flight_id, double now_s, bool by_turn) = 0;
  // Whether such a landing is due on one of the pads until then.
  [[nodiscard]] virtual bool CommittedArrivalConflict(const std::string& vertiport, std::span<const std::string> adjacent_fatos,
                                                      double needed_by_s) const = 0;
  // `expected_departure` is the aircraft that still stands there and will have left.
  virtual Permit AssignArrivalStand(const std::string& flight_id, const std::string& stand, const std::string& reason,
                                    const std::optional<std::string>& expected_departure = std::nullopt) = 0;
  // Another pad and stand of the same vertiport, or nothing at all. Without a stand: an arrival that gets its stand after the
  // touchdown keeps none, and only a low charge gives it another pad.
  virtual bool ReassignArrival(const std::string& flight_id, const std::string& fato, const std::optional<std::string>& stand,
                               double eta_s, double now_s, const ApplyRoute& apply_route) = 0;
  // Takes back a stand the arrival cannot use at present, so that another one can.
  virtual bool ReleaseUncommittedStand(const std::string& flight_id) = 0;

  // ---- pads and stands ----
  [[nodiscard]] virtual bool FatoUsable(const PadKey& pad, const std::optional<std::string>& flight_id = std::nullopt,
                                        std::optional<double> now_s = std::nullopt) const = 0;
  // The flights the operators see on their pads; none without operators.
  [[nodiscard]] virtual std::vector<HeldResource> FatoOccupants(std::optional<double> now_s = std::nullopt) const = 0;
  virtual void TakeStand(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) = 0;
  virtual void LeaveStand(const std::string& vertiport, const std::string& stand,
                          const std::optional<std::string>& aircraft_id = std::nullopt) = 0;

  // ---- parts of it ----
  // The calendar of a pad, made when somebody asks for the first time.
  virtual PadTimeline& Pad(const PadKey& pad) = 0;
  [[nodiscard]] virtual const PadCalendars& Pads() const = 0;
  [[nodiscard]] virtual HoldingQueue& Waiting() = 0;
  [[nodiscard]] virtual StandTable& Stands() = 0;
  // The arrivals that land first because their charge runs low.
  [[nodiscard]] virtual ReservePriority& Reserve() = 0;
  // Who uses the air over a deck next.
  [[nodiscard]] virtual DeckOrder& Deck() = 0;
  // Null without operators.
  [[nodiscard]] virtual VertiportResourceMonitor* ResourceMonitor() = 0;
  [[nodiscard]] virtual const Tuning& CurrentTuning() const = 0;
};

}  // namespace aerodt::engine::simulation
