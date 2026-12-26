#include "aerodt/solutions/aam/mission/played_day.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <exception>
#include <limits>
#include <stdexcept>
#include <utility>

#include "aerodt/engine/simulation/scenario_engine.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::mission {

using data::simulation::OperationsHistory;
using foundation::records::Json;
using foundation::records::Number;

namespace {

[[nodiscard]] double Seconds(std::chrono::steady_clock::duration span) { return std::chrono::duration<double>(span).count(); }

[[nodiscard]] bool SameSpeed(const PlaybackSpeed& a, const PlaybackSpeed& b) { return a == b && a.IsWhole() == b.IsWhole(); }

// The midnight of today in Korea, which has no summer time.
[[nodiscard]] double MidnightOfToday() {
  constexpr double kDayS = 86400.0, kKoreaS = 9 * 3600.0;
  const double now = std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count();
  return std::floor((now + kKoreaS) / kDayS) * kDayS - kKoreaS;
}

}  // namespace

const char* NameOf(DayState state) {
  constexpr const char* kNames[] = {"idle", "ready", "playing", "paused", "finished"};
  return kNames[static_cast<std::size_t>(state)];
}

bool operator==(const DayBoard& a, const DayBoard& b) {
  return a.state == b.state && SameSpeed(a.speed, b.speed) && SameSpeed(a.requested_speed, b.requested_speed) && a.loaded == b.loaded &&
         a.control_open == b.control_open && a.next_day_pending == b.next_day_pending && a.manual_aircraft == b.manual_aircraft &&
         a.version == b.version && a.day == b.day;
}

// The time since the last row, for a day that is measured.
class PlayedDay::Lap {
 public:
  explicit Lap(HeartbeatRows* rows) : rows_(rows) {
    if (rows_) began_ = std::chrono::steady_clock::now();
  }
  void Restart() {
    if (rows_) began_ = std::chrono::steady_clock::now();
  }
  void Add(const char* name) {
    if (!rows_) return;
    const auto now = std::chrono::steady_clock::now();
    rows_->Add(name, Seconds(now - began_));
    began_ = now;
  }

 private:
  HeartbeatRows* rows_;
  std::chrono::steady_clock::time_point began_;
};

PlayedDay::PlayedDay(std::vector<PlaybackSpeed> speeds)
    : history_(std::make_shared<OperationsHistory>()), playback_(std::move(speeds)) {}

double PlayedDay::Now() const { return std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count(); }
double PlayedDay::WorkClock() const { return Seconds(std::chrono::steady_clock::now().time_since_epoch()); }
std::shared_ptr<OperationsHistory> PlayedDay::NewHistory() const { return std::make_shared<OperationsHistory>(); }

void PlayedDay::MustOwn() const {
  if (!lock_.OwnedByThisThread()) throw std::logic_error("this needs the lock of the day");
}

// ---- what a command puts in place ----------------------------------------------------------------------------------------

void PlayedDay::PutOn(std::shared_ptr<ScenarioDayEngine> engine) {
  MustOwn();
  track_frame_.reset();
  paused_by_.clear();
  told_.clear();
  named_python_ = false;
  std::swap(engine_, engine);
  const std::lock_guard guard(board_mutex_);
  board_.loaded = engine_ != nullptr;
  ++board_.day;
  ForgetView();
}

void PlayedDay::SetMidnight(std::optional<double> epoch_s, std::optional<std::string> date) {
  MustOwn();
  midnight_epoch_s_ = epoch_s;
  date_ = std::move(date);
}

void PlayedDay::RecordWith(std::shared_ptr<DayRecorder> recorder) {
  MustOwn();
  std::swap(recorder_, recorder);
}

void PlayedDay::Abandon() {
  const std::shared_ptr<ScenarioDayEngine> engine = std::exchange(engine_, nullptr);
  const std::shared_ptr<DayRecorder> recorder = std::exchange(recorder_, nullptr);
  track_frame_.reset();
  const std::lock_guard guard(board_mutex_);
  board_.loaded = false;
  ++board_.day;
  ForgetView();
}

void PlayedDay::KeepHistory(std::shared_ptr<OperationsHistory> history) {
  MustOwn();
  if (!history) history = NewHistory();
  std::swap(history_, history);
}

void PlayedDay::Begin() {
  KeepHistory(nullptr);
  playback_.Reset();
  ForgetAnchor();
  substep_s_ = 0.0;
  last_track_s_.reset();
  recorded_events_ = 0;
  recorded_diagnostic_ = 0;
}

void PlayedDay::Anchor(double time_s) {
  MustOwn();
  paused_by_.clear();
  told_.clear();
  anchor_ = Start{Now(), time_s + substep_s_};
}

