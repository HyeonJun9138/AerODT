#pragma once

// Past received UAM measurements, continuity and bounded input history.
//
// The receiver writes, the twin and the pages read, from any number of threads. What a reader gets is a record nobody
// changes any more: a packet that arrives meanwhile makes a new one.

#include <cstdint>
#include <deque>
#include <list>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/engine/contracts/sensor_packet.hpp"
#include "aerodt/foundation/records/number.hpp"

namespace aerodt::data::ingestion {

// What happened to the packets so far.
struct PacketCounters {
  std::int64_t accepted{0};
  std::int64_t missing{0};     // by the gaps in the numbers of the sender
  std::int64_t duplicates{0};  // came again, or out of order
  std::int64_t rejected{0};
  std::int64_t coalesced{0};   // left out by the sender on purpose, because a newer one was there
  std::int64_t late_sensors{0};
};

// When a packet arrived, and how the sender's clock stood then.
struct Arrival {
  foundation::records::Number received_time;
  foundation::records::Number clock_offset_s{0.0};
  foundation::records::Number clock_uncertainty_s{0.0};
  // The packets of different aircraft come over several connections: only those of one aircraft are in order.
  bool unordered{false};
};

class UamSensorRecords {
 public:
  using Record = std::shared_ptr<const engine::contracts::ReceivedPacket>;

  static constexpr std::size_t kMostAircraft = 128;
  static constexpr std::size_t kMostRecords = 400;  // of one aircraft
  static constexpr double kHistoryS = 40;

  // Forgets every aircraft and the sender. The counters go on.
  void Clear();

  // False when the packet is not kept: one that is there already, that is older than it, or of a sender that has been replaced.
  bool Register(engine::contracts::SensorPacket packet, const Arrival& arrival);

  // Every aircraft with its last record. The one heard of last is at the end.
  [[nodiscard]] std::vector<std::pair<std::string, Record>> Latest() const;
  // Null for an aircraft nobody has heard of.
  [[nodiscard]] Record Latest(std::string_view entity_id) const;
  // The records of the last seconds, the oldest first, without the raw logs of the sensors.
  [[nodiscard]] std::vector<Record> Past(std::string_view entity_id) const;

  // Time of the newest fix by the twin's own clock, 0 without one.
  [[nodiscard]] double LatestObservationTime() const;

  [[nodiscard]] PacketCounters Counters() const;
  void SetRejected(std::int64_t count);
  // `count` packets were left out on purpose: they are not among those missing since `missing_before`.
  void AccountCoalesced(std::int64_t count, std::int64_t missing_before);

  // The sender that is heard, "" for none, the highest number of a packet it sent, and how often another one began.
  [[nodiscard]] std::string Process() const;
  [[nodiscard]] double Started() const;
  [[nodiscard]] std::int64_t Sequence() const;
  [[nodiscard]] std::int64_t Generation() const;

 private:
  struct Aircraft {
    std::string entity_id;
    Record latest;
    std::deque<Record> history;
  };
  using Place = std::list<Aircraft>::iterator;

  void Forget();
  [[nodiscard]] Place Find(std::string_view entity_id);

  mutable std::mutex mutex_;
  std::list<Aircraft> aircraft_;  // the one heard of last is at the end
  std::string process_;
  double started_{-1.0};
  std::int64_t sequence_{0};
  std::int64_t generation_{0};
  PacketCounters counters_;
};

}  // namespace aerodt::data::ingestion
