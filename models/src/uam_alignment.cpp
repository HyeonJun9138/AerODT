#include "aerodt/models/uam_alignment.hpp"

#include <algorithm>
#include <stdexcept>

namespace aerodt::models {

using foundation::records::Json;

const std::vector<AlignmentBounds>& BoundsOfAlignment() {
  using Settings = AlignmentSettings;
  static const std::vector<AlignmentBounds> bounds{{"coast_seconds", &Settings::coast_seconds, 0, 5},
                                                   {"gate_sigma", &Settings::gate_sigma, 3, 8},
                                                   {"attitude_seconds", &Settings::attitude_seconds, .02, .5},
                                                   {"max_sigma_m", &Settings::max_sigma_m, 3, 100},
                                                   {"max_alignment_skew_s", &Settings::max_alignment_skew_s, .05, 1}};
  return bounds;
}

AlignmentSettings AlignmentSettings::With(const Json& changes) const {
  const auto known = [](std::string_view name) {
    return name == "enabled" ||
           std::ranges::any_of(BoundsOfAlignment(), [&](const AlignmentBounds& bounds) { return bounds.name == name; });
  };
  if (!changes.IsRecord() ||
      !std::ranges::all_of(changes.AsRecord().Members(), [&](const auto& member) { return known(member.first); })) {
    throw std::invalid_argument("지원하지 않는 정렬 설정입니다.");
  }
  AlignmentSettings result = *this;
  if (const Json* const switched = changes.Find("enabled")) {
    if (!switched->IsBool()) throw std::invalid_argument("안정화 켜짐 값이 올바르지 않습니다.");
    result.enabled = switched->AsBool();
  }
  for (const auto& [name, setting, low, high] : BoundsOfAlignment()) {
    const Json* const value = changes.Find(name);
    if (!value) continue;
    if (!value->IsNumber() || !(low <= value->AsReal() && value->AsReal() <= high)) {
      throw std::invalid_argument(std::string(name) + ": " + Json(low).Dump() + " ~ " + Json(high).Dump() + " 범위입니다.");
    }
    result.*setting = value->AsNumber();
  }
  return result;
}

Json AlignmentSettings::ToRecord() const {
  return Json::Object({{"enabled", enabled},
                       {"coast_seconds", coast_seconds},
                       {"gate_sigma", gate_sigma},
                       {"attitude_seconds", attitude_seconds},
                       {"max_sigma_m", max_sigma_m},
                       {"max_alignment_skew_s", max_alignment_skew_s}});
}

ProcessVariance ProcessVariance::FromRecord(const Json& record) {
  ProcessVariance variance;
  for (const auto& [phase, value] : record.AsRecord().Members()) variance.by_phase_.emplace_back(phase, value.AsReal());
  variance.default_ = record.At("default").AsReal();
  return variance;
}

double ProcessVariance::Of(std::string_view phase) const {
  const auto found = std::ranges::find(by_phase_, phase, [](const auto& entry) -> std::string_view { return entry.first; });
  return found == by_phase_.end() ? default_ : found->second;
}

GroundConstraints GroundConstraints::FromRecord(const Json& record) {
  return {.acquire_seconds = record.At("acquire_seconds").AsReal(),
          .acquire_speed_mps = record.At("acquire_speed_mps").AsReal(),
          .release_speed_mps = record.At("release_speed_mps").AsReal(),
          .max_angular_rate_radps = record.At("max_angular_rate_radps").AsReal(),
          .max_sample_age_s = record.At("max_sample_age_s").AsReal(),
          .hold_grace_s = record.At("hold_grace_s").AsReal(),
          .surface_gate_m = record.At("surface_gate_m").AsReal(),
          .attitude_gate_deg = record.At("attitude_gate_deg").AsReal(),
          .attitude_gate_sigma = record.At("attitude_gate_sigma").AsReal(),
          .motion_confirm_samples = record.At("motion_confirm_samples").AsInteger(),
          .position_gate_sigma = record.At("position_gate_sigma").AsReal(),
          .minimum_position_gate_m = record.At("minimum_position_gate_m").AsReal()};
}

AlignmentModel AlignmentModel::FromRecord(const Json& model) {
  const Json& defaults = model.At("defaults");
  return {.defaults = {.enabled = defaults.At("enabled").AsBool(),
                       .coast_seconds = defaults.At("coast_seconds").AsNumber(),
                       .gate_sigma = defaults.At("gate_sigma").AsNumber(),
                       .attitude_seconds = defaults.At("attitude_seconds").AsNumber(),
                       .max_sigma_m = defaults.At("max_sigma_m").AsNumber(),
                       .max_alignment_skew_s = defaults.At("max_alignment_skew_s").AsNumber()},
          .process_variance = ProcessVariance::FromRecord(model.At("process_variance")),
          .reacquire_samples = model.At("reacquire_samples").AsInteger(),
          .ground_constraints = GroundConstraints::FromRecord(model.At("ground_constraints")),
          .attitude_max_rate_dps = model.At("attitude_max_rate_dps").AsReal(),
          .expiry_seconds = model.At("expiry_seconds").AsReal()};
}

}  // namespace aerodt::models
