#include "aerodt/solutions/aam/mission/pilot_workers.hpp"

#include <algorithm>
#include <functional>
#include <system_error>
#include <utility>

#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <pthread.h>
#endif

namespace aerodt::solutions::aam::mission {
namespace {

constexpr int kMostWorkers = 64;

// A debugger and a profiler show the name.
void NameThisThread(bool fast) {
#ifdef _WIN32
  SetThreadDescription(GetCurrentThread(), fast ? L"uam-physics-lane" : L"uam-physics");
#else
  pthread_setname_np(pthread_self(), fast ? "uam-physics-ln" : "uam-physics");
#endif
}

// The number the system knows the thread by, the one threading.get_native_id() gives in Python.
[[nodiscard]] std::uint64_t ThisThread() {
#ifdef _WIN32
  return GetCurrentThreadId();
#else
  return std::hash<std::thread::id>{}(std::this_thread::get_id());
#endif
}

}  // namespace

PilotCrew PilotCrew::Of(int workers, int fast_workers, std::vector<std::uint32_t> fast_cpu_sets) {
  PilotCrew crew;
  crew.workers = std::clamp(workers, 1, kMostWorkers);
  crew.fast_workers = std::clamp(fast_workers, 0, crew.workers - 1);
  if (crew.fast_workers) crew.fast_cpu_sets = std::move(fast_cpu_sets);
  return crew;
}

std::vector<std::uint32_t> FastCpuSets(std::span<const communication::python::ProcessorUnit> performance, int fast_workers) {
  std::vector<std::uint32_t> sets;
  if (fast_workers < static_cast<int>(performance.size())) performance = performance.subspan(1);
  for (const auto& unit : performance) sets.insert(sets.end(), unit.begin(), unit.end());
  return sets;
}

void PilotWorkers::Enlarge(const PilotCrew& crew) {
  try {
    for (; fast_.threads < crew.fast_workers; ++fast_.threads) {
      threads_.emplace_back([this, cpu_sets = crew.fast_cpu_sets] { Work(fast_, cpu_sets); });
    }
    for (; general_.threads < crew.workers - crew.fast_workers; ++general_.threads) {
      threads_.emplace_back([this] { Work(general_, {}); });
    }
  } catch (const std::system_error&) {
    // The system gives no more threads. The day goes on with those there are.
  }
}

PilotWorkers::~PilotWorkers() {
  {
    const std::scoped_lock lock(mutex_);
    ending_ = true;
  }
  fast_.given.notify_all();
  general_.given.notify_all();
  for (std::thread& thread : threads_) thread.join();
}

std::shared_ptr<PilotWorkers> PilotWorkers::ForProcess(const PilotCrew& crew) {
  static std::mutex mutex;
  static std::weak_ptr<PilotWorkers> shared;
  const std::scoped_lock lock(mutex);
  auto workers = shared.lock();
  if (workers) {
    workers->Enlarge(crew);
  } else {
    shared = workers = std::make_shared<PilotWorkers>(crew);
  }
  return workers;
}

void PilotWorkers::Give(std::shared_ptr<FlightStep> step, bool heavy) {
  Side& own = heavy ? fast_ : general_;
  const std::scoped_lock lock(mutex_);
  own.steps.push_back(std::move(step));
  (own.idle >= own.steps.size() ? own : OtherThan(own)).given.notify_one();
}

std::shared_ptr<FlightStep> PilotWorkers::Take(Side& own) {
  Side& other = OtherThan(own);
  std::unique_lock lock(mutex_);
  Side* from = nullptr;
  const auto something = [&] {
    // The other kind is left to those who are free for it, unless there are more steps than such threads.
    const bool help = other.steps.size() > (ending_ ? 0 : other.idle);
    from = !own.steps.empty() ? &own : help ? &other : nullptr;
    return from || ending_;
  };
  ++own.idle;
  own.given.wait(lock, something);
  --own.idle;
  if (!from) return nullptr;
  auto step = std::move(from->steps.front());
  from->steps.pop_front();
  return step;
}

void PilotWorkers::Work(Side& own, const std::vector<std::uint32_t>& cpu_sets) {
  const bool fast = &own == &fast_;
  NameThisThread(fast);
  const bool pinned = !cpu_sets.empty() && communication::python::PinCurrentThread(cpu_sets);
  {
    const std::scoped_lock lock(mutex_);
    reports_.push_back({.thread_id = ThisThread(), .fast = fast, .pinned = pinned});
  }
  while (const auto step = Take(own)) step->Fly();
}

std::vector<PilotWorkers::Report> PilotWorkers::Threads() const {
  const std::scoped_lock lock(mutex_);
  return reports_;
}

}  // namespace aerodt::solutions::aam::mission