void PlayedDay::ForgetAnchor() {
  MustOwn();
  paused_by_.clear();
  told_.clear();
  anchor_.reset();
}

void PlayedDay::Change(DayBoard board) {
  MustOwn();
  const std::lock_guard guard(board_mutex_);
  board.loaded = board_.loaded;
  board.day = board_.day;
  const bool closed = board_.Shows() && !board.Shows();
  board_ = std::move(board);
  if (closed) ForgetView();
}

void PlayedDay::SetState(DayState state) {
  DayBoard board = board_;
  board.state = state;
  Change(std::move(board));
}

DayNumbers PlayedDay::PutNumbers() {
  MustOwn();
  const double now = Now();
  DayNumbers numbers;
  numbers.board = board_;
  numbers.max_speed = playback_.Allowed(now);
  if (const auto capacity = playback_.Capacity(now)) {
    const Number most = *capacity > 99.0 ? Number(99.0) : *capacity;
    numbers.capacity_x = most.IsWhole() ? most : Number(foundation::numeric::RoundToDigits(most, 1));
  }
  if (engine_) {
    if (board_.Shows()) numbers.epoch_s = Midnight() + engine_->TimeS();
    numbers.charging_aircraft = engine_->ChargingCount();
    numbers.engine = engine_->Summary();
  }
  if (recorder_) {
    numbers.rows = recorder_->Rows();
    numbers.events = recorder_->Events();
  }
  numbers_at_ = now;
  const std::lock_guard guard(board_mutex_);
  numbers_ = numbers;
  return numbers;
}

// ---- what a forecast is given ------------------------------------------------------------------------------------------

engine::simulation::ScenarioEngine* PlayedDay::Forecast() const {
  return board_.Shows() && engine_ ? &engine_->Engine() : nullptr;
}

std::optional<PredictionInput> PlayedDay::InputOf(const std::string& entity_id) {
  MustOwn();
  auto* const engine = Forecast();
  return engine ? samples_.Input(*engine, entity_id, Midnight() + engine->time_s) : std::nullopt;
}

std::optional<LearnedInput> PlayedDay::LearnedInputOf(const std::string& entity_id, const std::string& scenario_id) {
  MustOwn();
  auto* const engine = Forecast();
  if (!engine) return std::nullopt;
  return samples_.Learned(*engine, entity_id, scenario_id, Midnight() + engine->time_s, Now());
}

void PlayedDay::ForgetSamples() {
  MustOwn();
  samples_.Forget();
}

// ---- without the lock ----------------------------------------------------------------------------------------------------

DayBoard PlayedDay::Board() const {
  const std::lock_guard guard(board_mutex_);
  return board_;
}

bool PlayedDay::NumbersAreCurrent() const {
  const std::lock_guard guard(board_mutex_);
  return numbers_ && numbers_->board.version == board_.version;
}

std::optional<DayNumbers> PlayedDay::Numbers() const {
  const std::lock_guard guard(board_mutex_);
  if (!numbers_ || numbers_->board.version != board_.version) return std::nullopt;
  return numbers_;
}

void PlayedDay::NoteHeartbeat(double seconds) {
  if (flying_) return;
  const std::lock_guard guard(board_mutex_);
  heartbeat_cost_s_ = seconds;
}

// ---- the clock -----------------------------------------------------------------------------------------------------------

std::optional<double> PlayedDay::EpochS() const {
  MustOwn();
  return engine_ && Board().Shows() ? std::optional(Midnight() + engine_->TimeS()) : std::nullopt;
}

double PlayedDay::Midnight() const { return midnight_epoch_s_ ? *midnight_epoch_s_ : MidnightOfToday(); }

