#pragma once

// PSU: who lands next, and who has to wait.
//
// A flight plan says a flight will touch down at 06:48. Two of them saying that about the same pad is not a contradiction in a
// spreadsheet, but it is one in the air. This is the part of the Provider of Services for UAM that resolves it: an arriving
// pilot asks before starting the approach, the service answers with a landing number and the time it may touch down, and if
// that time is later than the aircraft would have arrived, the aircraft has to hold.
//
// Requests receive stable landing numbers. Predictive sequencing revises pending slots from arrival times, gate availability
// and the selected reserve policy.
//
// What this owns is the sequence and the times. It does not know where an aircraft is, cannot move one, and has no opinion
// about geometry: where a holding aircraft actually goes is the engine's problem, because that depends on the airspace around
// the deck. What this does own is the record of how long each hold lasted, because that is the number the day is judged by.
//
// Nothing here is a certified separation service. It is the sequencing behaviour a rehearsal needs so that a schedule which
// cannot be flown as written shows that it cannot, instead of aircraft landing through each other.

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <unordered_map>
#include <vector>

#include "aerodt/engine/simulation/decision_policy.hpp"
#include "aerodt/engine/simulation/psu_seat.hpp"

namespace aerodt::engine::simulation {

// The numbers of the operator's policy. What the policy does not offer keeps its default.
[[nodiscard]] Tuning TuningOf(const PsuPolicy& policy);

// The order in which departures that are ready are looked at.
[[nodiscard]] bool LeavesBefore(const BundleCandidate& a, const BundleCandidate& b);
void SortBundle(std::vector<BundleCandidate>& candidates);
// What PsuSequencer::DepartureBundle answers. It depends on nothing else. Quickest with candidates in the order above.
[[nodiscard]] std::vector<std::string> FindDepartureBundle(const std::string& flight_id,
                                                           std::span<const BundleCandidate> candidates,
                                                           const ParkingBalances& parking);

struct PermitKey {
  std::string flight_id;
  PadOperation operation{PadOperation::kArrival};

  friend bool operator==(const PermitKey&, const PermitKey&) = default;
};

}  // namespace aerodt::engine::simulation

template <>
struct std::hash<aerodt::engine::simulation::PermitKey> {
  [[nodiscard]] std::size_t operator()(const aerodt::engine::simulation::PermitKey& key) const noexcept {
    return std::hash<std::string>{}(key.flight_id) * 2 + static_cast<std::size_t>(key.operation);
  }
};

namespace aerodt::engine::simulation {

// First come, first served, per vertiport. What each method promises is said at the seat (psu_seat.hpp); here is only what is
// particular to this way of deciding.
class PsuSequencer : public PsuSeat {
 public:
  // The stands of a vertiport, best first, so that an arrival can be given a different one when the planned stand is still
  // occupied. Without it the service only sequences pads, which is still correct, just stricter.
  using StandsOf = std::function<std::vector<std::string>(const std::string& vertiport)>;
  // In the order they were asked for.
  using Permits = foundation::records::OrderedMap<PermitKey, std::shared_ptr<Clearance>>;

  // The tuning is shared with every calendar: an operator, or a test, may move its numbers during a run.
  explicit PsuSequencer(StandsOf stands_of = nullptr, std::shared_ptr<Tuning> tuning = nullptr, double now_s = 0.0);
  void AskForStands(StandsOf stands_of) { stands_of_ = std::move(stands_of); }
  PsuSequencer(const PsuSequencer&) = delete;
  PsuSequencer& operator=(const PsuSequencer&) = delete;

  void AttachVertiports(std::shared_ptr<contracts::VertiportOperatorSeat> operators, double now_s) override;
  // Nothing of the old day stays, not even what the operators have reported: they publish the opening of the new one afterwards.
  void Reset() override;
  [[nodiscard]] HoldStatistics Statistics() const override;
  [[nodiscard]] std::vector<Permit> Holds() const override;

  [[nodiscard]] Permit FindClearance(const std::string& flight_id,
                                     PadOperation operation = PadOperation::kArrival) const override;
  [[nodiscard]] std::vector<Permit> Clearances(std::optional<PadOperation> operation = std::nullopt,
                                               PermitScope scope = PermitScope::kAll) const override;
  void MarkUsed(const std::string& flight_id, PadOperation operation, double now_s) override;
  Permit Complete(const std::string& flight_id, PadOperation operation, double now_s) override;
  // Its slot stays on the pad and its permit in the log of the day.
  void Forget(const std::string& flight_id) override;

