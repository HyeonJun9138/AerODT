#include "aerodt/engine/live_twin/aircraft/model_setup.hpp"

#include <algorithm>

namespace aerodt::engine::live_twin::aircraft {
namespace {

// {**record, **changes}
void Merge(Json& record, const Json& changes) {
  for (const auto& [name, value] : changes.AsRecord().Members()) record.Set(name, value);
}

}  // namespace

std::pair<Json, std::string> SelectModel(std::string_view kind, const Json& definitions) {
  const Json& definition = definitions.At(kind);
  return {definition, definition.TextOr("visual_asset_id", "generic_" + std::string(kind))};
}

Json::List AircraftModels(const Json& definitions) {
  Json::List offered;
  const Json* const declared = definitions.Find("aircraft_models");
  if (!declared || !declared->Truthy()) return offered;
  for (const Json& model : declared->AsList()) {
    if (model.Flag("model_id")) offered.push_back(model);
  }
  return offered;
}

Json AircraftModelRecord(const Json& definitions, const Json& model_id) {
  Json record = definitions.At("aircraft");
  const Json::List declared = AircraftModels(definitions);
  const auto named = [&declared](const Json& id) {
    return std::find_if(declared.begin(), declared.end(), [&id](const Json& model) { return model.At("model_id") == id; });
  };
  auto chosen = named(model_id);
  if (chosen == declared.end()) chosen = named(record.Get("model_id"));
  if (chosen != declared.end()) Merge(record, *chosen);
  return record;
}

const Json& DefaultEstimation() {
  static const Json policy = Json::Object({{"enabled", true},
                                           {"model", nullptr},
                                           {"prediction", false},
                                           {"prediction_seconds", 15.0},
                                           // Null means the prediction follows whatever the estimator runs.
                                           {"prediction_model", nullptr},
                                           // A UAM is a different prediction with its own models and its own horizon; off unless
                                           // the operator asks for it.
                                           {"uam_prediction", false},
                                           {"uam_prediction_seconds", 60.0},
                                           {"uam_prediction_model", nullptr}});
  return policy;
}

Json EstimationPolicy(const Json& given) {
  Json policy = DefaultEstimation();
  if (given.Truthy()) Merge(policy, given);
  return policy;
}

AircraftModel AircraftModel::FromRecord(const Json& model) {
  AircraftModel read;
  read.model_id = model.At("model_id").AsText();
  read.max_extrapolation_s = model.At("max_extrapolation_seconds").AsReal();
  read.max_bridge_gap_s = model.At("max_bridge_gap_seconds").AsReal();
  read.max_speed_mps = model.At("max_speed_mps").AsReal();
  read.max_climb_mps = model.At("max_climb_mps").AsReal();
  read.correction_s = model.At("correction_seconds").AsReal();
  read.max_innovation_m = model.At("max_innovation_m").AsReal();
  read.innovation_gap_fraction = model.RealOr("innovation_gap_fraction", read.innovation_gap_fraction);
  read.turns = model.Flag("turn");
  read.max_turn_rate_dps = model.RealOr("max_turn_rate_dps", read.max_turn_rate_dps);
  read.turn_blend = model.RealOr("turn_blend", read.turn_blend);
  return read;
}

}  // namespace aerodt::engine::live_twin::aircraft
