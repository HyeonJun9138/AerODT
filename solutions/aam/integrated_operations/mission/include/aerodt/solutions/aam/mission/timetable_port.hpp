#pragma once

// A vertiport as a day's timetable is planned over it: its deck with everything that limits who may stand, land, taxi and be
// carried there.
//
//   const auto ports = std::make_shared<const TimetablePorts>(TimetablePorts{TimetablePort::FromRecord(stored), ...});

#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/aam_fleet.hpp"
#include "aerodt/models/deck_ground.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::solutions::aam::mission {

struct TimetablePort {
  models::VertiportRecord vertiport;
  std::string name;  // for a screen: the id of one without a name
  bool has_layout{};
  models::DeckMarkings markings;  // how large an aircraft may be
  models::DeckGround ground;      // where the carriers drive
  // Pads by what they may be used for. One whose layout says nothing of its use may be used for both.
  std::vector<std::string> takeoff_pads;
  std::vector<std::string> landing_pads;
  // The layout as it is stored. Only compared, and only by who plans a share of the capacity; else it may stay null.
  foundation::records::Json layout_record;

  [[nodiscard]] static TimetablePort FromRecord(const foundation::records::Json& record);

  [[nodiscard]] const std::string& Id() const { return vertiport.id; }
  [[nodiscard]] const std::vector<std::string>& Stands() const { return vertiport.layout.gates; }
  [[nodiscard]] std::vector<std::string> ChargerStands() const;
};

using TimetablePorts = std::vector<TimetablePort>;

// The last of several with one id; null when there is none.
[[nodiscard]] const TimetablePort* FindPort(const TimetablePorts& ports, std::string_view id);

}  // namespace aerodt::solutions::aam::mission