  [[nodiscard]] std::vector<PermitBlocker> DepartureBlockers(const DepartureSituation& situation) const override;
  [[nodiscard]] DepartureDecision AssessDeparture(std::span<const PermitBlocker> blockers) const override;
  DepartureDecision AuthorizeDeparture(const DepartureRequest& request, std::span<const PermitBlocker> blockers,
                                       bool committed_arrival) override;
  // A departure needs the pad too, and waits its turn on the same rule. Asked again it is booked again: the slot and
  // the permit are on the pad of the last request.
  Permit RequestDeparture(const DepartureRequest& request) override;
  bool DeferDeparture(const std::string& flight_id, const std::string& reason) override;
  [[nodiscard]] PlanChoice SelectDeparturePlan(std::span<const PlanCandidate> candidates, double now_s,
                                               std::span<const ArrivalEta> arrivals, const IsBlocked& is_blocked,
                                               const EntryWait& entry_wait) override;
  [[nodiscard]] std::vector<std::string> DepartureBundle(const std::string& flight_id,
                                                         std::span<const BundleCandidate> candidates,
                                                         const ParkingBalances& parking) const override {
    return FindDepartureBundle(flight_id, candidates, parking);
  }
  [[nodiscard]] ArrivalCapacityDecision ProtectDepartureCapacity(const CapacityQuestion& question) const override;

  // The slot is at or after the time the aircraft would touch down if it flew straight in; the difference is the hold. A
  // flight that has a permit gets that one again, whatever it asks for now.
  Permit RequestArrival(const ArrivalRequest& request) override;
  // Issued numbers are kept. Observations contain intent and arrival times, not who owns what. Departures remain booked;
  // committed approaches retain precedence over waiting flights. A late predecessor therefore pushes the following slots back,
  // while an early release closes the gap without a new request or landing number.
  void RefreshArrivals(const ArrivalObservations& observations, double now_s, double buffer_s) override;
  Permit ReconsiderArrival(const std::string& flight_id, double now_s) override;
  bool BeginApproach(const std::string& flight_id, double now_s, double headway_s, std::int64_t capacity) override;
  bool CommitFinalArrival(const std::string& flight_id, double now_s, bool by_turn) override;
  [[nodiscard]] bool CommittedArrivalConflict(const std::string& vertiport, std::span<const std::string> adjacent_fatos,
                                              double needed_by_s) const override;
  // The earliest time such a landing is due, so that one question about a pad answers many departures. None without one; not a
  // number when the times cannot be ordered.
  [[nodiscard]] std::optional<double> CommittedArrivalEarliest(const std::string& vertiport,
                                                               std::span<const std::string> adjacent_fatos) const;
  Permit AssignArrivalStand(const std::string& flight_id, const std::string& stand, const std::string& reason,
                            const std::optional<std::string>& expected_departure = std::nullopt) override;
  bool ReassignArrival(const std::string& flight_id, const std::string& fato, const std::optional<std::string>& stand,
                       double eta_s, double now_s, const ApplyRoute& apply_route) override;
  bool ReleaseUncommittedStand(const std::string& flight_id) override;

  // Without operators every pad is usable.
  [[nodiscard]] bool FatoUsable(const PadKey& pad, const std::optional<std::string>& flight_id = std::nullopt,
                                std::optional<double> now_s = std::nullopt) const override;
  [[nodiscard]] std::vector<HeldResource> FatoOccupants(std::optional<double> now_s = std::nullopt) const override;
  void TakeStand(const std::string& vertiport, const std::string& stand, const std::string& aircraft_id) override;
  void LeaveStand(const std::string& vertiport, const std::string& stand,
                  const std::optional<std::string>& aircraft_id = std::nullopt) override;

