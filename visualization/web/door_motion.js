// Which way a door has just started to move, from how far it stands open. A door that is met half-way is no start.
export function doorListener() {
  let last = null, way = null;
  return share => {
    const was = last;
    last = share;
    if (!Number.isFinite(share) || !Number.isFinite(was)) {way = null; return null;}
    if (share === was) {if (share === 0 || share === 1) way = null; return null;}
    const now = share > was ? 'opening' : 'closing', starts = now !== way;
    way = now;
    return starts ? now : null;
  };
}
