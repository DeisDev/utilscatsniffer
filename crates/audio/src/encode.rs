use ogg::writing::{PacketWriteEndInfo, PacketWriter};

use crate::{
    Result,
    flac::{BLOCK, Frames, Info},
    opus::OpusEncoder,
    process::Block,
    text,
};

/// Samples per channel handed out at once when FLAC is encoded elsewhere.
const FLAC_CHUNK: usize = BLOCK * 64;
/// 20 ms at 48 kHz.
const OPUS_FRAME: usize = 960;
/// Packets per chunk when Opus is encoded elsewhere.
const OPUS_CHUNK: usize = 1000;
/// Packets an encoder needs until it sounds the same as one that was running all along.
const OPUS_LEAD: usize = 100;
const SERIAL: u32 = 0x4341_5453;

#[derive(Clone, Copy, PartialEq)]
enum Sample {
    U8,
    Int { bits: u32, big_endian: bool },
    F32,
}

enum Kind {
    Wav(Sample),
    Aiff(Sample),
    Flac(Box<Flac>),
    Opus(Box<Opus>),
}

/// Turns blocks of samples into file bytes. The header comes last because it
/// states the final length.
pub struct Encoder {
    kind: Kind,
    rate: u32,
    channels: usize,
    dither: Option<Dither>,
    data_bytes: u64,
    frames: u64,
    pub finished: bool,
}

struct Flac {
    info: Info,
    frames: Frames,
    waiting: Vec<i32>,
    bits: u32,
    /// Hands out the samples, so `flac_chunk` can encode them side by side.
    split: bool,
}

struct Opus {
    encoder: OpusEncoder,
    writer: PacketWriter<'static, Vec<u8>>,
    waiting: Vec<f32>,
    position: u64,
    /// Hands out the samples, so `opus_chunk` can encode them side by side.
    split: bool,
    /// Last samples of the chunk before.
    before: Vec<f32>,
}

impl Encoder {
    pub fn new(
        format: &str,
        rate: u32,
        channels: usize,
        bitrate: u32,
        dither: bool,
        exact_bits: u32,
    ) -> Result<Encoder> {
        let (container, sample) = format.split_once('-').unwrap_or((format, ""));
        let int = |bits, big_endian| Sample::Int { bits, big_endian };
        let kind = match (container, sample) {
            ("wav", "u8") => Kind::Wav(Sample::U8),
            ("wav", "s16") => Kind::Wav(int(16, false)),
            ("wav", "s24") => Kind::Wav(int(24, false)),
            ("wav", "s32") => Kind::Wav(int(32, false)),
            ("wav", "f32") => Kind::Wav(Sample::F32),
            ("aiff", "s16") => Kind::Aiff(int(16, true)),
            ("aiff", "s24") => Kind::Aiff(int(24, true)),
            ("flac", "s16") => Kind::Flac(Box::new(Flac::new(rate, channels, 16))),
            ("flac", "s24") => Kind::Flac(Box::new(Flac::new(rate, channels, 24))),
            ("opus", _) => Kind::Opus(Box::new(Opus::new(channels, bitrate)?)),
            _ => return Err(format!("unknown format {format}")),
        };
        let bits = match &kind {
            Kind::Wav(Sample::U8) => 8,
            Kind::Wav(Sample::Int { bits, .. }) | Kind::Aiff(Sample::Int { bits, .. }) => *bits,
            Kind::Flac(flac) => flac.bits,
            _ => 32,
        };
        // Samples that already fit are copied bit for bit, and from 24 bits up
        // rounding is far below anything audible.
        let fits = exact_bits > 0 && exact_bits <= bits;
        let dither = (dither && bits < 24 && !fits).then(Dither::new);
        Ok(Encoder {
            kind,
            rate,
            channels,
            dither,
            data_bytes: 0,
            frames: 0,
            finished: false,
        })
    }

