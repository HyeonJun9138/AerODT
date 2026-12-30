// The stored day of 실시간 모니터링 as a result: it is always there, so 운항 결과 has something to show before the first own
// day was flown. It answers what the server answers for a recorded day (/api/simulation/analysis), from the timetable of
// that day; what the day does not hold (passengers, the reasons of waits) is left out, never guessed.
const BASE = '/api/v1/aam-watch/';
export const MONITORED = 'monitored';
const LATE_S = 300, ROWS = 100;
const BINS = [['조기와 정시', 0], ['0–5분', 300], ['5–15분', 900], ['15–30분', 1800], ['30분 이상', Infinity]];
const binOf = delta => BINS.findIndex(([, most]) => delta <= most);
const hourOf = seconds => Math.floor(seconds / 3600);
const mean = values => ({count: values.length, mean_s: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null});

function rowOf(flight) {
  return {flight_id: flight.id, aircraft_id: flight.aircraft, origin: flight.origin, destination: flight.destination, seats: flight.seats, status: 'completed',
    planned_departure_s: flight.scheduled, actual_departure_s: flight.departure, planned_arrival_s: flight.planned_landing, actual_arrival_s: flight.arrival, actual_in_block_s: flight.in_block, takeoff_s: flight.takeoff,
    departure_delta_s: flight.departure - flight.scheduled, arrival_delta_s: flight.arrival - flight.planned_landing, departure_fato: flight.departure_fato, arrival_fato: flight.arrival_fato, battery: flight.stand_energy ?? []};
}
function totalsOf(rows) {
  const onTime = rows.filter(row => row.arrival_delta_s <= LATE_S).length;
  return {planned: rows.length, departed: rows.length, completed: rows.length, on_time_pct: rows.length ? 100 * onTime / rows.length : null,
    departure_delay: mean(rows.map(row => Math.max(0, row.departure_delta_s))), arrival_delay: mean(rows.map(row => Math.max(0, row.arrival_delta_s)))};
}
export function monitoredReport(day) {
  const rows = day.flights.filter(flight => Number.isFinite(flight.arrival) && Number.isFinite(flight.scheduled)).map(rowOf).sort((a, b) => a.planned_departure_s - b.planned_departure_s || a.flight_id.localeCompare(b.flight_id));
  const group = key => {const found = new Map(); for (const row of rows) {if (!found.has(row[key])) found.set(row[key], []); found.get(row[key]).push(row);} return found;};
  const out = group('origin'), into = group('destination'), planes = group('aircraft_id'), hours = new Map(), pads = new Map();
  const hour = seconds => {const at = hourOf(seconds) * 3600; if (!hours.has(at)) hours.set(at, {hour_s: at, planned_arrivals: 0, actual_arrivals: 0}); return hours.get(at);};
  const pad = (port, fato, kind) => {if (!fato) return; const key = port + '|' + fato; if (!pads.has(key)) pads.set(key, {vertiport: port, fato, takeoffs: 0, landings: 0}); pads.get(key)[kind]++;};
  for (const row of rows) {hour(row.planned_arrival_s).planned_arrivals++; hour(row.actual_arrival_s).actual_arrivals++; pad(row.origin, row.departure_fato, 'takeoffs'); pad(row.destination, row.arrival_fato, 'landings');}
  const report = {available: true, meta: {state: 'finished', recorded: true, scenario_id: MONITORED}, totals: totalsOf(rows), hourly: [...hours.values()].sort((a, b) => a.hour_s - b.hour_s),
    delay_bins: BINS.map(([label], index) => ({label, count: rows.filter(row => binOf(row.arrival_delta_s) === index).length})),
    vertiports: Object.entries(day.ports).map(([id, port]) => {
      const departures = out.get(id) ?? [], arrivals = into.get(id) ?? [], all = departures.length + arrivals.length, late = departures.filter(row => row.departure_delta_s > LATE_S).length + arrivals.filter(row => row.arrival_delta_s > LATE_S).length;
      return {id, name: port.name, departure: totalsOf(departures), arrival: totalsOf(arrivals), congestion_pct: all ? 100 * late / all : 0};
    }).filter(port => port.departure.planned || port.arrival.planned),
    aircraft: [...planes].map(([id, own]) => ({id, ...totalsOf(own)})).sort((a, b) => a.id.localeCompare(b.id)), fatos: [...pads.values()].sort((a, b) => (a.vertiport + a.fato).localeCompare(b.vertiport + b.fato))};
  return {report, rows};
}
function wanted(rows, words) {
  const text = (words.get('query') ?? '').toLowerCase(), port = words.get('vertiport'), fato = words.get('fato'), number = name => words.has(name) ? Number(words.get(name)) : -1;
  const hour = number('hour'), bin = number('delay_bin'), aircraft = words.get('aircraft'), status = words.get('status');
  return rows.filter(row => (!text || `${row.flight_id} ${row.aircraft_id}`.toLowerCase().includes(text)) && (!aircraft || row.aircraft_id === aircraft) && (!status || row.status === status)
    && (!port || row.origin === port && (!fato || row.departure_fato === fato) || row.destination === port && (!fato || row.arrival_fato === fato))
    && (hour < 0 || hourOf(row.actual_arrival_s) === hour) && (bin < 0 || binOf(row.arrival_delta_s) === bin));
}
function courseOf(row, rows) {
  const before = rows.filter(one => one.aircraft_id === row.aircraft_id && one.actual_in_block_s <= row.actual_departure_s).at(-1), charge = soc_pct => ({energy: {soc_pct}});
  const start = before?.battery.at(-1)?.[1], end = row.battery[0]?.[1];
  return [{kind: 'off_block', time_s: row.actual_departure_s}, Number.isFinite(start) && {kind: 'battery_flight_start', time_s: row.actual_departure_s, ...charge(start)}, {kind: 'takeoff', time_s: row.takeoff_s, fato: row.departure_fato},
    {kind: 'touchdown', time_s: row.actual_arrival_s, fato: row.arrival_fato}, Number.isFinite(row.actual_in_block_s) && {kind: 'in_block', time_s: row.actual_in_block_s}, Number.isFinite(end) && {kind: 'battery_flight_end', time_s: row.actual_in_block_s, ...charge(end)}].filter(item => item && Number.isFinite(item.time_s));
}
const csvClock = seconds => Number.isFinite(seconds) ? [3600, 60, 1].map((unit, index) => String(Math.floor(seconds / unit) % (index ? 60 : 100)).padStart(2, '0')).join(':') : '';

