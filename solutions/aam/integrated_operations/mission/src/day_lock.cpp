#include "aerodt/solutions/aam/mission/day_lock.hpp"

#include <stdexcept>

namespace aerodt::solutions::aam::mission {

void DayLock::lock() {
  const std::thread::id me = std::this_thread::get_id();
  std::unique_lock guard(mutex_);
  if (owner_ == me) {
    ++depth_;
    return;
  }
  const std::uint64_t mine = next_ticket_++;
  if (mine != now_served_) {
    ++waiting_;
    turn_.wait(guard, [&] { return mine == now_served_; });
    --waiting_;
  }
  owner_ = me;
  depth_ = 1;
}

bool DayLock::try_lock() {
  const std::thread::id me = std::this_thread::get_id();
  const std::lock_guard guard(mutex_);
  if (owner_ == me) {
    ++depth_;
    return true;
  }
  if (next_ticket_ != now_served_) return false;
  ++next_ticket_;
  owner_ = me;
  depth_ = 1;
  return true;
}

void DayLock::unlock() {
  {
    const std::lock_guard guard(mutex_);
    if (owner_ != std::this_thread::get_id()) throw std::logic_error("cannot release the lock of a day that this thread does not have");
    if (--depth_ != 0) return;
    owner_ = {};
    ++now_served_;
    if (next_ticket_ == now_served_) return;  // nobody is in line
  }
  turn_.notify_all();
}

bool DayLock::OwnedByThisThread() const {
  const std::lock_guard guard(mutex_);
  return owner_ == std::this_thread::get_id();
}

}  // namespace aerodt::solutions::aam::mission
