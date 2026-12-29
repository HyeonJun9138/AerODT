// The eight directions of the compass: one list for every heading and every wind on a screen.
export const COMPASS = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
export const COMPASS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export function compassName(degrees, language = 'ko') {
  const index = Math.round((((degrees % 360) + 360) % 360) / 45) % 8;
  return (language === 'en' ? COMPASS_EN : COMPASS)[index];
}
