// One tick: the entities of one instant from the reports of the providers and the entities before it.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <string_view>
#include <utility>

#include "aerodt/engine/live_twin/kinematics_motion.hpp"
#include "aerodt/engine/live_twin/state_synchronization.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::engine::live_twin {
namespace {

namespace geodesy = foundation::geodesy;
using aircraft::AircraftModel;
using aircraft::AircraftObservation;
using foundation::numeric::Distance;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Quotient;
using foundation::records::OrderedMap;

[[nodiscard]] double Apart(const Numbers<3>& a, const Numbers<3>& b) { return Distance(a.Reals(), b.Reals()); }

[[nodiscard]] double SpeedOf(const std::optional<Numbers<3>>& velocity) { return velocity ? Hypot(velocity->Reals()) : 0.0; }

[[nodiscard]] Numbers<3> Between(const Numbers<3>& from, const Numbers<3>& to, double gain) {
  const auto part = [&](std::size_t axis) { return from[axis] + gain * (to[axis] - from[axis]); };
  return {part(0), part(1), part(2)};
}

void PlaceAt(TwinEntity& entity, const geodesy::Geodetic& place) {
  entity.latitude_deg = place.latitude_deg;
  entity.longitude_deg = place.longitude_deg;
  entity.altitude_m = place.altitude_m;
}

}  // namespace

class LiveSynchronizer::Tick {
 public:
  Tick(LiveSynchronizer& twin, Number target_time, std::span<const EntityPtr> previous, const TickSettings& settings)
      : twin_(twin), target_(target_time), settings_(settings) {
    old_.Reserve(previous.size());
    for (const EntityPtr& entity : previous) old_.Set(entity->entity_id, entity);
  }

  void Add(const ReportedAircraft& source);
  void Add(const ReportedSatellites& source);
  void KeepMissingAircraft();
  // Ends the tick: what was measured for an aircraft goes with the aircraft.
  [[nodiscard]] std::vector<EntityPtr> Finish();

 private:
  void Put(TwinEntity entity) {
    const auto stored = std::make_shared<const TwinEntity>(std::move(entity));
    result_.Set(stored->entity_id, stored);
  }
  [[nodiscard]] const TwinEntity* Prior(const std::string& entity_id) const {
    const EntityPtr* const found = old_.Find(entity_id);
    return found ? found->get() : nullptr;
  }
  // The turn rate the model would carry for that aircraft.
  [[nodiscard]] std::optional<double> TurnRate(const std::string& entity_id) const {
    return settings_.aircraft.turns ? twin_.TurnRate(entity_id) : std::nullopt;
  }
  void MeasureTurn(const std::string& entity_id, const AircraftObservation& observation);
  [[nodiscard]] TwinEntity Carried(const TwinEntity& entity) const {
    return AdvancePrevious(entity, target_, TurnRate(entity.entity_id), settings_.estimating);
  }
  [[nodiscard]] bool IsUsable(const AircraftObservation& observation) const;
  [[nodiscard]] TwinEntity Observed(const ReportedAircraft& source, const std::string& entity_id,
                                    const AircraftObservation& observation, const Motion& reported) const;
  void Correct(const TwinEntity& previous, TwinEntity& candidate);

  LiveSynchronizer& twin_;
  const Number target_;
  const TickSettings& settings_;
  OrderedMap<std::string_view, EntityPtr> old_;  // the names are those of the entities the caller holds
  OrderedMap<std::string, EntityPtr> result_;
};

// ---------------------------------------------------------------- satellites

