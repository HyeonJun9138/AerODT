#pragma once

// How fast a UAM is flown, in the numbers a pilot would set: knots and feet per minute, because those are what they mean to
// whoever sets them, converted at the edge rather than stored converted.
//
// Only the speeds. The altitudes and the stage-by-stage procedure that came with the same table are older material and are
// deliberately not taken from it: where a flight goes is the route network's business and the operator draws that. What is
// set here is how fast each part of it is flown. Vstall is the one value the figures refer to without giving; it is ours,
// and it is marked as ours, because the transition speed is a multiple of it.
//
// Nothing here builds a flight. It says how fast, and the plan builder reads it.

#include <array>
#include <span>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_mode.hpp"

namespace aerodt::models {

inline constexpr int kOperatingProfileVersion = 1;
inline constexpr double kKnotMps = 0.514444;
inline constexpr double kFootM = 0.3048;
inline constexpr double kFpmMps = kFootM / 60.0;

// The speeds, as the operating figures give them. Every one is settable; these are where the pilot's screen starts.
struct OperatingProfile {
  // Ground. Out to the pad and back in, and they differ.
  double taxi_out_kt{2.6};
  double taxi_in_kt{3.0};
  // The lift off the pad, and the descent onto it.
  double vertical_speed_fpm{500.0};
  double landing_vertical_fpm{300.0};
  // The corridor.
  double cruise_kt{130.0};
  // The transition speed is a multiple of the stall speed. The figures name the multiple; the stall speed is the airframe's and
  // therefore ours.
  double stall_kt{45.0};
  double transition_factor{1.2};

  // Reads a profile that was checked before. Throws MissingField when a speed is not there.
  [[nodiscard]] static OperatingProfile FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  [[nodiscard]] double TransitionSpeedKt() const { return stall_kt * transition_factor; }
  friend bool operator==(const OperatingProfile&, const OperatingProfile&) = default;
};

// What one speed may be, and what it is called on the pilot's screen.
struct OperatingField {
  std::string_view name;
  double OperatingProfile::*value{};
  std::string_view label;
  std::string_view unit;
  double min{};
  double max{};
  double step{};
  std::string_view note;
  bool ours{};  // not from the operating figures, so a screen can say so

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// In the order of the screen.
[[nodiscard]] std::span<const OperatingField> OperatingFields();
[[nodiscard]] const OperatingField* FindOperatingField(std::string_view name);  // nullptr for a name that is no speed

// Both throw std::invalid_argument("field: 이유") for the pilot's screen. Numbers that are each in range can still describe a
// flight nobody can fly.
void CheckRange(const OperatingField& field, double value);
void CheckFlyable(const OperatingProfile& profile);

// The profile as the metres per second a plan is built with.
struct OperatingSpeeds {
  double taxi_out_mps{};
  double taxi_in_mps{};
  double vertical_mps{};
  double landing_vertical_mps{};
  double transition_mps{};
  // Climbing out and descending in are flown between the transition speed and the cruise, so those legs are timed at the
  // average of the two rather than at either end of it.
  double climb_mps{};
  double descent_mps{};
  double cruise_mps{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] OperatingSpeeds SpeedsOf(const OperatingProfile& profile);

// The speed each part of a flight is flown at.
struct PhaseSpeed {
  FlightStage stage{FlightStage::kOther};
  std::string_view label;
  double speed_mps{};

  [[nodiscard]] foundation::records::Json ToRecord() const;  // in metres per second, knots and feet per minute
};
// One row per phase of a plan, in the order they are flown, so a screen can show what the setting above it actually does.
[[nodiscard]] std::array<PhaseSpeed, 7> SpeedsByPhase(const OperatingProfile& profile);

inline constexpr std::string_view kOperatingSource =
    "UAM 운항 속도 (순항 130 kt, 수직 500 ft/min, 지상 2.6~3 kt, 천이 1.2×Vstall)";
// Deliberately not taken from the same table: where a flight goes. Said out loud so nobody looks for it here.
inline constexpr std::string_view kOperatingNotTaken =
    "고도와 단계별 절차는 옛 자료라 쓰지 않습니다. 경로와 고도는 항로 설계를 따릅니다.";

// What the pilot's screen draws: the fields, the values, and what follows.
[[nodiscard]] foundation::records::Json DescribeOperatingProfile(const OperatingProfile& profile);

}  // namespace aerodt::models
