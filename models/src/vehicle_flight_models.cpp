#include "aerodt/models/vehicle_flight_models.hpp"

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <fstream>
#include <ios>
#include <iterator>
#include <stdexcept>
#include <string_view>
#include <system_error>
#include <utility>

#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::models {
namespace {

using foundation::records::Json;

constexpr const char* kStandardAircraft = "projectairsim_airtaxi";

// Aircraft whose dynamics moved off a shared model: to a package of their own (Joby, AMVLab) or to the closest shape class
// (ADR 20261125_amvlab_eight_tilt). A plan saved while one of them still pinned the shared model keeps what it recorded.
// KP-2A flew the shared 1,600 kg front-tilt model until it took the values of the VDT airframe
// (ADR 20261214_kp2a_dynamics_tiers).
std::optional<std::string> EarlierModel(const std::optional<std::string>& asset_id) {
  static constexpr std::string_view kSharedQuad[] = {"joby_s4",          "amvlab_evtol",         "x_57",
                                                     "nasa_lift_cruise", "nasa_multi_tiltrotor", "nasa_tiltduct_direct",
                                                     "nasa_tiltduct_cross"};
  if (!asset_id) return std::nullopt;
  if (*asset_id == "kp2a") return "front_tilt1600";
  if (std::ranges::find(kSharedQuad, *asset_id) != std::end(kSharedQuad)) return "quad_tilt1600";
  return std::nullopt;
}

std::string Shown(const std::optional<std::string>& id) { return id ? foundation::text::Quoted(*id) : "None"; }

Json ReadJson(const std::filesystem::path& path) {
  errno = 0;
  std::ifstream file(path, std::ios::binary);
  if (!file) {
    const std::error_code reason(errno ? errno : ENOENT, std::generic_category());
    throw std::filesystem::filesystem_error("aircraft package", path, reason);
  }
  return Json::Parse(std::string{std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()});
}

// The folder of a package. Names in a JSON text are UTF-8 on every computer.
std::filesystem::path FolderOf(const std::filesystem::path& packages, const Json& entry) {
  const std::string& name = entry.At("package").AsText();
  return packages / std::filesystem::path(std::u8string(name.begin(), name.end()));
}

std::vector<std::string> IdsIn(const Json& manifest, std::string_view name) {
  std::vector<std::string> ids;
  if (const Json* const list = manifest.Find(name)) {
    for (const Json& id : list->AsList()) ids.push_back(id.AsText());
  }
  return ids;
}

std::shared_ptr<const FlightModel> ReadModel(const std::string& id, const Json& entry, const Json& aircraft,
                                             const std::filesystem::path& packages) {
  const Json manifest = ReadJson(FolderOf(packages, entry) / "manifest.json");
  std::vector<std::string> tilting = IdsIn(manifest, "front_rotor_ids");
  const std::vector<std::string> rear = IdsIn(manifest, "rear_rotor_ids");
  std::vector<std::string> rotors = tilting;
  rotors.insert(rotors.end(), rear.begin(), rear.end());
  if (manifest.At("airframe") != Json("vtol-front-tiltrotor")) tilting = rotors;
  std::ranges::sort(rotors);
  std::ranges::sort(tilting);
  const auto bound_to_this = [&] {
    const Json* const bound = aircraft.Find(manifest.At("visual_asset_id").AsText());
    return bound && *bound == Json(id);
  };
  if (manifest.At("airframe") != manifest.At("model").At("airframe-setup") || manifest.At("physics") != Json("fast-physics") ||
      std::ranges::adjacent_find(rotors) != rotors.end() || manifest.At("rotor_count") != Json(rotors.size()) ||
      manifest.At("tilt_count") != Json(tilting.size()) || !bound_to_this()) {
    throw std::invalid_argument("flight_model: inconsistent aircraft package " + Shown(id));
  }
  std::optional<HandTurn> hand_turn;
  if (const Json* const given = entry.Find("hand_turn")) {
    hand_turn = HandTurn{given->At("acceleration_mps2").AsReal(), given->At("slowest_mps").AsReal()};
    if (!(hand_turn->acceleration_mps2 > 0) || !(hand_turn->slowest_mps > 0)) {
      throw std::invalid_argument("flight_model: hand_turn of " + Shown(id));
    }
  }
  std::optional<HandCruise> hand_cruise;
  if (const Json* const given = entry.Find("hand_cruise")) hand_cruise = HandCruise::FromRecord(*given);
  return std::make_shared<const FlightModel>(FlightModel{.id = id,
                                                         .package_id = manifest.At("package_id").AsText(),
                                                         .package_version = manifest.At("version").AsText(),
                                                         .airframe = manifest.At("airframe").AsText(),
                                                         .controller_id = manifest.At("controller").AsText(),
                                                         .mass_kg = manifest.At("model").At("mass_kg").AsReal(),
                                                         .rotor_count = static_cast<std::int64_t>(rotors.size()),
                                                         .tilt_count = static_cast<std::int64_t>(tilting.size()),
                                                         .tested_cruise_mps = manifest.At("validated_cruise_mps").AsReal(),
                                                         .label = entry.At("label").AsText(),
                                                         .native_variant = entry.At("native_variant").AsText(),
                                                         .visual_asset_id = manifest.At("visual_asset_id").AsText(),
                                                         .rotor_ids = std::move(rotors),
                                                         .tilting_rotor_ids = std::move(tilting),
                                                         .hand_turn = hand_turn,
                                                         .hand_cruise = hand_cruise});
}

EtaPerformance ReadTiming(const Json& entry, const std::filesystem::path& packages) {
  const Json values = ReadJson(FolderOf(packages, entry) / "eta_estimation.json");
  if (values.Get("schema_version") != Json(1)) throw std::invalid_argument("eta_estimation: unsupported schema");
  EtaPerformance timing{.acceleration_mps2 = values.At("acceleration_mps2").AsReal(),
                        .turn_acceleration_mps2 = values.At("turn_acceleration_mps2").AsReal(),
                        .turn_speed_mps = values.At("turn_speed_mps").AsReal(),
                        .transition_s = values.At("transition_s").AsReal(),
                        .corners = {}};
  for (const double value :
       {timing.acceleration_mps2, timing.turn_acceleration_mps2, timing.turn_speed_mps, timing.transition_s}) {
    if (!std::isfinite(value) || value <= 0.0) {
      throw std::invalid_argument("eta_estimation: coefficients must be finite and positive");
    }
  }
  if (const Json* const given = values.Find("corners")) {
    EtaPerformance::Corners& corners = timing.corners;
    corners = {.rotor_mps = given->At("rotor_mps").AsReal(),
               .wing_mps = given->At("wing_mps").AsReal(),
               .lateral_mps2 = given->At("lateral_mps2").AsReal(),
               .braking_response_s = given->At("braking_response_s").AsReal(),
               .budgets_braking = given->Find("budgets_braking") && given->At("budgets_braking").AsBool()};
    for (const double value : {corners.rotor_mps, corners.wing_mps, corners.lateral_mps2, corners.braking_response_s}) {
      if (!std::isfinite(value) || value < 0.0)
        throw std::invalid_argument("eta_estimation: corners must be finite and not negative");
    }
  }
  if (const Json* const given = values.Find("change_to_the_wing")) {
    timing.climbs_slowly_below_mps = given->At("below_mps").AsReal();
    timing.climbs_slowly_mps = given->At("climb_mps").AsReal();
    if (!(timing.climbs_slowly_below_mps > 0.0) || !(timing.climbs_slowly_mps > 0.0))
      throw std::invalid_argument("eta_estimation: change_to_the_wing must be positive");
  }
  if (const Json* const given = values.Find("slows_on_wing_mps2")) {
    timing.slows_on_wing_mps2 = given->AsReal();
    if (!std::isfinite(timing.slows_on_wing_mps2) || timing.slows_on_wing_mps2 <= 0.0)
      throw std::invalid_argument("eta_estimation: slows_on_wing_mps2 must be finite and positive");
  }
  if (const Json* const given = values.Find("change_to_the_rotors")) {
    timing.to_the_rotors = {.decides_in_s = given->At("decides_in_s").AsReal(),
                            .answers_in_s = given->At("answers_in_s").AsReal(),
                            .levels_off_m = given->Find("levels_off_m") ? given->At("levels_off_m").AsReal() : 0.0};
    for (const double value : {timing.to_the_rotors->decides_in_s, timing.to_the_rotors->answers_in_s, timing.to_the_rotors->levels_off_m}) {
      if (!std::isfinite(value) || value < 0.0)
        throw std::invalid_argument("eta_estimation: change_to_the_rotors must be finite and not negative");
    }
  }
  return timing;
}

template <typename Read>
auto Tried(const Read& read) -> std::variant<decltype(read()), std::exception_ptr> {
  try {
    return read();
  } catch (...) {
    return std::current_exception();
  }
}
template <typename Value>
const Value& Given(const std::variant<Value, std::exception_ptr>& loaded) {
  if (const auto* const fault = std::get_if<std::exception_ptr>(&loaded)) std::rethrow_exception(*fault);
  return std::get<Value>(loaded);
}

}  // namespace

