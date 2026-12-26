#pragma once

// Model-based live synchronization, independent of HTTP, storage and the display.
//
// One tick turns what the providers have reported into the entities of one instant. The caller supplies the entities of the
// tick before, which are the authoritative state and are needed for late packets; nothing here is a second copy of the world.
//
// Satellites are propagated for the area the display reports: an object above the horizon from somewhere on screen, plus a
// margin, is carried at the full tick rate, and the rest of the catalogue is examined a slice at a time so one rising into view
// is picked up within a sweep. With no reported view the whole catalogue is propagated.
//
// Aircraft motion between observations is a bounded estimate under the model the operator selected: it continues for
// `max_extrapolation_s` after the observation, then freezes and is reported stale. A new observation after a short gap is
// absorbed gradually; a long gap or an implausible innovation re-acquires the aircraft with a new continuity generation instead
// of inventing travel between them. With estimation switched off nothing is carried forward at all: each aircraft sits at its
// last observation until the next one arrives.
//
// The turn rate a turning model needs is the estimator's own working state, like a filter's, and is kept here by entity: it is
// measured from consecutive observations and rebuilt from the next two if it is ever lost.

#include <cstddef>
#include <exception>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <unordered_map>
#include <variant>
#include <vector>

#include "aerodt/data/ingestion/aircraft_prediction_history.hpp"
#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/live_twin/aircraft/model_setup.hpp"
#include "aerodt/engine/live_twin/aircraft/state_estimation.hpp"
#include "aerodt/engine/live_twin/satellite/satellite_trajectory.hpp"
#include "aerodt/engine/live_twin/satellite/sgp4_orbit.hpp"
#include "aerodt/engine/live_twin/satellite/visibility.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::live_twin {

using contracts::Number;
using contracts::Numbers;
using contracts::TwinEntity;

// Refuses a moment that is no number: std::invalid_argument, before anything has changed.
void RequireMoment(double target_time);

// ---------------------------------------------------------------- one entity on its way

// How long a prior state may be carried before it stops being valid.
[[nodiscard]] double CarrySeconds(const TwinEntity& entity, double target_time);

struct CarriedMotion {
  Numbers<3> position_ecef_m;
  std::optional<Numbers<3>> velocity_ecef_mps;
};

// Position and velocity of a prior state, frozen at its validity edge. Without `extrapolate` they stay what they are.
[[nodiscard]] CarriedMotion PredictedState(const TwinEntity& entity, double target_time,
                                           std::optional<double> turn_rate_dps = {}, bool extrapolate = true);

// The whole entity at `target_time`.
[[nodiscard]] TwinEntity AdvancePrevious(const TwinEntity& entity, Number target_time, std::optional<double> turn_rate_dps = {},
                                         bool extrapolate = true);

// Moves a ground track toward a new value along the shorter arc (359 -> 1 passes 0).
[[nodiscard]] std::optional<Number> BlendHeading(std::optional<Number> previous, std::optional<Number> candidate, double gain);

// ---------------------------------------------------------------- satellites

// One orbit of a catalogue, with what does not depend on time.
struct SatelliteEntry {
  std::string identifier;  // as the provider writes the catalogue number
  std::string name;
  satellite::Sgp4Orbit orbit;
  double epoch_s{};
  // The 3D model of this satellite and how it was assigned.
  std::string visual_asset_id;
  std::string visual_match;
};

// A catalogue as it was received, its orbits ready to be propagated. Not changed any more once a tick has seen it.
class SatelliteCatalogue {
 public:
  void Add(SatelliteEntry entry);
  [[nodiscard]] std::size_t Size() const { return entries_.size(); }
  [[nodiscard]] const SatelliteEntry& operator[](std::size_t place) const { return entries_[place]; }
  // The last entry with this identifier, null when there is none.
  [[nodiscard]] const SatelliteEntry* Find(const std::string& identifier) const;
  // Entries with one identifier are one object: its number, below `ObjectCount`.
  [[nodiscard]] std::size_t ObjectOf(std::size_t place) const { return objects_[place]; }
  [[nodiscard]] std::size_t ObjectCount() const { return latest_.size(); }

 private:
  struct Known {
    std::size_t object{};
    std::size_t last_place{};
  };
  std::vector<SatelliteEntry> entries_;
  std::vector<std::size_t> objects_;
  std::unordered_map<std::string, Known> latest_;
};