bool PlayedDay::Tick(std::optional<double> max_advance_s) {
  MustOwn();
  track_frame_.reset();  // only the frame that Record makes in this very tick may reach the screen
  Lap lap(measured_.get());
  // Before the early return: on a paused day somebody still flies by hand, his poses land and his clearances are fresh. Only
  // the schedule stops when the day is paused.
  if (!may_cut_) {
    PumpManual();
    CollectGarbageQuietly();
  } else if (manual_work_.exchange(false)) {
    PumpManual();
  }
  lap.Add("tick.housekeeping");
  // Held here: a hook may put another day on.
  const std::shared_ptr<ScenarioDayEngine> engine = engine_;
  const std::shared_ptr<DayRecorder> recorder = recorder_;
  if (board_.state != DayState::kPlaying || !engine || !anchor_ || board_.next_day_pending) return false;

  double target = anchor_->time_s + (Now() - anchor_->wall_s) * board_.speed.Real();
  const double from_s = engine->TimeS();
  if (!(target > from_s)) return false;
  double limit = engine->HasPilots() ? kMaxAdvanceWithPilotsS : kMaxAdvanceS;
  if (max_advance_s) limit = std::min(limit, *max_advance_s);
  const double behind = target - from_s;
  // The change of the part that is no whole step counts for the measured speed. The engine, the recorder and the screen see
  // whole decisions only.
  const double carried = substep_s_;
  if (behind > limit) {
    target = from_s + limit;
    // Up to one more slice is kept after a late heartbeat. A longer pause begins with a new deadline.
    if (!max_advance_s || behind > 2 * limit) {
      substep_s_ = 0.0;
      Anchor(target);
    }
  }
  if (may_cut_ && !std::exchange(named_python_, true)) NamePython(engine->PythonParts());
  lap.Restart();
  const double work_began = WorkClock();
  // Only the thread gives way between two steps. Who calls gets the whole slice.
  if (may_cut_)
    substep_s_ = engine->AdvancePlayback(target, [this, step = lap]() mutable {
      step.Add("engine.step");  // the longest of them is what a command waits for
      return lock_.Wanted() || closing_.load(std::memory_order_relaxed);
    });
  else
    substep_s_ = engine->AdvancePlayback(target, {});
  const double to_s = engine->TimeS();
  if (may_cut_) cut_ = target - to_s > kStepS - 1e-6;
  flown_s_ += std::max(0.0, (to_s - from_s) + (substep_s_ - carried));
  if (to_s == from_s) return false;
  worked_s_ += WorkClock() - work_began;
  if (measured_) {
    lap.Add("tick.engine");
    // The steps one tick took: whole ones and a shorter last one. The total of the first row is time of the day.
    const double span = to_s - from_s;
    const auto whole = static_cast<std::int64_t>(span / kStepS + 1e-6);
    measured_->Add("engine.simulated", span);
    measured_->Add("engine.steps", 0.0, whole);
    if (span - static_cast<double>(whole) * kStepS > 1e-6) measured_->Add("engine.partial_steps", 0.0);
  }
  if (engine_ != engine) return true;  // a step that somebody replaced may put another day on
  if (samples_.Watching())
    if (auto* const forecast = Forecast()) samples_.Capture(*forecast, Midnight() + to_s, Now());
  lap.Add("tick.prediction_history");
  if (engine->AnyFailed()) SetState(DayState::kPaused);
  // Files that cannot even be opened: whoever moves the day is told, but only after its end was looked at, or it would never come.
  std::exception_ptr unrecorded;
  try {
    Record();
  } catch (...) {
    unrecorded = std::current_exception();
  }
  lap.Add("tick.record");
  if (engine_ != engine || recorder_ != recorder) {
    if (unrecorded) std::rethrow_exception(unrecorded);
    return true;
  }
  if (engine->DayDone()) {
    SetState(DayState::kFinished);
    // The end writes the day and may close its engine for the next one: the screen reads the fleet afresh after that.
    track_frame_.reset();
    DayOver();
    unrecorded = nullptr;  // told there, or a next day has begun, which must not be paused for it
    numbers_at_ = -std::numeric_limits<double>::infinity();  // the pace of this heartbeat still belongs to the old day
  } else if (NumbersAreCurrent()) {
    // Not while a change is under way: that one answers with its own status once it is whole.
    PutNumbers();
  }
  if (unrecorded) std::rethrow_exception(unrecorded);
  return true;
}

// Such a day flies too, at the speed of Python, and that is no fault. Whoever wonders why it is slow finds it in the log.
void PlayedDay::NamePython(const std::vector<std::string>& parts) {
  constexpr std::size_t kNamed = 8;
  if (parts.empty()) return;
  std::string names;
  for (std::size_t i = 0; i < std::min(parts.size(), kNamed); ++i) names += (i ? ", " : "") + parts[i];
  if (parts.size() > kNamed) names += " and " + std::to_string(parts.size() - kNamed) + " more";
  notes_.push_back("the day asks Python: " + names);
}

void PlayedDay::Record() {
  MustOwn();
  const std::shared_ptr<ScenarioDayEngine> engine = engine_;
  const std::shared_ptr<DayRecorder> recorder = recorder_;
  if (!engine) throw std::logic_error("there is no day to record");
  engine->TellEvents(*history_);
  if (!recorder) return;
  const double moment = engine->TimeS();
  if (!last_track_s_ || moment - *last_track_s_ >= kRecordEveryS) {
    last_track_s_ = moment;
    Lap lap(measured_.get());
    track_frame_ = TakeFrame();
    lap.Add("record.states");
    // Whoever flies waits until the files are open, once per recording, the thread of the day too: he is told here when they
    // cannot be opened and not at his next step, and what was handed over before that would be lost.
    recorder->WaitUntilOpen();
    Track(*recorder, track_frame_);
  }
  const std::vector<data::simulation::SharedRecord>& events = history_->Events();
  if (recorded_events_ < events.size()) recorder->WaitUntilOpen();
  for (; recorded_events_ < events.size(); ++recorded_events_) recorder->Event(events[recorded_events_]);
  for (ScenarioDayEngine::Diagnostic& diagnostic : engine->DiagnosticsAfter(recorded_diagnostic_)) {
    recorder->WaitUntilOpen();
    recorder->Diagnostic(std::move(diagnostic.row));
    recorded_diagnostic_ = diagnostic.sequence;
  }
}

