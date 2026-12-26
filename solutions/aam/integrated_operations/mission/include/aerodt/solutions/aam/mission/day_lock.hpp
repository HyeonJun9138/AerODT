#pragma once

// The lock of a played day: whoever has it owns the engine, the clock and everything else of the day.

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <thread>

namespace aerodt::solutions::aam::mission {

// Its thread can take it again. It goes to whoever came first, so nobody is overtaken by the thread that flies, which gives
// it back and wants it again a moment later.
class DayLock {
 public:
  DayLock() = default;
  DayLock(const DayLock&) = delete;
  DayLock& operator=(const DayLock&) = delete;

  void lock();
  // False when somebody has it or is in line for it.
  [[nodiscard]] bool try_lock();
  // Throws std::logic_error when the caller does not have it.
  void unlock();
  [[nodiscard]] bool OwnedByThisThread() const;
  // Somebody is in line. The thread that flies asks between two steps.
  [[nodiscard]] bool Wanted() const { return waiting_.load(std::memory_order_relaxed) != 0; }

 private:
  mutable std::mutex mutex_;  // for a few instructions: the members below
  std::condition_variable turn_;
  std::thread::id owner_;
  std::uint64_t next_ticket_{0};
  std::uint64_t now_served_{0};
  std::atomic<int> waiting_{0};
  int depth_{0};
};

}  // namespace aerodt::solutions::aam::mission
