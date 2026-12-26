#include "aerodt/models/uam_operating_profile.hpp"

#include <algorithm>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {

using foundation::numeric::RoundToDigits;
using foundation::numeric::RoundToInteger;
using foundation::records::Json;

namespace {

// The ranges are wide enough for a different airframe and narrow enough that a typo is caught rather than flown.
constexpr std::array<OperatingField, 7> kFields{{
    {"cruise_kt", &OperatingProfile::cruise_kt, "순항 속도", "kt", 40.0, 250.0, 5.0, "회랑을 나는 속도입니다."},
    {"stall_kt", &OperatingProfile::stall_kt, "실속 속도 (Vstall)", "kt", 20.0, 120.0, 1.0,
     "기체의 값입니다. 천이 속도가 이 값의 배수라 여기부터 바꿉니다.", true},
    {"transition_factor", &OperatingProfile::transition_factor, "천이 속도 배수", "×Vstall", 1.0, 2.0, 0.05,
     "이륙 직후와 착륙 직전에 나는 속도입니다."},
    {"vertical_speed_fpm", &OperatingProfile::vertical_speed_fpm, "수직 상승", "ft/min", 100.0, 1500.0, 50.0,
     "판을 떠나 올라가는 속도입니다."},
    {"landing_vertical_fpm", &OperatingProfile::landing_vertical_fpm, "수직 강하", "ft/min", 50.0, 1000.0, 50.0,
     "판으로 내려앉는 속도입니다. 올라갈 때보다 느립니다."},
    {"taxi_out_kt", &OperatingProfile::taxi_out_kt, "지상 이동 (출발)", "kt", 0.5, 20.0, 0.1, "게이트에서 FATO까지."},
    {"taxi_in_kt", &OperatingProfile::taxi_in_kt, "지상 이동 (도착)", "kt", 0.5, 20.0, 0.1, "FATO에서 게이트까지."},
}};

// A bound as it is written by hand: 40, 0.5.
std::string Plain(double bound) {
  const auto whole = static_cast<std::int64_t>(bound);
  return static_cast<double>(whole) == bound ? std::to_string(whole) : foundation::numeric::ShortestText(bound);
}

}  // namespace

OperatingProfile OperatingProfile::FromRecord(const Json& record) {
  OperatingProfile profile;
  for (const char* const name : {"stall_kt", "transition_factor", "cruise_kt", "taxi_out_kt", "taxi_in_kt",
                                 "vertical_speed_fpm", "landing_vertical_fpm"}) {
    profile.*FindOperatingField(name)->value = record.At(name).AsReal();
  }
  return profile;
}

Json OperatingProfile::ToRecord() const {
  return Json::Object({{"taxi_out_kt", taxi_out_kt},
                       {"taxi_in_kt", taxi_in_kt},
                       {"vertical_speed_fpm", vertical_speed_fpm},
                       {"landing_vertical_fpm", landing_vertical_fpm},
                       {"cruise_kt", cruise_kt},
                       {"stall_kt", stall_kt},
                       {"transition_factor", transition_factor}});
}

Json OperatingField::ToRecord() const {
  return Json::Object(
      {{"name", name}, {"label", label}, {"unit", unit}, {"min", min}, {"max", max}, {"step", step}, {"note", note}});
}

std::span<const OperatingField> OperatingFields() { return kFields; }

const OperatingField* FindOperatingField(std::string_view name) {
  const auto found =
      std::find_if(kFields.begin(), kFields.end(), [&](const OperatingField& field) { return field.name == name; });
  return found != kFields.end() ? &*found : nullptr;
}

void CheckRange(const OperatingField& field, double value) {
  if (field.min <= value && value <= field.max) return;
  throw std::invalid_argument(std::string(field.name) + ": " + Plain(field.min) + "~" + Plain(field.max) + " " +
                              std::string(field.unit) + " 범위입니다");
}