    pub fn push(&mut self, block: &Block) -> Result<Vec<u8>> {
        let frames = block[0].len();
        self.frames += frames as u64;
        let interleaved = interleave(block);
        let mut out = Vec::new();
        match &mut self.kind {
            Kind::Wav(sample) | Kind::Aiff(sample) => {
                let dither = &mut self.dither;
                out = match *sample {
                    Sample::U8 => {
                        let samples = quantize(&interleaved, 8, dither);
                        samples.iter().map(|value| (value + 128) as u8).collect()
                    }
                    Sample::F32 => bytes(&interleaved, |value| value.to_le_bytes()),
                    Sample::Int { bits, big_endian } => {
                        let samples = quantize(&interleaved, bits, dither);
                        match (bits, big_endian) {
                            (16, false) => bytes(&samples, |value| (value as i16).to_le_bytes()),
                            (16, true) => bytes(&samples, |value| (value as i16).to_be_bytes()),
                            (24, false) => bytes(&samples, |value| {
                                let [a, b, c, _] = value.to_le_bytes();
                                [a, b, c]
                            }),
                            (24, true) => bytes(&samples, |value| {
                                let [_, a, b, c] = value.to_be_bytes();
                                [a, b, c]
                            }),
                            _ => bytes(&samples, i32::to_le_bytes),
                        }
                    }
                }
            }
            Kind::Flac(flac) => {
                flac.waiting.extend(quantize(&interleaved, flac.bits, &mut self.dither));
                if flac.split {
                    let chunk = FLAC_CHUNK * self.channels;
                    let ready = flac.waiting.len() / chunk * chunk;
                    let samples: Vec<i32> = flac.waiting.drain(..ready).collect();
                    return Ok(flac.hand_out(&samples));
                }
                let full = BLOCK * self.channels;
                while flac.waiting.len() >= full {
                    let block: Vec<i32> = flac.waiting.drain(..full).collect();
                    flac.write(&block, &mut out);
                }
            }
            Kind::Opus(opus) => {
                opus.waiting.extend(interleaved);
                if opus.split {
                    // Something always stays back for the last chunk.
                    let chunk = OPUS_CHUNK * OPUS_FRAME * self.channels;
                    let ready = opus.waiting.len() > chunk;
                    return Ok(if ready { opus.hand_out(self.channels, chunk) } else { Vec::new() });
                }
                opus.write(self.channels, false, self.frames)?;
                out = std::mem::take(opus.writer.inner_mut());
            }
        }
        self.data_bytes += out.len() as u64;
        Ok(out)
    }

    pub fn finish(&mut self) -> Result<Vec<u8>> {
        self.finished = true;
        let mut out = Vec::new();
        match &mut self.kind {
            Kind::Wav(_) | Kind::Aiff(_) => {
                if self.data_bytes % 2 == 1 {
                    out.push(0);
                }
            }
            Kind::Flac(flac) => {
                let rest = std::mem::take(&mut flac.waiting);
                if flac.split {
                    return Ok(flac.hand_out(&rest));
                }
                if !rest.is_empty() {
                    flac.write(&rest, &mut out);
                }
            }
            Kind::Opus(opus) if opus.split => {
                opus.pad(self.channels, self.frames);
                out = opus.hand_out(self.channels, opus.waiting.len());
                opus.position = 0;
            }
            Kind::Opus(opus) => {
                opus.write(self.channels, true, self.frames)?;
                out = std::mem::take(opus.writer.inner_mut());
            }
        }
        Ok(out)
    }

    pub fn split(&mut self) {
        match &mut self.kind {
            Kind::Flac(flac) => flac.split = true,
            Kind::Opus(opus) => opus.split = true,
            _ => {}
        }
    }

    /// Puts the next packets of `opus_chunk` into the file, once all samples were handed out.
    pub fn join(&mut self, packets: &[u8], last: bool) -> Result<Vec<u8>> {
        let Kind::Opus(opus) = &mut self.kind else { return Err("not an Opus job".into()) };
        let mut rest = packets;
        while let [low, high, tail @ ..] = rest {
            let (packet, after) = tail.split_at(u16::from_le_bytes([*low, *high]) as usize);
            opus.put(packet.to_vec(), last && after.is_empty(), self.frames)?;
            rest = after;
        }
        Ok(std::mem::take(opus.writer.inner_mut()))
    }

    /// Sizes of the smallest and largest frame that `flac_chunk` made.
    pub fn set_frame_sizes(&mut self, smallest: usize, largest: usize) {
        if let Kind::Flac(flac) = &mut self.kind {
            flac.info.set_frame_sizes(smallest, largest);
        }
    }

