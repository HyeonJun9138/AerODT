#include <array>
#include <cmath>
#include <limits>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <variant>

#include "aerodt/engine/control/vdt_controller.hpp"

// The numbers the control law flies with: read from an aircraft's profile, changed by a tuning preset, checked.

namespace aerodt::engine::control {

namespace {

using foundation::records::Json;
using foundation::records::MissingField;

constexpr double kInfinity = std::numeric_limits<double>::infinity();

// ---- the names of the numbers -------------------------------------------------------------------------------------------

struct Range {  // inclusive
  double low{};
  double high{};
};

// A number of a section under its name in the records. `accepted` are the values a preset may give it. Only the numbers added
// on 2026-11-28 have such a range. The earlier ones keep their rules: limits 0 < value <= 20 x default, profile values above
// 0, handling values from 0, gains 0.4-2 x default.
template <typename Section>
struct NamedNumber {
  std::string_view name;
  std::variant<double Section::*, std::optional<double> Section::*> member;
  std::optional<Range> accepted{};

  void Set(Section& section, double value) const {
    std::visit([&](auto at) { section.*at = value; }, member);
  }
  [[nodiscard]] std::optional<double> Of(const Section& section) const {
    return std::visit([&](auto at) { return std::optional<double>(section.*at); }, member);
  }
};

constexpr NamedNumber<ControlLimits> kLimitNumbers[]{
    {"pitch_limit_rad", &ControlLimits::pitch_limit_rad},
    {"bank_limit_rad", &ControlLimits::bank_limit_rad},
    {"pedal_sideslip_limit_rad", &ControlLimits::pedal_sideslip_limit_rad, Range{0.0, foundation::numeric::Radians(15.0)}},
    {"lateral_accel_mps2", &ControlLimits::lateral_accel_mps2},
    {"climb_accel_mps2", &ControlLimits::climb_accel_mps2},
    {"sink_accel_mps2", &ControlLimits::sink_accel_mps2},
    {"altitude_hold_gain_per_s", &ControlLimits::altitude_hold_gain_per_s},
    {"altitude_hold_rate_mps", &ControlLimits::altitude_hold_rate_mps},
    {"tilt_floor_deg", &ControlLimits::tilt_floor_deg},
    {"tilt_span_deg", &ControlLimits::tilt_span_deg},
    {"lift_tilt_span_deg", &ControlLimits::lift_tilt_span_deg},
    {"position_hold_gain_per_s", &ControlLimits::position_hold_gain_per_s, Range{0.05, 2.0}},
    {"wing_climb_slew_mps2", &ControlLimits::wing_climb_slew_mps2, Range{0.5, 20.0}},
    {"wing_vertical_weight", &ControlLimits::wing_vertical_weight, Range{0.1, 6.0}},
    {"blade_fraction_max", &ControlLimits::blade_fraction_max, Range{0.1, 1.0}},
    {"turn_speed_accel_mps2", &ControlLimits::turn_speed_accel_mps2, Range{1.0, 100.0}},
    {"turn_speed_release_mps2", &ControlLimits::turn_speed_release_mps2, Range{0.05, 5.0}},
    {"turn_margin_min_tilt_deg", &ControlLimits::turn_margin_min_tilt_deg, Range{0.0, 85.0}},
    {"accel_jerk_mps3", &ControlLimits::accel_jerk_mps3, Range{0.1, 50.0}},
    {"pitch_rate_dps", &ControlLimits::pitch_rate_dps, Range{2.0, 120.0}},
    {"bank_rate_dps", &ControlLimits::bank_rate_dps, Range{2.0, 120.0}},
    {"shaping_min_airspeed_mps", &ControlLimits::shaping_min_airspeed_mps, Range{0.0, 100.0}},
    {"conversion_accel_margin_mps2", &ControlLimits::conversion_accel_margin_mps2, Range{0.0, 5.0}},
    {"conversion_fold_deg_per_mps2", &ControlLimits::conversion_fold_deg_per_mps2, Range{1.0, 100.0}},
    {"conversion_accel_filter_s", &ControlLimits::conversion_accel_filter_s, Range{0.05, 5.0}},
    {"tail_lift_compensation", &ControlLimits::tail_lift_compensation, Range{0.0, 1.0}},
    {"hover_pitch_limit_rad", &ControlLimits::hover_pitch_limit_rad, Range{0.1, 0.7}},
    {"hover_bank_limit_rad", &ControlLimits::hover_bank_limit_rad, Range{0.1, 0.8}},
};

constexpr NamedNumber<ProfileValues> kProfileNumbers[]{
    {"cruise_mps", &ProfileValues::cruise_mps},
    {"transition_start_mps", &ProfileValues::transition_start_mps},
    {"full_tilt_mps", &ProfileValues::full_tilt_mps},
    {"acceleration_limit_mps2", &ProfileValues::acceleration_limit_mps2},
    {"deceleration_limit_mps2", &ProfileValues::deceleration_limit_mps2},
    {"turn_jerk_mps3", &ProfileValues::turn_jerk_mps3},
    {"blade_reference_mps", &ProfileValues::blade_reference_mps},
    {"conversion_tilt_rate_deg_s", &ProfileValues::conversion_tilt_rate_deg_s},
    {"hover_acceleration_limit_mps2", &ProfileValues::hover_acceleration_limit_mps2, Range{0.1, 6.0}},
    {"cruise_acceleration_limit_mps2", &ProfileValues::cruise_acceleration_limit_mps2, Range{0.1, 6.0}},
    {"auto_deceleration_limit_mps2", &ProfileValues::auto_deceleration_limit_mps2, Range{0.1, 6.0}},
    {"braking_blend_start_mps", &ProfileValues::braking_blend_start_mps, Range{0.5, 120.0}},
    {"braking_blend_full_mps", &ProfileValues::braking_blend_full_mps, Range{0.5, 120.0}},
    {"auto_braking_blend", &ProfileValues::auto_braking_blend, Range{0.0, 1.0}},
    {"climb_release_gain_per_s", &ProfileValues::climb_release_gain_per_s, Range{0.1, 40.0}},
};

constexpr NamedNumber<HandlingValues> kHandlingNumbers[]{
    {"climb_angle_deg", &HandlingValues::climb_angle_deg},
    {"descent_angle_deg", &HandlingValues::descent_angle_deg},
    {"tilt_rate_factor", &HandlingValues::tilt_rate_factor},
    {"speed_up_mps", &HandlingValues::speed_up_mps},
    {"speed_down_mps", &HandlingValues::speed_down_mps},
    {"turn_accel_mps2", &HandlingValues::turn_accel_mps2},
    {"return_tilt_rate_factor", &HandlingValues::return_tilt_rate_factor, Range{0.1, 3.0}},
    {"return_deceleration_mps2", &HandlingValues::return_deceleration_mps2, Range{0.1, 6.0}},
};

constexpr NamedNumber<ControlGains> kGainNumbers[]{
    {"attitude_radps", &ControlGains::attitude_radps}, {"yaw_radps", &ControlGains::yaw_radps},
    {"damping", &ControlGains::damping},               {"velocity_gain", &ControlGains::velocity_gain},
    {"vertical_gain", &ControlGains::vertical_gain},   {"tilt_rate_deg_s", &ControlGains::tilt_rate_deg_s},
};

template <typename Section>
[[nodiscard]] const NamedNumber<Section>* NumberNamed(std::span<const NamedNumber<Section>> numbers, std::string_view name) {
  for (const auto& number : numbers)
    if (number.name == name) return &number;
  return nullptr;
}

template <typename Section>
[[nodiscard]] Json RecordOf(std::span<const NamedNumber<Section>> numbers, const Section& section) {
  Json record = Json::Object();
  for (const auto& number : numbers)
    if (const auto value = number.Of(section)) record.Set(std::string(number.name), *value);
  return record;
}

template <typename Section>
void ReadWhatIsThere(std::span<const NamedNumber<Section>> numbers, const Json& record, Section& section) {
  for (const auto& number : numbers)
    if (const auto value = record.RealIf(number.name)) number.Set(section, *value);
}

// ---- reading a profile --------------------------------------------------------------------------------------------------

[[nodiscard]] double Real(const Json& record, std::string_view name) { return record.At(name).AsReal(); }

[[nodiscard]] FadeWindow WindowOf(const Json& pair) { return {pair.At(0).AsReal(), pair.At(1).AsReal()}; }
[[nodiscard]] FadeWindow Window(const Json& record, std::string_view name) { return WindowOf(record.At(name)); }
[[nodiscard]] FadeWindow Window(const Json& record, std::string_view start, std::string_view full) {
  return {Real(record, start), Real(record, full)};
}

// A part of an aircraft's behaviour that may be left out, be null or be empty.
template <typename Part, typename Read>
[[nodiscard]] std::optional<Part> PartOf(const Json& record, std::string_view name, Read&& read) {
  if (!record.Flag(name)) return std::nullopt;
  return read(record.At(name));
}
// A number that turns something on. Zero leaves it off as well.
[[nodiscard]] std::optional<double> SwitchedOn(const Json& record, std::string_view name) {
  const auto value = record.RealIf(name);
  return value && *value != 0.0 ? value : std::nullopt;
}

[[nodiscard]] GroundWindTrim::Crossload CrossloadOf(const Json& record) {
  return {.friction_share = Window(record, "friction_share"),
          .heading_gain = Real(record, "heading_gain"),
          .yaw_damping_s = Real(record, "yaw_damping_s"),
          .lateral_only = record.Flag("lateral_only")};
}

[[nodiscard]] Kp2LawProfile::RotorCrossflow CrossflowOf(const Json& record) {
  using Crossflow = Kp2LawProfile::RotorCrossflow;
  const FadeWindow tilt = Window(record, "tilt_fade_deg");
  return {.tilt_full_deg = tilt.start,
          .tilt_end_deg = tilt.full,
          .forward_floor_mps = Real(record, "forward_floor_mps"),
          .return_slip_deg = Window(record, "return_slip_deg"),
          .hover_slip_deg = Window(record, "hover_slip_deg"),
          .flow_mps = Window(record, "flow_mps"),
          .rate_limit_radps = Real(record, "rate_limit_radps"),
          .turn_gain_per_s = Real(record, "turn_gain_per_s"),
          .hover_yaw = PartOf<Crossflow::HoverYaw>(record, "hover_yaw", [](const Json& yaw) {
            return Crossflow::HoverYaw{.heading_error_deg = Window(yaw, "heading_error_deg"),
                                       .clearance_m = Window(yaw, "clearance_m"),
                                       .max_tilt_deg = Real(yaw, "max_tilt_deg")};
          })};
}

[[nodiscard]] Kp2LawProfile::YawBandwidth YawBandwidthOf(const Json& record) {
  const Json& tilts = record.At("tilt_deg");
  return {.tilt_deg = {tilts.At(0).AsReal(), tilts.At(1).AsReal(), tilts.At(2).AsReal(), tilts.At(3).AsReal()},
          .scale = Real(record, "scale"),
          .full_reverse_authority = Real(record, "full_reverse_authority")};
}

// All a pilot needs in one mode.
[[nodiscard]] HandlingValues CompleteHandlingOf(const Json& record) {
  for (const std::string_view name :
       {"climb_angle_deg", "descent_angle_deg", "tilt_rate_factor", "speed_up_mps", "speed_down_mps", "turn_accel_mps2"}) {
    (void)Real(record, name);  // throws for one that is not there
  }
  return HandlingValues::FromRecord(record);
}

// ---- checking a preset --------------------------------------------------------------------------------------------------

// Finite and small enough: a number of a preset can be anything a file or a message may hold.
[[nodiscard]] bool IsUsable(const Json& value) {
  return value.IsNumber() && !std::isnan(value.AsReal()) && std::abs(value.AsReal()) < 1e308;
}
[[nodiscard]] bool Accepts(const Range& range, const Json& value) {
  return IsUsable(value) && range.low <= value.AsReal() && value.AsReal() <= range.high;
}

// The section of a preset, or null when it is absent, null or empty.
[[nodiscard]] const Json* SectionOf(const Json& preset, std::string_view name) {
  const Json* const section = preset.Find(name);
  return section && section->Truthy() ? section : nullptr;
}

void CheckShape(const Json& preset) {
  constexpr std::array<std::string_view, 4> kSections{"limits", "profile", "handling", "gains"};
  constexpr std::array<std::string_view, 4> kLabels{"name", "name_en", "summary", "summary_en"};
  const auto holds = [](const auto& names, std::string_view name) {
    for (const auto known : names)
      if (known == name) return true;
    return false;
  };
  bool good = preset.IsRecord();
  if (good) {
    for (const auto& [name, value] : preset.AsRecord().Members()) {
      // A section may be absent or null; one that is present must be a mapping.
      const bool section = holds(kSections, name);
      good = good && (section || holds(kLabels, name)) && (!section || value.IsNull() || value.IsRecord());
    }
  }
  if (!good) throw std::invalid_argument("튜닝 프리셋 형식을 확인하세요.");
}

void ReadLimits(const Json& record, ControlLimits& limits) {
  static const ControlLimits kDefaults;
  for (const auto& [name, value] : record.AsRecord().Members()) {
    const auto* const number = NumberNamed<ControlLimits>(kLimitNumbers, name);
    bool good = number != nullptr;
    if (number) {
      const auto usual = number->Of(kDefaults);
      good = number->accepted ? Accepts(*number->accepted, value) ||
                                    (usual == kInfinity && value.IsNumber() && value.AsReal() == kInfinity)
                              : IsUsable(value) && 0.0 < value.AsReal() && value.AsReal() <= 20.0 * *usual;
    }
    if (!good) throw std::invalid_argument("튜닝 한계값을 확인하세요: " + name);
    number->Set(limits, value.AsReal());
  }
}

void ReadProfile(const Json& record, ProfileValues& values) {
  for (const auto& [name, value] : record.AsRecord().Members()) {
    const auto* const number = NumberNamed<ProfileValues>(kProfileNumbers, name);
    const bool good = number && (number->accepted ? Accepts(*number->accepted, value)
                                                  : IsUsable(value) && value.AsReal() > 0.0);
    if (!good) throw std::invalid_argument("튜닝 기체값을 확인하세요: " + name);
    number->Set(values, value.AsReal());
  }
}

void ReadHandling(const Json& record, std::array<std::optional<HandlingValues>, kFlightHandlingCount>& handling) {
  for (const auto& [mode, values] : record.AsRecord().Members()) {
    const auto known = FlightHandlingNamed(mode);
    if (!known || !values.IsRecord()) throw std::invalid_argument("조종 모드를 확인하세요: " + mode);
    HandlingValues& read = handling[static_cast<std::size_t>(*known)].emplace();
    for (const auto& [name, value] : values.AsRecord().Members()) {
      const auto* const number = NumberNamed<HandlingValues>(kHandlingNumbers, name);
      const bool good = number && (number->accepted ? Accepts(*number->accepted, value)
                                                    : IsUsable(value) && value.AsReal() >= 0.0);
      if (!good) throw std::invalid_argument("조종 한계를 확인하세요: " + mode + "." + name);
      number->Set(read, value.AsReal());
    }
  }
}

[[nodiscard]] bool IsWithinReach(double usual, double value) { return 0.4 * usual <= value && value <= 2.0 * usual; }

void ReadGains(const Json& record, const ControlGains& usual, ControlGains& gains) {
  for (const auto& [name, value] : record.AsRecord().Members()) {
    const auto* const number = NumberNamed<ControlGains>(kGainNumbers, name);
    if (!number || !IsUsable(value) || !IsWithinReach(*number->Of(usual), value.AsReal())) {
      throw std::invalid_argument("프리셋 이득을 확인하세요: " + name);
    }
    number->Set(gains, value.AsReal());
  }
}

}  // namespace

// ---- records ------------------------------------------------------------------------------------------------------------

ControlGains ControlGains::FromRecord(const Json& record) {
  ControlGains gains;
  for (const auto& number : kGainNumbers) number.Set(gains, Real(record, number.name));
  return gains;
}
Json ControlGains::ToRecord() const { return RecordOf<ControlGains>(kGainNumbers, *this); }

Json ControlLimits::ToRecord() const { return RecordOf<ControlLimits>(kLimitNumbers, *this); }

ProfileValues ProfileValues::FromRecord(const Json& record) {
  ProfileValues values;
  ReadWhatIsThere<ProfileValues>(kProfileNumbers, record, values);
  return values;
}
Json ProfileValues::ToRecord() const { return RecordOf<ProfileValues>(kProfileNumbers, *this); }
std::optional<double> ProfileValues::ValueOf(std::string_view name) const {
  const auto* const number = NumberNamed<ProfileValues>(kProfileNumbers, name);
  return number ? number->Of(*this) : std::nullopt;
}

HandlingValues HandlingValues::FromRecord(const Json& record) {
  HandlingValues values;
  ReadWhatIsThere<HandlingValues>(kHandlingNumbers, record, values);
  return values;
}
Json HandlingValues::ToRecord() const { return RecordOf<HandlingValues>(kHandlingNumbers, *this); }

GroundWindTrim GroundWindTrim::FromRecord(const Json& record) {
  return {.wind_mps = Window(record, "start_mps", "full_mps"),
          .tail_norm = Real(record, "tail_norm"),
          .full_updraft_mps = Real(record, "full_updraft_mps"),
          .low_gain = Real(record, "low_gain"),
          .unload_start = Real(record, "unload_start"),
          .unload_full = Real(record, "unload_full"),
          .unloaded_gain = Real(record, "unloaded_gain"),
          .yaw_damping_s = Real(record, "yaw_damping_s"),
          .side_trim_fade_mps = record.RealOr("side_trim_fade_mps", 0.0),
          .idle_floor_ratio = record.RealIf("idle_floor_ratio"),
          .preflight = PartOf<NoseDown>(record, "preflight", [](const Json& nose) {
            return NoseDown{.airspeed_mps = Window(nose, "start_mps", "full_mps"), .tail_norm = Real(nose, "tail_norm")};
          }),
          .realignment = PartOf<Realignment>(record, "realign_deg", [&](const Json& error) {
            return Realignment{.error_deg = WindowOf(error), .full_wind_mps = Real(record, "realign_full_mps")};
          }),
          .crossload = PartOf<Crossload>(record, "crossload", CrossloadOf)};
}

RearMotorSchedule RearMotorSchedule::FromRecord(const Json& record) {
  return {.forward_ramp_start_deg = Real(record, "forward_ramp_start_deg"),
          .reverse_throttle_start_s = Real(record, "reverse_throttle_start_s"),
          .reverse_throttle_ramp_s = Real(record, "reverse_throttle_ramp_s")};
}

Kp2LawProfile Kp2LawProfile::FromRecord(const Json& record, const RearMotorSchedule& rear_motors) {
  Kp2LawProfile profile;
  profile.rear_motors = rear_motors;
  profile.gains = ControlGains::FromRecord(record);
  profile.values = ProfileValues::FromRecord(record);
  for (std::size_t mode = 0; mode < kFlightHandlingCount; ++mode) {
    profile.handling[mode] = CompleteHandlingOf(record.At("handling").At(NameOf(static_cast<FlightHandling>(mode))));
  }
  profile.nacelle_acceleration_deg_s2 = Real(record, "nacelle_acceleration_deg_s2");
  profile.yaw_rate_deg_s = Real(record, "yaw_rate_deg_s");
  profile.route_turn_accel_mps2 = record.RealOr("route_turn_accel_mps2", profile.route_turn_accel_mps2);
  profile.landing_alignment_wind_mps = Real(record, "landing_alignment_wind_mps");
  profile.hover_trim_groundspeed_mps = Real(record, "hover_trim_groundspeed_mps");
  profile.sideslip_gain_per_s = Real(record, "sideslip_gain_per_s");
  profile.yaw_rate_damping_gain = Real(record, "yaw_rate_damping_gain");
  const Json& hover_wind = record.At("hover_wind");
  profile.hover_wind = {.pressure_ratio_start = Real(hover_wind, "pressure_ratio_start"),
                        .pressure_ratio_full = Real(hover_wind, "pressure_ratio_full"),
                        .minimum_incidence_deg = Real(hover_wind, "minimum_incidence_deg"),
                        .maximum_bank_rad = Real(hover_wind, "maximum_bank_rad")};

  profile.ground_roll_rate_gain_s = SwitchedOn(record, "ground_roll_rate_gain_s");
  if (profile.ground_roll_rate_gain_s) profile.ground_wind_heading_gain = Real(record, "ground_wind_heading_gain");
  profile.ground_roll_gain_qbar_pa = SwitchedOn(record, "ground_roll_gain_qbar_pa");
  profile.ground_wind_trim = PartOf<GroundWindTrim>(record, "ground_wind_trim", &GroundWindTrim::FromRecord);

  profile.wing_control = PartOf<WingControl>(record, "wing_control", [](const Json& wing) {
    return WingControl{.track_wind_filter_s = Real(wing, "track_wind_filter_s"),
                       .climb_slew_mps2 = Real(wing, "climb_slew_mps2"),
                       .pitch_filter_s = Real(wing, "pitch_filter_s"),
                       .rear_collective_filter_s = Real(wing, "rear_collective_filter_s")};
  });
  profile.hover_vertical_trim = PartOf<VerticalTrim>(record, "hover_vertical_trim", [](const Json& trim) {
    return VerticalTrim{.wind_mps = Window(trim, "start_mps", "full_mps"), .gain_boost = Real(trim, "gain_boost")};
  });
  profile.rotor_crossflow = PartOf<RotorCrossflow>(record, "rotor_crossflow", CrossflowOf);
  profile.conversion_support = PartOf<ConversionSupport>(record, "conversion_support", [](const Json& support) {
    return ConversionSupport{.accel_filter_s = Real(support, "accel_filter_s"),
                             .lookahead_s = Real(support, "lookahead_s"),
                             .hold_deficit_mps = Real(support, "hold_deficit_mps"),
                             .wing_incidence_deg = Real(support, "wing_incidence_deg"),
                             .release_speed_ratio = Real(support, "release_speed_ratio")};
  });
  profile.surface_motion = PartOf<SurfaceMotion>(record, "surface_motion", [](const Json& motion) {
    return SurfaceMotion{.rate_deg_s = Real(motion, "rate_deg_s"), .load_ratio = Window(motion, "load_ratio")};
  });

  const Json& transition = record.At("transition_tuning");
  profile.transition = TransitionTuning::FromRecord(transition);
  profile.surface_slew_deg_s = Real(transition, "surface_slew_deg_s");
  profile.short_stop_tilt_factor = Real(transition, "short_stop_tilt_factor");
  profile.short_stop_low_speed_pitch_deg = transition.RealOr("short_stop_low_speed_pitch_deg", 0.0);
  profile.sink_tilt_reserve_deg = SwitchedOn(transition, "sink_tilt_reserve_deg");
  profile.return_sink_thrust_share = SwitchedOn(transition, "return_sink_thrust_share");
  profile.yaw_assist = PartOf<YawAssist>(transition, "yaw_assist", [](const Json& assist) {
    return YawAssist{.fade_out_deg = Window(assist, "fade_start_deg", "fade_end_deg"),
                     .crossflow_mps = Window(assist, "crossflow_mps"),
                     .max_offset_deg = Real(assist, "max_offset_deg")};
  });
  profile.yaw_bandwidth = PartOf<YawBandwidth>(transition, "yaw_bandwidth", YawBandwidthOf);
  return profile;
}

// ---- the controller's tuning --------------------------------------------------------------------------------------------

TuningPreset Kp2Controller::CheckTuning(const Json& preset) const {
  CheckShape(preset);
  TuningPreset checked;
  checked.gains = profile_.gains;
  if (const Json* const limits = SectionOf(preset, "limits")) ReadLimits(*limits, checked.limits);
  if (const Json* const profile = SectionOf(preset, "profile")) ReadProfile(*profile, checked.profile);

  const auto in_force = [&](std::optional<double> ProfileValues::* value, const char* name) {
    if (checked.profile.*value) return *(checked.profile.*value);
    if (!(profile_.values.*value)) throw MissingField(name);
    return *(profile_.values.*value);
  };
  const double start = in_force(&ProfileValues::transition_start_mps, "transition_start_mps");
  const double full_tilt = in_force(&ProfileValues::full_tilt_mps, "full_tilt_mps");
  if (full_tilt <= start) throw std::invalid_argument("완전 틸트 속도는 천이 시작 속도보다 커야 합니다.");
  if (checked.profile.braking_blend_full_mps.value_or(full_tilt) <= checked.profile.braking_blend_start_mps.value_or(start)) {
    throw std::invalid_argument("제동 피치 전환 속도는 시작 속도보다 커야 합니다.");
  }

  if (const Json* const handling = SectionOf(preset, "handling")) ReadHandling(*handling, checked.handling);
  if (const Json* const gains = SectionOf(preset, "gains")) ReadGains(*gains, profile_.gains, checked.gains);
  return checked;
}

void Kp2Controller::ApplyTuning(std::optional<std::string> name, TuningPreset preset) {
  preset_name_ = std::move(name);
  tuning_ = std::move(preset);
  Resolve();
  memory.shaping = {};
}

void Kp2Controller::ClearTuning() {
  TuningPreset own;
  own.gains = profile_.gains;
  ApplyTuning(std::nullopt, std::move(own));
}

void Kp2Controller::Tune(const Json& gains) {
  bool named = gains.IsRecord() && !gains.AsRecord().Empty();
  if (named) {
    for (const auto& [name, value] : gains.AsRecord().Members())
      named = named && NumberNamed<ControlGains>(kGainNumbers, name) != nullptr;
  }
  if (!named) throw std::invalid_argument("제어기 파라미터 이름을 확인하세요.");
  ControlGains tuned = tuning_.gains;
  for (const auto& [name, value] : gains.AsRecord().Members()) {
    const auto* const number = NumberNamed<ControlGains>(kGainNumbers, name);
    if (!value.IsNumber() || !IsWithinReach(*number->Of(profile_.gains), value.AsReal())) {
      throw std::invalid_argument("이득은 기체 기본값의 40~200% 안에서 설정하세요.");
    }
    number->Set(tuned, value.AsReal());
  }
  tuning_.gains = tuned;
}

void Kp2Controller::Resolve() {
  const ProfileValues& own = profile_.values;
  const ProfileValues& tuned = tuning_.profile;
  const auto either = [&](std::optional<double> ProfileValues::* value) { return tuned.*value ? tuned.*value : own.*value; };
  const auto needed = [&](std::optional<double> ProfileValues::* value, const char* name) {
    const auto found = either(value);
    if (!found) throw MissingField(name);
    return *found;
  };

  pace_.speeds = {.start_mps = needed(&ProfileValues::transition_start_mps, "transition_start_mps"),
                  .full_tilt_mps = needed(&ProfileValues::full_tilt_mps, "full_tilt_mps"),
                  .cruise_mps = needed(&ProfileValues::cruise_mps, "cruise_mps")};
  pace_.turn_jerk_mps3 = needed(&ProfileValues::turn_jerk_mps3, "turn_jerk_mps3");
  pace_.acceleration_mps2 = either(&ProfileValues::acceleration_limit_mps2).value_or(2.0);
  pace_.cruise_acceleration_mps2 = either(&ProfileValues::cruise_acceleration_limit_mps2).value_or(pace_.acceleration_mps2);
  pace_.hover_acceleration_mps2 = either(&ProfileValues::hover_acceleration_limit_mps2).value_or(pace_.acceleration_mps2);
  pace_.deceleration_mps2 = either(&ProfileValues::deceleration_limit_mps2).value_or(pace_.acceleration_mps2);
  pace_.auto_deceleration_mps2 = either(&ProfileValues::auto_deceleration_limit_mps2);
  pace_.braking_blend_start_mps = either(&ProfileValues::braking_blend_start_mps).value_or(pace_.speeds.start_mps);
  pace_.braking_blend_full_mps = either(&ProfileValues::braking_blend_full_mps).value_or(pace_.speeds.full_tilt_mps);
  pace_.auto_braking_blend = either(&ProfileValues::auto_braking_blend).value_or(0.0);
  pace_.climb_release_gain_per_s = either(&ProfileValues::climb_release_gain_per_s);
  pace_.conversion_tilt_rate_deg_s =
      either(&ProfileValues::conversion_tilt_rate_deg_s).value_or(profile_.gains.tilt_rate_deg_s);
  // The blades follow the aircraft's own cruise speed, also under a preset with another one.
  const double own_cruise_mps = own.cruise_mps.value_or(pace_.speeds.cruise_mps);
  pace_.blade_reference_mps = either(&ProfileValues::blade_reference_mps).value_or(own_cruise_mps);

  for (std::size_t mode = 0; mode < kFlightHandlingCount; ++mode) {
    HandlingValues values = profile_.handling[mode];
    if (const auto& changes = tuning_.handling[mode]) {
      for (const auto& number : kHandlingNumbers)
        if (const auto value = number.Of(*changes)) number.Set(values, *value);
    }
    handling_[mode] = {.climb_angle_deg = *values.climb_angle_deg,
                       .descent_angle_deg = *values.descent_angle_deg,
                       .tilt_rate_factor = *values.tilt_rate_factor,
                       .speed_up_mps = *values.speed_up_mps,
                       .speed_down_mps = *values.speed_down_mps,
                       .turn_accel_mps2 = *values.turn_accel_mps2,
                       .return_tilt_rate_factor = values.return_tilt_rate_factor.value_or(1.0),
                       .return_deceleration_mps2 = values.return_deceleration_mps2};
  }
}

}  // namespace aerodt::engine::control