struct SatelliteModel {
  std::string model_id;
  double max_epoch_age_s{};
  double max_future_epoch_s{};
  double max_update_jump_m{};
  double view_margin_deg{3.0};

  [[nodiscard]] static SatelliteModel FromRecord(const foundation::records::Json& definition);
};

// Where the display is looking.
struct ReportedView {
  bool scoped{false};  // false: no view is reported, everything is propagated
  std::optional<satellite::ViewBox> box;
  std::exception_ptr unreadable;  // a view with a side missing is an error once a satellite has to be compared with it
};

// The places in the catalogue that are propagated in a tick.
struct SatellitesDue {
  std::vector<std::size_t> places;
};

// ---------------------------------------------------------------- the tick

// What one provider has delivered, for one tick.
struct ReportedAircraft {
  std::string source;
  Number received_time;
  std::string provenance;
  std::shared_ptr<const aircraft::AircraftObservations> observations;
};
struct ReportedSatellites {
  std::string source;
  Number received_time;
  std::string provenance;
  std::shared_ptr<const SatelliteCatalogue> catalogue;
  SatellitesDue due;  // from LiveSynchronizer::Due
  ReportedView view;
};
using ReportedSource = std::variant<ReportedAircraft, ReportedSatellites>;

// What the operator and the library have decided, as it stands at this tick.
struct TickSettings {
  double retention_s{300.0};  // an aircraft nobody reports is kept this long
  bool estimating{true};
  aircraft::AircraftModel aircraft;
  std::string aircraft_asset_id;
  std::optional<SatelliteModel> satellite;  // needed as soon as a source has satellites
};

using EntityPtr = std::shared_ptr<const TwinEntity>;

class LiveSynchronizer {
 public:
  // The history, if there is one, gets every accepted aircraft report.
  explicit LiveSynchronizer(std::shared_ptr<data::ingestion::AircraftPredictionHistory> history = nullptr);

  // The satellites to propagate for this tick.
  //
  // Without a view every one is due, which is what a catalogue-wide display needs. With one, the tick propagates what was over
  // the view last time (those must be current, they are on screen) plus a slice of the catalogue proportional to the time since
  // the last tick, so every object is examined once per `sweep_s` however fast the caller ticks. The cost of a tick becomes what
  // is on screen plus one slice, instead of the whole catalogue every time.
  //
  // A new catalogue invalidates which objects were overhead in the old one.
  [[nodiscard]] SatellitesDue Due(const std::string& source, const std::shared_ptr<const SatelliteCatalogue>& catalogue,
                                  double target_time, bool scoped, double sweep_s);

  // The entities at `target_time`, in the order in which the sources name them, then the aircraft nobody reports any more.
  // One tick at a time: a second caller waits. A source of satellites comes once in a tick: what is due of it was asked before
  // the tick, with what was overhead then.
  [[nodiscard]] std::vector<EntityPtr> Synchronize(std::span<const ReportedSource> sources, Number target_time,
                                                   std::span<const EntityPtr> previous, const TickSettings& settings);

  // The turn rate measured for an aircraft, whatever model runs. Can be asked while a tick runs.
  [[nodiscard]] std::optional<double> TurnRate(const std::string& entity_id) const;
  [[nodiscard]] std::map<std::string, double> TurnRates() const;
  // The identifiers of the satellites over the view, for each source that has delivered satellites.
  [[nodiscard]] std::map<std::string, std::vector<std::string>> Overhead() const;

 private:
  class Tick;  // the work of one tick, state_synchronization_tick.cpp

  // Where the sweep over the catalogue of one source stands.
  struct Sweep {
    std::shared_ptr<const SatelliteCatalogue> catalogue;
    std::vector<bool> overhead;  // by object
    std::size_t cursor{0};
    std::optional<double> swept_at;
  };
  // The last ground track an aircraft was observed on.
  struct ObservedTrack {
    double observed_at_s{};
    double track_deg{};
  };

  const std::shared_ptr<data::ingestion::AircraftPredictionHistory> history_;
  mutable std::mutex ticking_;
  std::optional<double> clock_;
  std::unordered_map<std::string, Sweep> sweeps_;
  std::unordered_map<std::string, ObservedTrack> tracks_;
  mutable std::mutex turns_lock_;  // for the pages that ask while a tick runs
  std::unordered_map<std::string, double> turns_dps_;
};

}  // namespace aerodt::engine::live_twin
