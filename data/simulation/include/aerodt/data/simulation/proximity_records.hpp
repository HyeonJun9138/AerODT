#pragma once

// The smallest distances between every two aircraft of a day, as far as the samples of the recorder show them: observed
// distances, not a predicted closest approach, and no proof that nobody came closer between two samples.
//
// It is given copies and never touches the running day. Each of the three minima of a pair (over the ground, in height, in
// space) keeps the distances and the circumstances of its own moment.
//
// Everything so far is written to `proximity.json` in the folder of the run every 30 seconds of wall time, on another thread,
// from a copy that nobody changes. At most one such checkpoint is on its way, so a slow disk cannot build up a queue. An error
// of a checkpoint comes out of the next `Observe` or `Flush`; the observation it comes out of is counted all the same.
//
// One thread at a time. An object that waits for its checkpoint in the destructor does so on the thread that drops it.

#include <cstdint>
#include <filesystem>
#include <future>
#include <iosfwd>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <unordered_map>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"

namespace aerodt::data::simulation {

// One aircraft at one moment.
struct ProximitySample {
  std::string aircraft_id;
  std::optional<std::string> flight_id;
  std::optional<std::string> phase;
  // A place that is none (not finite, not on the globe) or an aircraft without a name: left out and counted.
  foundation::records::Number latitude_deg;
  foundation::records::Number longitude_deg;
  foundation::records::Number altitude_m;
  bool airborne{};
  std::optional<foundation::records::Number> hold_s;  // how long its flight has waited in the air so far
};

// Everything observed up to one moment.
struct ProximityReport {
  using Number = foundation::records::Number;

  struct Minimum {
    double distance_m{};  // the smallest of its kind; of equal ones the first
    Number time_s;
    // The distances and the two aircraft at that moment.
    double horizontal_m{};
    double vertical_m{};
    double spatial_m{};
    std::shared_ptr<const ProximitySample> first;
    std::shared_ptr<const ProximitySample> second;
  };
  // Two aircraft of which at least one was airborne, the first by name before the second.
  struct Pair {
    std::int64_t samples{};
    Minimum horizontal;
    Minimum vertical;
    Minimum spatial;
  };
  struct FlightWait {
    std::optional<std::string> aircraft_id;
    Number reported_hold_s{0};
    std::optional<Number> last_observed_s;
  };

  std::string scenario_id;
  std::shared_ptr<const foundation::records::Json> policy;  // the rules of the day
  std::int64_t samples{};
  std::optional<Number> last_sample_s;
  Number max_sample_gap_s{0.0};
  std::int64_t invalid_states{};
  std::vector<Pair> pairs;                                                // in the order they first met
  foundation::records::OrderedMap<std::string, FlightWait> flight_waits;  // by flight
};

[[nodiscard]] foundation::records::Json ToRecord(const ProximityReport::Pair& pair);
[[nodiscard]] foundation::records::Json ToRecord(const ProximityReport::FlightWait& wait);
// What the file says before the pairs and the waits.
[[nodiscard]] foundation::records::Json::Record HeadOf(const ProximityReport& report);
// The text of the file. Throws RecordError for a number JSON does not have.
void WriteReport(const ProximityReport& report, std::ostream& stream);
// `proximity.json` in this folder, whole or not at all. Throws std::system_error when it cannot be written.
void SaveReport(const ProximityReport& report, const std::filesystem::path& folder);

class ProximityRecords {
 public:
  using Number = foundation::records::Number;

  // Wall seconds from one checkpoint to the next.
  static constexpr double kCheckpointEveryS = 30.0;

  // `folder`: where `proximity.json` goes; it has to be there.
  ProximityRecords(std::filesystem::path folder, std::string scenario_id, foundation::records::Json policy);
  virtual ~ProximityRecords();
  ProximityRecords(const ProximityRecords&) = delete;
  ProximityRecords& operator=(const ProximityRecords&) = delete;

  // All aircraft at one moment of the day. A moment that is not later than the last one is not counted.
  virtual void Observe(Number time_s, std::span<const ProximitySample> aircraft);
  // What the day wrote down. Only a touchdown counts.
  virtual void Event(const foundation::records::Json& row);
  // How long a flight had waited when it touched down.
  void Touchdown(const std::optional<std::string>& flight_id, const std::optional<std::string>& aircraft_id,
                 std::optional<Number> hold_s, std::optional<Number> time_s);
  // Writes everything so far and waits for it. The checkpoint that is still on its way goes first, or it would replace the
  // newer file.
  void Flush();
  // Nothing is observed after this.
  void Stop() { stopped_ = true; }
  [[nodiscard]] bool Stopped() const { return stopped_; }

  [[nodiscard]] const ProximityReport& Report() const { return report_; }
  // When the last report was written or begun, in seconds of the steady clock. A test puts it back to get a checkpoint.
  [[nodiscard]] double LastFlushS() const { return last_flush_s_; }
  void SetLastFlushS(double steady_s) { last_flush_s_ = steady_s; }

 protected:
  // Called on the thread of the checkpoint, and by Flush on the caller's.
  virtual void WriteCheckpoint(std::shared_ptr<const ProximityReport> report);
  // A class derived from this one calls it in its destructor, because the checkpoint calls its WriteCheckpoint.
  void WaitForCheckpoint() noexcept;

 private:
  void NoteWait(const std::optional<std::string>& flight_id, const std::optional<std::string>& aircraft_id,
                std::optional<Number> hold_s, std::optional<Number> time_s);
  void Compare(Number time_s, std::span<const ProximitySample> aircraft);
  [[nodiscard]] std::uint32_t NumberOf(const std::string& aircraft_id);
  void FinishCheckpoint();

  std::filesystem::path folder_;
  ProximityReport report_;
  std::unordered_map<std::string, std::uint32_t> number_of_;
  // By the numbers of the two aircraft: their place among the pairs, plus one.
  std::vector<std::vector<std::uint32_t>> place_of_pair_;
  double last_flush_s_{};
  bool stopped_{false};
  std::future<void> checkpoint_;
};

}  // namespace aerodt::data::simulation
