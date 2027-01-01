const size = 64;
const green = 180;

/** Firefox turns RGB frames into BT.601 and then calls them BT.709, which shifts every color. */
async function mislabels(): Promise<boolean> {
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = `rgb(0 ${green} 0)`;
  context.fillRect(0, 0, size, size);
  const config = { codec: 'avc1.42001f', width: size, height: size, bitrate: 1e6 };
  if (!(await VideoEncoder.isConfigSupported(config)).supported) return false;
  const error = () => {};
  const decoder = new VideoDecoder({
    output: (frame) => {
      context.drawImage(frame, 0, 0);
      frame.close();
    },
    error,
  });
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig) decoder.configure(meta.decoderConfig);
      decoder.decode(chunk);
    },
    error,
  });
  try {
    encoder.configure(config);
    const frame = new VideoFrame(canvas, { timestamp: 0 });
    encoder.encode(frame, { keyFrame: true });
    frame.close();
    await encoder.flush();
    await decoder.flush();
    return Math.abs(context.getImageData(size / 2, size / 2, 1, 1).data[1]! - green) > 12;
  } catch {
    // An encoder that cannot do this reports it again when a video needs it.
    return false;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    if (decoder.state !== 'closed') decoder.close();
  }
}

const vertex = `#version 300 es
void main() {
  gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0);
}`;

// Every output pixel holds four bytes: brightness in the upper part, color in pairs below it.
const fragment = `#version 300 es
precision highp float;
uniform sampler2D picture;
out vec4 bytes;
const vec3 y = vec3(0.2126, 0.7152, 0.0722);
float luma(ivec2 at) {
  return (16.0 + 219.0 * dot(texelFetch(picture, at, 0).rgb, y)) / 255.0;
}
vec2 chroma(ivec2 at) {
  vec3 c = textureLod(picture, vec2(at + 1) / vec2(textureSize(picture, 0)), 0.0).rgb;
  float l = dot(c, y);
  return (128.0 + 224.0 * vec2((c.b - l) / 1.8556, (c.r - l) / 1.5748)) / 255.0;
}
void main() {
  ivec2 size = textureSize(picture, 0);
  ivec2 at = ivec2(int(gl_FragCoord.x) * 4, int(gl_FragCoord.y));
  if (at.y < size.y) {
    int last = size.x - 1;
    bytes = vec4(luma(at), luma(ivec2(min(at.x + 1, last), at.y)), luma(ivec2(min(at.x + 2, last), at.y)), luma(ivec2(min(at.x + 3, last), at.y)));
  } else {
    at.y = (at.y - size.y) * 2;
    bytes = vec4(chroma(at), chroma(ivec2(at.x + 2, at.y)));
  }
}`;

/** Turns frames into BT.709 on the graphics card. */
function converter(width: number, height: number) {
  const columns = Math.ceil(width / 4);
  const rows = height * 1.5;
  const gl = new OffscreenCanvas(columns, rows).getContext('webgl2', { antialias: false, depth: false });
  if (!gl) return undefined;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
  for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
  gl.viewport(0, 0, columns, rows);
  const stride = columns * 4;
  const pixels = new Uint8Array(stride * rows);
  return {
    convert(frame: VideoFrame) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, columns, rows, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (gl.isContextLost()) throw new Error('The graphics card stopped');
      // Firefox ignores a layout with gaps between the rows.
      if (stride > width) for (let row = 1; row < rows; row++) pixels.copyWithin(row * width, row * stride, row * stride + width);
      return new VideoFrame(pixels, {
        format: 'NV12',
        codedWidth: width,
        codedHeight: height,
        timestamp: frame.timestamp,
        duration: frame.duration ?? undefined,
        colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
      });
    },
    close: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}

/** Gives the browser's encoder frames it cannot get wrong, where it needs that. */
export async function correctColors(): Promise<void> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined' || !(await mislabels())) return;
  globalThis.VideoEncoder = class extends VideoEncoder {
    #converter: ReturnType<typeof converter>;

    override encode(frame: VideoFrame, options?: VideoEncoderEncodeOptions) {
      const { displayWidth: width, displayHeight: height } = frame;
      const right = /^(I4|NV)/.test(frame.format ?? '') && frame.colorSpace.matrix === 'bt709';
      if (right || width % 2 || height % 2 || !(this.#converter ??= converter(width, height))) return super.encode(frame, options);
      const converted = this.#converter.convert(frame);
      super.encode(converted, options);
      converted.close();
    }

    override close() {
      this.#converter?.close();
      super.close();
    }
  };
}
