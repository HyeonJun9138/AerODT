#pragma once

// How the records of a deck and of an aircraft's door become the types of passenger_boarding.hpp: written once, for a Json
// value and for a dict of Python that is read in place (communication/python/python_record.hpp). The display asks some
// hundred times per answer about one deck, and copying the caller's whole layout each time would cost more than the walks.
//
// A `Record` answers what Json answers: Find and At by name, At by place, Size, Truthy, IsBool, IsInteger, IsText, AsBool,
// AsInteger, AsReal, AsText.

#include <algorithm>
#include <cstddef>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::models::boarding_records {

// ----------------------------------------------------------------------------------------------------- values

template <typename Record>
[[nodiscard]] double RealOf(const Record& value) {
  return value.AsReal();
}

template <typename Record>
[[nodiscard]] std::string TextOf(const Record& value) {
  return std::string(value.AsText());
}

// Two numbers as `Pair`.
template <typename Pair, typename Record>
[[nodiscard]] Pair PairOf(const Record& value) {
  if (value.Size() != 2) throw std::invalid_argument("boarding: a place is two numbers");
  return {value.At(std::size_t{0}).AsReal(), value.At(std::size_t{1}).AsReal()};
}

template <typename Item, typename Record, typename Read>
[[nodiscard]] std::vector<Item> ListOf(const Record& list, Read read) {
  std::vector<Item> items;
  const std::size_t count = list.Size();
  items.reserve(count);
  for (std::size_t i = 0; i < count; ++i) items.push_back(read(list.At(i)));
  return items;
}

template <typename Record>
[[nodiscard]] std::vector<EastNorth> PlacesOf(const Record& list) {
  return ListOf<EastNorth>(list, PairOf<EastNorth, Record>);
}

// Fills a field when the record has it. One that is not there is missed when a walk needs it.
template <typename Value, typename Record, typename Read>
void Fill(StoredField<Value>& field, const Record& record, Read read) {
  if (const auto found = record.Find(field.Name())) field = read(*found);
}

// ------------------------------------------------------------------------------------------------------ decks

template <typename Record>
[[nodiscard]] BoardingDeck::Frame FrameOf(const Record& record) {
  BoardingDeck::Frame frame;
  Fill(frame.latitude_deg, record, RealOf<Record>);
  Fill(frame.longitude_deg, record, RealOf<Record>);
  // A whole 0, or no heading, has no sign to turn: turning back by it is turning by +0.0, by a heading of 0.0 it is -0.0.
  frame.heading_deg = -0.0;
  if (const auto heading = record.Find("heading_deg"); heading && !(heading->IsInteger() && !heading->Truthy())) {
    frame.heading_deg = heading->AsReal();
  }
  return frame;
}

// The lounge; of one nobody walks into (`whole` false) only the room it takes.
template <typename Record>
[[nodiscard]] StandLounge LoungeOf(const Record& record, bool whole) {
  StandLounge lounge;
  Fill(lounge.corners, record, PlacesOf<Record>);
  if (!whole) return lounge;
  const auto place = PairOf<EastNorth, Record>;
  Fill(lounge.door, record, place);
  Fill(lounge.outside, record, place);
  Fill(lounge.aisle, record, PlacesOf<Record>);
  Fill(lounge.stair, record, [&](const Record& stored) {
    StandLounge::Stair stair;
    Fill(stair.top, stored, place);
    Fill(stair.bottom, stored, place);
    Fill(stair.drop_m, stored, RealOf<Record>);
    return stair;
  });
  Fill(lounge.queue, record, PlacesOf<Record>);
  Fill(lounge.queue_bearing_deg, record, RealOf<Record>);
  if (const auto stored = record.Find("lift_m"); stored && stored->Truthy()) {
    StandLounge::Lift& lift = lounge.lift.emplace();
    Fill(lift.inside, *stored, place);
    Fill(lift.door, *stored, place);
  }
  Fill(lounge.lift_way, record, PlacesOf<Record>);
  if (const auto stored = record.Find("crew_m"); stored && stored->Truthy()) {
    StandLounge::CrewPlaces& crew = lounge.crew.emplace();
    Fill(crew.spots, *stored, PlacesOf<Record>);
    Fill(crew.way, *stored, PlacesOf<Record>);
    Fill(crew.bearing_deg, *stored, RealOf<Record>);
  }
  return lounge;
}

