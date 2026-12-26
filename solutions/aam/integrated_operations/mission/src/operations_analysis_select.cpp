// The list of flights, narrowed to what somebody chose, one page at a time.
#include <algorithm>
#include <cmath>
#include <map>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/case_folding.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"
#include "aerodt/solutions/aam/mission/operations_analysis.hpp"

namespace aerodt::solutions::aam::mission {
namespace {

using foundation::numeric::FloorDivide;
using foundation::records::Json;
using foundation::text::CaseFolded;

constexpr std::int64_t kLargestPage = 100;

[[nodiscard]] bool UsesPad(const SortieRow& row, const std::string& fato, const std::string& vertiport) {
  const auto at = [&](const Json* used, std::string_view place) {
    return Is(used, fato) && (vertiport.empty() || place == vertiport);
  };
  return at(row.departure_fato, row.plan->origin) || at(row.arrival_fato, row.plan->destination);
}

[[nodiscard]] bool WasDecidedFor(const SortieRow& row, const std::string& reason) {
  return std::any_of(row.events.begin(), row.events.end(), [&](const RecordedEvent* event) {
    return event->kind == EventKind::kPsuDecision && Is(event->raw.reason, reason);
  });
}

[[nodiscard]] bool ArrivesIn(const SortieRow& row, std::int64_t hour) {
  const auto within = [&](const std::optional<double>& at) {
    return at && FloorDivide(*at, 3600.0) == static_cast<double>(hour);
  };
  return within(row.planned_arrival_s) || within(row.actual_arrival_s);
}

[[nodiscard]] bool IsHeldIn(const SortieRow& row, std::int64_t hour) {
  const double begin_s = static_cast<double>(hour) * 3600.0;
  const double end_s = (static_cast<double>(hour) + 1.0) * 3600.0;
  return std::any_of(row.hold_intervals.begin(), row.hold_intervals.end(), [&](const HoldInterval& interval) {
    return interval.begin_s.Real() < end_s && interval.end_s.Real() > begin_s;
  });
}

// Looks for a text in what identifies a flight and in the names of its vertiports.
class Search {
 public:
  Search(const OperationsReport& report, std::string wanted) : wanted_(std::move(wanted)) {
    if (wanted_.empty()) return;
    for (const VertiportUse& vertiport : report.vertiports) {
      if (vertiport.name.IsText()) found_in_name_[vertiport.identifier] = Within(CaseFolded(vertiport.name.AsText()));
    }
  }
  [[nodiscard]] bool Finds(const SortieRow& row) const {
    if (wanted_.empty()) return true;
    const PlannedSortie& plan = *row.plan;
    std::string text(plan.flight_id);
    for (const std::string_view more : {plan.aircraft_id, plan.origin, plan.destination}) (text += ' ') += more;
    return Within(CaseFolded(text)) || NameFits(plan.origin) || NameFits(plan.destination);
  }

 private:
  [[nodiscard]] bool Within(const std::string& text) const { return text.find(wanted_) != std::string::npos; }
  // Asked only after the identifiers, and then every vertiport needs a name to look in.
  [[nodiscard]] bool NameFits(std::string_view vertiport) const {
    const auto name = found_in_name_.find(vertiport);
    if (name == found_in_name_.end()) throw WrongKind("the name of a vertiport has to be a text");
    return name->second;
  }

  std::string wanted_;
  std::map<std::string_view, bool> found_in_name_;
};

}  // namespace

SortiePage SelectSorties(const OperationsReport& report, const SortieFilter& filter) {
  const Search search(report, CaseFolded(foundation::text::Stripped(filter.query)));
  const auto chosen = [&](const SortieRow& row) {
    const PlannedSortie& plan = *row.plan;
    return (filter.fato.empty() || UsesPad(row, filter.fato, filter.vertiport)) &&
           (filter.decision_reason.empty() || WasDecidedFor(row, filter.decision_reason)) &&
           (filter.vertiport.empty() || plan.origin == filter.vertiport || plan.destination == filter.vertiport) &&
           (filter.aircraft.empty() || plan.aircraft_id == filter.aircraft) &&
           (filter.status.empty() ||
            (filter.status == "held" ? row.hold_s.Real() > 0.0 : NameOf(row.status) == filter.status)) &&
           (filter.hour < 0 || ArrivesIn(row, filter.hour)) && (filter.hold_hour < 0 || IsHeldIn(row, filter.hold_hour)) &&
           (filter.delay_bin < 0 ||
            (row.arrival_delta_s && static_cast<std::int64_t>(DelayBin(*row.arrival_delta_s)) == filter.delay_bin)) &&
           search.Finds(row);
  };
  std::vector<const SortieRow*> rows;
  for (const SortieRow& row : report.sorties) {
    if (chosen(row)) rows.push_back(&row);
  }
  SortiePage page;
  page.total = rows.size();
  page.page_size = std::clamp<std::int64_t>(filter.page_size, 1, kLargestPage);
  const auto count = static_cast<std::int64_t>(rows.size());
  page.pages = std::max<std::int64_t>(1, (count + page.page_size - 1) / page.page_size);
  page.page = std::clamp<std::int64_t>(filter.page, 1, page.pages);
  const std::int64_t first = std::min(count, (page.page - 1) * page.page_size);
  const std::int64_t last = std::min(count, first + page.page_size);
  page.rows.assign(rows.begin() + static_cast<std::ptrdiff_t>(first), rows.begin() + static_cast<std::ptrdiff_t>(last));
  return page;
}

}  // namespace aerodt::solutions::aam::mission
