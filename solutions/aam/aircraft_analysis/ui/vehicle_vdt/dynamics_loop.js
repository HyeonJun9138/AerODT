// The flight model's loop as a block figure: four boxes that carry a module's name and nothing else, the data
// that passes between them written on the arrows, and each module's source under or over its box.
// `el(tag, className, text)` makes a node; `blocks` are [controller, actuators, forces, integration], each
// {name, sources: [text]}; `flows` are the four arrows' words in the loop's order.
export function dynamicsLoop(el, blocks, flows) {
  const loop = el('div', 'vdt-loop');
  loop.setAttribute('role', 'img');
  loop.setAttribute('aria-label', blocks.map(block => block.name).join(', ') + ' 순환');
  const box = (block, place) => {
    const cell = el('div', 'vdt-loop__cell');
    cell.dataset.place = place;
    const sources = el('div', 'vdt-loop__sources');
    for (const source of block.sources) sources.append(el('code', '', source));
    cell.append(el('div', 'vdt-loop__box', block.name), sources);
    return cell;
  };
  const arrow = (words, way) => {
    const node = el('div', 'vdt-loop__flow');
    node.dataset.way = way;
    node.append(el('span', 'vdt-loop__words', words), el('i', 'vdt-loop__line'));
    return node;
  };
  const [controller, actuators, forces, integration] = blocks;
  loop.append(box(controller, 'top-left'), arrow(flows[0], 'right'), box(actuators, 'top-right'),
    arrow(flows[3], 'up'), el('div', 'vdt-loop__middle'), arrow(flows[1], 'down'),
    box(integration, 'bottom-left'), arrow(flows[2], 'left'), box(forces, 'bottom-right'));
  return loop;
}
