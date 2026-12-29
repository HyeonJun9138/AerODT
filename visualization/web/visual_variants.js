// Fleet variety in the operating day: some airframes are built in more than one variant (KP-2A on wheels and
// KP2A-SKID on skids). Which one an aircraft is drawn as is the display's choice alone: the simulation, the
// wire, sound and the cockpit keep the entity's own asset, and both variants share the KP-2A's rig and cabin.
// The choice is fixed per aircraft (a hash of its entity id), so it never changes mid-flight or on reload, and
// over a fleet it splits about half and half.
const VARIANTS = {kp2a: ['kp2a', 'kp2a_skid']};

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

// The asset to draw for a scenario aircraft; any other entity, or a variant the library does not list, keeps
// the entity's own asset. A replay that shows an aircraft under another name also gives the one it was simulated
// under (variant_id), because a carrier came only for those that stood on skids there.
export function displayAssetId(entity, assets) {
  const id = entity?.visual_asset_id, variants = VARIANTS[id];
  if (!variants || entity?.source !== 'scenario') return id;
  const pick = variants[fnv1a(String(entity.variant_id ?? entity.entity_id ?? '')) % variants.length];
  return !assets || assets.has?.(pick) ? pick : id;
}
