// Which of the reported events can be relied on, and what is wrong with the others.
#include <algorithm>
#include <initializer_list>
#include <map>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>

#include "aerodt/foundation/records/canonical_text.hpp"
#include "aerodt/solutions/aam/mission/operations_waits.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::records::Json;

constexpr std::size_t kMostIssues = 100;

// Counts what is wrong, in the order in which it is found.
class Findings {
 public:
  Findings(const OperationsDay& day, FactsQuality& quality) : day_(day), quality_(quality) {
    quality_.affected.assign(day.Flights().size(), false);
  }

  void Add(std::string_view code, std::initializer_list<std::string_view> flights = {}) {
    auto count =
        std::find_if(quality_.counts.begin(), quality_.counts.end(), [&](const auto& known) { return known.first == code; });
    if (count == quality_.counts.end()) count = quality_.counts.emplace(count, code, 0);
    ++count->second;
    for (const std::string_view flight : flights) {
      if (const auto known = day_.Find(flight)) quality_.affected[*known] = true;
    }
    if (quality_.issues.size() == kMostIssues) return;
    FactsQuality::Issue& issue = quality_.issues.emplace_back();
    issue.code = code;
    issue.flight_ids.assign(flights.begin(), flights.end());
    std::sort(issue.flight_ids.begin(), issue.flight_ids.end());
    issue.flight_ids.erase(std::unique(issue.flight_ids.begin(), issue.flight_ids.end()), issue.flight_ids.end());
  }

 private:
  const OperationsDay& day_;
  FactsQuality& quality_;
};

// The events of one flight, those of one time together.
template <typename Together>
void ForEveryTime(std::span<const RecordedEvent* const> events, const Together& together) {
  for (std::size_t begin = 0, end = 0; begin < events.size(); begin = end) {
    while (end < events.size() && *events[end]->time_s == *events[begin]->time_s) ++end;
    if (end - begin > 1) together(events.subspan(begin, end - begin));
  }
}

[[nodiscard]] std::size_t IndexOf(const OperationsDay& day, const RecordedEvent* event) {
  return static_cast<std::size_t>(event - day.Events().data());
}

// Events that say again, word for word, what one before them said.
[[nodiscard]] std::vector<bool> RepeatedEvents(const OperationsDay& day) {
  std::vector<bool> repeated(day.Events().size());
  std::unordered_set<std::string> texts;
  for (std::uint32_t flight = 0; flight < day.Flights().size(); ++flight) {
    ForEveryTime(day.EventsOf(flight), [&](std::span<const RecordedEvent* const> events) {
      texts.clear();
      for (const RecordedEvent* event : events) {
        if (!texts.insert(foundation::records::CanonicalText(*event->record)).second) repeated[IndexOf(day, event)] = true;
      }
    });
  }
  return repeated;
}

[[nodiscard]] bool TextOrNothing(const Json* value) { return !value || value->IsNull() || value->IsText(); }

[[nodiscard]] bool Readable(const RecordedEvent& event) {
  return event.raw.flight_id && event.raw.flight_id->IsText() && event.raw.kind && event.raw.kind->IsText() &&
         !event.raw.kind->AsText().empty() && TextOrNothing(event.raw.node) && TextOrNothing(event.raw.outcome) &&
         TextOrNothing(event.raw.action);
}

// The part of an operation an event changes, and what it makes of it. Without a channel it changes none.
struct Transition {
  std::optional<std::string_view> channel;
  std::optional<std::string_view> state;
};
[[nodiscard]] Transition TransitionOf(const RecordedEvent& event) {
  const auto text = [](const Json* value) {
    return value && value->IsText() ? std::optional<std::string_view>(value->AsText()) : std::nullopt;
  };
  switch (event.kind) {
    case EventKind::kPsuDecision: return {event.raw.node ? text(event.raw.node) : std::string_view(), text(event.raw.outcome)};
    case EventKind::kHold:
    case EventKind::kHoldReleased: return {"airborne_hold", NameOf(event.kind)};
    case EventKind::kGroundDecision: return {"ground", text(event.raw.action)};
    default: return {};
  }
}

// Events of one time that change one channel in different ways, while a missing number leaves their order open. They are taken
// out of `usable`; the answer is the first event of each such place, in the order of the reports.
[[nodiscard]] std::vector<const RecordedEvent*> TakeOutAmbiguous(const OperationsDay& day, std::vector<bool>& usable) {
  struct Channel {
    const RecordedEvent* first{};
    std::optional<std::string_view> state;
    bool differs{};
    bool unnumbered{};
  };
  std::vector<const RecordedEvent*> places;
  std::map<std::string_view, Channel> channels;
  for (std::uint32_t flight = 0; flight < day.Flights().size(); ++flight) {
    ForEveryTime(day.EventsOf(flight), [&](std::span<const RecordedEvent* const> events) {
      channels.clear();
      for (const RecordedEvent* event : events) {
        if (!usable[IndexOf(day, event)]) continue;
        const Transition transition = TransitionOf(*event);
        if (!transition.channel) continue;
        const auto [place, is_new] = channels.try_emplace(*transition.channel, Channel{event, transition.state, false, false});
        Channel& channel = place->second;
        channel.differs = channel.differs || transition.state != channel.state;
        channel.unnumbered = channel.unnumbered || !event->raw.event_sequence || event->raw.event_sequence->IsNull();
      }
      const auto ambiguous = [&](const RecordedEvent* event) {
        const auto channel = TransitionOf(*event).channel;
        const auto place = channel ? channels.find(*channel) : channels.end();
        return place != channels.end() && place->second.differs && place->second.unnumbered;
      };
      for (const RecordedEvent* event : events) {
        if (usable[IndexOf(day, event)] && ambiguous(event)) usable[IndexOf(day, event)] = false;
      }
      for (const auto& [name, channel] : channels) {
        if (channel.differs && channel.unnumbered) places.push_back(channel.first);
      }
    });
  }
  std::sort(places.begin(), places.end());  // they lie in the order of the reports
  return places;
}

}  // namespace

