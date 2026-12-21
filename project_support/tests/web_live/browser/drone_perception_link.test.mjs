// P2D (communication/browser/drone_perception_link.js): the aircraft sends what its recognition follows instead of
// its cameras' pictures, and the bytes of both are counted. The research's question is how much less is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {HEADER_BYTES, LinkMeter, OBJECT_BYTES, decodeRecognition, encodeRecognition}
  from '../../../../communication/browser/drone_perception_link.js';

const pose = {time_s: 12.48, north_m: -153.27, east_m: 41.86, height_m: 7.31, heading_deg: 224.37, pitch_deg: -3.2, roll_deg: 1.15};
const objects = [
  {id: 318, label: 12, east_m: 47.9, up_m: 1.65, south_m: 160.4, heading_deg: 41.2, velocity: [2.9, 0, -3.3], confidence: .93, alpha: 1,
   sigma_m: .35, age_s: 0, cameras: [0, 5], coasting: false, moving: true, remembered: false, screened: false},
  {id: 70001, label: 1, east_m: 38.02, up_m: .85, south_m: 149.96, heading_deg: null, velocity: [0, 0, 0], confidence: .41, alpha: .6,
   sigma_m: 1.2, age_s: .44, cameras: [2], coasting: true, moving: false, remembered: false, screened: true},
  {id: 9, label: 3, east_m: 30.5, up_m: 14.2, south_m: 171.3, heading_deg: 359.9, velocity: [-11.4, 1.2, 6.8], confidence: .5, alpha: .8,
   sigma_m: 3.1, age_s: 0, cameras: [4], coasting: false, moving: true, remembered: false, screened: false},
];

test('a message is a 28 byte header and 20 bytes an object, and reads back as it was written', () => {
  const bytes = encodeRecognition(4321, pose, objects);
  assert.equal(bytes.byteLength, HEADER_BYTES + 3 * OBJECT_BYTES);
  assert.equal(bytes.byteLength, 88);
  const read = decodeRecognition(bytes);
  assert.equal(read.sequence, 4321);
  for (const [key, step] of [['time_s', .001], ['north_m', .01], ['east_m', .01], ['height_m', .02], ['heading_deg', .01], ['pitch_deg', .01], ['roll_deg', .01]]) {
    assert.ok(Math.abs(read.pose[key] - pose[key]) <= step / 2 + 1e-9, `${key} ${read.pose[key]}`);
  }
  for (const [i, row] of objects.entries()) {
    const back = read.objects[i];
    assert.equal(back.id, row.id);
    assert.equal(back.label, row.label);
    // Where it is: to 2 cm across the ground from the aircraft, 1 cm up.
    assert.ok(Math.abs(back.east_m - row.east_m) <= .021 && Math.abs(back.south_m - row.south_m) <= .021 && Math.abs(back.up_m - row.up_m) <= .006, `object ${i}`);
    if (row.heading_deg == null) assert.equal(back.heading_deg, null);
    else assert.ok(Math.abs(((back.heading_deg - row.heading_deg + 540) % 360) - 180) <= .71, 'a heading to 1.4 degrees');
    for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(back.velocity[axis] - row.velocity[axis]) <= .101, 'a velocity to 0.2 m/s');
    assert.ok(Math.abs(back.confidence - row.confidence) < .003 && Math.abs(back.alpha - row.alpha) < .003);
    assert.ok(Math.abs(back.sigma_m - row.sigma_m) <= .026 && Math.abs(back.age_s - row.age_s) <= .011);
    assert.deepEqual(back.cameras, row.cameras);
    assert.deepEqual([back.coasting, back.moving, back.remembered, back.screened], [row.coasting, row.moving, row.remembered, row.screened]);
  }
});

test('a message of another version or cut short is refused', () => {
  const bytes = encodeRecognition(1, pose, objects);
  assert.throws(() => decodeRecognition(bytes.subarray(0, bytes.byteLength - 1)), /cut short/);
  const other = bytes.slice();
  other[0] = 9;
  assert.throws(() => decodeRecognition(other), /Unknown recognition message/);
  assert.equal(decodeRecognition(encodeRecognition(2, pose, [])).objects.length, 0);
});

test('the meter says the bytes a second of the messages and of the pictures they stand for', () => {
  const meter = new LinkMeter(2);
  assert.equal(meter.read(), null);
  // 25 messages a second of 70 objects, beside six 448 x 448 pictures an exposure as raw colour.
  const message = HEADER_BYTES + 70 * OBJECT_BYTES, pictures = 6 * 448 * 448 * 3;
  for (let i = 0; i <= 75; i++) meter.add(10 + i * .04, message, 70, pictures);
  const said = meter.read();
  assert.ok(Math.abs(said.messages_hz - 25) < .01);
  assert.ok(Math.abs(said.bytes_per_s - 25 * message) < 1, `${said.bytes_per_s}`);
  assert.equal(Math.round(said.objects), 70);
  assert.ok(Math.abs(said.picture_bytes_per_s / said.bytes_per_s - pictures / message) < 1e-6, 'the saving is the ratio of the two');
  // A flight begun again starts the count again.
  meter.add(0, message, 70, pictures);
  assert.equal(meter.read(), null);
});

