// Replays a set of recorded flights through one tracking pipeline and scores them as one: the figures a change to
// the reality view's tracking is judged by. Each flight is replayed in its own process.
//
//   node ai_eng/drone_urban/traffic_eval.mjs --pipeline legacy|fusion --output <folder> [--recordings a,b,...] [--range 35]
//     [--model <folder>] [--every <n>] [--clock live|behind]
//
// Recordings are folders under data/workspace/logs/runs that hold a camera.jsonl (or paths to such files).
// --every n replays every n-th exposure only and scores against the whole recording: how the same flight is drawn
// when the camera loop runs n times slower.
// --model names the detector whose answers the recordings hold when it is not the newest installed one. The
// standard recordings were flown with wide_traffic_v6 and are replayed with its thresholds unless another is named.
// A flight answered by another detector is made by flight_detections.py from a rendered flight.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {TrafficScore, summary} from './traffic_score.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..');
const runs = path.join(root, 'data/workspace/logs/runs');
// Two laps of the lakeside block and two passes of its corner, flown on different days of the same detector.
const STANDARD = ['20261208T170139Z-56c4f9b1/fresh-block', '20261208T113307Z-075eb895/one-block',
  '20261208T063601Z-8d7acd45/lane-continuity-corner', '20261208T045902Z-8ffd260c/released-bird-corner'];
const STANDARD_MODEL = path.join(root, 'digital_twin/model_library/detection_models/wide_traffic_v6');

const args = {pipeline: 'legacy', range: '35'};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i] ?? true;
if (!args.output) throw new Error('usage: traffic_eval.mjs --pipeline legacy|fusion --output <folder> [--recordings a,b,...] [--range 35] [--model <folder>]');
if (!args.recordings && !args.model) args.model = STANDARD_MODEL;
const recordings = (args.recordings ? String(args.recordings).split(',') : STANDARD).map(name => {
  const file = name.endsWith('.jsonl') ? name : path.join(name, 'camera.jsonl');
  return fs.existsSync(file) ? file : path.join(runs, file);
});
fs.mkdirSync(args.output, {recursive: true});
const label = file => path.basename(path.dirname(file));

function replay(recording) {
  const drawn = path.join(args.output, `${args.pipeline}-${label(recording)}.jsonl`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(here, 'traffic_replay.mjs'), '--recording', recording, '--output', drawn, '--pipeline', args.pipeline,
      ...(args.model ? ['--model', path.resolve(String(args.model))] : []), ...(args.every ? ['--every', String(args.every)] : []),
      ...(args.clock ? ['--clock', String(args.clock)] : [])],
      {cwd: root, stdio: ['ignore', 'inherit', 'inherit']});
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve(drawn) : reject(new Error(`replay of ${recording} ended with ${code}`)));
  });
}

const drawn = await Promise.all(recordings.map(replay));
const all = new TrafficScore(Number(args.range));
const flights = {};
for (const [index, recording] of recordings.entries()) {
  const one = new TrafficScore(Number(args.range));
  await one.flight(recording, drawn[index], String(index));
  await all.flight(recording, drawn[index], String(index));
  flights[label(recording)] = one.report();
}
const report = {pipeline: args.pipeline, recordings: recordings.map(file => path.relative(root, file).replaceAll('\\', '/')),
  ...(args.every ? {every: Number(args.every)} : {}), ...all.report(), flights};
fs.writeFileSync(path.join(args.output, `${args.pipeline}-scores.json`), JSON.stringify(report, null, 1) + '\n');
console.log(summary(`${args.pipeline}, ${recordings.length} flights`, report));
