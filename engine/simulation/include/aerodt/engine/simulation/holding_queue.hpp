#pragma once

// PSU-owned waiting reservations, separate from observed aircraft state.
//
// Where the waiting bays around a landing pad can be, who has which, and whether an aircraft may fly to its bay (or back to
// the approach) now. The queue owns the reservations; the engine moves the aircraft and writes what it does with a bay into
// the same record. Flat earth geometry around the place a question is asked at; no clock.

#include <array>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::engine::simulation {

using foundation::geodesy::Geodetic;

using LocalOffset = std::array<double, 3>;    // north, east, up; metres
using LocalVelocity = std::array<double, 3>;  // north, east, up; m/s

// Two aircraft are apart when either distance is kept.
struct Separation {
  double horizontal_m{120.0};
  double vertical_m{45.0};
};

// Slack kept in the broad phase so a segment whose true distance is exactly the separation is still handed to the exact
// test, whatever the last bit of that test's own rounding does. A millimetre is far above any of it.
inline constexpr double kBroadPhaseMarginM = 1e-3;

// What the holder of a bay is doing. Moving and returning claim the way there as well as the place.
enum class BayState {
  kAssigned,
  kEnroute,  // on a route that already contains the bay
  kHolding,
  kMoving,
  kReturning,
  kBlocked,
  kRejoined,
  kOther,  // a word nobody writes; the holder counts as standing still
};
[[nodiscard]] std::string_view NameOf(BayState state);  // "enroute"
[[nodiscard]] BayState BayStateOf(std::string_view name);

// One waiting bay and the flight that has it. The queue makes it; the engine holds the same record and writes into it.
struct BayReservation {
  std::string owner;  // flight id
  std::string port;
  std::string slot;
  Geodetic target;  // the bay
  Geodetic rejoin;  // where the approach goes on afterwards
  BayState state{BayState::kAssigned};
  double assigned_s{};
  std::optional<Geodetic> move_start;

  bool planned_route{};  // the published route leads through the bay
  std::optional<bool> direct;
  bool manual{};
  std::optional<bool> final_gate;
  std::optional<Geodetic> previous_target;
  std::optional<double> retargeted_s;
  bool bay_passed{};
  std::optional<Geodetic> return_hold;      // where a return that has to wait stands still
  std::optional<Geodetic> settled_target;   // the observed point kept once the aircraft was slow inside the bay
  std::optional<Geodetic> movement_target;  // what the pilot was last sent to
  std::optional<double> retry_s;
  std::optional<Geodetic> via;
};

// An airborne aircraft as the PSU sees it.
struct TrafficObservation {
  std::string owner;  // flight id
  Geodetic position;
  LocalVelocity velocity{};
};

struct BayCandidate {
  std::string slot;
  Geodetic point;
  int ring{};                      // of a surveyed place
  std::optional<Geodetic> rejoin;  // where the approach goes on after this one, when not where it does after the others
};

// Bays in the order they should be tried, made one by one. Whether a place is good can take many terrain probes, so none is
// made before the ones ahead of it were refused.
class BayCandidates {
 public:
  virtual ~BayCandidates() = default;
  [[nodiscard]] virtual std::optional<BayCandidate> Next() = 0;
};

class ListedBays final : public BayCandidates {
 public:
  explicit ListedBays(std::vector<BayCandidate> bays) : bays_(std::move(bays)) {}
  [[nodiscard]] std::optional<BayCandidate> Next() override {
    if (next_ == bays_.size()) return std::nullopt;
    return bays_[next_++];
  }

 private:
  std::vector<BayCandidate> bays_;
  std::size_t next_{0};
};

// Altitude an aircraft needs within `radius_m` of a place; infinite where nothing is known. Without a margin over open
// ground the engine's own holds.
using HoldingFloor = std::function<double(double latitude_deg, double longitude_deg, double radius_m,
                                          std::optional<double> open_ground_margin_m)>;

// ---- geometry ----------------------------------------------------------------------------------------------------------