test('only the objects whose guess no longer stands are sent again, and the other end carries the rest on', async () => {
  const {RecognitionReceiver, RecognitionSender} = await import('../../../../communication/browser/drone_perception_link.js');
  const sender = new RecognitionSender(), receiver = new RecognitionReceiver();
  // A bus driving steadily north-east, a walker who stops after two seconds, a parked car, and a bird that leaves.
  const scene = time => [
    {id: 1, label: 12, east_m: 20 + 3 * time, up_m: 1.6, south_m: 40 - 3 * time, heading_deg: 45, velocity: [3, 0, -3], confidence: .9, alpha: 1, sigma_m: .3, age_s: 0, cameras: [0], moving: true},
    {id: 2, label: 1, east_m: 5 + (time < 2 ? 1.2 * time : 2.4), up_m: .85, south_m: 12, heading_deg: 90, velocity: time < 2 ? [1.2, 0, 0] : [0, 0, 0], confidence: .8, alpha: 1, sigma_m: .2, age_s: 0, cameras: [2], moving: time < 2},
    {id: 3, label: 2, east_m: -8, up_m: .7, south_m: 22, heading_deg: 180, velocity: [0, 0, 0], confidence: .95, alpha: 1, sigma_m: .2, age_s: 0, cameras: [3], moving: false},
    ...(time < 3 ? [{id: 4, label: 3, east_m: 2 * time, up_m: 12, south_m: 30, heading_deg: 90, velocity: [2, 0, 0], confidence: .5, alpha: .8, sigma_m: 2, age_s: 0, cameras: [4], moving: true}] : []),
  ];
  let bytes = 0, full = 0, sent = 0, worst = 0;
  const counts = [];
  for (let i = 0; i <= 125; i++) {
    const time = i * .04, truth = scene(time), ego = {time_s: time, north_m: 0, east_m: 0, height_m: 7, heading_deg: 0, pitch_deg: 0, roll_deg: 0};
    const message = sender.pack(i, ego, truth), read = receiver.read(message);
    bytes += message.byteLength; full += HEADER_BYTES + OBJECT_BYTES * truth.length; sent += read.sent; counts.push(read.sent);
    assert.equal(read.objects.length, truth.length, `at ${time.toFixed(2)} s every followed object is on the map`);
    for (const object of truth) {
      const shown = read.objects.find(row => row.id === object.id);
      worst = Math.max(worst, Math.hypot(shown.east_m - object.east_m, shown.south_m - object.south_m));
    }
  }
  assert.equal(counts[0], 4, 'the first message carries them all');
  assert.ok(worst <= .35 + .03, `the map stands within the tolerance of the truth (${worst.toFixed(2)} m)`);
  assert.ok(sent < 4 + 40, `${sent} object messages in five seconds instead of ${4 * 126 - 50}`);
  assert.ok(bytes < full / 2, `${bytes} bytes against ${full} with every object in every message`);
  // The bird that left is taken off, and a flight begun again starts afresh.
  assert.equal(receiver.objects.has(4), false);
  const again = receiver.read(sender.pack(0, {time_s: 0, north_m: 0, east_m: 0, height_m: 7, heading_deg: 0}, scene(0).slice(0, 1)));
  assert.equal(again.objects.length, 1);
});

