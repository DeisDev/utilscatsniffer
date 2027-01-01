/**
 * The encoder that comes with the site. Browsers run their own ones one after the other, and
 * many have none or only a few bit rates, while several of these share the work.
 */
export async function loadAac() {
  const [media, { registerAacEncoder }] = await Promise.all([import('mediabunny'), import('@mediabunny/aac-encoder')]);
  registerAacEncoder();
  return media;
}

/** Samples per frame, and frames per piece. */
const frame = 1024;
const pieceFrames = 860;
/** Samples of silence the encoder puts first. */
export const aacDelay = frame;
/** Frames before a piece that the encoder needs to settle. */
const leadFrames = 48;
/** Frames after it. The next piece takes over at one of the first ones, and the encoder holds back the last ones. */
const tailFrames = 24;
const seamFrames = 16;
export const aacPiece = { keep: pieceFrames * frame, lead: leadFrames * frame, tail: tailFrames * frame };

interface Piece {
  data: Uint8Array<ArrayBuffer>;
  sizes: Uint32Array<ArrayBuffer>;
  codec: string;
  description: Uint8Array<ArrayBuffer>;
}

async function start(rate: number, channels: number, bitrate: number) {
  const { AudioSample, AudioSampleSource, Mp4OutputFormat, NullTarget, Output, Quality } = await loadAac();
  let packets: Uint8Array[] = [];
  /** Frames given to the encoder so far. */
  let given = 0;
  /** Packets of the piece before that are still to come. */
  let late = 0;
  let config: AudioDecoderConfig | undefined;
  let onPacket = () => {};
  const sound = new AudioSampleSource({
    codec: 'aac',
    quality: new Quality({ bitrate }),
    onEncodedPacket(packet, meta) {
      config ??= meta?.decoderConfig;
      if (late) return void late--;
      packets.push(packet.data);
      onPacket();
    },
  });
  const output = new Output({ format: new Mp4OutputFormat(), target: new NullTarget() });
  output.addAudioTrack(sound);
  await output.start();
  return {
    settings: `${rate} ${channels} ${bitrate}`,
    config: () => config!,
    /** Without overlap, all pieces go through one encoder, and it gives the packets it has so far. */
    async add(samples: Float32Array[], last: boolean, overlap: boolean): Promise<Uint8Array[]> {
      if (overlap) packets = [];
      const length = samples[0]!.length;
      for (let from = 0; from < length; from += 64 * frame) {
        const size = Math.min(64 * frame, length - from);
        const data = new Float32Array(size * channels);
        samples.forEach((plane, i) => data.set(plane.subarray(from, from + size), i * size));
        using sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: channels, sampleRate: rate, timestamp: (given * frame + from) / rate });
        await sound.add(sample);
      }
      if (last) {
        await output.finalize();
        return packets;
      }
      const frames = length / frame;
      given += frames;
      if (!overlap) {
        const ready = packets;
        packets = [];
        return ready;
      }
      const wanted = frames - tailFrames + seamFrames;
      if (packets.length < wanted) await new Promise<void>((resolve) => (onPacket = () => packets.length >= wanted && resolve()));
      late = frames - packets.length;
      return packets.slice(0, wanted);
    },
    close: () => void output.cancel().catch(() => {}),
  };
}

/** Goes from piece to piece, because every encoder is a worker with memory of its own. */
let encoder: Awaited<ReturnType<typeof start>> | undefined;

export async function encodeAacPiece(samples: Float32Array[], rate: number, bitrate: number, first: boolean, last: boolean, overlap: boolean): Promise<Piece> {
  if (first || encoder?.settings !== `${rate} ${samples.length} ${bitrate}`) {
    encoder?.close();
    encoder = undefined;
  }
  const current = (encoder ??= await start(rate, samples.length, bitrate));
  const made = await current.add(samples, last, overlap);
  if (last) encoder = undefined;
  const data = new Uint8Array(made.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const bytes of made) {
    data.set(bytes, at);
    at += bytes.length;
  }
  const { codec, description } = current.config();
  return { data, sizes: Uint32Array.from(made, ({ length }) => length), codec, description: (description as Uint8Array<ArrayBuffer>).slice() };
}

export function packetsOf({ data, sizes }: Piece): Uint8Array[] {
  let at = 0;
  return Array.from(sizes, (size) => data.subarray(at, (at += size)));
}

/** The shape of the window of a frame, which has to match that of the frames next to it. */
function windowOf(packet: Uint8Array): number | undefined {
  const bits = (packet[0]! << 24) | (packet[1]! << 16) | (packet[2]! << 8) | packet[3]!;
  const at = (from: number, count: number) => (bits >>> (32 - from - count)) & ((1 << count) - 1);
  const element = at(0, 3);
  // One channel, or two that share their window.
  if (element === 0) return at(16, 3);
  if (element === 1 && at(7, 1)) return at(9, 3);
  return undefined;
}

/** Puts the frames of all pieces in a row, or throws when two pieces do not fit together. */
export function* joinAac(pieces: Piece[]): Generator<Uint8Array> {
  let from = 0;
  for (const [i, piece] of pieces.entries()) {
    const packets = packetsOf(piece);
    const next = pieces[i + 1];
    if (!next) return yield* packets.slice(from);
    const first = i ? leadFrames : 0;
    const following = packetsOf(next);
    // The frames around the end of a piece exist twice. Both have to agree on one of them.
    const shared = Array.from({ length: seamFrames }, (_, n) => n).find((n) => {
      const window = windowOf(packets[first + pieceFrames + n]!);
      return window !== undefined && window === windowOf(following[leadFrames + n]!);
    });
    if (shared === undefined) throw new Error('pieces do not fit');
    yield* packets.slice(from, first + pieceFrames + shared);
    from = leadFrames + shared;
  }
}