export class MonitoredDay {
  // get(url): reads an answer as JSON.
  constructor(get) {this.get = get;}
  load() {
    return this.ready ??= (async () => {const {revision} = await this.get(BASE + 'clock'); this.made = monitoredReport(await this.get(`${BASE}${revision}/day`)); return this.made;})().catch(error => {this.ready = null; throw error;});
  }
  async read(url) {
    const {report, rows} = await this.load(), {pathname, searchParams} = new URL(url, 'http://day'), part = pathname.split('/analysis')[1] ?? '';
    if (!part) return report;
    if (part.startsWith('/sorties/')) {
      const row = rows.find(one => one.flight_id === decodeURIComponent(part.slice('/sorties/'.length)));
      if (!row) throw new Error('404');
      return {row: {...row, events: courseOf(row, rows)}};
    }
    const list = wanted(rows, searchParams), page = Math.max(1, Number(searchParams.get('page')) || 1);
    return {rows: list.slice((page - 1) * ROWS, page * ROWS), total: list.length, page, pages: Math.max(1, Math.ceil(list.length / ROWS))};
  }
  // The flights a choice leaves (the words of the address), all of them at once: the whole day is here.
  flights(words = {}) {return this.made ? wanted(this.made.rows, new URLSearchParams(words)) : [];}
}
// The flights of any day as a table for a spreadsheet; the mark at the start tells it that the text is UTF-8. A column no
// flight has a value for is left out. say(words): in the language of the page.
export function flightsCsv(rows, portName = id => id, say = words => words) {
  const cell = value => /[",\n]/.test(value) ? `"${String(value).replaceAll('"', '""')}"` : String(value ?? ''), minutes = seconds => Number.isFinite(seconds) ? (seconds / 60).toFixed(1) : '';
  const columns = [['비행편', row => row.flight_id], ['기체', row => row.aircraft_id], ['좌석', row => row.seats], ['승객', row => row.passengers], ['출발지', row => say(portName(row.origin))], ['도착지', row => say(portName(row.destination))],
    ['계획 출발 시각', row => csvClock(row.planned_departure_s)], ['실제 출발 시각', row => csvClock(row.actual_departure_s)], ['계획 착륙 시각', row => csvClock(row.planned_arrival_s)], ['실제 착륙 시각', row => csvClock(row.actual_arrival_s)],
    ['도착 차이(분)', row => minutes(row.arrival_delta_s)], ['공중 대기(분)', row => minutes(row.hold_s)], ['출발 FATO', row => row.departure_fato], ['도착 FATO', row => row.arrival_fato], ['상태', row => say(row.state ?? '')]]
    .map(([head, read]) => [say(head), ...rows.map(row => read(row) ?? '')]).filter(([, ...values]) => values.some(value => value !== ''));
  return '\ufeff' + ['', ...rows].map((_, at) => columns.map(column => cell(column[at])).join(',')).join('\r\n');
}