test('what does not change the operator\'s picture is not sent again', async () => {
  // 2026-12-12: of some 220 objects sent a second, 62 were states flickering (one exposure missed, hidden behind
  // traffic) and 48 a share shown or a sureness wavering; none of them changes what the map draws.
  const {RecognitionReceiver, RecognitionSender} = await import('../../../../communication/browser/drone_perception_link.js');
  const sender = new RecognitionSender(), receiver = new RecognitionReceiver();
  const walker = {id: 5, label: 1, east_m: 3, up_m: .85, south_m: 9, heading_deg: null, velocity: [0, 0, 0], confidence: .8, alpha: 1,
    sigma_m: .2, age_s: 0, cameras: [1], moving: false, tolerance_m: .4};
  const ego = time => ({time_s: time, north_m: 0, east_m: 0, height_m: 7, heading_deg: 0});
  const sent = (time, object) => receiver.read(sender.pack(0, ego(time), [object])).sent;
  assert.equal(sent(0, walker), 1);
  assert.equal(sent(.04, {...walker, confidence: .3, screened: true, cameras: [1, 2]}), 0, 'less sure, behind traffic, seen by another lens');
  assert.equal(sent(.08, {...walker, alpha: .85}), 0, 'a shade fainter and still plain');
  assert.equal(sent(.12, {...walker, east_m: 3.35}), 0, 'within the tolerance of its kind');
  assert.equal(sent(.16, {...walker, east_m: 3.9, sigma_m: 1.2}), 0, 'within what the aircraft itself is unsure of');
  assert.equal(sent(.2, {...walker, east_m: 3.5}), 1, 'past its tolerance');
  assert.equal(sent(.24, {...walker, east_m: 3.5, alpha: .6}), 1, 'from plain to faint');
  assert.equal(sent(.28, {...walker, east_m: 3.5, alpha: .6, moving: true, velocity: [.2, 0, 0]}), 0, 'called moving at a crawl');
  assert.equal(sent(.32, {...walker, east_m: 3.5, alpha: .6, moving: true, velocity: [1.3, 0, 0]}), 1, 'it has set off');
  assert.deepEqual(Object.keys(sender.reasons).sort(), ['drift/1', 'fade/1', 'moving/1', 'new/1']);
});

test('an object sent again is carried on with the velocity it has kept since it was last sent', async () => {
  // A walker going 1.2 m/s whom the tracker, unsure, reports at half that: guessed with the tracker's figure it
  // fell behind every two thirds of a second.
  const {RecognitionReceiver, RecognitionSender} = await import('../../../../communication/browser/drone_perception_link.js');
  const sender = new RecognitionSender(), receiver = new RecognitionReceiver();
  let sent = 0, worst = 0;
  for (let i = 0; i <= 250; i++) {
    const time = i * .04, truth = {id: 1, label: 1, east_m: 1.2 * time, up_m: .85, south_m: 5, heading_deg: 90, velocity: [.6, 0, 0], confidence: .8,
      alpha: 1, sigma_m: .2, age_s: 0, cameras: [0], moving: true, tolerance_m: .4};
    const read = receiver.read(sender.pack(i, {time_s: time, north_m: 0, east_m: 0, height_m: 7, heading_deg: 0}, [truth]));
    sent += read.sent;
    worst = Math.max(worst, Math.abs(read.objects[0].east_m - truth.east_m));
  }
  assert.ok(sent <= 9, `${sent} times in ten seconds (15 with the tracker's own velocity)`);
  assert.ok(worst <= .4 + .05, `within its tolerance throughout (${worst.toFixed(2)} m)`);
  assert.ok(Math.abs(receiver.objects.get(1).velocity[0] - 1.2) < .11, 'the velocity it is carried on with is the one it kept');
});

test('a message that never arrives is seen by its number, and what it said mends by itself', async () => {
  const {RecognitionReceiver, RecognitionSender, REFRESH_S} = await import('../../../../communication/browser/drone_perception_link.js');
  const still = id => ({id, label: 2, east_m: 10 * id, up_m: .7, south_m: 5, heading_deg: 90, velocity: [0, 0, 0], confidence: 1, alpha: 1,
    sigma_m: .2, age_s: 0, cameras: [0], coasting: false, moving: false, remembered: false, screened: false});
  const sender = new RecognitionSender(), receiver = new RecognitionReceiver();
  const at = time => ({...pose, time_s: time});
  let number = 0, lost = [];
  // Twenty messages a second; those whose number is in `lost` never arrive.
  const fly = (from, to, objects) => {
    let last = null;
    for (let step = Math.round(from * 20); step < Math.round(to * 20); step++) {
      const message = sender.pack(number, at(step / 20), objects(step / 20));
      if (!lost.includes(number)) last = receiver.read(message);
      number++;
    }
    return last;
  };
  assert.deepEqual(fly(0, 1, () => [still(1), still(2)]).objects.map(o => o.id), [1, 2]);
  assert.equal(receiver.lost, 0);
  // The message that takes object 2 off is lost: the other end keeps it, sees the gap, and lets it go by itself.
  lost = [number];
  const after = fly(1, 1.1, () => [still(1)]);
  assert.deepEqual([after.missed, receiver.lost, after.objects.map(o => o.id)], [1, 1, [1, 2]]);
  assert.deepEqual(fly(1.1, 2 * REFRESH_S + .4, () => [still(1)]).objects.map(o => o.id), [1, 2], 'not yet: a refresh may only be late');
  assert.deepEqual(fly(2 * REFRESH_S + .4, 2 * REFRESH_S + .7, () => [still(1)]).objects.map(o => o.id), [1], 'two refreshes and a little');
  // A new object whose first message is lost is there with its refresh.
  lost = [number];
  const begun = 2 * REFRESH_S + .7;
  assert.deepEqual(fly(begun, begun + 1, () => [still(1), still(3)]).objects.map(o => o.id), [1]);
  assert.deepEqual(fly(begun + 1, begun + REFRESH_S + .1, () => [still(1), still(3)]).objects.map(o => o.id).sort(), [1, 3]);
  // Asked to start afresh, the aircraft says everything in its next message.
  lost = [number, number + 1];
  const gap = fly(begun + REFRESH_S + .1, begun + REFRESH_S + .3, () => [still(1), still(4)]);
  assert.deepEqual([receiver.lost, gap.objects.map(o => o.id).sort()], [4, [1, 3]], 'object 3 was taken off and 4 said in the two lost messages');
  sender.restart();
  const mended = fly(begun + REFRESH_S + .3, begun + REFRESH_S + .35, () => [still(1), still(4)]);
  assert.deepEqual([mended.missed, mended.sent, mended.objects.map(o => o.id).sort()], [0, 2, [1, 4]]);
  // Between messages the other end carries what it holds on by itself.
  const moving = new RecognitionReceiver();
  moving.read(new RecognitionSender().pack(0, at(30), [{...still(7), velocity: [2, 0, 0], moving: true}]));
  assert.ok(Math.abs(moving.at(30.5)[0].east_m - (70 + 1)) < .03);
  // A flight begun again counts its messages anew: not a gap.
  const again = new RecognitionSender(), other = new RecognitionReceiver();
  other.read(again.pack(40, at(50), [still(1)]));
  assert.equal(other.read(again.pack(3, at(2), [still(1)])).missed, 0);
});

