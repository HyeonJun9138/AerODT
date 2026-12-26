// Flight plans as they are stored, hashed and shown: the names and the order of their fields are part of the plan.

#include <algorithm>
#include <set>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/flight_plan.hpp"

namespace aerodt::models {

using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::ListOf;
using foundation::records::OrNull;

namespace {

[[nodiscard]] Json PathOf(const std::vector<PlanPoint>& path) {
  Json::List points;
  points.reserve(path.size());
  for (const PlanPoint& point : path) {
    Json::List values;
    values.reserve(4);
    values.emplace_back(point.longitude_deg);
    values.emplace_back(point.latitude_deg);
    values.emplace_back(point.altitude_m);
    values.emplace_back(point.datum.Text());
    points.emplace_back(std::move(values));
  }
  return Json(std::move(points));
}

}  // namespace

Json PlanEnd::ToRecord(bool of_arrival) const {
  Json::Record record;
  record.Append("vertiport", vertiport);
  record.Append("name", OrNull(name));
  record.Append("gate", gate);
  record.Append("fato", fato);
  record.Append("deck_height_m", deck_height_m);
  if (of_arrival) record.Append("charger", OrNull(charger));
  record.Append("datum", Datum().Text());
  record.Append("hover_m", hover_m);
  return Json(std::move(record));
}

PlannedAircraft PlannedAircraft::AirTaxi(const EnergyProfile& two_seats) {
  PlannedAircraft aircraft;
  aircraft.id = "aerodt_airtaxi";
  aircraft.label = "AeroDT 에어택시 (쿼드 틸트로터)";
  aircraft.asset_id = "projectairsim_airtaxi";
  aircraft.passenger_capacity = 2;
  aircraft.cruise_mps = 45.0;
  aircraft.climb_mps = 30.0;
  aircraft.descent_mps = 28.0;
  aircraft.vertical_mps = 3.0;
  aircraft.taxi_mps = 4.0;
  aircraft.battery_capacity_kwh = two_seats.capacity_kwh;
  aircraft.charge_power_kw = two_seats.charger_kw;
  aircraft.power = {.gate_out_kw = two_seats.PowerKw(FlightStage::kGateOut),
                    .gate_in_kw = two_seats.PowerKw(FlightStage::kGateIn),
                    .takeoff_kw = two_seats.PowerKw(FlightStage::kTakeoff),
                    .climb_kw = two_seats.PowerKw(FlightStage::kClimb),
                    .cruise_kw = two_seats.PowerKw(FlightStage::kCruise),
                    .descent_kw = two_seats.PowerKw(FlightStage::kDescent),
                    .landing_kw = two_seats.PowerKw(FlightStage::kLanding),
                    .charge_kw = 0.0};
  return aircraft;
}

PlannedAircraft PlannedAircraft::FromRecord(const Json& record) {
  PlannedAircraft aircraft;
  aircraft.id = record.At("id").AsText();
  aircraft.label = record.At("label").AsText();
  aircraft.asset_id = record.At("asset_id").AsText();
  aircraft.passenger_capacity = static_cast<int>(record.At("passenger_capacity").AsInteger());
  aircraft.cruise_mps = record.At("cruise_speed_mps").AsReal();
  aircraft.climb_mps = record.At("climb_speed_mps").AsReal();
  aircraft.descent_mps = record.At("descent_speed_mps").AsReal();
  aircraft.vertical_mps = record.At("vertical_speed_mps").AsReal();
  aircraft.taxi_mps = record.At("taxi_speed_mps").AsReal();
  aircraft.battery_capacity_kwh = record.At("battery_capacity_kwh").AsReal();
  aircraft.charge_power_kw = record.At("charge_power_kw").AsReal();
  const Json& power = record.At("power_kw");
  aircraft.power = {.gate_out_kw = power.RealOr("gate_out", 0.0),
                    .gate_in_kw = power.RealOr("gate_in", 0.0),
                    .takeoff_kw = power.RealOr("takeoff", 0.0),
                    .climb_kw = power.RealOr("climb", 0.0),
                    .cruise_kw = power.RealOr("cruise", 0.0),
                    .descent_kw = power.RealOr("descent", 0.0),
                    .landing_kw = power.RealOr("landing", 0.0),
                    .charge_kw = power.RealOr("charge", 0.0)};
  return aircraft;
}

Json PlannedAircraft::ToRecord() const {
  return Json::Object({{"id", id},
                       {"label", label},
                       {"asset_id", asset_id},
                       {"passenger_capacity", passenger_capacity},
                       {"cruise_speed_mps", cruise_mps},
                       {"climb_speed_mps", climb_mps},
                       {"descent_speed_mps", descent_mps},
                       {"vertical_speed_mps", vertical_mps},
                       {"taxi_speed_mps", taxi_mps},
                       {"battery_capacity_kwh", battery_capacity_kwh},
                       {"charge_power_kw", charge_power_kw},
                       {"power_kw", Json::Object({{"gate_out", power.gate_out_kw},
                                                  {"gate_in", power.gate_in_kw},
                                                  {"takeoff", power.takeoff_kw},
                                                  {"climb", power.climb_kw},
                                                  {"cruise", power.cruise_kw},
                                                  {"descent", power.descent_kw},
                                                  {"landing", power.landing_kw},
                                                  {"charge", power.charge_kw}})}});
}

Json PlanStage::ToRecord() const {
  const StageTilt tilt = TiltOf(stage);
  return Json::Object({{"id", NameOf(stage)},
                       {"label", label},
                       {"kind", NameOf(kind)},
                       {"segment", segment},
                       {"tilt", Json::Array({tilt.start_deg, tilt.end_deg})}});
}

Json FlightLeg::ToRecord() const {
  const PlanStage& of = PlanStageOf(stage);
  const StageTilt tilt = TiltOf(stage);
  Json::Record leg;
  leg.Append("stage", NameOf(stage));
  leg.Append("stage_label", of.label);
  leg.Append("kind", NameOf(of.kind));
  leg.Append("segment", of.segment);
  leg.Append("name", name);
  leg.Append("tilt_start_deg", tilt.start_deg);
  leg.Append("tilt_end_deg", tilt.end_deg);
  leg.Append("path", PathOf(path));
  leg.Append("distance_m", distance_m);
  leg.Append("duration_s", duration_s);
  leg.Append("speed_mps", speed_mps);
  if (of.kind == LegKind::kAir) leg.Append("waypoints", ListOf(waypoints));
  if (climb_m) leg.Append("climb_m", *climb_m);
  if (taxi) {
    const TaxiRoute& way = taxi->route;
    leg.Append("taxi_nodes", ListOf(way.nodes));
    leg.Append("ground_route_id", OrNull(way.route_id));
    leg.Append("ground_route_rank", OrNull(way.rank));
    leg.Append("ground_route_distance_m", way.distance_m);
    leg.Append("ground_route_clear_distance_m", OrNull(way.clear_distance_m));
    leg.Append("ground_route_blocked_by", way.blocked_by ? ListOf(*way.blocked_by) : Json());
    if (taxi->motion) leg.Append("ground_motion", taxi->motion->ToRecord());
  }
  if (charge) {
    leg.Append("charger", OrNull(charge->charger));
    leg.Append("gate", charge->gate);
    leg.Append("charge_kwh", charge->energy_kwh);
    leg.Append("charge_power_kw", charge->power_kw);
    if (charge->passenger_hold_s) leg.Append("passenger_hold_s", *charge->passenger_hold_s);
  }
  leg.Append("start_s", start_s);
  leg.Append("end_s", end_s);
  leg.Append("energy_kwh", energy_kwh);
  leg.Append("battery_start_pct", battery_start_pct);
  leg.Append("battery_end_pct", battery_end_pct);
  if (shutdown_hold_s) leg.Append("shutdown_hold_s", *shutdown_hold_s);
  return Json(std::move(leg));
}

Json FlightPlan::ToRecord(Json request_as_it_came) const {
  Json::Record record;
  record.Append("schema_version", kFlightPlanVersion);
  record.Append("request", std::move(request_as_it_came));
  if (boarding) record.Append("boarding", boarding->ToRecord());
  if (alighting) record.Append("alighting", alighting->ToRecord());

  Json flown = aircraft.ToRecord();
  flown.Set("operating_profile", profile.ToRecord());
  flown.Set("visual_label", choice.name);
  flown.Set("flight_model", choice.flight_model);
  flown.Set("dynamics_label",
            choice.design ? choice.flight_model_label : choice.flight_model_label + ", FastPhysics + SimpleFlight");
  if (choice.design) flown.Set("electric_visual", choice.design->visual);
  record.Append("aircraft", std::move(flown));
  record.Append("vehicle", Json::Object({{"id", "UAM-" + departure.vertiport + "-" + arrival.vertiport},
                                         {"type", aircraft.id},
                                         {"label", choice.name + " (" + choice.flight_model_label + ")"},
                                         {"passengers", request.passengers},
                                         {"capacity", aircraft.passenger_capacity}}));
  record.Append("departure", departure.ToRecord(false));
  record.Append("arrival", arrival.ToRecord(true));
  // Which decks the display has to place before it can place the flight, so it never has to guess from the path alone.
  const std::set<std::string> decks{departure.vertiport, arrival.vertiport};
  record.Append("decks", Json(Json::List(decks.begin(), decks.end())));
  // A corridor is never made up for decks that no drawn route joins. The displays and the reports still ask.
  record.Append("direct", false);

  Json::List leg_records;
  leg_records.reserve(legs.size());
  for (const FlightLeg& leg : legs) leg_records.push_back(leg.ToRecord());
  record.Append("legs", Json(std::move(leg_records)));
  const FlightLeg& last = legs.back();
  // Between two pads of one place nothing is flown, and nothing was added up.
  const bool flies =
      std::ranges::any_of(legs, [](const FlightLeg& leg) { return PlanStageOf(leg.stage).kind == LegKind::kAir; });
  record.Append("totals", Json::Object({{"duration_s", duration_s},
                                        {"flight_duration_s", last.start_s},
                                        {"air_distance_m", flies ? Json(air_distance_m) : Json(0)},
                                        {"ground_distance_m", ground_distance_m},
                                        {"energy_kwh", energy_kwh},
                                        {"battery_start_pct", RoundToDigits(request.battery_start_pct, 2)},
                                        {"battery_landing_pct", last.battery_start_pct},
                                        {"battery_end_pct", last.battery_end_pct},
                                        {"waypoints", waypoints}}));
  return Json(std::move(record));
}

}  // namespace aerodt::models
