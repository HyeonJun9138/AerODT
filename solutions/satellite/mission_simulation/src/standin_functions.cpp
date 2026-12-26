#include "aerodt/solutions/satellite/mission_simulation/standin_functions.hpp"

#include <algorithm>
#include <iterator>
#include <optional>
#include <string>
#include <tuple>

namespace aerodt::solutions::satellite::mission_simulation {
namespace {

using engine::contracts::sdc::Command;
using engine::contracts::sdc::DatumState;
using engine::contracts::sdc::LinkKind;
using engine::contracts::sdc::OperatingFunction;
using engine::contracts::sdc::SatelliteView;
using engine::contracts::sdc::SceneDescription;
using engine::contracts::sdc::Verdict;
using foundation::records::MissingField;

// A living neighbour behind a link that is up, and the room it still has for what this
// decision sends it.
struct Partner {
  const SatelliteView::Neighbour* neighbour;
  double free_mb;

  [[nodiscard]] const std::string& Name() const { return neighbour->id; }
  [[nodiscard]] bool Takes(const SatelliteView::Datum& datum) const { return free_mb >= datum.size_mb; }
  [[nodiscard]] bool Holds(const SatelliteView::Datum& datum) const {
    return std::find(datum.replicas.begin(), datum.replicas.end(), Name()) != datum.replicas.end();
  }
};

[[nodiscard]] Verdict Judge(const SatelliteView::Datum& datum) {
  if (!datum.scene) throw MissingField("scene");
  const SceneDescription& scene = *datum.scene;
  if (!scene.cloud_fraction) throw MissingField("cloud_fraction");
  if (!scene.objects) throw MissingField("objects");
  return {*scene.cloud_fraction < StandInOperatingFunctions::kKeepBelowCloud, scene.cloud_fraction, scene.objects,
          std::nullopt};
}

// The satellite of those holding the datum whose name comes first: one of them has to act for all.
[[nodiscard]] bool ComesFirst(const std::string& satellite, const SatelliteView::Datum& datum) {
  return std::none_of(datum.replicas.begin(), datum.replicas.end(),
                      [&](const std::string& other) { return other < satellite; });
}

}  // namespace

std::vector<Command> StandInOperatingFunctions::Decide(const SatelliteView& view) {
  const auto links = view.LinksUp();
  const SatelliteView::Link* ground = nullptr;  // the cleanest link down, the first of equals
  for (const auto& [to, link] : links) {
    if (link->kind == LinkKind::kGround && (!ground || link->loss < ground->loss)) ground = link;
  }
  std::vector<Partner> partners;
  for (const auto& neighbour : view.neighbours) {
    if (neighbour.alive && links.Contains(neighbour.id)) partners.push_back({&neighbour, neighbour.storage_free_mb});
  }
  std::vector<Command> commands;
  // Storage placement: release what has already reached the ground or was not selected.
  std::vector<const SatelliteView::Datum*> live;
  for (const auto& datum : view.data) {
    if (datum.moving) continue;
    if (datum.delivered || datum.state == DatumState::kRejected) {
      commands.push_back(Command::Drop(OperatingFunction::kStoragePlacement, datum.id));
    } else {
      live.push_back(&datum);
    }
  }
  std::vector<const SatelliteView::Datum*> raw;
  std::copy_if(live.begin(), live.end(), std::back_inserter(raw),
               [](const auto* datum) { return datum->state == DatumState::kRaw; });
  // Observation analysis: one scene at a time, oldest first.
  if (!raw.empty() && !view.resources.compute_busy) {
    commands.push_back(Command::Analyse(OperatingFunction::kObservationAnalysis, raw.front()->id, Judge(*raw.front())));
    raw.erase(raw.begin());
  }
  // Mission composition: with work piling up, hand the newest waiting scene to an idle neighbour.
  if (raw.size() >= kBacklogToShare) {
    const SatelliteView::Datum& newest = *raw.back();
    Partner* taker = nullptr;
    for (Partner& partner : partners) {
      if (partner.neighbour->compute_busy || partner.neighbour->backlog != 0 || !partner.Takes(newest)) continue;
      if (!taker || partner.Name() < taker->Name()) taker = &partner;
    }
    if (taker) {
      commands.push_back(Command::Send(OperatingFunction::kMissionComposition, newest.id, taker->Name()));
      taker->free_mb -= newest.size_mb;
    }
  }
  for (const auto* const held : live) {
    const SatelliteView::Datum& datum = *held;
    if (datum.state != DatumState::kKept) continue;
    if (ground) {
      // Transmission control: a station is in view, send it down the cleanest link.
      commands.push_back(Command::Send(OperatingFunction::kTransmissionControl, datum.id, ground->to));
      continue;
    }
    // Storage placement: keep a second copy on the neighbour with the most room. A copy
    // that was on a failed satellite is no longer listed, so it is made again.
    if (1 + datum.replicas.size() < kCopies && !datum.copying) {
      Partner* keeper = nullptr;
      for (Partner& partner : partners) {
        if (!partner.Takes(datum) || partner.Holds(datum)) continue;
        if (!keeper || std::tie(keeper->free_mb, keeper->Name()) < std::tie(partner.free_mb, partner.Name())) keeper = &partner;
      }
      if (keeper) {
        commands.push_back(Command::Replicate(OperatingFunction::kStoragePlacement, datum.id, keeper->Name()));
        keeper->free_mb -= datum.size_mb;
        continue;
      }
    }
    // Transmission control: no station in view. One holder forwards towards whoever
    // reaches the ground clearly sooner; the others keep their copy where it is.
    if (!ComesFirst(view.satellite.id, datum) || datum.copying) continue;
    Partner* carrier = nullptr;
    for (Partner& partner : partners) {
      const auto contact_s = partner.neighbour->next_ground_contact_s;
      if (!contact_s || !partner.Takes(datum) || partner.Holds(datum)) continue;
      if (view.next_ground_contact_s && !(*contact_s + kSoonerByS < *view.next_ground_contact_s)) continue;
      if (!carrier ||
          std::tie(*contact_s, partner.Name()) < std::tie(*carrier->neighbour->next_ground_contact_s, carrier->Name()))
        carrier = &partner;
    }
    if (carrier) {
      commands.push_back(Command::Send(OperatingFunction::kTransmissionControl, datum.id, carrier->Name()));
      carrier->free_mb -= datum.size_mb;
    }
  }
  return commands;
}

}  // namespace aerodt::solutions::satellite::mission_simulation
