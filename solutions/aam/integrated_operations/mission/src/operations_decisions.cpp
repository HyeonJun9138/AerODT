#include "aerodt/solutions/aam/mission/operations_decisions.hpp"

#include <algorithm>
#include <deque>
#include <string_view>
#include <unordered_map>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/solutions/aam/mission/operations_analysis.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::MaxOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;

constexpr std::size_t kMostRecent = 150;
constexpr std::string_view kTerminal = "terminal_";

// Every pad anybody named, found by vertiport and pad.
class Pads {
 public:
  // nullptr when the vertiport or the pad is not said.
  PadUse* Of(const Json* vertiport, const Json* fato) {
    if (!Truthy(vertiport) || !Truthy(fato)) return nullptr;
    const auto known = found_.find(Name{vertiport, fato});
    if (known != found_.end()) return known->second;
    PadUse& pad = pads_.emplace_back();
    pad.vertiport = *vertiport;
    pad.fato = *fato;
    found_.emplace(Name{&pad.vertiport, &pad.fato}, &pad);
    return &pad;
  }
  [[nodiscard]] std::vector<PadUse> Taken() {
    found_.clear();
    return {std::make_move_iterator(pads_.begin()), std::make_move_iterator(pads_.end())};
  }

 private:
  struct Name {
    const Json* vertiport;
    const Json* fato;

    friend bool operator==(const Name& a, const Name& b) { return Same(a.vertiport, b.vertiport) && Same(a.fato, b.fato); }
  };
  struct NameHash {
    std::size_t operator()(const Name& name) const { return MemberHash{}(name.vertiport) * 31 + MemberHash{}(name.fato); }
  };

  std::deque<PadUse> pads_;  // which stay where they are while more are added
  std::unordered_map<Name, PadUse*, NameHash> found_;
};

// What a node of the terminal airspace answered one flight and has not taken back: since when, and for which pad.
class OpenAnswers {
 public:
  explicit OpenAnswers(double PadUse::* column) : column_(column) {}

  void Open(std::string_view node, double at_s, PadUse& pad) {
    if (Find(node) == open_.end()) open_.push_back({node, at_s, &pad});
  }
  void Close(std::string_view node, double at_s) {
    const auto open = Find(node);
    if (open == open_.end()) return;
    open->pad->*column_ += MaxOf(0.0, at_s - open->since_s);
    open_.erase(open);
  }
  // What is still open lasts until now.
  void CloseAll(double now_s) {
    for (const Answer& open : open_) open.pad->*column_ += MaxOf(0.0, now_s - open.since_s);
    open_.clear();
  }
  [[nodiscard]] bool Empty() const { return open_.empty(); }

 private:
  struct Answer {
    std::string_view node;
    double since_s;
    PadUse* pad;
  };
  [[nodiscard]] std::vector<Answer>::iterator Find(std::string_view node) {
    return std::find_if(open_.begin(), open_.end(), [&](const Answer& answer) { return answer.node == node; });
  }

  double PadUse::* column_;
  std::vector<Answer> open_;
};

class HoldReasons {
 public:
  void Count(const Json* reason) {
    static const Json other("기타");
    const Json* const named = Truthy(reason) ? reason : &other;
    const auto [place, is_new] = place_of_.emplace(named, reasons_.size());
    if (is_new) reasons_.push_back({*named, 0});
    ++reasons_[place->second].count;
  }
  [[nodiscard]] std::vector<HoldReason> MostFrequentFirst() {
    std::stable_sort(reasons_.begin(), reasons_.end(),
                     [](const HoldReason& a, const HoldReason& b) { return a.count > b.count; });
    return std::move(reasons_);
  }

 private:
  std::vector<HoldReason> reasons_;
  std::unordered_map<const Json*, std::size_t, MemberHash, MemberEqual> place_of_;
};

// Whether `a` was reported after `b`: at a later time, or at the same time with a higher number.
[[nodiscard]] bool Later(const RecordedEvent* a, const RecordedEvent* b) {
  const double first_s = a->time_s->Real();
  const double second_s = b->time_s->Real();
  if (first_s != second_s) return first_s > second_s;
  static const Json none(0);
  const Json& first = a->raw.event_sequence ? *a->raw.event_sequence : none;
  const Json& second = b->raw.event_sequence ? *b->raw.event_sequence : none;
  if (first == second) return false;
  if (first.IsText() && second.IsText()) return first.AsText() > second.AsText();
  const auto countable = [](const Json& value) { return value.IsNumber() || value.IsBool(); };
  if (!countable(first) || !countable(second)) throw WrongKind("the numbers of two events cannot be compared");
  return first.AsReal() > second.AsReal();
}

[[nodiscard]] std::vector<const RecordedEvent*> MostRecent(std::vector<const RecordedEvent*> decisions) {
  std::stable_sort(decisions.begin(), decisions.end(), Later);
  if (decisions.size() > kMostRecent) decisions.resize(kMostRecent);
  return decisions;
}

}  // namespace

Json PadUse::ToRecord() const {
  return Json::Object({{"vertiport", vertiport},
                       {"fato", fato},
                       {"role", role},
                       {"planned_departures", planned_departures},
                       {"planned_arrivals", planned_arrivals},
                       {"takeoffs", takeoffs},
                       {"landings", landings},
                       {"assigned_departures", assigned_departures},
                       {"assigned_arrivals", assigned_arrivals},
                       {"terminal_wait_s", terminal_wait_s},
                       {"protected_s", protected_s},
                       {"hold_decisions", hold_decisions}});
}

