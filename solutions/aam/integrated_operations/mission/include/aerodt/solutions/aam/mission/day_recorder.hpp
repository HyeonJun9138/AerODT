#pragma once

// What a day leaves behind while it runs: `tracks.jsonl`, `events.jsonl`, `diagnostics.jsonl` and the smallest distances
// between the aircraft.
//
// Everything that touches the files is done by one thread of its own, in the order it was asked for, so that the day hands
// over a frame and goes on. The thread begins with the first work and the files are opened then: a day nobody plays writes
// nothing. A day that is stopped half way leaves everything up to that point.

#include <condition_variable>
#include <cstdint>
#include <deque>
#include <exception>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "aerodt/data/simulation/operations_history.hpp"
#include "aerodt/data/simulation/proximity_records.hpp"
#include "aerodt/engine/simulation/aircraft_now.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/solutions/aam/mission/fleet_frame.hpp"
#include "aerodt/solutions/aam/mission/heartbeat_rows.hpp"
#include "aerodt/solutions/aam/mission/line_file.hpp"

namespace aerodt::solutions::aam::mission {

class DayRecorder {
 public:
  using SharedRecord = data::simulation::SharedRecord;

  explicit DayRecorder(std::filesystem::path directory);
  // Closes nothing: whoever let it write has called Close.
  virtual ~DayRecorder();
  DayRecorder(const DayRecorder&) = delete;
  DayRecorder& operator=(const DayRecorder&) = delete;
  // Before the first work: the time of the thread goes into the row `recorder.writer`.
  void Measure(std::shared_ptr<HeartbeatRows> rows) { measured_ = std::move(rows); }

  // From one caller at a time (whoever has the day's lock). They wait for nothing. When the files could not be opened, the
  // next call throws why, and the one after it tries again.
  // The aircraft that have a flight, taxi included. 84 airframes that stand on decks for twelve hours are no track, they are the
  // same row two million times.
  virtual void Track(std::shared_ptr<const FleetFrame> frame);
  virtual void Event(SharedRecord row);
  virtual void Diagnostic(SharedRecord row);

  // These wait for the thread. Once the files are open, Wait and Flush may be called beside whoever has the day's lock.
  void WaitUntilOpen();  // for a caller who wants the error of the opening himself. Opens the files if nobody has
  void Wait();           // everything asked for so far is written
  void Flush();          // Wait, and `proximity.json`, on that thread. An error of that file is the caller's
  virtual void Close();  // Wait, end the thread, close the files. A later call opens them again and adds to them

  [[nodiscard]] const std::filesystem::path& Directory() const { return directory_; }
  // From any thread. Counted when asked for, not when written.
  [[nodiscard]] std::int64_t Rows() const;
  [[nodiscard]] std::int64_t Events() const;
  [[nodiscard]] std::int64_t WriteErrors() const;
  // What the thread has not begun yet.
  [[nodiscard]] std::size_t Pending() const;

 protected:
  using Fleet = std::vector<engine::simulation::AircraftNow>;
  // `Track` for aircraft that are no frame. `broken`: what is wrong with the aircraft after the last one. The rows before it
  // are written, the distances are not taken, and it is an error of writing. `more_rows` are counted besides.
  void TrackFleet(foundation::records::Number time_s, std::shared_ptr<const Fleet> fleet, std::exception_ptr broken = nullptr,
                  std::int64_t more_rows = 0);
  // Something that cannot be written: an error of writing in its place of the order.
  void Broken(std::exception_ptr why, bool is_event);

  // Before the first work, without any lock of this class.
  virtual void StartWriter();
  // The thread. Nothing that is thrown gets out of it.
  virtual void Write();
  // On the thread, before the files are opened: makes the folder and what else belongs to the run. Called again when a file
  // could not be opened, and after Close.
  virtual std::shared_ptr<data::simulation::ProximityRecords> Open() = 0;
  // On the thread, inside the handler of the first error of writing: one line in the log.
  virtual void Report(const std::exception& first_problem) = 0;
  // Around every wait. A caller of Python gives its lock back meanwhile.
  virtual void WithoutPythonLock(const std::function<void()>& wait) { wait(); }

 private:
  struct Work {
    std::function<void()> write;  // none: the thread ends
    bool needs_files{true};
    bool counts{true};            // a piece of the day, and not a wait for the thread
  };

  std::uint64_t Submit(Work work, std::int64_t rows = 0, std::int64_t events = 0);
  void WaitFor(std::uint64_t ticket);
  void ThrowNotOpened();
  void Do(const Work& work);
  void OpenFiles();
  void WriteTracks(foundation::records::Number time_s, const Fleet& fleet, const std::exception_ptr& broken);
  void FlushFiles();
  void CloseFiles();

  std::filesystem::path directory_;
  std::shared_ptr<HeartbeatRows> measured_;
  std::mutex closing_;        // of one Close at a time; taken before the next
  mutable std::mutex mutex_;  // for the next eight
  std::condition_variable changed_;
  std::deque<Work> queue_;
  std::uint64_t asked_{0};
  std::uint64_t done_{0};
  std::int64_t rows_{0};
  std::int64_t events_{0};
  std::int64_t write_errors_{0};
  std::exception_ptr not_opened_;  // until somebody has been told. It may hold a Python error: let go of it outside the mutex
  bool reported_{false};           // of the thread
  bool open_{false};               // written by the thread, read by a caller that has waited for it
  std::thread writer_;             // of the caller. The members below are those of the thread
  LineFile tracks_;
  LineFile event_lines_;
  LineFile diagnostics_;
  std::shared_ptr<data::simulation::ProximityRecords> proximity_;
};

}  // namespace aerodt::solutions::aam::mission