HandCruise HandCruise::FromRecord(const Json& record) {
  const auto figure = [&](std::string_view name) { return record.At(name).AsReal(); };
  std::optional<HandCruise::SlowBrake> slow_brake;
  if (const Json* const given = record.Find("slow_brake")) {
    slow_brake = {.brake_mps2 = given->At("brake_mps2").AsReal(), .until_mps = given->At("until_mps").AsReal()};
  }
  std::optional<HandCruise::Battery> battery;
  if (const Json* const given = record.Find("battery")) {
    battery = {.rotors_pct = given->At("rotors_pct").AsReal(),
               .change_pct = given->At("change_pct").AsReal(),
               .hover_pct_per_s = given->At("hover_pct_per_s").AsReal()};
  }
  const Json* const turn_lag = record.Find("turn_lag_s");
  const Json* const levels_off = record.Find("levels_off_m");
  const Json* const in_gusts = record.Find("in_gusts");
  const HandCruise hand{.lowest_m = figure("lowest_m"),
                        .usual_mps = figure("usual_mps"),
                        .slowest_mps = figure("slowest_mps"),
                        .fastest_mps = figure("fastest_mps"),
                        .slowest_ground_mps = figure("slowest_ground_mps"),
                        .turn_mps2 = figure("turn_mps2"),
                        .climb_mps = figure("climb_mps"),
                        .stop_lag_s = figure("stop_lag_s"),
                        .stop_lag_climbing_s = figure("stop_lag_climbing_s"),
                        .turn_lag_s = turn_lag ? turn_lag->AsReal() : 0.0,
                        .slow_brake = slow_brake,
                        .battery = battery,
                        .levels_off_m = levels_off ? levels_off->AsReal() : HandCruise::kLevelsOffM,
                        .in_gusts = in_gusts ? in_gusts->AsReal() : HandCruise::kInGusts};
  const bool speeds = 0 < hand.slowest_mps && hand.slowest_mps <= hand.usual_mps && hand.usual_mps <= hand.fastest_mps;
  if (!speeds || !(hand.lowest_m > 0) || !(hand.slowest_ground_mps >= 0) || !(hand.turn_mps2 > 0) || !(hand.climb_mps > 0) ||
      !(hand.stop_lag_s >= 0) || !(hand.stop_lag_climbing_s >= 0) || !(hand.turn_lag_s >= 0) ||
      !(hand.levels_off_m > 0) || !(hand.in_gusts >= 1) || (slow_brake && !(slow_brake->brake_mps2 > 0 && slow_brake->until_mps >= 0)) ||
      (battery && !(battery->rotors_pct >= 0 && battery->change_pct >= 0 && battery->hover_pct_per_s >= 0))) {
    throw std::invalid_argument("hand_cruise: figures nobody can fly by");
  }
  return hand;
}