// Answers depend, in their last bits, on which place comes first: the frame is that of the first argument.
[[nodiscard]] LocalOffset Relative(const Geodetic& origin, const Geodetic& point);
// How far away it is without its height.
[[nodiscard]] double Across(const LocalOffset& offset);
// To the last bit, as two reservations are compared.
[[nodiscard]] bool IsSamePlace(const Geodetic& a, const Geodetic& b);
[[nodiscard]] bool Nearby(const Geodetic& a, const Geodetic& b, const Separation& separation);
// The part of a segment between two heights, or nothing.
[[nodiscard]] std::optional<std::pair<LocalOffset, LocalOffset>> ClipHeight(const LocalOffset& a, const LocalOffset& b,
                                                                            double low, double high);
// Whether an aircraft at `point` is in the way of the leg from `start` to `end`.
[[nodiscard]] bool BlocksLeg(const Geodetic& point, const Geodetic& start, const Geodetic& end, const Separation& separation);

// ---- where bays can be -------------------------------------------------------------------------------------------------

// Six fixed side bays per level; add levels before going farther away.
//
// The anchor is a route-defined approach entry, never the querying aircraft. Bays have an approach-side identity shared by
// all users of this entry.
[[nodiscard]] std::vector<BayCandidate> Positions(const Geodetic& anchor, const Geodetic& inbound,
                                                  const Separation& separation = {});

// Candidate bays around one FATO at the queue rank's exact altitude.
//
// Rank one is ten metres above the authored landing-start altitude, rank two twenty metres above it, and so on. Horizontal
// alternatives let separate FATOs and departure corridors reject one side without losing the level. Throws
// std::invalid_argument for a rank below one.
[[nodiscard]] std::vector<BayCandidate> FatoPositions(const Geodetic& anchor, std::int64_t rank, double horizontal_m = 120.0);

// Least bay altitude clearing each sampled strip on the straight transfer; infinite when there is none.
[[nodiscard]] double RequiredBayHeight(const Geodetic& fixed, const Geodetic& bay, const HoldingFloor& floor, double side_m);

// The operator's annulus around a pad, the two ends of the transfer through it, and the half width of a transfer. Where the
// annulus has no place left, a ring farther out may have one.
struct HoldingArea {
  Geodetic anchor;
  Geodetic entry;
  Geodetic rejoin;
  double inner_m{};
  double outer_m{};
  double side_m{};
  double farther_m{};  // 0: no third ring
};

struct SurveyedSite {
  int ring{};  // 1 inner, 2 outer, 3 farther out
  int bearing_deg{};
  Geodetic point;  // at the lowest whole metre that clears both transfers
  double detour_m{};
};
// Static PSU sites in the operator's annulus with two surveyed transfers.
[[nodiscard]] std::vector<SurveyedSite> SurveyedSites(const HoldingArea& area, const HoldingFloor& floor);

// ---- claims of others --------------------------------------------------------------------------------------------------

// Whether a paused return stands still at its stop. The claim must have one (`return_hold`).
[[nodiscard]] bool SettledReturn(const BayReservation& claim, const TrafficObservation& observation);

// Only a settled follower yields its future merge to a nearer returner.
//
// Rank with actual observations, never a hypothetical detour origin. Keep the leader's claim for new arrivals, and the full
// claim while still braking. No physical observation, pad reservation or approach authority is released.
[[nodiscard]] bool PausedReturnYields(const BayReservation* own, const TrafficObservation* own_observation,
                                      const BayReservation& other, const TrafficObservation& observation,
                                      const Separation& separation);

// Allow a bounded lateral exit, never passage through a paused merge.
//
// This relaxes only the uncommanded future leg. The body, fixed stop, residual velocity, other moving claims and reserved
// bays are still screened by TransferClear. The returning leader retains its reservation and must recheck the follower's
// actual commanded exit before resuming.
[[nodiscard]] bool VacatesPausedCorridor(const BayReservation* own, const TrafficObservation* own_observation,
                                         const BayReservation& other, const TrafficObservation& observation,
                                         const Geodetic& position, const Geodetic& target, double horizontal_m);

// ---- the queue ---------------------------------------------------------------------------------------------------------