void LiveSynchronizer::Tick::Add(const ReportedSatellites& source) {
  const SatelliteModel& model = settings_.satellite.value();
  const SatelliteCatalogue& catalogue = *source.catalogue;
  std::vector<const satellite::Sgp4Orbit*> orbits;
  orbits.reserve(source.due.places.size());
  for (const std::size_t place : source.due.places) orbits.push_back(&catalogue[place].orbit);
  const auto states = satellite::SatelliteStates(orbits, target_, {model.max_future_epoch_s, model.max_epoch_age_s},
                                                 source.view.box, model.view_margin_deg);
  const auto is_carried = [](const satellite::TickState& state) { return state.status == satellite::TickState::Status::kCarried; };
  if (source.view.unreadable && std::any_of(states.begin(), states.end(), is_carried)) {
    std::rethrow_exception(source.view.unreadable);
  }
  const auto found = twin_.sweeps_.find(source.source);
  // Null when a newer catalogue has come in the same tick, or when nobody asked Due() for this one.
  Sweep* const sweep = found != twin_.sweeps_.end() && found->second.catalogue == source.catalogue ? &found->second : nullptr;
  const auto remember = [&](std::size_t place, bool is_overhead) {
    if (sweep) sweep->overhead[catalogue.ObjectOf(place)] = is_overhead;
  };
  for (std::size_t i = 0; i < states.size(); ++i) {
    const satellite::TickState& state = states[i];
    const std::size_t place = source.due.places[i];
    if (!is_carried(state)) {
      // Not over the display: remembered as gone, not carried.
      if (state.status == satellite::TickState::Status::kOutOfView) remember(place, false);
      continue;
    }
    if (source.view.scoped) remember(place, true);
    const SatelliteEntry& entry = catalogue[place];
    TwinEntity entity;
    entity.entity_id = source.source + ":" + entry.identifier;
    entity.name = entry.name;
    entity.kind = "satellite";
    entity.position_ecef_m = state.motion.position_m;
    entity.velocity_ecef_mps = state.motion.velocity_mps;
    PlaceAt(entity, state.place);
    entity.state_time = target_;
    entity.received_time = source.received_time;
    entity.orbit_epoch = entry.epoch_s;
    entity.derivation = "gp_propagated";
    entity.quality = target_.Real() > state.valid_until_s ? "stale" : "valid";
    entity.source = source.source;
    entity.model_id = model.model_id;
    entity.visual_asset_id = entry.visual_asset_id;
    entity.visual_match = entry.visual_match;
    entity.provenance = source.provenance;
    entity.valid_until = state.valid_until_s;
    if (const TwinEntity* const prior = Prior(entity.entity_id)) {
      entity.discontinuity =
          Apart(PredictedState(*prior, target_).position_ecef_m, entity.position_ecef_m) > model.max_update_jump_m;
      entity.continuity_id = prior->continuity_id + (entity.discontinuity ? 1 : 0);
    }
    Put(std::move(entity));
  }
}

// ---------------------------------------------------------------- aircraft

void LiveSynchronizer::Tick::Add(const ReportedAircraft& source) {
  for (const AircraftObservation& observation : source.observations->rows) {
    const std::string entity_id = source.source + ":" + observation.id;
    const TwinEntity* const prior = Prior(entity_id);
    const double seen_before = prior ? prior->observation_time.value().Real() : -std::numeric_limits<double>::infinity();
    if (target_ - MaxOf(observation.observed_at_s, seen_before) > settings_.retention_s) continue;
    if (observation.observed_at_s < seen_before) {  // a late packet: the twin knows better already
      Put(Carried(*prior));
      continue;
    }
    if (!IsUsable(observation)) continue;
    MeasureTurn(entity_id, observation);
    const Motion reported{geodesy::ToEcef(observation.latitude_deg, observation.longitude_deg, observation.altitude_m),
                          geodesy::VelocityEcef(observation.latitude_deg, observation.longitude_deg, observation.track_deg,
                                                observation.speed_mps, observation.vertical_rate_mps)};
    TwinEntity entity = Observed(source, entity_id, observation, reported);
    if (prior) Correct(*prior, entity);
    if (twin_.history_) {
      twin_.history_->Observe(entity_id, {observation.observed_at_s, reported.position_m, reported.velocity_mps},
                              entity.discontinuity);
    }
    Put(std::move(entity));
  }
}

bool LiveSynchronizer::Tick::IsUsable(const AircraftObservation& observation) const {
  const AircraftModel& model = settings_.aircraft;
  return !(observation.speed_mps > model.max_speed_mps || std::abs(observation.vertical_rate_mps) > model.max_climb_mps ||
           observation.observed_at_s > target_ + 2);
}

// The turn a model carries is measured between two *observed* ground tracks. The estimate itself must stay out of that:
// comparing a new report against a heading the model has already turned would measure what is left over and drive the estimate to
// zero rather than to the turn being flown. The same observation arriving again on the next tick has no gap and changes nothing.
void LiveSynchronizer::Tick::MeasureTurn(const std::string& entity_id, const AircraftObservation& observation) {
  const AircraftModel& model = settings_.aircraft;
  const auto [seen, is_new] =
      twin_.tracks_.try_emplace(entity_id, ObservedTrack{observation.observed_at_s, observation.track_deg});
  if (is_new) return;
  const ObservedTrack before = std::exchange(seen->second, {observation.observed_at_s, observation.track_deg});
  if (!model.turns) return;
  const auto measured = TurnRateBetween(before.track_deg, observation.track_deg,
                                        observation.observed_at_s - before.observed_at_s, model.max_turn_rate_dps);
  const auto blended = BlendTurnRate(twin_.TurnRate(entity_id), measured, model.turn_blend);
  if (!blended) return;
  const std::scoped_lock locked(twin_.turns_lock_);
  twin_.turns_dps_[entity_id] = *blended;
}

