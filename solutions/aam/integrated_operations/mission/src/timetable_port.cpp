#include "aerodt/solutions/aam/mission/timetable_port.hpp"

#include <algorithm>
#include <ranges>

#include "aerodt/solutions/aam/mission/timetable_port_records.hpp"

namespace aerodt::solutions::aam::mission {

TimetablePort TimetablePort::FromRecord(const foundation::records::Json& record) {
  TimetablePort port = port_records::PortOf(record);
  if (const auto* const layout = record.Find("layout")) port.layout_record = *layout;
  return port;
}

std::vector<std::string> TimetablePort::ChargerStands() const {
  std::vector<std::string> stands;
  for (const models::LayoutCharger& charger : vertiport.layout.chargers) {
    if (charger.gate && !charger.gate->empty()) stands.push_back(*charger.gate);
  }
  return stands;
}

const TimetablePort* FindPort(const TimetablePorts& ports, std::string_view id) {
  const auto last_first = ports | std::views::reverse;
  const auto found = std::ranges::find(last_first, id, &TimetablePort::Id);
  return found == last_first.end() ? nullptr : &*found;
}

}  // namespace aerodt::solutions::aam::mission