std::shared_ptr<const FleetFrame> PlayedDay::TakeFrame() const {
  const double time_s = engine_->TimeS();
  return std::make_shared<const FleetFrame>(time_s, Midnight() + time_s, engine_->Fleet());
}

// ---- one heartbeat -------------------------------------------------------------------------------------------------------

double PlayedDay::SliceS() const {
  // Whole steps: 0.6 s at x4 for the same three decisions that 0.48 s would cost.
  const double usual = std::ceil(std::max(kSliceS, board_.speed.Real() * kSliceWallS) / kStepS) * kStepS;
  // Heartbeats that keep taking longer than that slice stands for fly larger ones, so their own cost is paid less often.
  return playback_.SliceFor(board_.speed, usual);
}

DayView PlayedDay::Advance() {
  MustOwn();
  const double slice = SliceS();
  const double began = Now();
  Lap lap(measured_.get());
  Tick(slice);
  FitSpeed(began);
  lap.Add("view.tick");
  return Finish();
}

DayView PlayedDay::Finish() {
  Lap lap(measured_.get());
  DayView view;
  if (board_.state == DayState::kPlaying && !board_.next_day_pending) view.rate = board_.speed;
  // One frame a heartbeat and not two, when nothing has moved the fleet since the recorder got it.
  std::shared_ptr<const FleetFrame> recorded = std::exchange(track_frame_, nullptr);
  if (board_.Shows()) view.frame = recorded ? std::move(recorded) : TakeFrame();
  view.notes = std::exchange(notes_, {});
  lap.Add("view.entities");
  // A tick that moved the day has put its numbers. A paused day still moves under a person who flies, and a change that is not
  // answered with a status leaves them behind.
  const double age = Now() - numbers_at_;
  if (!numbers_ || !(numbers_->board == board_) || age >= kNumbersEveryS || age < 0.0) PutNumbers();
  lap.Add("view.status");
  if (measured_ && engine_) {
    measured_->Note("time_s", foundation::numeric::RoundToDigits(engine_->TimeS(), 1));
    if (view.frame) {
      const auto& fleet = view.frame->Aircraft();
      measured_->Note("airborne", static_cast<std::int64_t>(
                                      std::count_if(fleet.begin(), fleet.end(), [](const auto& aircraft) { return aircraft.airborne; })));
    }
  }
  return view;
}

// Measures the pace between the beginnings of two heartbeats, before the costs of showing them vary.
void PlayedDay::FitSpeed(double began_s) {
  // The interval that has just passed ran while the heartbeat before was shown. Its cost is that heartbeat's whole cost, so only
  // the engine's work for that very heartbeat is taken from it.
  std::optional<double> busy;
  {
    const std::lock_guard guard(board_mutex_);
    busy = std::exchange(heartbeat_cost_s_, std::nullopt);
  }
  const double flown = std::exchange(flown_s_, 0.0);
  const double engine = std::exchange(last_worked_s_, std::exchange(worked_s_, 0.0));
  const std::optional<double> last = std::exchange(last_view_at_, began_s);
  if (board_.state != DayState::kPlaying || !engine_ || board_.next_day_pending) {
    playback_.Pause();
    last_view_at_.reset();
    return;
  }
  if (last) playback_.Observe(began_s, {began_s - *last, flown, engine, busy}, board_.speed);
  if (board_.manual_aircraft && !board_.manual_aircraft->empty()) return;  // flown by hand: x1, put back when it is given back
  const PlaybackSpeed speed = playback_.Limit(board_.requested_speed, board_.speed, began_s);
  if (speed == board_.speed) return;
  // Without std::format: the compiler of the server image (GCC 12) has none.
  notes_.push_back("playing the day at x" + Json(speed).Dump() + " (asked x" + Json(board_.requested_speed).Dump() + ", achieved x" +
                   foundation::numeric::FixedText(playback_.Achieved().value_or(0.0), 1) + ")");
  // New numbers, and no new version: the texts of a status do not change.
  DayBoard board = board_;
  board.speed = speed;
  Change(std::move(board));
  Anchor(engine_->TimeS());
}

}  // namespace aerodt::solutions::aam::mission
