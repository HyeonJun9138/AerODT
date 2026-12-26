#include "aerodt/engine/contracts/pilot_seat.hpp"

namespace aerodt::engine::contracts {

using foundation::records::Json;

Json ArrivalRequestDecision::ToRecord() const {
  Json record = Json::Object(
      {{"due", due}, {"lead_s", lead_s}, {"remaining_s", remaining_s}, {"reason", reason}, {"owner", owner}});
  if (source) record.Set("source", *source);
  return record;
}

}  // namespace aerodt::engine::contracts