// Where people come out at each stand. With a stand named, only that stand's lounge is read whole.
template <typename Record>
void ReadPoints(BoardingDeck& deck, const Record& layout, std::optional<std::string_view> stand = std::nullopt) {
  const auto points = layout.Find("boarding_points");
  if (!points) return;
  deck.boarding_points = ListOf<BoardingDeck::BoardingPoint>(*points, [&](const Record& stored) {
    BoardingDeck::BoardingPoint point;
    Fill(point.id, stored, TextOf<Record>);
    Fill(point.gate, stored, TextOf<Record>);
    Fill(point.center, stored, PairOf<EastNorth, Record>);
    Fill(point.size, stored, PairOf<DeckSize, Record>);
    if (const auto lounge = stored.Find("lounge"); lounge && lounge->Truthy()) {
      point.lounge = LoungeOf(*lounge, !stand || (point.gate && *point.gate == *stand));
    }
    return point;
  });
}

// Everything else of a deck.
template <typename Record>
void ReadGround(BoardingDeck& deck, const Record& layout) {
  Fill(deck.frame, layout, FrameOf<Record>);
  Fill(deck.stands, layout, [](const Record& list) {
    return ListOf<BoardingDeck::Stand>(list, [](const Record& stored) {
      BoardingDeck::Stand place;
      Fill(place.id, stored, TextOf<Record>);
      Fill(place.center, stored, PairOf<EastNorth, Record>);
      if (const auto radius = stored.Find("radius_m"); radius && radius->Truthy()) place.radius_m = radius->AsReal();
      return place;
    });
  });
  if (const auto chargers = layout.Find("chargers")) {
    deck.chargers = ListOf<BoardingDeck::Charger>(*chargers, [](const Record& stored) {
      BoardingDeck::Charger charger;
      Fill(charger.center, stored, PairOf<EastNorth, Record>);
      Fill(charger.radius_m, stored, RealOf<Record>);
      return charger;
    });
  }
  Fill(deck.platform, layout, [](const Record& stored) {
    BoardingDeck::Platform platform;
    Fill(platform.corners, stored, PlacesOf<Record>);
    return platform;
  });
}

template <typename Record>
[[nodiscard]] BoardingDeck DeckOf(const Record& layout) {
  BoardingDeck deck;
  ReadPoints(deck, layout);
  ReadGround(deck, layout);
  return deck;
}

// A deck as the people of one stand need it. Nothing when no boarding point can be the stand's, as in older layouts:
// the rest of such a record is not looked at.
template <typename Record>
[[nodiscard]] std::optional<BoardingDeck> DeckAround(const Record& layout, std::string_view stand) {
  BoardingDeck deck;
  ReadPoints(deck, layout, stand);
  if (std::none_of(deck.boarding_points.begin(), deck.boarding_points.end(),
                   [&](const BoardingDeck::BoardingPoint& point) { return !point.gate || *point.gate == stand; })) {
    return std::nullopt;
  }
  ReadGround(deck, layout);
  return deck;
}

// --------------------------------------------------------------------------------------------- aircraft doors

template <typename Record>
[[nodiscard]] SeatMotion MotionOf(const Record& stored) {
  SeatMotion motion;
  Fill(motion.run_m, stored, RealOf<Record>);
  Fill(motion.treads, stored, [](const Record& value) { return value.AsInteger(); });
  Fill(motion.step_s, stored, RealOf<Record>);
  Fill(motion.aisle_mps, stored, RealOf<Record>);
  Fill(motion.seat_s, stored, RealOf<Record>);
  Fill(motion.seat_top_m, stored, RealOf<Record>);
  Fill(motion.seats, stored, [](const Record& list) {
    return ListOf<SeatMotion::Seat>(list, [](const Record& place) {
      SeatMotion::Seat seat;
      Fill(seat.figure, place, TextOf<Record>);
      Fill(seat.forward_m, place, RealOf<Record>);
      Fill(seat.right_m, place, RealOf<Record>);
      Fill(seat.facing_deg, place, RealOf<Record>);
      return seat;
    });
  });
  return motion;
}