    pub fn header(&self) -> Result<Vec<u8>> {
        let too_long = || "the result is over 4 GB, which this format cannot store".to_string();
        let data = u32::try_from(self.data_bytes).map_err(|_| too_long())?;
        let padded = data.checked_add(data % 2 + 100).ok_or_else(too_long)? - 100;
        let channels = self.channels as u16;
        let mut out = Vec::new();
        match &self.kind {
            Kind::Wav(sample) => {
                let (tag, bits) = match sample {
                    Sample::U8 => (1u16, 8u16),
                    Sample::Int { bits, .. } => (1, *bits as u16),
                    Sample::F32 => (3, 32),
                };
                let frame = channels * bits / 8;
                out.extend(b"RIFF");
                out.extend((36 + padded).to_le_bytes());
                out.extend(b"WAVEfmt \x10\0\0\0");
                out.extend(tag.to_le_bytes());
                out.extend(channels.to_le_bytes());
                out.extend(self.rate.to_le_bytes());
                out.extend((self.rate * frame as u32).to_le_bytes());
                out.extend(frame.to_le_bytes());
                out.extend(bits.to_le_bytes());
                out.extend(b"data");
                out.extend(data.to_le_bytes());
            }
            Kind::Aiff(sample) => {
                let Sample::Int { bits, .. } = sample else { unreachable!() };
                out.extend(b"FORM");
                out.extend((46 + padded).to_be_bytes());
                out.extend(b"AIFFCOMM\0\0\0\x12");
                out.extend(channels.to_be_bytes());
                out.extend((self.frames as u32).to_be_bytes());
                out.extend((*bits as u16).to_be_bytes());
                // The rate is an 80-bit float.
                let shift = self.rate.leading_zeros();
                out.extend((16383u16 + 31 - shift as u16).to_be_bytes());
                out.extend(((self.rate as u64) << (32 + shift)).to_be_bytes());
                out.extend(b"SSND");
                out.extend((8 + data).to_be_bytes());
                out.extend([0; 8]);
            }
            Kind::Flac(flac) => out = flac.info.header(self.frames),
            Kind::Opus(_) => {}
        }
        Ok(out)
    }
}

impl Flac {
    fn new(rate: u32, channels: usize, bits: u32) -> Flac {
        Flac {
            info: Info::new(rate, channels, bits),
            frames: Frames::new(rate, channels, bits),
            waiting: Vec::new(),
            bits,
            split: false,
        }
    }

    fn hand_out(&mut self, samples: &[i32]) -> Vec<u8> {
        self.info.sum(samples);
        bytes(samples, i32::to_le_bytes)
    }

    fn write(&mut self, samples: &[i32], out: &mut Vec<u8>) {
        self.info.sum(samples);
        self.frames.write(samples, out);
        self.info.set_frame_sizes(self.frames.sizes.0, self.frames.sizes.1);
    }
}

/// Encodes samples that a split encoder handed out. `first` is the number of
/// the first block. Returns the frames and the sizes of the smallest and largest.
pub fn flac_chunk(samples: &[u8], channels: usize, rate: u32, bits: u32, first: usize) -> (Vec<u8>, usize, usize) {
    let samples: Vec<i32> =
        samples.as_chunks().0.iter().map(|bytes| i32::from_le_bytes(*bytes)).collect();
    let mut frames = Frames::new(rate, channels, bits);
    frames.count = first;
    let mut out = Vec::new();
    for block in samples.chunks(BLOCK * channels) {
        frames.write(block, &mut out);
    }
    (out, frames.sizes.0, frames.sizes.1)
}

/// Encodes samples that a split encoder handed out. Every packet comes after its length.
pub fn opus_chunk(samples: &[u8], channels: usize, bitrate: u32, lead: bool) -> Result<Vec<u8>> {
    let samples: Vec<f32> =
        samples.as_chunks().0.iter().map(|bytes| f32::from_le_bytes(*bytes)).collect();
    let mut encoder = OpusEncoder::new(channels, bitrate)?;
    let mut out = Vec::new();
    for (i, frame) in samples.chunks_exact(OPUS_FRAME * channels).enumerate() {
        let packet = encoder.encode(frame, OPUS_FRAME)?;
        if !lead || i >= OPUS_LEAD {
            out.extend((packet.len() as u16).to_le_bytes());
            out.extend(packet);
        }
    }
    Ok(out)
}

impl Opus {
    fn new(channels: usize, bitrate: u32) -> Result<Opus> {
        let encoder = OpusEncoder::new(channels, bitrate)?;
        let mut writer = PacketWriter::new(Vec::new());
        let mut head = b"OpusHead\x01".to_vec();
        head.push(channels as u8);
        head.extend((encoder.lookahead as u16).to_le_bytes());
        head.extend(48000u32.to_le_bytes());
        head.extend([0, 0, 0]);
        let mut tags = b"OpusTags\x07\0\0\0libopus".to_vec();
        tags.extend(0u32.to_le_bytes());
        for packet in [head, tags] {
            writer
                .write_packet(packet, SERIAL, PacketWriteEndInfo::EndPage, 0)
                .map_err(text)?;
        }
        Ok(Opus {
            encoder,
            writer,
            waiting: Vec::new(),
            position: 0,
            split: false,
            before: Vec::new(),
        })
    }

