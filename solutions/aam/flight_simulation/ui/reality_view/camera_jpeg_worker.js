// Each worker owns its compressor and one horizontal band of the sensor atlas.
const codec = '/api/v1/drone/camera-jpeg/1.2.8/dist/';
let encoder, canvas, context, frameInfo;

self.onmessage = async ({data:{bitmap, quality}}) => {
  try {
    if (!encoder) {
      const base = new URL(codec, self.location.href);
      importScripts(new URL('libjpegturbowasm.js', base).href);
      const lib = await libjpegturbowasm({locateFile:name => new URL(name, base).href});
      encoder = new lib.JPEGEncoder();
      encoder.setProgressive(0);
      encoder.setSubSampling(2); // 4:2:0, as in the camera's existing JPEGs
    }
    if (!canvas || canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
      canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      context = canvas.getContext('2d', {alpha:false, willReadFrequently:true});
      frameInfo = {width:canvas.width, height:canvas.height, bitsPerSample:8, componentCount:3, isSigned:false};
    }
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = encoder.getDecodedBuffer(frameInfo);
    for (let src = 0, dst = 0; src < rgba.length; src += 4) {
      rgb[dst++] = rgba[src]; rgb[dst++] = rgba[src + 1]; rgb[dst++] = rgba[src + 2];
    }
    encoder.setQuality(quality);
    encoder.encode();
    const bytes = encoder.getEncodedBuffer();
    self.postMessage({bytes}, [bytes.buffer]);
  } catch (error) {
    self.postMessage({error:String(error)});
  } finally {
    bitmap.close();
  }
};
