// The day that flies itself: the thread, its bell and what it leaves for the screen.

#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#pragma comment(lib, "ws2_32")
#else
#include <sys/socket.h>

#include <cerrno>
#endif

#include <algorithm>
#include <chrono>
#include <iterator>
#include <mutex>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/records/problem.hpp"
#include "aerodt/solutions/aam/mission/played_day.hpp"

namespace aerodt::solutions::aam::mission {

namespace {

using Clock = std::chrono::steady_clock;

[[nodiscard]] Clock::duration Seconds(double seconds) {
  return std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(seconds));
}
[[nodiscard]] double Since(Clock::time_point began) { return std::chrono::duration<double>(Clock::now() - began).count(); }

// Sends one byte. False: the socket is of no use any more. A full buffer means that somebody is behind already.
[[nodiscard]] bool SendByte(std::uintptr_t socket) {
  const char byte = 1;
#ifdef _WIN32
  return send(static_cast<SOCKET>(socket), &byte, 1, 0) == 1 || WSAGetLastError() == WSAEWOULDBLOCK;
#else
  return send(static_cast<int>(socket), &byte, 1, MSG_NOSIGNAL) == 1 || errno == EAGAIN || errno == EWOULDBLOCK;
#endif
}

}  // namespace

void PlayedDay::StartFlying(double beat_s) {
  const std::lock_guard guard(board_mutex_);
  if (flying_) throw std::logic_error("the day flies already");
  closing_ = false;
  thread_ = std::thread([this, beat_s] { Fly(beat_s); });
  flying_ = true;  // not when there is no thread to be had
}

void PlayedDay::StopFlying() {
  if (lock_.OwnedByThisThread()) throw std::logic_error("whoever has the lock of the day cannot wait for its thread");
  std::thread ending;
  {
    std::unique_lock guard(board_mutex_);
    if (thread_.get_id() == std::this_thread::get_id()) throw std::logic_error("the thread of the day cannot wait for itself");
    bell_.reset();
    if (stopping_) {
      wake_.wait(guard, [this] { return !stopping_; });
      return;
    }
    if (!thread_.joinable()) return;
    stopping_ = true;
    closing_ = true;
    ending = std::move(thread_);
  }
  wake_.notify_all();
  ending.join();
  {
    const std::lock_guard guard(board_mutex_);
    stopping_ = false;
    flying_ = false;
  }
  wake_.notify_all();
}

void PlayedDay::Fly(double beat_s) {
  Clock::time_point due = Clock::now();
  while (!closing_) {
    FlyOnce(beat_s);
    due = std::max(due + Seconds(beat_s), Clock::now());
    std::unique_lock guard(board_mutex_);
    wake_.wait_until(guard, due, [this] { return closing_.load(); });
  }
}

void PlayedDay::FlyOnce(double beat_s) {
  const Clock::time_point began = Clock::now();
  bool loaded = false;
  {
    const std::lock_guard guard(board_mutex_);
    loaded = board_.loaded;
    if (loaded && board_.state != DayState::kPlaying && !manual_work_ && last_board_ == board_ && Since(last_beat_) < kStandingEveryS) {
      Ring();
      return;
    }
  }
  if (!loaded) {
    if (measured_) measured_->Add("view.tick", Since(began));
    return;
  }
  last_beat_ = began;
  DayView view;
  std::int64_t day = 0;
  {
    std::unique_lock own(lock_);
    if (measured_) measured_->Add("view.lock_wait", Since(began));
    try {
      const Clock::time_point ticking = Clock::now();
      const double began_s = Now();
      for (;;) {
        cut_ = false;
        may_cut_ = true;
        Tick(SliceS());
        may_cut_ = false;
        if (!cut_ || closing_ || Since(began) >= beat_s) break;
        own.unlock();  // whoever waits has his turn
        own.lock();
      }
      FitSpeed(began_s);
      if (measured_) measured_->Add("view.tick", Since(ticking));
      view = Finish();
      view.problem = paused_by_;
    } catch (...) {
      // With the lock still: given back first, the pause would hit the day somebody has just put on.
      may_cut_ = false;
      view = Failed(std::current_exception());
    }
    day = board_.day;
    last_board_ = board_;
  }
  if (view.frame && listening_ && written_.lock() != view.frame) {
    written_ = view.frame;
    try {
      static_cast<void>(view.frame->Text());
    } catch (...) {
      // It throws again where the application asks for it. An aircraft that cannot be written must not pause the day.
    }
  }
  Show(std::move(view), day);
  const std::lock_guard guard(board_mutex_);
  heartbeat_cost_s_ = Since(began);  // the next one tells the pace
}