template <typename Record>
[[nodiscard]] CabinPath CabinOf(const Record& stored) {
  const auto number = [](const Record& list, std::size_t index) { return list.At(index).AsReal(); };
  CabinPath cabin;
  Fill(cabin.floor_height_m, stored, RealOf<Record>);
  if (const auto entry = stored.Find("entry_waypoints_m")) {
    cabin.entry = ListOf<CabinPath::EntryStep>(*entry, [&](const Record& step) {
      return CabinPath::EntryStep{number(step, 0), number(step, 1), number(step, 2)};
    });
  }
  if (const auto seats = stored.Find("seat_approaches_m")) {
    cabin.seat_approaches = ListOf<AircraftPoint>(*seats, PairOf<AircraftPoint, Record>);
  }
  if (const auto height = stored.Find("walk_height_m")) cabin.walk_height_m = height->AsReal();
  if (const auto width = stored.Find("walk_width_m")) cabin.walk_width_m = width->AsReal();
  if (const auto motion = stored.Find("boarding"); motion && motion->Truthy()) {
    const auto version = motion->Find("version");  // another way of writing it is not understood: people walk at one pace
    if (version && version->AsReal() == 1.0) cabin.boarding = MotionOf(*motion);
  }
  return cabin;
}

// `ground_door` of an asset record; an empty one is an aircraft that says nothing.
template <typename Record>
[[nodiscard]] AircraftDoor DoorOf(const Record& stored) {
  AircraftDoor door;
  if (!stored.Truthy()) return door;
  if (const auto value = stored.Find("forward_m")) door.forward_m = value->AsReal();
  if (const auto value = stored.Find("right_m")) door.right_m = value->AsReal();
  if (const auto value = stored.Find("height_m")) door.height_m = value->AsReal();
  if (const auto value = stored.Find("walk_visible")) door.walk_visible = !value->IsBool() || value->AsBool();
  if (const auto value = stored.Find("boarding_access")) door.exterior_only = value->IsText() && value->AsText() == "exterior_only";
  if (const auto footprint = stored.Find("ground_footprint")) {
    const auto number = [](const Record& list, std::size_t index) { return list.At(index).AsReal(); };
    if (const auto pieces = footprint->Find("pieces")) {
      door.footprint = ListOf<std::vector<AircraftPoint>>(*pieces, [](const Record& piece) {
        return ListOf<AircraftPoint>(piece, PairOf<AircraftPoint, Record>);
      });
    }
    if (const auto skids = footprint->Find("skids_m")) {
      door.skids = ListOf<AircraftDoor::Skid>(*skids, [&](const Record& skid) {
        return AircraftDoor::Skid{number(skid, 0), number(skid, 1), number(skid, 2), number(skid, 3)};
      });
    }
  }
  if (const auto cabin = stored.Find("cabin_path"); cabin && cabin->Truthy()) door.cabin = CabinOf(*cabin);
  return door;
}

// --------------------------------------------------------------------------------------------- made schedules

// `PeopleAboard` of passenger_boarding.hpp.
template <typename Record>
[[nodiscard]] int AboardBy(const Record& schedule, double elapsed_s, bool alighting) {
  const auto releases = schedule.Find("release_s");
  const auto routes = schedule.Find("passenger_routes");
  const bool own_walks = routes && routes->Truthy();
  // Simple disembarkation walks wait for the stair. Timed seat routes include this in release_s.
  if (alighting) {
    if (const auto crew = schedule.Find("crew"); crew && crew->Truthy()) {
      if (const auto hold = crew->Find("hold_s"); hold && hold->Truthy()) elapsed_s -= std::max(0.0, hold->AsReal());
    }
  }
  int aboard = 0;
  for (std::size_t i = 0; releases && i < releases->Size(); ++i) {
    const double release_s = releases->At(i).AsReal();
    if (alighting) {
      aboard += elapsed_s < release_s;
    } else {
      const double walk_s = own_walks ? routes->At(i).At("walk_s").AsReal() : schedule.At("walk_s").AsReal();
      aboard += elapsed_s >= release_s + walk_s + schedule.At("enter_s").AsReal();
    }
  }
  return aboard;
}

}  // namespace aerodt::models::boarding_records
