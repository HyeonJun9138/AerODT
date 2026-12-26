#pragma once

// One packet of an externally flown aircraft, and what the receiver holds of that aircraft since it came.
//
// A packet is checked before it gets here (communication/external/physical_uam.py). Nothing in it changes afterwards: a held
// sensor, a history and a page that shows the packet all point at the same reading.

#include <cstdint>
#include <exception>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/engine/contracts/sensor_readings.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::engine::contracts {

// A part of a packet that the check does not cover. When it could not be read, that is an error for whoever needs it and for
// nobody else: the packet itself is accepted.
template <typename Value>
class Unchecked {
 public:
  Unchecked() = default;
  Unchecked(Value value) : value_(std::move(value)) {}
  explicit Unchecked(std::exception_ptr problem) : problem_(std::move(problem)) {}

  [[nodiscard]] const Value& Get() const {
    if (problem_) std::rethrow_exception(problem_);
    return value_;
  }

 private:
  Value value_{};
  std::exception_ptr problem_;
};

// What one sensor reported, under the name it has in the packet.
struct SensorReport {
  std::string name;
  double sample_time{};  // UTC seconds by the sender's clock
  double sequence{};     // a whole number, though a sender may write a point
  Unchecked<SensorReading> reading;
  foundation::records::Json sent;  // as it came, for the pages
};

struct SensorPacket {
  std::string process_id;  // another one each time the sender starts
  std::string aircraft_id;
  std::string mission_id;
  std::int64_t sequence{};  // of the sender, over all its aircraft
  std::optional<std::int64_t> aircraft_sequence;
  double source_started_at{};
  double mission_started_at{};
  double sent_time{};
  std::optional<double> flight_elapsed_s;  // by the sender's own clock

  std::vector<std::shared_ptr<const SensorReport>> sensors;  // in the order of the packet
  std::optional<std::string> intent_phase{""};               // see ReceivedSensors
  std::optional<double> report_hz{10.0};
  std::optional<double> deck_altitude_m;                 // of the vertiport the aircraft stands on
  Unchecked<std::optional<SurfaceReference>> deck;       // the same deck, with its name
  bool ground_waiting{false};                            // it was told to wait on the ground
  std::optional<std::string> ground_action;              // the instruction it follows there
  Unchecked<UamPredictionIntent> route;                  // still to be flown; the entity and its time are left open

  // The packet as it came, for the pages. Its sensors are in `sensors`: `sent` has an empty record in their place, and an
  // empty list in the place of `samples`, the raw log since the packet before.
  foundation::records::Json sent;
  foundation::records::Json samples;
};

// What the receiver holds of an aircraft: its last packet, and the newest reading of every sensor of this mission.
struct ReceivedPacket {
  std::shared_ptr<const SensorPacket> packet;
  // The raw log of the packet. Missing in the history: the latest sensors already stand for it.
  std::shared_ptr<const foundation::records::Json> samples;
  Number received_time;
  std::int64_t continuity{};  // another number for every flight
  Number clock_offset_s;      // to add to a time of the sender
  Number clock_uncertainty_s;

  std::vector<std::shared_ptr<const SensorReport>> aligned_sensors;
  std::vector<std::string> late_sensors;  // came with an older reading than the one that is held
  std::vector<std::string> held_sensors;  // not in this packet, by name

  // The newest reading of the sensor, or null.
  [[nodiscard]] const SensorReport* Find(std::string_view sensor) const {
    for (const auto& report : aligned_sensors)
      if (report->name == sensor) return report.get();
    return nullptr;
  }
};

}  // namespace aerodt::engine::contracts
