#include "aerodt/data/ingestion/uam_sensor_records.hpp"

#include <algorithm>
#include <optional>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::data::ingestion {

using engine::contracts::GnssReading;
using engine::contracts::ReceivedPacket;
using engine::contracts::SensorPacket;
using foundation::numeric::MaxOf;

namespace {

// Aligns each sensor of the packet independently with the ones that were held before. Holding an earlier observation never
// changes its sample timestamp.
void AlignSensors(ReceivedPacket& record, const ReceivedPacket* before) {
  const auto& arrived = record.packet->sensors;
  if (before) record.aligned_sensors = before->aligned_sensors;
  for (const auto& sensor : arrived) {
    auto& aligned = record.aligned_sensors;
    const auto held =
        std::find_if(aligned.begin(), aligned.end(), [&](const auto& report) { return report->name == sensor->name; });
    if (held == aligned.end()) {
      aligned.push_back(sensor);
    } else if (sensor->sample_time < (*held)->sample_time || sensor->sequence < (*held)->sequence) {
      record.late_sensors.push_back(sensor->name);
    } else {
      *held = sensor;
    }
  }
  if (!before) return;
  for (const auto& report : before->aligned_sensors) {
    const bool is_new = std::any_of(arrived.begin(), arrived.end(), [&](const auto& s) { return s->name == report->name; });
    if (!is_new) record.held_sensors.push_back(report->name);
  }
  std::sort(record.held_sensors.begin(), record.held_sensors.end());
}

}  // namespace

void UamSensorRecords::Forget() {
  aircraft_.clear();
  sequence_ = 0;
  ++generation_;
}

void UamSensorRecords::Clear() {
  const std::lock_guard lock(mutex_);
  Forget();
  process_.clear();
  started_ = -1.0;
}

UamSensorRecords::Place UamSensorRecords::Find(std::string_view entity_id) {
  return std::find_if(aircraft_.begin(), aircraft_.end(), [&](const Aircraft& a) { return a.entity_id == entity_id; });
}

bool UamSensorRecords::Register(SensorPacket packet, const Arrival& arrival) {
  const std::lock_guard lock(mutex_);
  if (packet.process_id != process_) {
    if (packet.source_started_at <= started_) {
      ++counters_.duplicates;
      return false;
    }
    Forget();
    process_ = packet.process_id;
    started_ = packet.source_started_at;
  }
  const std::string entity_id = "physical:" + packet.aircraft_id;
  auto place = Find(entity_id);
  const Record old = place != aircraft_.end() ? place->latest : nullptr;
  const SensorPacket* const last = old ? old->packet.get() : nullptr;
  const bool same_mission = last && last->mission_id == packet.mission_id;
  if (arrival.unordered ? last && packet.sequence <= last->sequence : packet.sequence <= sequence_) {
    ++counters_.duplicates;
    return false;
  }
  if (last && (arrival.unordered || same_mission) && packet.sent_time < last->sent_time) {
    ++counters_.rejected;
    return false;
  }
  const auto count_missing = [&](std::int64_t now, std::int64_t before) {
    counters_.missing += std::max<std::int64_t>(0, now - before - 1);
  };
  if (arrival.unordered) {
    if (same_mission && last->aircraft_sequence) {
      if (!packet.aircraft_sequence) throw foundation::records::MissingField("aircraft_sequence");
      count_missing(*packet.aircraft_sequence, *last->aircraft_sequence);
    }
  } else if (sequence_ != 0) {
    count_missing(packet.sequence, sequence_);
  }
  sequence_ = std::max(sequence_, packet.sequence);
  ++counters_.accepted;

  auto record = std::make_shared<ReceivedPacket>();
  record->continuity = !old ? generation_ * 100000 : same_mission ? old->continuity : old->continuity + 1;
  record->received_time = arrival.received_time;
  record->clock_offset_s = arrival.clock_offset_s;
  record->clock_uncertainty_s = arrival.clock_uncertainty_s;
  if (!packet.samples.IsNull()) {
    record->samples = std::make_shared<const foundation::records::Json>(std::move(packet.samples));
    packet.samples = foundation::records::Json();
  }
  record->packet = std::make_shared<const SensorPacket>(std::move(packet));
  AlignSensors(*record, same_mission ? old.get() : nullptr);
  counters_.late_sensors += static_cast<std::int64_t>(record->late_sensors.size());

  if (place == aircraft_.end()) place = aircraft_.insert(aircraft_.end(), Aircraft{entity_id, nullptr, {}});
  aircraft_.splice(aircraft_.end(), aircraft_, place);
  place->latest = record;
  auto& history = place->history;
  if (!same_mission) history.clear();
  // Raw sub-samples are already represented by this packet's latest sensors. The navigation trail does not retain another IMU
  // log.
  auto historical = std::make_shared<ReceivedPacket>(*record);
  historical->samples = nullptr;
  history.push_back(std::move(historical));
  if (history.size() > kMostRecords) history.pop_front();
  while (record->packet->sent_time - history.front()->packet->sent_time > kHistoryS) history.pop_front();
  while (aircraft_.size() > kMostAircraft) aircraft_.pop_front();
  return true;
}