    fn write(&mut self, channels: usize, last: bool, frames: u64) -> Result<()> {
        let size = OPUS_FRAME * channels;
        if last {
            self.pad(channels, frames);
        }
        let mut used = 0;
        // One frame stays back so the last packet can be marked as such.
        while self.waiting.len() - used > size || last && self.waiting.len() - used == size {
            let packet = self.encoder.encode(&self.waiting[used..used + size], OPUS_FRAME)?;
            used += size;
            self.put(packet, last && used == self.waiting.len(), frames)?;
        }
        self.waiting.drain(..used);
        Ok(())
    }

    /// Fills up the last packet and leaves room for the delay of the encoder.
    fn pad(&mut self, channels: usize, frames: u64) {
        let end = frames + self.encoder.lookahead as u64;
        let missing = (end - self.position).next_multiple_of(OPUS_FRAME as u64) as usize;
        self.waiting.resize(missing.max(OPUS_FRAME) * channels, 0.0);
    }

    fn put(&mut self, packet: Vec<u8>, is_final: bool, frames: u64) -> Result<()> {
        self.position += OPUS_FRAME as u64;
        let info = if is_final {
            PacketWriteEndInfo::EndStream
        } else if self.position.is_multiple_of(48000) {
            PacketWriteEndInfo::EndPage
        } else {
            PacketWriteEndInfo::NormalPacket
        };
        // The final page position marks where playback stops, hiding the padding.
        let end = frames + self.encoder.lookahead as u64;
        let position = if is_final { end } else { self.position };
        self.writer.write_packet(packet, SERIAL, info, position).map_err(text)
    }

    /// Samples for `opus_chunk`, after some of the ones before for a smooth start.
    fn hand_out(&mut self, channels: usize, count: usize) -> Vec<u8> {
        let samples: Vec<f32> = self.waiting.drain(..count).collect();
        self.position += (count / channels) as u64;
        let out = self.before.iter().chain(&samples).flat_map(|sample| sample.to_le_bytes()).collect();
        self.before = samples[count.saturating_sub(OPUS_LEAD * OPUS_FRAME * channels)..].to_vec();
        out
    }
}

/// Triangular noise of one step, which hides rounding as a faint hiss.
struct Dither([u32; 8]);

impl Dither {
    fn new() -> Dither {
        Dither(std::array::from_fn(|i| 0x9E37_79B9u32.wrapping_mul(2 * i as u32 + 1)))
    }

    /// Noise for four samples, which processors work out together.
    fn next(&mut self) -> [f32; 4] {
        for state in &mut self.0 {
            *state ^= *state << 13;
            *state ^= *state >> 17;
            *state ^= *state << 5;
        }
        let uniform = self.0.map(|state| state as f32 / u32::MAX as f32);
        std::array::from_fn(|i| uniform[i] - uniform[i + 4])
    }
}

/// Rounds samples to whole numbers.
fn quantize(samples: &[f32], bits: u32, dither: &mut Option<Dither>) -> Vec<i32> {
    let scale = (1u64 << (bits - 1)) as f32;
    // For 32 bits the upper limit is not exact, but the conversion stops there too.
    let whole = |value: f32| value.round_ties_even().clamp(-scale, scale - 1.0) as i32;
    let Some(dither) = dither else { return samples.iter().map(|sample| whole(sample * scale)).collect() };
    let mut out = Vec::with_capacity(samples.len());
    for part in samples.chunks(4) {
        out.extend(part.iter().zip(dither.next()).map(|(sample, noise)| whole(sample * scale + noise)));
    }
    out
}

fn interleave(block: &Block) -> Vec<f32> {
    if let [left, right] = &block[..] {
        return left.iter().zip(right).flat_map(|(left, right)| [*left, *right]).collect();
    }
    let mut out = vec![0.0; block.len() * block[0].len()];
    for (i, channel) in block.iter().enumerate() {
        for (frame, sample) in out.chunks_exact_mut(block.len()).zip(channel) {
            frame[i] = *sample;
        }
    }
    out
}

fn bytes<T: Copy, const N: usize>(values: &[T], write: impl Fn(T) -> [u8; N]) -> Vec<u8> {
    let mut out = vec![0; values.len() * N];
    for (bytes, value) in out.as_chunks_mut::<N>().0.iter_mut().zip(values) {
        *bytes = write(*value);
    }
    out
}
