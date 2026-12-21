// Painted geometry in fractions of the pad side. +X is right and +Y is down
// as seen from above with the top of the stencil pointed along pad heading.
export const landingPadMarking={
  asphalt:0x30363a,
  white:0xf3efdd,
  cyan:0x0bc8dc,
  amber:0xf1a738,
  anchorOffset:.249,
  anchorSize:.082,
  glyphs:{
    H:[[-.205,-.27],[-.112,-.27],[-.112,-.043],[.112,-.043],[.112,-.27],[.205,-.27],
      [.205,.27],[.112,.27],[.112,.043],[-.112,.043],[-.112,.27],[-.205,.27]],
    V:[[-.205,-.27],[-.117,-.27],[0,.115],[.117,-.27],[.205,-.27],[.05,.27],[-.05,.27]],
  },
};