class HoldingQueue {
 public:
  // Shared with the engine, which keeps a record while the queue moves or releases it.
  using Reservations = foundation::records::OrderedMap<std::string, std::shared_ptr<BayReservation>>;
  // Asked only for a bay that is free, because the answer can take many terrain probes.
  using Allowed = std::function<bool(const Geodetic& point)>;

  HoldingQueue() = default;
  virtual ~HoldingQueue() = default;
  HoldingQueue(const HoldingQueue&) = delete;
  HoldingQueue& operator=(const HoldingQueue&) = delete;

  // The surveyed bays of a pad for the flight that is `rank`th in its queue, best first. A place is surveyed once, with some
  // hundred questions to `floor`: what the first question found stands for the life of the queue. Not worth asking for a
  // flight that has a bay and keeps it.
  [[nodiscard]] std::vector<BayCandidate> SurveyedCandidates(const std::string& port, const std::string& fato,
                                                             const HoldingArea& area, std::int64_t rank,
                                                             const HoldingFloor& floor);

  // The bay `owner` has already, or the first candidate that no reservation conflicts with and that is allowed; else null. Here
  // and below `rejoin` holds for every candidate that does not bring its own.
  std::shared_ptr<BayReservation> Reserve(const std::string& owner, const std::string& port, BayCandidates& candidates,
                                          const Geodetic& rejoin, double now_s, const Separation& separation,
                                          const Allowed& allowed);

  // Whether a bay held by one of `owners` conflicts with `target` rejoining at `rejoin`.
  //
  // Reserve takes the first candidate no reservation conflicts with. Split the reservations into two groups and a candidate
  // is free when neither group conflicts, so a caller may keep the answers for the group that does not change.
  [[nodiscard]] bool Conflicts(const Geodetic& target, const Geodetic& rejoin, const Separation& separation,
                               std::span<const std::string> owners) const;
  // The next candidate no bay of `owners` conflicts with.
  [[nodiscard]] std::optional<BayCandidate> NextUnblocked(BayCandidates& candidates, const Geodetic& rejoin,
                                                          const Separation& separation,
                                                          std::span<const std::string> owners) const;
  // Reserve for a candidate already found free: the same reservation.
  std::shared_ptr<BayReservation> ReserveFree(const std::string& owner, const std::string& port, const BayCandidate& bay,
                                              const Geodetic& rejoin, double now_s);

  // Move an existing reservation to its new live queue-rank position. It stays where it is when nothing better is free.
  std::shared_ptr<BayReservation> Retarget(const std::string& owner, const std::string& port, BayCandidates& candidates,
                                           const Geodetic& rejoin, double now_s, const Separation& separation,
                                           const Allowed& allowed);

  // What was given up, or null.
  std::shared_ptr<BayReservation> Release(const std::string& owner);

  // Screen the whole transfer against observed traffic and moving claims.
  //
  // A stopped pre-existing infringement may only diverge. Assigned but stationary bays reserve their endpoint, not an
  // imaginary moving path. Settled followers may yield their unflown merge leg to a nearer return, but still protect the
  // observed body, commanded stop and residual speed. A yielding follower may also vacate a stopped leader's future corridor
  // laterally, but cannot cross it or take its merge. Equal full claims otherwise let paused returns lock a shared entry.
  //
  // Virtual because tests put their own answer in its place.
  [[nodiscard]] virtual bool TransferClear(const std::string& owner, const Geodetic& position, const Geodetic& target,
                                           std::span<const TrafficObservation> observations, const Separation& separation,
                                           double lookahead_s) const;

  const std::shared_ptr<Reservations> reservations = std::make_shared<Reservations>();  // one table for the life of the queue

 private:
  using SurveyedPlace = std::tuple<std::string, std::string, std::array<double, 13>>;

  [[nodiscard]] const BayReservation* Find(const std::string& owner) const;
  std::shared_ptr<BayReservation> Assign(const std::string& owner, const std::string& port, const BayCandidate& bay,
                                         const Geodetic& rejoin, double now_s);

  std::map<SurveyedPlace, std::vector<SurveyedSite>> sites_;
};

}  // namespace aerodt::engine::simulation
