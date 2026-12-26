#include "aerodt/solutions/aam/mission/operations_waits.hpp"

#include <algorithm>
#include <bit>
#include <initializer_list>
#include <unordered_map>
#include <unordered_set>

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;
using foundation::records::Number;

// The member as a text to look for words in, whatever it is.
[[nodiscard]] std::string TextIn(const Json* value) {
  if (!value) return {};
  return value->IsText() ? value->AsText() : value->Dump({.ascii_only = false});
}

[[nodiscard]] std::optional<Number> FiniteTime(const Json* value) {
  const auto number = FiniteNumber(value);
  return number && number->Real() >= 0.0 ? number : std::nullopt;
}

// The part of the operation a node decides about. A decision that names none is still a decision of somebody.
[[nodiscard]] std::string_view NodeOf(const RecordedEvent& event) {
  if (!event.raw.node) return "";
  return event.raw.node->IsNull() ? std::string_view("None") : std::string_view(event.raw.node->AsText());
}

constexpr std::string_view kTerminal = "terminal_";

[[nodiscard]] bool IsOneOf(const Json* value, std::initializer_list<std::string_view> texts) {
  return value && value->IsText() && std::find(texts.begin(), texts.end(), value->AsText()) != texts.end();
}

// ---- the instructions of one flight ----

struct Instruction {
  std::string_view channel;
  const RecordedEvent* event{};
  WaitCauses causes;
  bool uncertain{};  // another node has refused since then, so this one may not be the reason any more
  std::optional<Number> expires_s;
};

// Goes with one flight through its time and notes how long it waits for what.
class WaitingFlight {
 public:
  explicit WaitingFlight(SortieWaits& waits) : waits_(waits) {}

  void Take(const RecordedEvent& event) {
    switch (event.kind) {
      case EventKind::kCancelled:
      case EventKind::kPilotFailed:
      case EventKind::kInBlock:
      case EventKind::kOffBlock:
      case EventKind::kTakeoff:
      case EventKind::kTouchdown:
        PassTime(*event.time_s);
        if (!stopped_) Reach(event);
        return;
      case EventKind::kPsuDecision:
        if (Is(event.raw.node, "allocate")) return;
        PassTime(*event.time_s);
        if (stopped_ || NodeOf(event).empty()) return;
        if (IsOneOf(event.raw.outcome, {"hold", "holding"})) {
          Hold(NodeOf(event), event);
        } else if (IsOneOf(event.raw.outcome, {"granted", "released", "assigned"})) {
          Release(NodeOf(event), event);
        }
        return;
      case EventKind::kHold:
        PassTime(*event.time_s);
        if (!stopped_) Hold(kInTheAir, event);
        return;
      case EventKind::kHoldReleased:
        PassTime(*event.time_s);
        if (!stopped_) Release(kInTheAir, event);
        return;
      case EventKind::kGroundDecision:
        PassTime(*event.time_s);
        if (stopped_) return;
        if (IsOneOf(event.raw.action, {"ground_hold", "hold", "ground_wait"})) {
          Hold(kOnTheGround, event);
        } else if (IsOneOf(event.raw.action, {"ground_taxi", "taxi", "ground_move"})) {
          Release(kOnTheGround, event);
        }
        return;
      default: return;
    }
  }

  void Finish(const Number& now_s) {
    PassTime(now_s);
    auto& intervals = waits_.intervals;
    if (!open_.empty()) {
      // Only the uninterrupted final waiting episode is right-censored.
      double boundary_s = now_s.Real();
      for (auto interval = intervals.rbegin(); interval != intervals.rend() && interval->end_s.Real() == boundary_s;
           ++interval) {
        interval->end = WaitInterval::End::kObservedCutoff;
        waits_.ongoing_s += Subtracted(interval->end_s, interval->start_s).Real();
        boundary_s = interval->start_s.Real();
      }
    }
    NumberSum total;
    for (const WaitInterval& interval : intervals) total.Add(Subtracted(interval.end_s, interval.start_s));
    waits_.total_s = total.Value();
    waits_.completed_s = waits_.total_s.Real() - waits_.ongoing_s;
  }

 private:
  // Names no node has: what an aircraft is told in the air and on the ground.
  static constexpr std::string_view kInTheAir = "airborne_hold";
  static constexpr std::string_view kOnTheGround = "ground";

  [[nodiscard]] std::vector<Instruction>::iterator Find(std::string_view channel) {
    return std::find_if(open_.begin(), open_.end(), [&](const Instruction& open) { return open.channel == channel; });
  }

  void NoteEnd(const Number& at_s, WaitInterval::End end) {
    if (!waits_.intervals.empty() && waits_.intervals.back().end_s == at_s) waits_.intervals.back().end = end;
  }

