// What the tiles 촬영, 데이터 and 도움말 of the menu 비행 컨트롤 hold on the map (shell/flight_controls_menu.js): the flight
// room fills the same tiles with its own. Nothing is kept here: every row asks the page through `actions`, and the rows
// are made when their tile is opened, so they say what is true then.
import {controlFact, controlRow} from '../../../../../platform/web/shell/flight_controls_menu.js';
import {helpWindow} from '../../../../../platform/web/shell/flight_help.js';
const {FLIGHT_KEYS, FLIGHT_VIEWS} = await import(import.meta.url.startsWith('file:')
  ? '../../../../../visualization/web/flight_views.js' : '/visualization/flight_views.js');

const CAPS = {Space: 'Space', Home: 'Home', Esc: 'Esc'};
// actions: {photo(), film() (begins or ends a recording), filmed() -> its length so far or '', camera() -> opens the
// aircraft's own camera, or null, details() -> opens what is known of the aircraft in the middle, or null, facts() ->
// [name, value] pairs of the flight that is played,
// flown() -> true while a hand flies it, input() -> the node with what that hand flies with (cockpit_console.js), views() ->
// the ids of the views there are, touch() -> a touch screen}.
export function flightTiles({document, say, close = () => {}, actions}) {
  const row = (id, icon, ko, en, press, key = null) => controlRow(document, {id: 'flight-' + id, icon, label: say(ko, en), key,
    press: () => {close(); press();}});
  let help = null;
  return {
    flight: {has: () => Boolean(actions.flown?.()), rows: () => [actions.input?.()].filter(Boolean)},
    capture: {rows() {
      const filming = Boolean(actions.filmed?.()), camera = actions.camera?.();
      return [row('photo', 'camera', '사진', 'Photo', () => actions.photo?.(), 'C'),
        filming ? row('film', 'stop', '녹화 종료', 'Stop recording', () => actions.film?.(), 'V')
          : row('film', 'record', '녹화', 'Record', () => actions.film?.(), 'V'),
        ...(camera ? [row('camera', 'image', '기체 카메라', 'Aircraft camera', camera)] : [])];
    }},
    data: {has: () => Boolean(actions.details?.() || actions.facts?.()?.length), rows() {
      const details = actions.details?.(), facts = actions.facts?.() ?? [];
      return [...(details ? [row('details', 'info', '비행 정보', 'Flight details', details)] : []),
        ...facts.map(([name, value]) => controlFact(document, name, value))];
    }},
    help: {open() {
      help?.dialog.remove();
      help = helpWindow(document, {say});
      const flown = Boolean(actions.flown?.()), there = actions.views?.() ?? [];
      for (const {id, keys, vertical} of FLIGHT_KEYS) {
        if (!flown && ['power', 'yaw', 'yaw_near', 'move', 'height', 'cruise', 'start', 'fine'].includes(id)) continue;
        if (id === 'start') continue;
        const views = id === 'views' ? FLIGHT_VIEWS.filter(view => !there.length || there.includes(view.id)) : null;
        help.add(views ? views.map(view => view.key).join(' ') : CAPS[keys[0]] ?? keys.join(' '),
          (views ?? vertical).map(({ko, en}) => say(ko, en)).join(', '));
      }
      help.hand(Boolean(actions.touch?.()));
      help.open();
    }},
  };
}