Json DecisionSummary::PadsToRecord() const {
  Json::List list;
  list.reserve(pads.size());
  for (const PadUse& pad : pads) list.push_back(pad.ToRecord());
  return Json(std::move(list));
}

Json DecisionSummary::DecisionsToRecord() const {
  Json::List reasons;
  for (const auto& [reason, count] : hold_reasons) reasons.push_back(Json::Object({{"reason", reason}, {"count", count}}));
  Json::List latest;
  latest.reserve(recent.size());
  for (const RecordedEvent* event : recent) latest.push_back(*event->record);
  return Json::Object({{"total", total},
                       {"fato_reassignments", fato_reassignments},
                       {"hold_reasons", std::move(reasons)},
                       {"recent", std::move(latest)},
                       {"coverage", "recorded_events_only"},
                       {"notes", "보호 시간은 상승과 접근 경로 예약 시간이며 패드 점유율이 아닙니다. 대기 판단 횟수는 대기 기체 수와 "
                                 "다릅니다."}});
}

DecisionSummary SummarizeDecisions(const OperationsRecords& records, std::span<const SortieRow> sorties) {
  DecisionSummary summary;
  Pads pads;
  if (records.fatos.Truthy()) {
    for (const auto& [name, listed] : RecordOf(records.fatos, "the pads").Members()) {
      const Json vertiport(name);
      for (const Json& entry : ListOf(listed, "the pads of a vertiport")) {
        const Json& fato = RecordOf(entry, "a pad").At("id");
        PadUse* const pad = pads.Of(&vertiport, &fato);
        if (!pad) throw WrongKind("a pad needs a name");
        const Json* const role = entry.Find("role");
        pad->role = role ? *role : Json("unknown");
      }
    }
  }

  // Asked only when an answer is still open, and only then it has to be a number.
  const Json* const observed = records.meta.Find("observed_s");
  const auto now_s = [&] {
    if (!Truthy(observed)) return 0.0;
    if (!observed->IsNumber() && !observed->IsBool()) throw WrongKind("the observed time has to be a number");
    return observed->AsReal();
  };
  HoldReasons reasons;
  std::vector<const RecordedEvent*> decisions;
  OpenAnswers waits(&PadUse::terminal_wait_s);
  OpenAnswers claims(&PadUse::protected_s);
  const auto count = [&](const Json* vertiport, const Json* planned, const Json* assigned, bool departed,
                         std::size_t PadUse::* as_planned, std::size_t PadUse::* as_assigned) {
    if (PadUse* const pad = pads.Of(vertiport, planned)) ++(pad->*as_planned);
    PadUse* const pad = pads.Of(vertiport, assigned);
    if (!pad || !departed) return;
    ++(pad->*as_assigned);
    summary.fato_reassignments += !Same(assigned, planned);
  };
  for (const SortieRow& sortie : sorties) {
    const PlannedSortie::Members& plan = sortie.plan->raw;
    const bool departed = sortie.actual_departure_s.has_value();
    count(plan.origin, plan.departure_fato, sortie.departure_fato, departed, &PadUse::planned_departures,
          &PadUse::assigned_departures);
    count(plan.destination, plan.arrival_fato, sortie.arrival_fato, departed, &PadUse::planned_arrivals,
          &PadUse::assigned_arrivals);
    for (const RecordedEvent* event : sortie.events) {
      if (event->kind == EventKind::kTakeoff) {
        if (PadUse* const pad = pads.Of(plan.origin, event->raw.departure_fato)) ++pad->takeoffs;
      } else if (event->kind == EventKind::kTouchdown) {
        if (PadUse* const pad = pads.Of(plan.destination, event->raw.arrival_fato)) ++pad->landings;
      }
      if (event->kind != EventKind::kPsuDecision) continue;
      decisions.push_back(event);
      PadUse* const pad = pads.Of(event->raw.vertiport, event->raw.fato);
      if (!pad) continue;
      const bool refused = Is(event->raw.outcome, "hold");
      if (refused) {
        reasons.Count(event->raw.reason);
        ++pad->hold_decisions;
      }
      if (!event->raw.node) continue;
      if (!event->raw.node->IsText()) throw WrongKind("the node of a decision has to be a text");
      const std::string_view node = event->raw.node->AsText();
      if (!node.starts_with(kTerminal)) continue;
      const double at_s = event->time_s->Real();
      if (refused) {
        waits.Open(node, at_s, *pad);
      } else {
        waits.Close(node, at_s);
      }
      if (Is(event->raw.outcome, "granted")) claims.Open(node, at_s, *pad);
      if (Is(event->raw.outcome, "released")) claims.Close(node, at_s);
    }
    if (!waits.Empty()) waits.CloseAll(now_s());
    if (!claims.Empty()) claims.CloseAll(now_s());
  }

  summary.pads = pads.Taken();
  for (PadUse& pad : summary.pads) {
    pad.terminal_wait_s = RoundToDigits(pad.terminal_wait_s, 1);
    pad.protected_s = RoundToDigits(pad.protected_s, 1);
  }
  summary.total = decisions.size();
  summary.hold_reasons = reasons.MostFrequentFirst();
  summary.recent = MostRecent(std::move(decisions));
  return summary;
}

}  // namespace aerodt::solutions::aam::mission
