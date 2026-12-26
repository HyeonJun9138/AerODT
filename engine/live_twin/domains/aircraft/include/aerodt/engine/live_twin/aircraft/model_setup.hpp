#pragma once

// Which model the twin runs for a kind of object, and with which parameters (the Model Setup step).
//
// Selects among definitions supplied by the composition of the application, never from runtime state. The estimation models an
// operator may choose are declared in the model library (models/motion_models/catalog.json) beside the parameters they share;
// choosing one is the application's decision and arrives here as an id. The pages show these records with all their fields, so
// the choice is made on records; the tick then reads the numbers it needs once, as an `AircraftModel`.

#include <string>
#include <string_view>
#include <utility>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::live_twin::aircraft {

using foundation::records::Json;

// The definition of a kind of object, and the 3D model it is drawn with.
[[nodiscard]] std::pair<Json, std::string> SelectModel(std::string_view kind, const Json& definitions);

// The estimation models an operator may choose for aircraft, in order.
[[nodiscard]] Json::List AircraftModels(const Json& definitions);

// Aircraft parameters with the chosen model's own values applied.
//
// An unknown or missing id falls back to the model the definitions name, so a stored choice that no longer exists still
// produces a working estimator rather than an error at the tick.
[[nodiscard]] Json AircraftModelRecord(const Json& definitions, const Json& model_id = {});

// What the twin does with aircraft observations when nothing has been chosen: fill the gaps between them with the default
// model, and offer no predicted path until a display asks for one.
[[nodiscard]] const Json& DefaultEstimation();

// A complete estimation policy from whatever part of one was given (null for none).
[[nodiscard]] Json EstimationPolicy(const Json& given = {});

// The estimation model of a tick.
struct AircraftModel {
  std::string model_id;
  double max_extrapolation_s{};  // an estimate is carried this long after its observation, then it freezes
  double max_bridge_gap_s{};     // a longer silence starts the track anew
  double max_speed_mps{};        // a report beyond these two is no aircraft
  double max_climb_mps{};
  double correction_s{};      // time constant with which a new observation is absorbed
  double max_innovation_m{};  // a larger error is another position, not a correction ...
  double innovation_gap_fraction{0.0};  // ... where the way flown since the last observation may add this part
  bool turns{false};                    // whether the model carries a turn rate
  double max_turn_rate_dps{3.0};
  double turn_blend{0.6};

  // Of a record of AircraftModelRecord. MissingField when one of the limits without a default is not there.
  [[nodiscard]] static AircraftModel FromRecord(const Json& model);
};

}  // namespace aerodt::engine::live_twin::aircraft
