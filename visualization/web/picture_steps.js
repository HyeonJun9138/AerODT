// What moves by itself is set where a picture begins.
//
// A flight that is played back and one that is flown by hand set their aircraft from a loop of their own, and that loop came
// round after the map had drawn. The aircraft then stood in the next picture where it had been when the last one was done: a
// picture late, and its step as long as the drawing of the picture before had taken. Measured on the map at 8x (2026-12-30):
// 14 to 19 m from one picture to the next where 16.7 m were flown. A step asked for here runs once, where the next picture
// begins and with the camera at rest on its goal (globe.js initializeFrame), and is told the time that picture shows
// (frame_clock.js). Everything in one picture then stands at one time.
//
// A map that is covered or put away begins no pictures. After `patience` ms without one the display's own frames take over.
export class PictureSteps {
  constructor({view = globalThis, patience = 200} = {}) {
    Object.assign(this, {view, patience});
    this.waiting = new Map(); this.last = 0; this.begun = -Infinity; this.frame = null;
  }
  // As requestAnimationFrame and cancelAnimationFrame: `step(time)` runs once.
  request(step) {
    this.waiting.set(++this.last, step);
    this.watch();
    return this.last;
  }
  cancel(id) {this.waiting.delete(id);}
  // The map begins a picture that shows the time `shown`.
  begin(shown) {
    this.begun = this.view.performance.now();
    this.run(shown);
  }
  run(time) {
    if (!this.waiting.size) return;
    const steps = [...this.waiting.values()];
    this.waiting.clear();
    // One that fails is told about like any other, and takes neither the others nor the picture with it.
    for (const step of steps) try {step(time);} catch (error) {this.view.setTimeout(() => {throw error;}, 0);}
  }
  watch() {
    this.frame ??= this.view.requestAnimationFrame(at => {
      this.frame = null;
      if (this.view.performance.now() - this.begun > this.patience) this.run(at);
      if (this.waiting.size) this.watch();
    });
  }
}