TwinEntity LiveSynchronizer::Tick::Observed(const ReportedAircraft& source, const std::string& entity_id,
                                            const AircraftObservation& observation, const Motion& reported) const {
  const AircraftModel& model = settings_.aircraft;
  const double observed = observation.observed_at_s;
  const double valid_until = observed + model.max_extrapolation_s;
  const double dt = settings_.estimating ? MaxOf(0.0, MinOf(target_, valid_until) - observed) : 0.0;
  const std::optional<double> turn = TurnRate(entity_id);
  const Motion moved = AdvanceState(reported.position_m, reported.velocity_mps,
                                    UpAt(observation.latitude_deg, observation.longitude_deg), turn, dt);
  TwinEntity entity;
  entity.entity_id = entity_id;
  entity.name = observation.name;
  entity.kind = "aircraft";
  entity.position_ecef_m = moved.position_m;
  entity.velocity_ecef_mps = moved.velocity_mps;
  PlaceAt(entity, geodesy::FromEcef(moved.position_m));
  entity.heading_deg = FloorModulo(observation.track_deg + turn.value_or(0.0) * dt, 360.0);
  entity.state_time = target_;
  entity.observation_time = observed;
  entity.received_time = source.received_time;
  entity.derivation = dt == 0 ? "observed" : "estimated";
  entity.quality = target_.Real() > valid_until ? "stale" : "valid";
  entity.source = source.source;
  entity.model_id = model.model_id;
  entity.visual_asset_id = settings_.aircraft_asset_id;
  entity.provenance = source.provenance;
  entity.orientation_source = "ground_track";
  entity.valid_until = valid_until;
  entity.visual_match = "representative";
  return entity;
}

void LiveSynchronizer::Tick::Correct(const TwinEntity& previous, TwinEntity& candidate) {
  const AircraftModel& model = settings_.aircraft;
  const Numbers<3> predicted =
      PredictedState(previous, target_, TurnRate(previous.entity_id), settings_.estimating).position_ecef_m;
  const double gap = MaxOf(0.0, candidate.observation_time.value() - previous.observation_time.value());
  const double error = Apart(predicted, candidate.position_ecef_m);
  // Error grows with the time the prior had to bridge; only excess is implausible.
  const double speed = MaxOf(SpeedOf(previous.velocity_ecef_mps), SpeedOf(candidate.velocity_ecef_mps));
  const double allowed = model.max_innovation_m + model.innovation_gap_fraction * speed * gap;
  if (gap > model.max_bridge_gap_s || error > allowed) {
    // After a long loss or an unrelated position, do not invent smooth travel, and do not carry a turn measured before the
    // break.
    const std::scoped_lock locked(twin_.turns_lock_);
    twin_.turns_dps_.erase(previous.entity_id);
    candidate.discontinuity = true;
    candidate.continuity_id = previous.continuity_id + 1;
    return;
  }
  candidate.continuity_id = previous.continuity_id;
  if (!settings_.estimating) return;  // the observation is the state, with nothing blended in
  const double dt = MaxOf(0.0, target_ - previous.state_time);
  const double gain = 1 - std::exp(Quotient(-dt, model.correction_s));
  const Numbers<3> observed_velocity = *candidate.velocity_ecef_mps;
  candidate.position_ecef_m = Between(predicted, candidate.position_ecef_m, gain);
  candidate.velocity_ecef_mps = Between(previous.velocity_ecef_mps.value_or(observed_velocity), observed_velocity, gain);
  candidate.heading_deg = BlendHeading(previous.heading_deg, candidate.heading_deg, gain);
  PlaceAt(candidate, geodesy::FromEcef(candidate.position_ecef_m));
  candidate.derivation = "estimated";
}

// Missing aircraft are retained as stale observations, not erased at every batch.
void LiveSynchronizer::Tick::KeepMissingAircraft() {
  for (const auto& [entity_id, entity] : old_) {
    if (entity->kind != "aircraft" || !entity->observation_time || result_.Contains(entity->entity_id)) continue;
    if (target_ - *entity->observation_time <= settings_.retention_s) Put(Carried(*entity));
  }
}

std::vector<EntityPtr> LiveSynchronizer::Tick::Finish() {
  const auto is_gone = [this](const auto& entry) { return !result_.Contains(entry.first); };
  std::erase_if(twin_.tracks_, is_gone);
  {
    const std::scoped_lock locked(twin_.turns_lock_);
    std::erase_if(twin_.turns_dps_, is_gone);
  }
  if (twin_.history_) twin_.history_->Keep([this](const std::string& entity_id) { return result_.Contains(entity_id); });
  std::vector<EntityPtr> entities;
  entities.reserve(result_.Size());
  for (const auto& [entity_id, entity] : result_) entities.push_back(entity);
  return entities;
}

// ---------------------------------------------------------------- the order of a tick

std::vector<EntityPtr> LiveSynchronizer::Synchronize(std::span<const ReportedSource> sources, Number target_time,
                                                     std::span<const EntityPtr> previous, const TickSettings& settings) {
  RequireMoment(target_time);
  const std::scoped_lock locked(ticking_);
  if (history_ && clock_ && target_time.Real() < *clock_) history_->Clear();
  clock_ = target_time;
  Tick tick(*this, target_time, previous, settings);
  for (const ReportedSource& source : sources) {
    std::visit([&tick](const auto& reported) { tick.Add(reported); }, source);
  }
  tick.KeepMissingAircraft();
  return tick.Finish();
}

}  // namespace aerodt::engine::live_twin
