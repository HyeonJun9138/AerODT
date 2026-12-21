// Calibration of the two coloured observation lamps fitted to the simulated civil traffic.
export const upperHeight=.38, lowerHeight=-.30, lampRadius=.14;
export const lampColours=[0xff18a5,0x8516ff,0x09fae4,0x9bfa08,0xff9b08];
export function lightPair(number){
  const code=(number-1)%6,pair=[Math.floor(code/3),2+code%3];
  return number>6?pair.reverse():pair;
}
export function airframeFile(number){return number%2?'drone_hex_pro':'drone_utility';}

