// The meshes of a vertiport, put together off the thread that draws the map (vertiport_mesh_ahead.js).
import {baseSource, deckKitOf} from './vertiport_building.js';
import {packTiers} from './vertiport_base.js';
import {packKit} from './vertiport_deck_kit.js';

self.onmessage = ({data: job}) => {
  try {
    const send = [];
    const give = packed => {if (packed) send.push(packed.corners, packed.indices.buffer); return packed;};
    if (job.part === 'building') {
      const mesh = baseSource(job.layout, job.open, job.ground)?.build();
      if (!mesh?.groups?.length) {self.postMessage({made: null}); return;}
      const {groups, ...told} = mesh, packed = packTiers(mesh);
      for (const tier of Object.values(packed)) give(tier);
      self.postMessage({made: {...told, packed}}, send);
    } else {
      const kit = deckKitOf(job.layout, job.prefix), packed = packKit(kit);
      give(packed.solid); give(packed.sheer);
      self.postMessage({made: {...packed, signs: kit.signs}}, send);
    }
  } catch (error) {self.postMessage({error: String(error?.stack ?? error)});}
};