  PadTimeline& Pad(const PadKey& pad) override;
  [[nodiscard]] const PadCalendars& Pads() const override { return pads_; }
  [[nodiscard]] HoldingQueue& Waiting() override { return *waiting_; }
  [[nodiscard]] StandTable& Stands() override { return *stands_; }
  [[nodiscard]] ReservePriority& Reserve() override { return *reserve_; }
  [[nodiscard]] DeckOrder& Deck() override { return deck_; }
  [[nodiscard]] VertiportResourceMonitor* ResourceMonitor() override { return monitor_.get(); }
  [[nodiscard]] const Tuning& CurrentTuning() const override { return *tuning_; }

  // Gives the pilot a time and then stands by it.
  //
  // `approach_s` is recomputed every tick and moves whenever anyone ahead moves, which is correct as a forecast and useless as
  // an instruction: a number that slides a few seconds at a time cannot be planned against and a pilot watching it has no idea
  // whether anything has actually changed.
  //
  // So the first answer is issued as the approach time, and it stays issued until the sequencer's own answer has moved further
  // than `eat_revision_s`. Then it is reissued, once, out loud, with how far it moved, and stands again. The forecast
  // underneath is untouched; this is only what is said.
  void IssueApproachTime(Clearance& permit, double now_s) const;

  // For the Python face and its tests: the parts themselves.
  [[nodiscard]] const std::shared_ptr<Tuning>& SharedTuning() const { return tuning_; }
  [[nodiscard]] const std::shared_ptr<StandTable>& SharedStands() const { return stands_; }
  [[nodiscard]] const std::shared_ptr<VertiportResourceMonitor>& SharedMonitor() const { return monitor_; }
  [[nodiscard]] const std::shared_ptr<ReservePriority>& SharedReserve() const { return reserve_; }
  void UseWaiting(std::shared_ptr<HoldingQueue> waiting) { waiting_ = std::move(waiting); }
  [[nodiscard]] const std::shared_ptr<Permits>& SharedPermits() const { return permits_; }
  void UsePermits(std::shared_ptr<Permits> permits) { permits_ = std::move(permits); }
  [[nodiscard]] const Permits& UnreleasedPermits() const { return unreleased_; }
  [[nodiscard]] const std::vector<Permit>& Log() const { return log_; }
  [[nodiscard]] const std::unordered_map<std::string, std::int64_t>& LandingNumbers() const { return landing_numbers_; }

 private:
  struct Expected;  // an arrival with the observation of now

  [[nodiscard]] std::vector<std::string> StandsAt(const std::string& vertiport) const;
  void Register(const Permit& permit);
  // A departure that asks for another pad than before gives the first one back. Not once it has begun.
  void FollowToPad(const DepartureRequest& request);
  // Whether somebody else has touched down there, has begun the take-off or is sure to land.
  [[nodiscard]] bool PadCommitted(const PadKey& pad, const std::string& flight_id) const;
  // It keeps its number and gives up its slot.
  void Suspend(Clearance& permit, double now_s, std::string reason);
  void Book(Clearance& permit, double cleared_s, double remaining_s, double now_s, double buffer_s);
  // Why an arrival to the pad of the departure keeps it on its stand; nothing when it does not.
  [[nodiscard]] std::optional<BlockerReason> ProtectedArrival(const Clearance& arrival,
                                                              const DepartureSituation& situation) const;
  // The order in which they are booked.
  void SortExpected(std::vector<Expected>& arrivals, double now_s, double buffer_s) const;

  StandsOf stands_of_;
  std::shared_ptr<Tuning> tuning_;
  std::shared_ptr<HoldingQueue> waiting_;
  std::shared_ptr<ReservePriority> reserve_ = std::make_shared<ReservePriority>();  // never replaced
  DeckOrder deck_;
  std::shared_ptr<StandTable> stands_;
  std::shared_ptr<VertiportResourceMonitor> monitor_;
  PadCalendars pads_;
  std::shared_ptr<Permits> permits_ = std::make_shared<Permits>();
  // An index of the same permits, never a second copy of their state. Completed permits remain available for history;
  // questions about the traffic of now visit only the others.
  Permits unreleased_;
  std::vector<Permit> log_;
  std::unordered_map<std::string, std::int64_t> landing_numbers_;  // count up per vertiport and are never reused in a day
  std::int64_t last_departure_number_{};
  std::unordered_map<std::string, std::vector<std::string>> stand_choices_;  // of the arrivals that named some
  double last_request_s_{};
};

}  // namespace aerodt::engine::simulation
