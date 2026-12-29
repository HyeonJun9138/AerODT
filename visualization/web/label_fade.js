// Shared presentation timing; no separate animation loop or scene state.
export const LABEL_FADE_MS = 900;
export function labelFadeAlpha(elapsedMs, durationMs = LABEL_FADE_MS) {
  const t = Math.max(0, Math.min(1, elapsedMs / Math.max(1, durationMs)));
  return t * t * (3 - 2 * t);
}

// Fade before the hard distance limit, so zooming out does not cut text off.
export function labelDistanceAlpha(distance,near,far) {
  if(distance<near || distance>far)return 0;
  if(!Number.isFinite(far))return near>0?labelFadeAlpha((distance-near)/Math.max(1,near*.15)*LABEL_FADE_MS):1;
  const width=Math.max(1,(far-near)*.15);
  const inAlpha=near>0?labelFadeAlpha((distance-near)/width*LABEL_FADE_MS):1;
  return Math.min(inAlpha,labelFadeAlpha((far-distance)/width*LABEL_FADE_MS));
}
