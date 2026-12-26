#pragma once

// How a stored vertiport becomes the TimetablePort of timetable_port.hpp: written once, for a Json value and for a dict of
// Python that is read in place (communication/python/python_record.hpp). Both are a `Record` here.

#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/text/case_folding.hpp"
#include "aerodt/models/deck_ground_records.hpp"
#include "aerodt/models/layout_records.hpp"
#include "aerodt/models/marking_records.hpp"
#include "aerodt/solutions/aam/mission/timetable_port.hpp"

namespace aerodt::solutions::aam::mission::port_records {

// The pads of a layout for "takeoff" or "landing".
template <typename Record>
[[nodiscard]] std::vector<std::string> PadsFor(const Record& layout, std::string_view use) {
  std::vector<std::string> pads;
  const auto stored = models::layout_records::Filled(layout, "fatos");
  for (std::size_t i = 0; stored && i < stored->Size(); ++i) {
    const auto pad = stored->At(i);
    const auto role = models::layout_records::Filled(pad, "role");
    const std::string text = role && role->IsText() ? foundation::text::CaseFolded(role->AsText()) : role ? "" : "both";
    if (text == "both" || text == use) pads.push_back(models::layout_records::IdOf(pad));
  }
  return pads;
}

template <typename Record>
void ReadLayout(TimetablePort& port, const Record& layout) {
  port.has_layout = true;
  if (!layout.Truthy()) return;
  port.vertiport.layout = models::layout_records::LayoutOf(layout);
  port.markings = models::marking_records::MarkingsOf(layout);
  port.ground = models::deck_ground_records::GroundOf(layout);
  port.takeoff_pads = PadsFor(layout, "takeoff");
  port.landing_pads = PadsFor(layout, "landing");
}

template <typename Record>
[[nodiscard]] TimetablePort PortOf(const Record& stored) {
  TimetablePort port;
  port.vertiport = models::layout_records::DefinitionOf(stored);
  port.name = port.vertiport.name && !port.vertiport.name->empty() ? *port.vertiport.name : port.vertiport.id;
  if (const auto layout = stored.Find("layout")) ReadLayout(port, *layout);
  return port;
}

}  // namespace aerodt::solutions::aam::mission::port_records