void PlayedDay::Show(DayView view, std::int64_t day) {
  std::vector<std::shared_ptr<const FleetFrame>> gone;
  const std::lock_guard guard(board_mutex_);
  for (std::string& note : view.notes) newest_.notes.push_back(std::move(note));
  if (newest_.notes.size() > kMostNotes) newest_.notes.erase(newest_.notes.begin(), newest_.notes.end() - kMostNotes);
  if (board_.day != day) return;  // another day has been put on meanwhile
  if (!board_.Shows()) view.frame.reset();
  if (!view.frame) {
    gone = std::exchange(newest_.passed, {});
  } else if (view.frame != newest_.frame) {
    if (newest_.frame && view.frame->EpochS() < newest_.frame->EpochS()) gone = std::exchange(newest_.passed, {});
    std::erase_if(newest_.passed, [&](const auto& frame) { return frame->EpochS() < view.frame->EpochS() - kPassedS; });
    // The day has not moved, only who flies by hand: the newer picture of the same moment.
    if (!newest_.passed.empty() && newest_.passed.back()->EpochS() == view.frame->EpochS()) newest_.passed.pop_back();
    newest_.passed.push_back(view.frame);
  }
  newest_.frame = std::move(view.frame);
  newest_.rate = view.rate;
  newest_.problem = std::move(view.problem);
  Ring();
}

DayView PlayedDay::Failed(const std::exception_ptr& problem) {
  Told told = Explain(problem);
  DayView view;
  if (std::string whole = told.name + ": " + told.text; whole != told_) {
    notes_.push_back("the day could not go on: " + whole);
    told_ = std::move(whole);
  }
  view.problem = told.name;
  try {
    if (board_.state == DayState::kPlaying) {
      DayBoard board = board_;
      board.state = DayState::kPaused;
      ++board.version;
      Change(std::move(board));
      paused_by_ = std::move(told.name);
    }
    PutNumbers();
  } catch (...) {
    // The engine cannot even say its numbers: those of before, with what is known without it.
    const std::lock_guard guard(board_mutex_);
    if (!numbers_) numbers_.emplace();
    numbers_->board = board_;
  }
  view.notes = std::exchange(notes_, {});
  const std::lock_guard guard(board_mutex_);
  view.frame = newest_.frame;
  return view;
}

PlayedDay::Told PlayedDay::Explain(const std::exception_ptr& problem) const {
  using foundation::records::ProblemKind;
  try {
    std::rethrow_exception(problem);
  } catch (const std::exception& error) {
    switch (foundation::records::KindOf(error)) {
      case ProblemKind::kRuntime: return {"RuntimeError", error.what()};
      case ProblemKind::kValue: return {"ValueError", error.what()};
      case ProblemKind::kSystem: return {"OSError", error.what()};
      case ProblemKind::kMissingKey: return {"KeyError", error.what()};
      case ProblemKind::kOther: break;
    }
    return {"Exception", error.what()};
  } catch (...) {
    return {"Exception", "unknown"};
  }
}

DayView PlayedDay::Newest() {
  const std::lock_guard guard(board_mutex_);
  DayView view = newest_;
  newest_.passed.clear();
  newest_.notes.clear();
  return view;
}

DayView PlayedDay::Look() const {
  const std::lock_guard guard(board_mutex_);
  return newest_;
}

void PlayedDay::ForgetView() {
  newest_.frame.reset();
  newest_.passed.clear();
  newest_.problem.clear();
  newest_.rate = PlaybackSpeed(0.0);
  if (bell_ && !SendByte(*bell_)) bell_.reset();
}

void PlayedDay::Ring() {
  if (bell_ && board_.Shows() && !SendByte(*bell_)) bell_.reset();
}

void PlayedDay::SetBell(std::optional<std::uintptr_t> socket) {
  const std::lock_guard guard(board_mutex_);
  bell_ = socket;
}

}  // namespace aerodt::solutions::aam::mission