  // What was open since the last moment was open until this one.
  void CloseInterval(const Number& at_s) {
    if (at_s.Real() > last_s_.Real() && !open_.empty()) {
      WaitInterval& interval = waits_.intervals.emplace_back();
      interval.start_s = last_s_;
      interval.end_s = at_s;
      interval.phase = phase_;
      bool uncertain = false;
      for (const Instruction& open : open_) {
        interval.causes.Add(open.causes);
        uncertain = uncertain || open.uncertain;
        interval.evidence.push_back(open.event);
      }
      interval.attribution = interval.causes.Count() > 1 ? WaitInterval::Attribution::kMixed
                             : uncertain                 ? WaitInterval::Attribution::kLastInstruction
                                                         : WaitInterval::Attribution::kRecorded;
    }
    last_s_ = at_s;
  }

  // Rehearsal and older records can encode a finite hold in one event: it ends by itself on the way.
  void PassTime(const Number& until_s) {
    while (!open_.empty()) {
      std::optional<Number> expiry_s;
      for (const Instruction& open : open_) {
        if (open.expires_s && (!expiry_s || open.expires_s->Real() < expiry_s->Real())) expiry_s = open.expires_s;
      }
      if (!expiry_s || expiry_s->Real() > until_s.Real()) break;
      CloseInterval(*expiry_s);
      std::erase_if(open_, [&](const Instruction& open) { return open.expires_s && *open.expires_s == *expiry_s; });
      NoteEnd(*expiry_s, WaitInterval::End::kRecordedDuration);
    }
    CloseInterval(until_s);
  }

  // A milestone ends every instruction given before it.
  void Reach(const RecordedEvent& event) {
    open_.clear();
    switch (event.kind) {
      case EventKind::kOffBlock:
        phase_ = WaitInterval::Phase::kDepartureGround;
        return NoteEnd(*event.time_s, WaitInterval::End::kOffBlock);
      case EventKind::kTakeoff:
        phase_ = WaitInterval::Phase::kAirborne;
        return NoteEnd(*event.time_s, WaitInterval::End::kTakeoff);
      case EventKind::kTouchdown:
        phase_ = WaitInterval::Phase::kArrivalGround;
        return NoteEnd(*event.time_s, WaitInterval::End::kTouchdown);
      default:
        stopped_ = true;
        return NoteEnd(*event.time_s, event.kind == EventKind::kCancelled     ? WaitInterval::End::kCancelled
                                      : event.kind == EventKind::kPilotFailed ? WaitInterval::End::kPilotFailed
                                                                              : WaitInterval::End::kInBlock);
    }
  }

  void Hold(std::string_view channel, const RecordedEvent& event) {
    Instruction instruction{channel, &event, CausesOf(event), false, std::nullopt};
    const auto open = Find(channel);
    if (event.kind == EventKind::kPsuDecision && open == open_.end()) {
      for (Instruction& other : open_) other.uncertain = other.uncertain || other.event->kind == EventKind::kPsuDecision;
    }
    if (event.kind == EventKind::kHold) {
      if (const auto duration = FiniteTime(event.raw.seconds)) instruction.expires_s = Added(*event.time_s, *duration);
    }
    if (open == open_.end()) {
      open_.push_back(std::move(instruction));
    } else {
      *open = std::move(instruction);  // in the place of the older one
    }
  }

  void Release(std::string_view channel, const RecordedEvent& event) {
    if (const auto open = Find(channel); open != open_.end()) {
      open_.erase(open);
    } else if (event.kind == EventKind::kHoldReleased) {
      ++waits_.orphan_releases;  // A grant may be the first event: not evidence of missing waiting.
    }
    NoteEnd(*event.time_s, WaitInterval::End::kReleased);
  }

  SortieWaits& waits_;
  std::vector<Instruction> open_;  // in the order in which they were given
  Number last_s_{0};
  WaitInterval::Phase phase_{WaitInterval::Phase::kPredeparture};
  bool stopped_{};
};

