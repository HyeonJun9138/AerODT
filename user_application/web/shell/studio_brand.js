const marks = new Map([
  // Solutions, by solution id.
  ['design_analysis', new URL('./branding/opssim.svg', import.meta.url).href],
  ['flight_test_twin', new URL('./branding/vehicletwin.svg', import.meta.url).href],
  ['operations_twin', new URL('./branding/operationaltwin.svg', import.meta.url).href],
  ['learning_lab', new URL('./branding/ailabs.svg', import.meta.url).href],
  ['ai_labs', new URL('./branding/ailabs.svg', import.meta.url).href],
  // OpsSim studios, by the page a mode opens.
  ['vertiport', new URL('./branding/vertisim.svg', import.meta.url).href],
  ['routes', new URL('./branding/trafficsim.svg', import.meta.url).href],
  ['infrastructure', new URL('./branding/commsim.svg', import.meta.url).href],
  ['psu', new URL('./branding/psusim.svg', import.meta.url).href],
  ['operations', new URL('./branding/integrated_operations.svg', import.meta.url).href],
]);

// Use the same mark and live text in the directory and at the studio entrance.
export function studioBrand(document, mode, label) {
  const src = marks.get(mode);
  if (!src) return null;

  const mark = document.createElement('img');
  mark.className = 'studio-brand__mark';
  mark.src = src;
  mark.alt = '';
  mark.width = mark.height = 48;

  const name = document.createElement('span');
  name.className = 'studio-brand__name';
  // The family word at the end of a name (OpsSim, VehicleTwin, AILabs) is set apart.
  const family = ['Sim', 'Twin', 'Labs'].find(word => label.endsWith(word) && label.length > word.length);
  if (family) {
    name.textContent = label.slice(0, -family.length);
    const suffix = document.createElement('span');
    suffix.className = 'studio-brand__suffix';
    suffix.textContent = family;
    name.append(suffix);
  } else {
    name.textContent = label;
  }
  return {mark, name};
}
