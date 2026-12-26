#pragma once

// The threads that fly the aircraft of a step.
//
// Which of them flies an aircraft never changes what it flies: every flight has its own state and is stepped once for every
// request. Where they run only decides how long a step takes. A heavy flight model costs several times as much as a light one, so
// some threads stay on the performance cores and take the heavy aircraft first.

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <span>
#include <thread>
#include <vector>

#include "aerodt/communication/python/processor_classes.hpp"

namespace aerodt::solutions::aam::mission {

// How many threads fly, and where.
struct PilotCrew {
  int workers{1};       // all of them; with one, whoever asks for a step flies it
  int fast_workers{0};  // how many of these take the heavy aircraft first; at least one never does
  std::vector<std::uint32_t> fast_cpu_sets;  // and stay on these processors; none: wherever Windows puts them

  // The numbers of anybody's wish that can be had: 1 to 64 threads, one of them at least for everything.
  [[nodiscard]] static PilotCrew Of(int workers, int fast_workers = 0, std::vector<std::uint32_t> fast_cpu_sets = {});
};

// The processors for the fast threads: every performance core but the first, which is left to the thread that runs the day, as long
// as the others are enough. Windows picks among them: a thread bound to a single one waited whenever that one was busy with
// anything else. The other threads stay unbound. Kept to the efficiency cores they queued behind whatever else ran there, and were
// not faster when they were free.
[[nodiscard]] std::vector<std::uint32_t> FastCpuSets(std::span<const communication::python::ProcessorUnit> performance, int fast_workers);

// Something to fly. Whoever takes it first flies it.
class FlightStep {
 public:
  FlightStep() = default;
  FlightStep(const FlightStep&) = delete;
  FlightStep& operator=(const FlightStep&) = delete;
  virtual ~FlightStep() = default;
  // On this thread. False when somebody else has begun already.
  virtual bool Fly() = 0;
};

class PilotWorkers {
 public:
  // With fewer threads than wanted when the system has no more to give: whoever waits for a step flies as well.
  explicit PilotWorkers(const PilotCrew& crew) { Enlarge(crew); }
  ~PilotWorkers();  // everything that was given is flown before they end
  PilotWorkers(const PilotWorkers&) = delete;
  PilotWorkers& operator=(const PilotWorkers&) = delete;

  // The threads of this process. They are made for the first day that asks, more of them for a later day that wants more, and end
  // with the last one: days that run side by side share them.
  [[nodiscard]] static std::shared_ptr<PilotWorkers> ForProcess(const PilotCrew& crew);

  void Give(std::shared_ptr<FlightStep> step, bool heavy);

  // Where a thread runs, for tests and reports.
  struct Report {
    std::uint64_t thread_id{};  // the system's number, threading.get_native_id() in Python
    bool fast{};                // takes the heavy aircraft first
    bool pinned{};              // stays on its processors
  };
  [[nodiscard]] std::vector<Report> Threads() const;  // those that have begun

 private:
  // The fast threads or the others. Each side has its own kind of steps and takes the other kind when nobody there is free for it.
  struct Side {
    std::deque<std::shared_ptr<FlightStep>> steps;  // that wait
    std::size_t idle{};                             // threads that wait, those that are being woken among them
    int threads{};
    std::condition_variable given;
  };

  void Enlarge(const PilotCrew& crew);  // to at least this many threads of each side
  void Work(Side& own, const std::vector<std::uint32_t>& cpu_sets);
  [[nodiscard]] std::shared_ptr<FlightStep> Take(Side& own);  // waits for one; null when the work is over
  [[nodiscard]] Side& OtherThan(const Side& side) { return &side == &fast_ ? general_ : fast_; }

  mutable std::mutex mutex_;
  Side fast_;
  Side general_;
  bool ending_{false};
  std::vector<Report> reports_;
  std::vector<std::thread> threads_;
};

}  // namespace aerodt::solutions::aam::mission