test('the aircraft\'s intent (its forecast) rides with a message when a newer one is in hand, a few times a second', async () => {
  // 2026-12-12 evening: the operator's map draws the aircraft's path ahead from what crosses the link like everything
  // else; until then the forecast reached it beside the link.
  const {RecognitionReceiver, RecognitionSender, INTENT_HEADER_BYTES, INTENT_POINT_BYTES} =
    await import('../../../../communication/browser/drone_perception_link.js');
  const sender = new RecognitionSender(), receiver = new RecognitionReceiver();
  const at = time => ({...pose, time_s: time});
  // Made at 12.40 s from 7.2 m: 6 m/s north, climbing 0.2 m/s, a point every quarter second for five seconds.
  const forecast = (made, hazard) => ({time_s: made, interval_s: .25, altitude_m: 7.2,
    points: Array.from({length: 20}, (_, i) => [pose.north_m + 1.5 * (i + 1), pose.east_m, 7.2 + .05 * (i + 1), 0]),
    ...(hazard ? {hazard: {seconds: hazard, obstacle: '공학관'}} : {})});
  const plain = sender.pack(1, at(12.48), [], null).byteLength;
  const first = sender.pack(2, at(12.52), [], forecast(12.40, 3.2));
  assert.equal(first.byteLength - plain, INTENT_HEADER_BYTES + 10 * INTENT_POINT_BYTES, 'every second point: ten over five seconds, 67 bytes');
  const read = receiver.read(first).intent;
  assert.ok(Math.abs(read.time_s - 12.40) < .0011 && Math.abs(read.interval_s - .5) < 1e-9 && Math.abs(read.altitude_m - 7.2) < .03);
  read.points.forEach(([north, east, height], i) => {
    assert.ok(Math.abs(north - (pose.north_m + 3 * (i + 1))) < .04 && Math.abs(east - pose.east_m) < .04 && Math.abs(height - (7.2 + .1 * (i + 1))) < .04,
      `point ${i}`);
  });
  assert.deepEqual(read.hazard, {seconds: 3.2}, 'and how soon it would strike a building');
  // The same forecast, or a newer one within a quarter second: not sent again; the other end keeps the last.
  assert.equal(sender.pack(3, at(12.56), [], forecast(12.40)).byteLength, plain);
  assert.equal(sender.pack(4, at(12.60), [], forecast(12.50)).byteLength, plain);
  assert.equal(receiver.read(sender.pack(5, at(12.64), [], forecast(12.50))).intent.time_s, read.time_s);
  const later = receiver.read(sender.pack(6, at(12.80), [], forecast(12.70)));
  assert.ok(Math.abs(later.intent.time_s - 12.70) < .0011 && !later.intent.hazard, 'a newer one a quarter second on, clear of buildings');
  // Asked to start afresh, the next message says it again.
  sender.restart();
  assert.ok(sender.pack(7, at(12.84), [], forecast(12.70)).byteLength > plain);
});
