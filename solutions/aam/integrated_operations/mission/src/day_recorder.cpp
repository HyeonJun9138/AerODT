#include "aerodt/solutions/aam/mission/day_recorder.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <optional>
#include <stdexcept>
#include <system_error>
#include <utility>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/mission/operations_statistics.hpp"

namespace aerodt::solutions::aam::mission {

using data::simulation::ProximitySample;
using engine::simulation::AircraftNow;
using foundation::records::Json;
using foundation::records::Number;
using foundation::records::OrNull;

namespace {

[[nodiscard]] bool HasFlight(const AircraftNow& aircraft) { return aircraft.flight_id && !aircraft.flight_id->empty(); }

[[nodiscard]] std::string LineOf(const Json& row) { return row.Dump({.ascii_only = false}); }

[[nodiscard]] std::string TrackLine(const Number& time, const AircraftNow& aircraft) {
  Json row = Json::Object({{"t", time},
                           {"aircraft_id", aircraft.aircraft_id},
                           {"flight_id", *aircraft.flight_id},
                           {"phase", aircraft.phase},
                           {"lat", Rounded(aircraft.latitude_deg, 7)},
                           {"lon", Rounded(aircraft.longitude_deg, 7)},
                           {"alt", Rounded(aircraft.altitude_m, 1)},
                           {"hdg", aircraft.heading_deg ? Json(Rounded(*aircraft.heading_deg, 1)) : Json()},
                           {"spd", Rounded(aircraft.speed_mps, 1)},
                           {"hold", aircraft.holding},
                           {"battery_pct", OrNull(aircraft.battery_pct)},
                           {"power_kw", OrNull(aircraft.power_kw)}});
  if (aircraft.replay_pose) row.AsRecord().Append("replay_pose", *aircraft.replay_pose);
  return LineOf(row);
}

[[nodiscard]] ProximitySample SampleOf(const AircraftNow& aircraft) {
  return {aircraft.aircraft_id,  aircraft.flight_id,  aircraft.phase,
          aircraft.latitude_deg, aircraft.longitude_deg, aircraft.altitude_m,
          aircraft.airborne,     std::isnan(aircraft.hold_s.Real()) ? std::nullopt : std::optional(aircraft.hold_s)};
}

}  // namespace

DayRecorder::DayRecorder(std::filesystem::path directory) : directory_(std::move(directory)) {}
DayRecorder::~DayRecorder() = default;

void DayRecorder::Track(std::shared_ptr<const FleetFrame> frame) {
  const Number time_s = frame->TimeS();
  const Fleet* const fleet = &frame->Aircraft();
  TrackFleet(time_s, std::shared_ptr<const Fleet>(std::move(frame), fleet));
}

void DayRecorder::TrackFleet(Number time_s, std::shared_ptr<const Fleet> fleet, std::exception_ptr broken,
                             std::int64_t more_rows) {
  const std::int64_t rows = more_rows + std::count_if(fleet->begin(), fleet->end(), HasFlight);
  Submit({[this, time_s, fleet = std::move(fleet), broken = std::move(broken)] { WriteTracks(time_s, *fleet, broken); }}, rows);
}

void DayRecorder::Event(SharedRecord row) {
  Submit({[this, row = std::move(row)] {
           event_lines_.Add(LineOf(*row));
           event_lines_.Flush();
           proximity_->Event(*row);
         }},
         0, 1);
}

void DayRecorder::Diagnostic(SharedRecord row) {
  Submit({[this, row = std::move(row)] {
    if (!row) throw std::invalid_argument("a diagnostic that is no JSON");
    diagnostics_.Add(LineOf(*row));
    diagnostics_.Flush();
  }});
}

void DayRecorder::Broken(std::exception_ptr why, bool is_event) {
  Submit({[why = std::move(why)] { std::rethrow_exception(why); }}, 0, is_event ? 1 : 0);
}

// ---- the caller's side --------------------------------------------------------------------------

std::uint64_t DayRecorder::Submit(Work work, std::int64_t rows, std::int64_t events) {
  ThrowNotOpened();
  if (!writer_.joinable()) StartWriter();
  std::uint64_t ticket = 0;
  {
    const std::lock_guard guard(mutex_);
    queue_.push_back(std::move(work));
    ticket = ++asked_;
    rows_ += rows;
    events_ += events;
  }
  changed_.notify_all();
  return ticket;
}

void DayRecorder::ThrowNotOpened() {
  std::exception_ptr problem;
  {
    const std::lock_guard guard(mutex_);
    problem = std::exchange(not_opened_, nullptr);
  }
  if (problem) std::rethrow_exception(std::move(problem));
}

void DayRecorder::WaitFor(std::uint64_t ticket) {
  WithoutPythonLock([&] {
    std::unique_lock guard(mutex_);
    changed_.wait(guard, [&] { return done_ >= ticket; });
  });
}

void DayRecorder::WaitUntilOpen() {
  ThrowNotOpened();
  {
    const std::lock_guard guard(mutex_);
    if (open_) return;
  }
  WaitFor(Submit({[] {}, true, false}));
  ThrowNotOpened();
}

void DayRecorder::Wait() {
  if (!writer_.joinable()) return;
  // Not through Submit: an error of the opening is for the next one who writes.
  std::uint64_t ticket = 0;
  {
    const std::lock_guard guard(mutex_);
    queue_.push_back({[this] { FlushFiles(); }, false, false});
    ticket = ++asked_;
  }
  changed_.notify_all();
  WaitFor(ticket);
}

// On the thread of the files, where the distances live: an export is written while the day flies on and hands over more.
void DayRecorder::Flush() {
  if (!writer_.joinable()) return;
  std::exception_ptr problem;
  std::uint64_t ticket = 0;
  {
    const std::lock_guard guard(mutex_);
    queue_.push_back({[this, &problem] {
                        FlushFiles();
                        try {
                          if (proximity_) proximity_->Flush();
                        } catch (...) {
                          problem = std::current_exception();
                        }
                      },
                      false, false});
    ticket = ++asked_;
  }
  changed_.notify_all();
  WaitFor(ticket);
  if (problem) std::rethrow_exception(std::move(problem));
}

void DayRecorder::Close() {
  std::unique_lock alone(closing_, std::defer_lock);  // the end of the interpreter closes too, whoever else is at it
  WithoutPythonLock([&] { alone.lock(); });
  Wait();
  if (writer_.joinable()) {
    {
      const std::lock_guard guard(mutex_);
      queue_.push_back({});
    }
    changed_.notify_all();
    WithoutPythonLock([this] { writer_.join(); });
  }
  CloseFiles();
  std::exception_ptr problem;
  const std::lock_guard guard(mutex_);
  open_ = false;
  std::swap(problem, not_opened_);
}

std::int64_t DayRecorder::Rows() const {
  const std::lock_guard guard(mutex_);
  return rows_;
}
std::int64_t DayRecorder::Events() const {
  const std::lock_guard guard(mutex_);
  return events_;
}
std::int64_t DayRecorder::WriteErrors() const {
  const std::lock_guard guard(mutex_);
  return write_errors_;
}
std::size_t DayRecorder::Pending() const {
  const std::lock_guard guard(mutex_);
  return queue_.size();
}

// ---- the thread ---------------------------------------------------------------------------------

void DayRecorder::StartWriter() {
  writer_ = std::thread([this] { Write(); });
}

void DayRecorder::Write() {
  for (;;) {
    Work work;
    {
      std::unique_lock guard(mutex_);
      changed_.wait(guard, [this] { return !queue_.empty(); });
      work = std::move(queue_.front());
      queue_.pop_front();
    }
    if (!work.write) return;
    Do(work);
    work = {};  // a frame, or an error of Python: gone before anybody is told, and not under the mutex
    {
      const std::lock_guard guard(mutex_);
      ++done_;
    }
    changed_.notify_all();
  }
}

void DayRecorder::Do(const Work& work) {
  const auto began = std::chrono::steady_clock::now();
  bool written = false;
  try {
    // Without files there is nothing to write to. Somebody will be told by his next call, and only then it is tried again.
    if (work.needs_files) OpenFiles();
    if (!work.needs_files || open_) {
      work.write();
      written = true;
    }
  } catch (const std::exception& problem) {
    if (!std::exchange(reported_, true)) {
      try {
        Report(problem);
      } catch (...) {  // a log that cannot be written must not stop the day either
      }
    }
  } catch (...) {
  }
  if (!written && work.counts) {
    const std::lock_guard guard(mutex_);
    ++write_errors_;
  }
  if (measured_ && work.counts)
    measured_->Add("recorder.writer", std::chrono::duration<double>(std::chrono::steady_clock::now() - began).count());
}

void DayRecorder::OpenFiles() {
  {
    const std::lock_guard guard(mutex_);
    if (open_ || not_opened_) return;
  }
  std::exception_ptr problem;
  try {
    proximity_ = Open();
    // Behind the earlier rows of a run that is opened again.
    tracks_.Open(directory_ / "tracks.jsonl");
    event_lines_.Open(directory_ / "events.jsonl");
    diagnostics_.Open(directory_ / "diagnostics.jsonl");
  } catch (...) {
    problem = std::current_exception();
    CloseFiles();
  }
  const std::lock_guard guard(mutex_);
  open_ = !problem;
  std::swap(not_opened_, problem);  // it was empty
}

void DayRecorder::WriteTracks(Number time_s, const Fleet& fleet, const std::exception_ptr& broken) {
  const Number time = Rounded(time_s, 1);
  for (const AircraftNow& aircraft : fleet)
    if (HasFlight(aircraft)) tracks_.Add(TrackLine(time, aircraft));
  tracks_.Flush();
  if (broken) std::rethrow_exception(broken);
  // The distances come last: an error there must not make the tracks vanish.
  std::vector<ProximitySample> samples;
  samples.reserve(fleet.size());
  for (const AircraftNow& aircraft : fleet) samples.push_back(SampleOf(aircraft));
  proximity_->Observe(time_s, samples);
}

// Every piece has flushed its own lines. What still waits was an error of that piece; perhaps there is room by now.
void DayRecorder::FlushFiles() {
  for (LineFile* const file : {&tracks_, &event_lines_, &diagnostics_}) {
    try {
      file->Flush();
    } catch (const std::system_error&) {  // counted already
    }
  }
}

void DayRecorder::CloseFiles() {
  tracks_.Close();
  event_lines_.Close();
  diagnostics_.Close();
  proximity_.reset();
}

}  // namespace aerodt::solutions::aam::mission