// Keep the old terminal definition, including unresolved cross-node waits.
[[nodiscard]] std::vector<TerminalWait> TerminalWaitsOf(std::span<const RecordedEvent* const> events, const Number& now_s) {
  std::vector<TerminalWait> waits;
  std::vector<const RecordedEvent*> refusals;  // not answered yet, one for a node
  const auto operation_of = [](const RecordedEvent& event) { return NodeOf(event).substr(kTerminal.size()); };
  for (const RecordedEvent* event : events) {
    if (event->kind != EventKind::kPsuDecision || !NodeOf(*event).starts_with(kTerminal) || !Truthy(event->raw.vertiport) ||
        !Truthy(event->raw.fato))
      continue;
    const auto refusal = std::find_if(refusals.begin(), refusals.end(), [&](const RecordedEvent* open) {
      return NodeOf(*open) == NodeOf(*event);
    });
    const bool refused = Is(event->raw.outcome, "hold");
    if (refused && refusal == refusals.end()) refusals.push_back(event);
    if (!refused && refusal != refusals.end()) {
      waits.push_back({*refusal, operation_of(**refusal), Subtracted(*event->time_s, *(*refusal)->time_s), false});
      refusals.erase(refusal);
    }
  }
  for (const RecordedEvent* refusal : refusals)
    waits.push_back({refusal, operation_of(*refusal), AtLeastZero(Subtracted(now_s, *refusal->time_s)), true});
  return waits;
}

// ---- sums over flights ----

struct PadName {
  const Json* vertiport{};
  const Json* fato{};
  std::string_view operation;

  friend bool operator==(const PadName& a, const PadName& b) {
    return a.operation == b.operation && Same(a.vertiport, b.vertiport) && Same(a.fato, b.fato);
  }
};
struct PadNameHash {
  std::size_t operator()(const PadName& name) const {
    return (MemberHash{}(name.vertiport) * 31 + MemberHash{}(name.fato)) * 31 + std::hash<std::string_view>{}(name.operation);
  }
};

// The flights that waited before one pad. A flight counts once, with the sum of its waits.
struct PadQueue {
  const RecordedEvent* refusal{};
  std::string_view operation;
  std::vector<Number> waits;
  std::vector<Number> completed;
  std::unordered_set<std::string_view> aircraft;

  void Add(std::string_view aircraft_id, const Number& wait_s, bool ongoing) {
    waits.push_back(wait_s);
    if (!ongoing) completed.push_back(wait_s);
    aircraft.insert(aircraft_id);
  }
  [[nodiscard]] WaitSummary::Pad Summed() const {
    NumberSum total;
    for (const Number& wait : waits) total.Add(wait);
    WaitSummary::Pad pad;
    pad.refusal = refusal;
    pad.operation = operation;
    pad.total_s = Rounded(total.Value(), 1);
    pad.affected_sorties = waits.size();
    pad.affected_aircraft = aircraft.size();
    pad.ongoing_sorties = waits.size() - completed.size();
    pad.observed = StatisticsOf(waits);
    pad.completed = StatisticsOf(completed);
    return pad;
  }
};

[[nodiscard]] std::vector<WaitSummary::Pad> WaitsByPad(std::span<const SortieWaits* const> sorties) {
  std::vector<PadQueue> queues;
  std::unordered_map<PadName, std::size_t, PadNameHash> found;
  struct Share {
    std::size_t queue;
    NumberSum wait_s;
    bool ongoing;
  };
  std::vector<Share> shares;
  for (const SortieWaits* sortie : sorties) {
    shares.clear();
    for (const TerminalWait& wait : sortie->terminal_waits) {
      const auto [place, is_new] =
          found.try_emplace(PadName{wait.refusal->raw.vertiport, wait.refusal->raw.fato, wait.operation}, queues.size());
      if (is_new) queues.push_back({wait.refusal, wait.operation, {}, {}, {}});
      auto share = std::find_if(shares.begin(), shares.end(), [&](const Share& known) { return known.queue == place->second; });
      if (share == shares.end()) share = shares.insert(share, Share{place->second, {}, false});
      share->wait_s.Add(wait.wait_s);
      share->ongoing = share->ongoing || wait.ongoing;
    }
    for (const Share& share : shares) queues[share.queue].Add(sortie->plan->aircraft_id, share.wait_s.Value(), share.ongoing);
  }
  std::vector<WaitSummary::Pad> pads;
  pads.reserve(queues.size());
  for (const PadQueue& queue : queues) pads.push_back(queue.Summed());
  std::stable_sort(pads.begin(), pads.end(), [](const auto& a, const auto& b) { return a.total_s.Real() > b.total_s.Real(); });
  return pads;
}

[[nodiscard]] std::vector<WaitSummary::Cause> WaitsByCause(std::span<const SortieWaits* const> sorties) {
  std::vector<WaitSummary::Cause> causes;
  for (const SortieWaits* sortie : sorties) {
    for (const WaitInterval& interval : sortie->intervals) {
      const std::string_view code = interval.attribution == WaitInterval::Attribution::kLastInstruction
                                        ? NameOf(WaitCause::kUnknown)
                                    : interval.causes.Count() > 1 ? std::string_view("mixed")
                                                                  : NameOf(interval.causes.First());
      auto cause = std::find_if(causes.begin(), causes.end(), [&](const auto& known) { return known.code == code; });
      if (cause == causes.end()) cause = causes.insert(cause, WaitSummary::Cause{code, 0.0});
      cause->total_s += Subtracted(interval.end_s, interval.start_s).Real();
    }
  }
  std::stable_sort(causes.begin(), causes.end(), [](const auto& a, const auto& b) { return a.total_s > b.total_s; });
  return causes;
}

}  // namespace