std::vector<std::pair<std::string, UamSensorRecords::Record>> UamSensorRecords::Latest() const {
  const std::lock_guard lock(mutex_);
  std::vector<std::pair<std::string, Record>> records;
  records.reserve(aircraft_.size());
  for (const auto& aircraft : aircraft_) records.emplace_back(aircraft.entity_id, aircraft.latest);
  return records;
}

UamSensorRecords::Record UamSensorRecords::Latest(std::string_view entity_id) const {
  const std::lock_guard lock(mutex_);
  for (const auto& aircraft : aircraft_)
    if (aircraft.entity_id == entity_id) return aircraft.latest;
  return nullptr;
}

std::vector<UamSensorRecords::Record> UamSensorRecords::Past(std::string_view entity_id) const {
  const std::lock_guard lock(mutex_);
  for (const auto& aircraft : aircraft_)
    if (aircraft.entity_id == entity_id) return {aircraft.history.begin(), aircraft.history.end()};
  return {};
}

double UamSensorRecords::LatestObservationTime() const {
  // Status needs one scalar, not copies of every sensor and route for every independently arriving shard. Retain actual
  // aligned sample time.
  const std::lock_guard lock(mutex_);
  std::optional<double> latest;
  for (const auto& aircraft : aircraft_) {
    const auto* const fix = aircraft.latest->Find(GnssReading::kSensorId);
    if (!fix) continue;
    const double time = fix->sample_time + aircraft.latest->clock_offset_s;
    latest = latest ? MaxOf(*latest, time) : time;
  }
  return latest.value_or(0.0);
}

PacketCounters UamSensorRecords::Counters() const {
  const std::lock_guard lock(mutex_);
  return counters_;
}

void UamSensorRecords::SetRejected(std::int64_t count) {
  const std::lock_guard lock(mutex_);
  counters_.rejected = count;
}

void UamSensorRecords::AccountCoalesced(std::int64_t count, std::int64_t missing_before) {
  const std::lock_guard lock(mutex_);
  counters_.coalesced += count;
  counters_.missing -= std::min(count, std::max<std::int64_t>(0, counters_.missing - missing_before));
}

std::string UamSensorRecords::Process() const {
  const std::lock_guard lock(mutex_);
  return process_;
}
double UamSensorRecords::Started() const {
  const std::lock_guard lock(mutex_);
  return started_;
}
std::int64_t UamSensorRecords::Sequence() const {
  const std::lock_guard lock(mutex_);
  return sequence_;
}
std::int64_t UamSensorRecords::Generation() const {
  const std::lock_guard lock(mutex_);
  return generation_;
}

}  // namespace aerodt::data::ingestion
