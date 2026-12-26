#pragma once

// What was observed of every aircraft, drone, bird and unknown object in the last ten seconds, for the model that predicts
// the paths of the traffic around one aircraft. Only what was observed: a slot without a detection stays empty, and nothing is
// ever put there from an estimate.
//
// Time is cut into slots of half a second, and twenty of them are what the model looks at. A slot keeps its first and its
// latest row: a request about an earlier moment gets the first one, never the later future.
//
// The twin's clock is the state time of the snapshots. A selection is held for seconds of a steady clock, which the caller
// reads.
//
// Every method takes a lock of its own for a moment and calls nothing outside, so the thread of the day, a request and the
// report of a viewer's camera may use one history at the same time.

#include <array>
#include <cstddef>
#include <cstdint>
#include <list>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <variant>
#include <vector>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/foundation/records/number.hpp"

namespace aerodt::data::simulation {

inline constexpr double kRiskSlotS = 0.5;
inline constexpr std::size_t kRiskSlots = 20;
// Of an observation that says nothing about its error.
inline constexpr double kAssumedSigmaM = 10.0;

struct RiskObservation {
  foundation::records::Number time;  // of the twin's clock
  foundation::records::Numbers<3> position_ecef_m;
  foundation::records::Number sigma_m;  // the same in every direction
  std::string covariance_basis;         // where sigma_m comes from
  std::string basis;                    // what kind of observation it is
  double age_steps{};                   // slots since the track began, at most 200
};

// The slots up to a moment, the oldest first; null where nothing was observed. Rows never change, so windows share them.
using RiskWindow = std::array<std::shared_ptr<const RiskObservation>, kRiskSlots>;

// Who saw an object, and in which spell. When it changes, the same name is another track.
struct TrackOrigin {
  std::int64_t continuity_id{};
  std::string source;
  std::string provenance;
  std::optional<std::string> observation_context;  // of the navigation filter, if there is one

  friend bool operator==(const TrackOrigin&, const TrackOrigin&) = default;
};
// Words instead for what is not in the twin's own picture: a test track that a viewer put in names its owner.
using TrackContext = std::variant<TrackOrigin, std::vector<std::string>>;

// One object at one moment, as far as the history cares. A frame of the day fills this directly.
struct RiskSighting {
  struct Fix {
    foundation::records::Numbers<3> position_ecef_m;
    foundation::records::Number sigma_m{kAssumedSigmaM};
    std::string_view covariance_basis{"assumed_isotropic_10m_sigma"};  // a text of the program
    std::string_view basis;                                            // likewise
  };

  std::string entity_id;
  TrackContext context;
  bool discontinuity{};
  // When it was observed. None if it was not: stale, expired, or only extrapolated.
  std::optional<foundation::records::Number> observed_at;
  // None if the observation is of no use: no place, or navigation data older than a second. The model then sees an empty slot,
  // never a repeated detection made from the present estimate.
  std::optional<Fix> fix;
};

// The kinds of objects that the model knows; a satellite is none of them.
[[nodiscard]] bool IsFollowed(std::string_view kind);
// None for an object of another kind.
[[nodiscard]] std::optional<RiskSighting> SightingOf(const engine::contracts::TwinEntity& entity,
                                                     const foundation::records::Number& state_time);

// One sighting of an object by a viewer's camera, with the error of that estimate, which is large along the line of sight.
struct CameraSighting {
  std::string entity_id;
  foundation::records::Number time;
  std::array<double, 3> position_ecef_m{};
  double sigma_m{};
  TrackContext context{std::vector<std::string>{}};
  std::string basis{"camera_detection_estimate"};
};

class RiskHistory {
 public:
  using Number = foundation::records::Number;

  struct Track {
    struct Slot {
      double number{};  // whole; no moment is too late for it
      std::shared_ptr<const RiskObservation> first;
      std::shared_ptr<const RiskObservation> latest;  // null as long as there is only one
    };
    std::string entity_id;
    TrackContext context;
    Number first_time;
    std::optional<Number> last_observed_at;
    std::vector<Slot> slots;
  };
  struct Selected {
    std::string entity_id;
    double until_s{};  // of the steady clock
  };

  explicit RiskHistory(std::size_t max_entities = 512) : max_entities_(max_entities) {}

  // Everything the twin shows at one moment. Another epoch, or a moment before the last one, begins a new history.
  void Observe(const Number& state_time, std::int64_t epoch, std::span<const RiskSighting> sightings, double steady_s);
  void Observe(const Number& state_time, std::int64_t epoch, std::span<const engine::contracts::TwinEntity> entities,
               double steady_s);
  // Not a snapshot: a viewer's report never moves the twin's clock, and one of another epoch is ignored. True if it was taken
  // in.
  bool Observe(const CameraSighting& sighting, std::optional<std::int64_t> epoch);

  // Keeps the tracks of a recent selection for 15 seconds, not for ever, when there are more objects than places.
  void Lease(std::span<const std::string> entity_ids, std::optional<std::int64_t> epoch, double steady_s);

  // `end` has to be a finite moment; std::invalid_argument or std::overflow_error otherwise.
  [[nodiscard]] RiskWindow Window(std::string_view entity_id, const Number& end) const;
  // One for each name, empty ones if the history is of another epoch.
  [[nodiscard]] std::vector<RiskWindow> Windows(std::span<const std::string> entity_ids, const Number& end,
                                                std::optional<std::int64_t> epoch) const;

  [[nodiscard]] std::size_t MaxEntities() const { return max_entities_; }
  [[nodiscard]] std::optional<std::int64_t> Epoch() const;
  // How many histories were begun.
  [[nodiscard]] std::int64_t Generation() const;
  [[nodiscard]] std::optional<Number> LastTime() const;
  // Copies, the longest unseen or longest selected first.
  [[nodiscard]] std::vector<Track> Tracks() const;
  [[nodiscard]] std::vector<Selected> Leases() const;

 private:
  using TrackList = std::list<Track>;

  TrackList::iterator TrackOf(const std::string& entity_id, const TrackContext& context, bool begins_anew, const Number& now);
  void Take(const RiskSighting& sighting, const Number& now);
  void Keep(TrackList::iterator track, RiskObservation row);
  TrackList::iterator Drop(TrackList::iterator track);
  void MakeRoom(const std::string* newcomer);
  void EndLeases(double steady_s);
  [[nodiscard]] RiskWindow WindowOf(std::string_view entity_id, const Number& end) const;

  const std::size_t max_entities_;
  mutable std::mutex mutex_;
  std::optional<std::int64_t> epoch_;
  std::int64_t generation_{0};
  std::optional<Number> last_time_;
  TrackList tracks_;                                                 // the longest unseen first
  std::unordered_map<std::string_view, TrackList::iterator> by_id_;  // the names are those in the tracks
  std::vector<Selected> leases_;                                     // the longest selected first
};

}  // namespace aerodt::data::simulation