std::size_t WaitCauses::Count() const { return static_cast<std::size_t>(std::popcount(bits_)); }
WaitCause WaitCauses::First() const { return static_cast<WaitCause>(std::countr_zero(bits_)); }

WaitCauses CausesOf(const RecordedEvent& event) {
  WaitCauses found;
  if (Truthy(event.raw.blockers)) {
    const Json& blockers = *event.raw.blockers;
    if (blockers.IsNumber() || blockers.IsBool()) throw WrongKind("the blockers of a decision have to be a list");
    if (blockers.IsList()) {
      for (const Json& blocker : blockers.AsList()) {
        if (!blocker.IsRecord()) continue;
        const std::string reason = TextIn(blocker.Find("reason"));
        const auto says = [&](std::string_view word) { return reason.find(word) != std::string::npos; };
        if (says("terminal")) {
          found.Add(WaitCause::kTerminalProtection);
        } else if (says("pad") || says("fato")) {
          found.Add(WaitCause::kPadOccupancy);
        } else if (says("ground")) {
          found.Add(WaitCause::kGroundConflict);
        } else if (says("stand") || says("gate")) {
          found.Add(WaitCause::kArrivalStand);
        } else if (says("traffic") || says("separation")) {
          found.Add(WaitCause::kTrafficSeparation);
        }
      }
    }
  }
  if (!found.Empty()) return found;
  const std::string reason = TextIn(event.raw.reason);
  const auto says = [&](std::string_view word) { return reason.find(word) != std::string::npos; };
  if (says("대기점")) return WaitCause::kDestinationAdmission;
  if (says("충전기") && (says("없") || says("대기"))) return WaitCause::kCharging;
  const std::string node = TextIn(event.raw.node);
  if (node == "arrival_gate_after_touchdown") return WaitCause::kArrivalStand;
  if (event.kind == EventKind::kGroundDecision) return WaitCause::kGroundConflict;
  if (node.starts_with("slot_")) return WaitCause::kSlotSequence;
  if (node.starts_with(kTerminal)) return WaitCause::kTerminalProtection;
  if (event.kind == EventKind::kHold) return WaitCause::kAirborneHold;
  return WaitCause::kUnknown;
}

std::vector<SortieWaits> AnalyzeWaits(const OperationsFacts& facts) {
  const auto flights = facts.Day().Flights();
  std::vector<SortieWaits> rows(flights.size());
  for (std::uint32_t flight = 0; flight < rows.size(); ++flight) {
    SortieWaits& row = rows[flight];
    row.plan = flights[flight];
    row.evidence_uncertain = facts.Quality().affected[flight];
    const auto events = facts.EventsOf(flight);
    WaitingFlight waiting(row);
    for (const RecordedEvent* event : events) waiting.Take(*event);
    waiting.Finish(facts.Now());
    row.terminal_waits = TerminalWaitsOf(events, facts.Now());
  }
  return rows;
}

WaitSummary SummarizeWaits(std::span<const SortieWaits* const> sorties) {
  WaitSummary summary;
  NumberSum total;
  NumberSum completed;
  NumberSum ongoing;
  std::vector<Number> waits;
  std::vector<Number> completed_waits;
  std::unordered_set<std::string_view> aircraft;
  for (const SortieWaits* sortie : sorties) {
    total.Add(sortie->total_s);
    completed.Add(sortie->completed_s);
    ongoing.Add(sortie->ongoing_s);
    if (!(sortie->total_s.Real() > 0.0)) continue;
    waits.push_back(sortie->total_s);
    aircraft.insert(sortie->plan->aircraft_id);
    summary.ongoing_sorties += sortie->ongoing_s > 0.0;
    if (sortie->ongoing_s == 0.0) completed_waits.push_back(sortie->total_s);
  }
  summary.total_s = Rounded(total.Value(), 1);
  summary.completed_s = Rounded(completed.Value(), 1);
  summary.ongoing_s = Rounded(ongoing.Value(), 1);
  summary.affected_sorties = waits.size();
  summary.affected_aircraft = aircraft.size();
  summary.observed = StatisticsOf(waits);
  summary.completed = StatisticsOf(completed_waits);
  summary.causes = WaitsByCause(sorties);
  summary.pads = WaitsByPad(sorties);
  return summary;
}

}  // namespace aerodt::solutions::aam::mission