void CheckFlyable(const OperatingProfile& profile) {
  if (profile.TransitionSpeedKt() >= profile.cruise_kt) throw std::invalid_argument("cruise_kt: 천이 속도보다 빨라야 합니다");
}

OperatingSpeeds SpeedsOf(const OperatingProfile& profile) {
  const double transition = profile.TransitionSpeedKt() * kKnotMps;
  const double cruise = profile.cruise_kt * kKnotMps;
  return {.taxi_out_mps = profile.taxi_out_kt * kKnotMps,
          .taxi_in_mps = profile.taxi_in_kt * kKnotMps,
          .vertical_mps = profile.vertical_speed_fpm * kFpmMps,
          .landing_vertical_mps = profile.landing_vertical_fpm * kFpmMps,
          .transition_mps = transition,
          .climb_mps = (transition + cruise) / 2.0,
          .descent_mps = (transition + cruise) / 2.0,
          .cruise_mps = cruise};
}

Json OperatingSpeeds::ToRecord() const {
  return Json::Object({{"taxi_out_mps", taxi_out_mps},
                       {"taxi_in_mps", taxi_in_mps},
                       {"vertical_mps", vertical_mps},
                       {"landing_vertical_mps", landing_vertical_mps},
                       {"transition_mps", transition_mps},
                       {"climb_mps", climb_mps},
                       {"descent_mps", descent_mps},
                       {"cruise_mps", cruise_mps}});
}

std::array<PhaseSpeed, 7> SpeedsByPhase(const OperatingProfile& profile) {
  const OperatingSpeeds flown = SpeedsOf(profile);
  return {{{FlightStage::kGateOut, "지상 이동 (출발)", flown.taxi_out_mps},
           {FlightStage::kTakeoff, "수직 이륙", flown.vertical_mps},
           {FlightStage::kClimb, "상승과 전환", flown.climb_mps},
           {FlightStage::kCruise, "순항", flown.cruise_mps},
           {FlightStage::kDescent, "강하와 전환", flown.descent_mps},
           {FlightStage::kLanding, "수직 착륙", flown.landing_vertical_mps},
           {FlightStage::kGateIn, "지상 이동 (도착)", flown.taxi_in_mps}}};
}

Json PhaseSpeed::ToRecord() const {
  return Json::Object({{"phase", NameOf(stage)},
                       {"label", label},
                       {"mps", RoundToDigits(speed_mps, 2)},
                       {"knots", RoundToDigits(speed_mps / kKnotMps, 1)},
                       {"fpm", RoundToInteger(speed_mps / kFpmMps)}});
}

Json DescribeOperatingProfile(const OperatingProfile& profile) {
  Json::List fields, phases;
  for (const OperatingField& field : kFields) {
    Json record = field.ToRecord();
    record.Set("value", profile.*field.value);
    record.Set("ours", field.ours);
    fields.push_back(std::move(record));
  }
  for (const PhaseSpeed& phase : SpeedsByPhase(profile)) phases.push_back(phase.ToRecord());
  return Json::Object({{"schema_version", kOperatingProfileVersion},
                       {"source", kOperatingSource},
                       {"not_taken", kOperatingNotTaken},
                       {"fields", std::move(fields)},
                       {"values", profile.ToRecord()},
                       {"phases", std::move(phases)},
                       {"derived", Json::Object({{"transition_kt", RoundToDigits(profile.TransitionSpeedKt(), 1)},
                                                 {"cruise_mps", RoundToDigits(profile.cruise_kt * kKnotMps, 1)},
                                                 {"vertical_mps", RoundToDigits(profile.vertical_speed_fpm * kFpmMps, 2)}})},
                       {"note",
                        "여기서 바꾸면 이후에 만드는 비행 계획이 그 속도로 만들어집니다. "
                        "이미 만들어진 계획과 재생 중인 하루는 그대로입니다."}});
}

}  // namespace aerodt::models