OperationsFacts::OperationsFacts(std::shared_ptr<const OperationsDay> shared) : day_(std::move(shared)) {
  const OperationsDay& day = *day_;
  const auto observed = FiniteNumber(day.Records().meta.Find("observed_s"));
  if (!observed || observed->Real() < 0.0) throw std::invalid_argument("관측 시각이 올바르지 않습니다.");
  now_s_ = *observed;
  Findings findings(day, quality_);

  const auto events = day.Events();
  std::vector<bool> usable(events.size());
  const bool in_order = day.NumberedInOrder();
  const std::vector<bool> repeated = in_order ? std::vector<bool>() : RepeatedEvents(day);
  struct User {
    std::uint32_t flight;
    bool disputed;
  };
  std::unordered_map<std::int64_t, User> user_of_number;
  for (std::size_t at = 0; at < events.size(); ++at) {
    const RecordedEvent& event = events[at];
    const Json* const named = event.raw.flight_id;
    const std::string_view flight_id = named && named->IsText() ? std::string_view(named->AsText()) : std::string_view();
    if (!Readable(event)) {
      if (named && named->IsText()) {
        findings.Add("invalid_event", {flight_id});
      } else {
        findings.Add("invalid_event");
      }
      continue;
    }
    if (!event.time_s || event.time_s->Real() < 0.0) {
      if (flight_id.empty()) {
        findings.Add("invalid_time");
      } else {
        findings.Add("invalid_time", {flight_id});
      }
      continue;
    }
    if (event.time_s->Real() > now_s_.Real()) continue;
    if (event.flight == RecordedEvent::kNoFlight) {
      findings.Add("unknown_flight");
      continue;
    }
    if (!in_order) {
      if (repeated[at]) {
        findings.Add("duplicate");
        continue;
      }
      if (const Json* const number = event.raw.event_sequence; number && !number->IsNull()) {
        if (!number->IsInteger() || number->AsInteger() <= 0) {
          findings.Add("invalid_sequence", {flight_id});
          continue;
        }
        const auto [user, is_new] = user_of_number.try_emplace(number->AsInteger(), User{event.flight, false});
        if (!is_new) {
          if (!user->second.disputed)
            findings.Add("sequence_conflict", {flight_id, day.Flights()[user->second.flight]->flight_id});
          quality_.affected[event.flight] = true;
          user->second.disputed = true;
        }
      }
    }
    usable[at] = true;
  }

  if (!in_order) {
    // Of two events with one number neither is believed.
    for (std::size_t at = 0; at < events.size(); ++at) {
      const Json* const number = events[at].raw.event_sequence;
      if (usable[at] && number && !number->IsNull() && user_of_number.at(number->AsInteger()).disputed) usable[at] = false;
    }
    for (const RecordedEvent* event : TakeOutAmbiguous(day, usable))
      findings.Add("ambiguous_order", {day.Flights()[event->flight]->flight_id});
  }

  events_.reserve(static_cast<std::size_t>(std::count(usable.begin(), usable.end(), true)));
  first_of_.reserve(day.Flights().size() + 1);
  first_of_.push_back(0);
  for (std::uint32_t flight = 0; flight < day.Flights().size(); ++flight) {
    for (const RecordedEvent* event : day.EventsOf(flight)) {
      if (usable[IndexOf(day, event)]) events_.push_back(event);
    }
    if (!in_order) {
      const auto number_of = [](const RecordedEvent* event) {
        const Json* const number = event->raw.event_sequence;
        return number && number->IsInteger() ? number->AsInteger() : 0;
      };
      std::stable_sort(events_.begin() + static_cast<std::ptrdiff_t>(first_of_.back()), events_.end(),
                       [&](const RecordedEvent* a, const RecordedEvent* b) {
                         return *a->time_s == *b->time_s ? number_of(a) < number_of(b) : a->time_s->Real() < b->time_s->Real();
                       });
    }
    first_of_.push_back(events_.size());
    if (quality_.affected[flight]) quality_.affected_flights.push_back(day.Flights()[flight]->flight_id);
  }
  std::sort(quality_.affected_flights.begin(), quality_.affected_flights.end());
  quality_.legacy = Truthy(day.Records().meta.Find("legacy"));
}

}  // namespace aerodt::solutions::aam::mission
