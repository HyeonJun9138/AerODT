#pragma once

// How the record of a route network becomes the types of route_network.hpp: written once, for a Json value and for a dict
// of Python that is read in place (communication/python/python_record.hpp). Both are a `Record` here.

#include <string>
#include <utility>

#include "aerodt/models/layout_records.hpp"
#include "aerodt/models/route_network.hpp"

namespace aerodt::models::network_records {

template <typename Record>
[[nodiscard]] RouteNode NodeOf(const Record& stored) {
  RouteNode node;
  node.latitude_deg = stored.At("latitude").AsReal();
  node.longitude_deg = stored.At("longitude").AsReal();
  node.id = layout_records::IdOf(stored);
  node.name = layout_records::NameOf(stored);
  node.altitude_m = layout_records::RealOrZero(stored, "altitude_m");
  const auto reference = stored.Find("altitude_reference");
  node.above_sea_level = reference && reference->IsText() && reference->AsText() == "msl";
  const auto altitude = stored.Find("altitude_m");
  node.altitude_given = altitude && !altitude->IsNull();
  node.above_ground = reference && reference->IsText() && reference->AsText() == "agl";
  return node;
}

template <typename Record>
[[nodiscard]] FatoEndpoint PadOf(const Record& stored) {
  FatoEndpoint pad;
  pad.latitude_deg = stored.At("latitude").AsReal();
  pad.longitude_deg = stored.At("longitude").AsReal();
  pad.id = layout_records::IdOf(stored);
  pad.name = layout_records::NameOf(stored);
  const auto vertiport = stored.Find("vertiport");
  pad.vertiport =
      vertiport && !vertiport->IsNull() ? std::string(vertiport->AsText()) : "None";  // the text such a deck has in every record
  pad.hover_m = layout_records::RealOrZero(stored, "hover_m");
  pad.platform_height_m = layout_records::RealIf(stored, "platform_height_m");
  pad.takeoff_height_m = layout_records::RealIf(stored, "takeoff_height_m");
  pad.landing_height_m = layout_records::RealIf(stored, "landing_height_m");
  return pad;
}

template <typename Record>
[[nodiscard]] RouteLink LinkOf(const Record& stored) {
  // Nothing refuses a whole network for one odd link: what is no text is the name of nothing.
  const auto text = [](const Record& value) { return value.IsText() ? std::string(value.AsText()) : std::string(); };
  RouteLink link;
  if (const auto id = stored.Find("id"); id && id->IsText()) link.id = std::string(id->AsText());
  boarding_records::Fill(link.from, stored, text);
  boarding_records::Fill(link.to, stored, text);
  if (const auto segment = stored.Find("segment")) link.segment = text(*segment);
  if (const auto width = layout_records::Filled(stored, "width_m")) link.width_m = width->AsReal();
  const auto direction = stored.Find("direction");
  link.one_way = direction && direction->IsText() && direction->AsText() == "forward";
  const auto problem = stored.Find("problem");
  link.refused = problem && problem->Truthy();
  return link;
}

template <typename Record>
[[nodiscard]] RouteNetwork NetworkOf(const Record& network) {
  auto nodes = layout_records::ItemsOf<RouteNode>(network, "nodes", &NodeOf<Record>);
  auto pads = layout_records::ItemsOf<FatoEndpoint>(network, "fatos", &PadOf<Record>);
  return RouteNetwork(std::move(nodes), std::move(pads), layout_records::ItemsOf<RouteLink>(network, "links", &LinkOf<Record>));
}

}  // namespace aerodt::models::network_records
