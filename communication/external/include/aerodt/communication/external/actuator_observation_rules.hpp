#pragma once

// The rules behind CheckActuatorObservation, written once for a Json and for a dict of Python that is read in place
// (communication/python/python_record.hpp).
//
// A `Value` answers what Json answers: Find and At by name, IsRecord, IsText, AsText, AsReal. What the two worlds do
// differently is asked of functions next to the value's type, found by their argument: IsNumber, IsOne, MemberCount,
// ForEachMember, HasExactly, Holds. Those for Json are here.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <optional>
#include <set>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::foundation::records {

[[nodiscard]] inline bool IsNumber(const Json& value) { return value.IsNumber(); }
[[nodiscard]] inline bool IsOne(const Json& value) { return value == Json(1); }
[[nodiscard]] inline std::size_t MemberCount(const Json& record) { return record.AsRecord().Size(); }

// `visit(the name, or nothing for one that is no text, the value)`
template <typename Visit>
void ForEachMember(const Json& record, Visit&& visit) {
  for (const auto& [name, value] : record.AsRecord().Members()) visit(std::optional<std::string_view>(name), value);
}

// A record of these members and no others.
[[nodiscard]] inline bool HasExactly(const Json& value, std::span<const std::string_view> names) {
  return value.IsRecord() && value.AsRecord().Size() == names.size() &&
         std::ranges::all_of(names, [&](std::string_view name) { return value.Contains(name); });
}

// Whether a record has a member of the name that `name` says.
[[nodiscard]] inline bool Holds(const Json& record, const Json& name) {
  return name.IsText() && record.Contains(name.AsText());
}

}  // namespace aerodt::foundation::records

namespace aerodt::communication::external::observation_rules {

using Names = std::span<const std::string_view>;

[[noreturn]] inline void Refuse(const char* reason) { throw std::invalid_argument(reason); }

// 1 to 100 letters, digits, underscores, points and hyphens.
[[nodiscard]] inline bool IsIdentity(std::string_view text) {
  return !text.empty() && text.size() <= 100 && std::ranges::all_of(text, [](char c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-';
  });
}

template <typename Value>
void RequireIdentity(const Value& value) {
  if (!value.IsText() || !IsIdentity(value.AsText())) Refuse("Invalid actuator identity");
}

template <typename Value>
void RequireNumber(const Value& value, double lowest, double highest) {
  if (!IsNumber(value)) Refuse("Invalid actuator measurement");
  const double number = value.AsReal();
  if (!std::isfinite(number) || !(lowest <= number && number <= highest)) Refuse("Invalid actuator measurement");
}

template <typename Value>
void RequireNumberIf(const Value& record, std::string_view name, double lowest, double highest) {
  if (const auto found = record.Find(name)) RequireNumber(*found, lowest, highest);
}

template <typename Value>
void CheckRotor(const Value& rotor) {
  constexpr std::array<std::string_view, 3> kMembers{"thrust_n", "speed_radps", "tilt_actual_rad"};
  if (!HasExactly(rotor, kMembers)) Refuse("Invalid rotor fields");
  RequireNumber(rotor.At("thrust_n"), 0, 1e7);
  RequireNumber(rotor.At("speed_radps"), 0, 10000);
  RequireNumber(rotor.At("tilt_actual_rad"), -foundation::numeric::kPi, foundation::numeric::kPi);
}

// A hinge may also say where it is going and how fast.
template <typename Value>
void CheckTilt(const Value& tilt, const Value& rotors) {
  constexpr std::array<std::string_view, 5> kMembers{"rotor_id", "command", "actual_rad", "target_rad", "rate_radps"};
  if (!tilt.IsRecord() || !(HasExactly(tilt, Names(kMembers).first(3)) || HasExactly(tilt, kMembers))) {
    Refuse("Invalid tilt fields");
  }
  if (!Holds(rotors, tilt.At("rotor_id"))) Refuse("Unknown tilt target");
  RequireNumber(tilt.At("command"), 0, 1);
  RequireNumber(tilt.At("actual_rad"), -foundation::numeric::kPi, foundation::numeric::kPi);
  if (const auto target = tilt.Find("target_rad")) {
    RequireNumber(*target, -foundation::numeric::kPi, foundation::numeric::kPi);
    RequireNumber(tilt.At("rate_radps"), -10000, 10000);
  }
}

template <typename Value>
void CheckSurface(const Value& surface) {
  constexpr std::array<std::string_view, 1> kMembers{"actual_rad"};
  if (!HasExactly(surface, kMembers)) Refuse("Invalid surface fields");
  RequireNumber(surface.At("actual_rad"), -foundation::numeric::kPi, foundation::numeric::kPi);
}

// Four rotors, of which the two in front lean on a hinge each and the two behind stand upright.
template <typename Value>
void CheckFrontTiltrotor(const Value& rotors, const Value& tilts) {
  constexpr std::array<std::string_view, 4> kRotors{"Prop_FL_actuator", "Prop_FR_actuator", "Prop_RL_actuator",
                                                    "Prop_RR_actuator"};
  std::set<std::string, std::less<>> leaning;
  ForEachMember(tilts, [&](const auto&, const Value& tilt) { leaning.emplace(tilt.At("rotor_id").AsText()); });
  if (!HasExactly(rotors, kRotors) || MemberCount(tilts) != 2 || leaning.size() != 2 || !leaning.contains(kRotors[0]) ||
      !leaning.contains(kRotors[1])) {
    Refuse("Front tilt observation topology mismatch");
  }
  for (const std::string_view name : Names(kRotors).last(2)) {
    if (std::fabs(rotors.At(name).At("tilt_actual_rad").AsReal()) > 1e-9) Refuse("Rear rotor observation must be vertical");
  }
}

template <typename Value>
void Check(const Value& message) {
  if (!message.IsRecord()) Refuse("Unknown actuator observation");
  const auto version = message.Find("schema_version");
  if (!version || !IsOne(*version)) Refuse("Unknown actuator observation");
  for (const char* const name : {"package_id", "package_version", "airframe"}) RequireIdentity(message.At(name));
  if (const auto controller = message.Find("controller_id")) RequireIdentity(*controller);
  RequireNumberIf(message, "mass_kg", .001, 1e7);
  RequireNumberIf(message, "manual_speed_limit_mps", 1, 200);
  RequireNumberIf(message, "manual_operating_speed_mps", 0, 1e6);
  RequireNumberIf(message, "commanded_speed_mps", 0, 1e6);
  RequireNumber(message.At("physics_time_s"), 0, 172800);

  for (const char* const name : {"rotors", "tilts", "surfaces"}) {
    const auto& group = message.At(name);
    if (!group.IsRecord() || MemberCount(group) > 32) Refuse("Invalid actuator group");
    ForEachMember(group, [](const std::optional<std::string_view>& part, const Value&) {
      if (!part || !IsIdentity(*part)) Refuse("Invalid actuator identity");
    });
  }
  const auto& rotors = message.At("rotors");
  const auto& tilts = message.At("tilts");
  ForEachMember(rotors, [](const auto&, const Value& rotor) { CheckRotor(rotor); });
  ForEachMember(tilts, [&](const auto&, const Value& tilt) { CheckTilt(tilt, rotors); });
  ForEachMember(message.At("surfaces"), [](const auto&, const Value& surface) { CheckSurface(surface); });
  if (message.At("airframe").AsText() == "vtol-front-tiltrotor") CheckFrontTiltrotor(rotors, tilts);
}

}  // namespace aerodt::communication::external::observation_rules
