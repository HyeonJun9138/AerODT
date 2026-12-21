import {joinCameraBands} from './jpeg_camera_bands.js';

export class CameraJpeg {
  constructor() {
    this.workers = [];
    this.pending = new Set();
    this.tail = Promise.resolve();
  }

  encodeBand(worker, bitmap, quality) {
    return new Promise((resolve, reject) => {
      this.pending.add(reject);
      worker.onmessage = ({data}) => {
        this.pending.delete(reject);
        if (data.error) reject(Error(data.error));
        else resolve(new Uint8Array(data.bytes.buffer, data.bytes.byteOffset, data.bytes.byteLength));
      };
      worker.onerror = event => {
        event.preventDefault();
        this.pending.delete(reject);
        reject(Error(event.message));
      };
      try {
        worker.postMessage({bitmap, quality}, [bitmap]);
      } catch (error) {
        bitmap.close(); this.pending.delete(reject); reject(error);
      }
    });
  }

  encode(canvas, budget, qualities) {
    if (this.closed) return Promise.reject(Error('Camera closed'));
    const count = navigator.hardwareConcurrency >= 8 ? 8 : 4;
    // Freeze the exposure immediately. The next physical pose can now use the
    // sensor framebuffer while these workers finish the preceding photograph.
    const workerPath = !this.disabled && canvas.width >= 2048 && canvas.height % (16 * count) === 0 &&
      typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function';
    if (!workerPath) return this.bitmapJpeg(canvas, budget, qualities);
    const previous = this.tail;
    const frozen = createImageBitmap(canvas);
    const work = Promise.all([previous, frozen]).then(async ([, exposure]) => {
      try {
        if (this.closed) throw Error('Camera closed');
        if (!this.disabled) {
          try {
            const jpeg = await this.parallelJpeg(exposure, count, budget, qualities);
            if (jpeg) return jpeg;
          } catch (error) {
            if (this.closed) throw error;
            this.disabled = true;
            this.stopWorkers();
          }
        }
        return this.bitmapJpeg(exposure, budget, qualities);
      } finally {
        exposure.close();
      }
    });
    // A rejected snapshot cannot release a worker still encoding an earlier exposure.
    this.tail = Promise.allSettled([previous, work]).then(() => {});
    return work;
  }

  async parallelJpeg(exposure, count, budget, qualities) {
    while (this.workers.length < count) this.workers.push(new Worker(new URL('./camera_jpeg_worker.js', import.meta.url)));
    const {width, height} = exposure, rows = height / count;
    for (const quality of qualities) {
      const bands = await Promise.all(this.workers.map(async (worker, i) => {
        const bitmap = await createImageBitmap(exposure, 0, i * rows, width, rows);
        if (!this.workers.includes(worker)) { bitmap.close(); throw Error('Camera worker closed'); }
        return this.encodeBand(worker, bitmap, Math.round(quality * 100));
      }));
      const jpeg = joinCameraBands(bands, width, height, true);
      if (jpeg.byteLength <= budget) return jpeg;
    }
  }

  bitmapJpeg(exposure, budget, qualities) {
    const copy = document.createElement('canvas');
    copy.width = exposure.width;
    copy.height = exposure.height;
    copy.getContext('2d', {alpha: false}).drawImage(exposure, 0, 0);
    return this.canvasJpeg(copy, budget, qualities);
  }

  async canvasJpeg(canvas,budget,qualities) {
    for (const quality of qualities) {
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg && jpeg.size <= budget) return jpeg;
    }
    throw Error('Camera exposure exceeds the packet budget');
  }

  stopWorkers() {
    for (const worker of this.workers) worker.terminate();
    this.workers.length = 0;
    for (const reject of this.pending) reject(Error('Camera worker stopped'));
    this.pending.clear();
  }
  dispose() { this.closed = true; this.stopWorkers(); }
}