double HandCruise::MostTurnRadps(double speed_mps) const { return turn_mps2 / std::max(speed_mps, 4.0); }

Json FlightModel::Reference() const {
  return Json::Object({{"id", id},
                       {"package_id", package_id},
                       {"package_version", package_version},
                       {"airframe", airframe},
                       {"controller_id", controller_id},
                       {"mass_kg", mass_kg},
                       {"rotor_count", rotor_count},
                       {"tilt_count", tilt_count},
                       {"tested_cruise_mps", tested_cruise_mps},
                       {"label", label}});
}

FlightModelCatalog::FlightModelCatalog(const std::filesystem::path& packages) {
  const Json bindings = ReadJson(packages / "flight_model_bindings.json");
  const Json& aircraft = bindings.At("aircraft");
  for (const auto& [asset_id, model] : aircraft.AsRecord().Members()) aircraft_.emplace(asset_id, model.AsText());
  for (const auto& [id, entry] : bindings.At("models").AsRecord().Members()) {
    packages_.emplace(id, Package{.model = Tried([&] { return ReadModel(id, entry, aircraft, packages); }),
                                  .timing = Tried([&] { return ReadTiming(entry, packages); })});
  }
}

const std::shared_ptr<const FlightModel>& FlightModelCatalog::Model(const std::optional<std::string>& id) const {
  const auto found = id ? packages_.find(*id) : packages_.end();
  if (found == packages_.end()) throw std::invalid_argument("flight_model: unknown model " + Shown(id));
  return Given(found->second.model);
}

const std::shared_ptr<const FlightModel>& FlightModelCatalog::ForAircraft(const std::optional<std::string>& asset_id) const {
  const std::string asked = asset_id && !asset_id->empty() ? *asset_id : kStandardAircraft;
  const auto found = aircraft_.find(asked);
  if (found == aircraft_.end()) throw std::invalid_argument("flight_model: no dynamics/controller binding for " + Shown(asked));
  return Model(found->second);
}

const std::shared_ptr<const FlightModel>& FlightModelCatalog::ForPlan(const std::optional<std::string>& asset_id,
                                                                      const Json& saved) const {
  const auto& selected = ForAircraft(asset_id);
  if (saved.IsNull() || saved == selected->Reference()) return selected;
  if (const std::optional<std::string> earlier = EarlierModel(asset_id)) {
    const auto& original = Model(earlier);
    if (saved == original->Reference()) return original;
  }
  throw std::invalid_argument("flight_model: 기체 모델 설정이 변경되었습니다. 계획을 다시 생성하세요.");
}

const EtaPerformance& FlightModelCatalog::TimingOf(const std::optional<std::string>& id) const {
  static const EtaPerformance kWithoutModel;
  if (!id) return kWithoutModel;
  static_cast<void>(Model(id));  // an unknown or broken binding stays a fault of the configuration
  return Given(packages_.find(*id)->second.timing);
}

}  // namespace aerodt::models
