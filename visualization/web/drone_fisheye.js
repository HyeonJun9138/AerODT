// Each quadrant is photographed at the lens centre through a tilted square frustum.
// Local optical coordinates are screen-right, image-up and optical-axis.
const tilt = 55 * Math.PI / 180;
export const SUBVIEW_FOV = 120;
export const FISHEYE_QUADRANTS = Object.freeze([0, 1, 2, 3].map(i => {
  const x = i % 2, y = Math.floor(i / 2);
  const ax = (2 * x - 1) * Math.SQRT1_2, ay = (2 * y - 1) * Math.SQRT1_2;
  return {x, y, axis: [ax, ay],
    direction: [Math.sin(tilt) * ax, Math.sin(tilt) * ay, Math.cos(tilt)],
    up: [-ay, ax, 0], right: [Math.cos(tilt) * ax, Math.cos(tilt) * ay, -Math.sin(tilt)]};
}));

const vertex = `
attribute vec2 position;
varying vec2 uv;
void main() {
  uv = .5 * position + .5;
  gl_Position = vec4(position, 0., 1.);
}`;
const fragment = `
precision highp float;
varying vec2 uv;
uniform sampler2D image;
uniform vec2 quadrant;
uniform vec3 axis, imageUp, imageRight;
uniform bool rectilinear;
uniform float halfAngle, tanHalfSubview;
void main() {
  if(rectilinear){gl_FragColor=texture2D(image,uv);return;}
  vec2 disk = uv + quadrant - 1.;
  float radius = length(disk);
  if (radius > 1.) {gl_FragColor = vec4(0., 0., 0., 1.); return;}
  float theta = radius * halfAngle;
  vec3 ray = vec3(disk * (sin(theta) / max(radius, .000001)), cos(theta));
  vec2 source = .5 + .5 * vec2(dot(ray,imageRight), dot(ray,imageUp)) / (dot(ray,axis) * tanHalfSubview);
  gl_FragColor = texture2D(image, source);
}`;

export class FisheyeAtlas {
  constructor(canvas, spec) {
    const gl = this.gl = canvas.getContext('webgl', {alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true});
    if (!gl) throw new Error('WebGL is required for fisheye capture');
    const program = this.program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    for (const flag of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, flag, gl.LINEAR);
    for (const flag of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, flag, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const uniform = name => gl.getUniformLocation(program, name);
    this.quadrant = uniform('quadrant');
    this.axis = uniform('axis');
    this.up = uniform('imageUp');
    this.right = uniform('imageRight');
    this.rectilinear = uniform('rectilinear');
    this.rows = canvas.height/spec.height_px;
    gl.uniform1f(uniform('halfAngle'), spec.hfov_deg * Math.PI / 360);
    gl.uniform1f(uniform('tanHalfSubview'), Math.tan(SUBVIEW_FOV * Math.PI / 360));
    this.size = spec.width_px / 2;
  }

  draw(source, tile, q) {
    const {gl, size} = this;
    const x=2*(tile%2)*size,y=2*(this.rows-1-Math.floor(tile/2))*size;
    gl.uniform1i(this.rectilinear,q?0:1);
    if(q){
      gl.viewport(x+q.x*size,y+q.y*size,size,size);
      gl.uniform2f(this.quadrant,q.x,q.y);
      gl.uniform3fv(this.axis,q.direction);gl.uniform3fv(this.up,q.up);gl.uniform3fv(this.right,q.right);
    }else gl.viewport(x,y,2*size,2*size);
    if (this.sourceWidth !== source.width || this.sourceHeight !== source.height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, source.width, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.sourceWidth = source.width;
      this.sourceHeight = source.height;
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy() {
    const {gl} = this;
    gl.deleteTexture(this.texture);
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
