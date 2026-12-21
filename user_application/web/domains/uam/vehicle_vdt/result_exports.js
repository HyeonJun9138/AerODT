import {API, request} from './ui_kit.js';

function csvRow(values) {
  return values.map(value => {
    if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return '';
    const text = String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  }).join(',') + '\r\n';
}

const csvFile = parts => new Blob(['\ufeff', ...parts], {type: 'text/csv;charset=utf-8'});
const heading = (id, columns) => columns.get(id)?.unit ? `${id} [${columns.get(id).unit}]` : id;

export function saveResultFile(kit, window, name, file) {
  const url = window.URL.createObjectURL(file);
  try {kit.download(url, name);}
  finally {window.setTimeout(() => window.URL.revokeObjectURL(url), 0);}
}

// Keep each case on its own sample clock. The plot supplies exactly the curves it draws,
// including command overlays. Several plots can share columns in the sheet's CSV.
export function graphCsv(plots, axis, view, columns) {
  const ids = new Set(['time_s', axis]), cases = new Map();
  let route;
  for (const plot of plots) {
    for (const curve of plot.curves) {
      if (curve.hidden) continue;
      ids.add(plot.x); ids.add(curve.channel);
      if (!cases.has(curve.caseNumber)) cases.set(curve.caseNumber, {record: curve.record, data: new Map()});
      const data = cases.get(curve.caseNumber).data;
      data.set(plot.x, curve.x); data.set(curve.channel, curve.y);
    }
    if (plot.route?.length) {route = plot.route; ids.add('east_m'); ids.add('north_m');}
  }
  const fields = [...ids];
  const parts = [csvRow(['case', 'source', ...fields.map(id => heading(id, columns))])];
  for (const [caseNumber, {record, data}] of cases) {
    const time = record.series('time_s'), along = record.series(axis);
    data.set('time_s', time); data.set(axis, along);
    const series = fields.map(id => data.get(id)), rows = [];
    for (let i = 0; i < time.length; i++) {
      if (!Number.isFinite(along[i]) || (view && (along[i] < view[0] || along[i] > view[1]))) continue;
      rows.push(csvRow([caseNumber, 'flight', ...series.map(values => values?.[i])]));
    }
    parts.push(rows.join(''));
  }
  // The planned line is displayed in full, even when the measured track is zoomed.
  for (const [north, east] of route ?? []) {
    const position = {north_m: north, east_m: east};
    parts.push(csvRow(['', 'planned_route', ...fields.map(id => position[id])]));
  }
  return csvFile(parts);
}

export function comparisonCsv(cases, metric, unit) {
  const head = csvRow(['case', 'condition', 'outcome', unit ? `${metric} [${unit}]` : metric]);
  return csvFile([head, ...cases.map(item => csvRow([item.index + 1, item.label, item.outcome, item.metrics?.[metric]]))]);
}

function caseSamples(item, record, fields, conditions) {
  const prefix = [item.index + 1, conditions?.[item.condition_index ?? 0]?.name, item.repeat + 1,
    item.label, item.status, item.outcome, item.failure];
  if (!record?.rows.length) return csvRow([...prefix, '', ...fields.map(() => '')]);
  const positions = new Map(record.columns.map((id, i) => [id, i]));
  const indexes = fields.map(id => positions.get(id)), time = positions.get('time_s');
  const stages = record.stages ?? [], lines = [];
  let stage = 0;
  for (const row of record.rows) {
    while (stage + 1 < stages.length && row[time] >= stages[stage + 1].start_s) stage++;
    lines.push(csvRow([...prefix, stages[stage]?.id, ...indexes.map(i => row[i])]));
  }
  return new Blob([lines.join('')]);
}

// Read the stored responses one case at a time, separately from the comparison cache.
// For CSV, discover the union before writing its header: older records can have different columns.
export async function fullTestFile(window, id, definition, format, signal, progress) {
  const path = `/tests/${id}`, test = await request(window, path, {signal});
  const csv = format === 'csv', fields = new Set(), entries = [];
  const json = [`{"schema":"aerodt.vdt_test_export.v1","test":${JSON.stringify(test)},"record_definition":${JSON.stringify(definition)},"records":{`];
  let first = true;
  for (const item of test.cases) {
    signal.throwIfAborted();
    const response = await window.fetch(API + path + '/cases/' + item.index, {signal});
    let file = null;
    if (response.ok) {
      file = await response.blob();
      if (csv) {
        const record = JSON.parse(await file.text());
        for (const key of record.columns) fields.add(key);
      } else {
        json.push((first ? '' : ',') + JSON.stringify(String(item.index)) + ':', file);
        first = false;
      }
    } else if (response.status !== 404 || item.status === 'done') {
      throw new Error(`${item.index + 1}번 시험 기록을 읽을 수 없습니다 (HTTP ${response.status})`);
    }
    entries.push({item, file: csv ? file : null});
    progress(entries.length, test.cases.length);
  }
  signal.throwIfAborted();
  if (!csv) return new Blob([...json, '}}'], {type: 'application/json'});
  const keys = [...fields], columns = new Map(definition.columns.map(column => [column.id, column]));
  const parts = [csvRow(['case', 'condition', 'repeat', 'label', 'status', 'outcome', 'failure', 'stage',
    ...keys.map(key => heading(key, columns))])];
  for (const entry of entries) {
    signal.throwIfAborted();
    const record = entry.file ? JSON.parse(await entry.file.text()) : null;
    parts.push(caseSamples(entry.item, record, keys, test.conditions));
    entry.file = null;
  }
  signal.throwIfAborted();
  return csvFile(parts);
}
