#include "aerodt/data/simulation/operations_history.hpp"

#include <algorithm>
#include <cmath>
#include <string_view>

namespace aerodt::data::simulation {

using foundation::records::Json;

void OperationsHistory::Observe(std::span<const SharedRecord> latest) {
  // So many were there at the last look, the last of them the last event of the day so far.
  std::size_t known = events_.size() - first_of_latest_;
  if (known > 0 && (known > latest.size() || latest[known - 1] != events_.back())) {
    // The oldest have gone since.
    known = static_cast<std::size_t>(latest.rend() - std::find(latest.rbegin(), latest.rend(), events_.back()));
  }
  Append(latest.subspan(known), latest.size());
}

void OperationsHistory::Append(std::span<const SharedRecord> events, std::size_t engine_has) {
  for (const SharedRecord& event : events) Note(*event);
  events_.insert(events_.end(), events.begin(), events.end());
  first_of_latest_ = events_.size() - std::min(engine_has, events_.size());
}

void OperationsHistory::Note(const Json& event) {
  const Json* const flight = event.Find("flight_id");
  const Json* const kind = event.Find("kind");
  if (!flight || !flight->IsText() || flight->AsText().empty() || !kind || !kind->IsText()) return;
  const std::string& flight_id = flight->AsText();
  const std::string_view what = kind->AsText();
  if (what == "in_block" || what == "cancelled")
    outcomes_.Set(flight_id, what == "in_block" ? Outcome::kInBlock : Outcome::kCancelled);

  std::optional<Number> FlightTimes::* const member = what == "off_block"   ? &FlightTimes::off_block_s
                                                      : what == "takeoff"   ? &FlightTimes::takeoff_s
                                                      : what == "touchdown" ? &FlightTimes::touchdown_s
                                                      : what == "in_block"  ? &FlightTimes::in_block_s
                                                                            : nullptr;
  if (!member) return;
  const Json* const time_s = event.Find("time_s");
  if (!time_s || !time_s->IsNumber()) return;
  const Number moment = time_s->AsNumber();
  if (!std::isfinite(moment) || moment < 0) return;
  // The first observation stays, also after the engine has let go of it.
  std::optional<Number>& seen = times_.SetDefault(flight_id).*member;
  if (!seen) seen = moment;
}

}  // namespace aerodt::data::simulation
