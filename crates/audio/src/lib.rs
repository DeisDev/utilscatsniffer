mod encode;
mod opus;
mod process;
mod read;
mod source;
mod tags;

pub use process::Settings;
pub use source::FileSource;
pub use tags::{copy_tags, cover};

use wasm_bindgen::prelude::*;

use encode::Encoder;
use process::{Block, Pipeline};
use read::Reader;

pub(crate) type Result<T> = std::result::Result<T, String>;

pub(crate) fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn js(e: String) -> JsError {
    JsError::new(&e)
}

/// What a file contains, read from its headers.
#[wasm_bindgen(getter_with_clone)]
pub struct AudioInfo {
    pub codec: String,
    pub rate: u32,
    pub channels: u32,
    /// Bits per sample of uncompressed and lossless sources, otherwise 0.
    pub bits: u32,
    /// Seconds, or 0 when the file does not say.
    pub duration: f64,
}

#[wasm_bindgen]
pub fn probe(source: FileSource, extension: &str) -> std::result::Result<AudioInfo, JsError> {
    let reader = Reader::open(Box::new(source), extension).map_err(js)?;
    Ok(AudioInfo {
        codec: reader.codec.clone(),
        rate: reader.rate,
        channels: reader.channels as u32,
        bits: reader.bits,
        duration: reader.duration.unwrap_or(0.0),
    })
}

/// Result of listening to a whole file once.
#[wasm_bindgen(getter_with_clone)]
pub struct Analysis {
    /// Lowest and highest sample of each slice of the file, alternating.
    pub peaks: Vec<f32>,
    pub duration: f64,
    /// Integrated loudness in LUFS.
    pub loudness: f64,
    /// Highest sample in dBFS.
    pub peak: f64,
}

#[wasm_bindgen]
pub fn analyze(
    source: FileSource,
    extension: &str,
    buckets: usize,
) -> std::result::Result<Analysis, JsError> {
    let mut reader = Reader::open(Box::new(source), extension).map_err(js)?;
    // Small fixed steps first; they are merged once the true length is known.
    const STEP: usize = 256;
    let mut fine: Vec<[f32; 2]> = Vec::new();
    let mut meter = process::Meter::new(reader.channels, reader.rate).map_err(js)?;
    let mut frames = 0usize;
    while let Some(block) = reader.next().map_err(js)? {
        meter.add(&block).map_err(js)?;
        for channel in &block {
            for (i, sample) in channel.iter().enumerate() {
                let slot = (frames + i) / STEP;
                if slot >= fine.len() {
                    fine.resize(slot + 1, [0.0, 0.0]);
                }
                fine[slot][0] = fine[slot][0].min(*sample);
                fine[slot][1] = fine[slot][1].max(*sample);
            }
        }
        frames += block.first().map_or(0, Vec::len);
    }
    let buckets = buckets.max(1);
    let mut peaks = Vec::with_capacity(buckets * 2);
    for i in 0..buckets {
        let start = i * fine.len() / buckets;
        let end = ((i + 1) * fine.len() / buckets).max(start + 1).min(fine.len());
        let slice = fine.get(start..end).unwrap_or(&[]);
        peaks.push(slice.iter().fold(0.0, |low, p| p[0].min(low)));
        peaks.push(slice.iter().fold(0.0, |high, p| p[1].max(high)));
    }
    Ok(Analysis {
        peaks,
        duration: frames as f64 / reader.rate as f64,
        loudness: meter.loudness(),
        peak: 20.0 * (meter.peak() as f64).log10(),
    })
}

#[wasm_bindgen]
pub struct FlacChunk {
    bytes: Vec<u8>,
    pub smallest: usize,
    pub largest: usize,
}

#[wasm_bindgen]
impl FlacChunk {
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

/// Encodes one piece of a split FLAC job.
#[wasm_bindgen]
pub fn flac_chunk(
    samples: &[u8],
    channels: usize,
    rate: u32,
    bits: u32,
    first: usize,
) -> std::result::Result<FlacChunk, JsError> {
    let (bytes, smallest, largest) =
        encode::flac_chunk(samples, channels, rate, bits, first).map_err(js)?;
    Ok(FlacChunk { bytes, smallest, largest })
}

/// Encodes one piece of a split Opus job. All but the first have a `lead`.
#[wasm_bindgen]
pub fn opus_chunk(
    samples: &[u8],
    channels: usize,
    bitrate: u32,
    lead: bool,
) -> std::result::Result<Vec<u8>, JsError> {
    encode::opus_chunk(samples, channels, bitrate, lead).map_err(js)
}

/// Converts one file in steps, so output never has to fit in memory at once.
#[wasm_bindgen]
pub struct AudioJob {
    pipeline: Pipeline,
    encoder: Option<Encoder>,
    block: Block,
}

#[wasm_bindgen]
impl AudioJob {
    /// `format`: wav-u8, wav-s16, wav-s24, wav-s32, wav-f32, aiff-s16, aiff-s24,
    /// flac-s16, flac-s24, opus, or pcm to read samples with `channel`.
    #[wasm_bindgen(constructor)]
    pub fn new(
        source: FileSource,
        extension: &str,
        format: &str,
        bitrate: u32,
        settings: &Settings,
    ) -> std::result::Result<AudioJob, JsError> {
        Self::create(&|| Box::new(source.clone()), extension, format, bitrate, settings).map_err(js)
    }

    #[wasm_bindgen(getter)]
    pub fn rate(&self) -> u32 {
        self.pipeline.rate
    }

    #[wasm_bindgen(getter)]
    pub fn channels(&self) -> u32 {
        self.pipeline.channels as u32
    }

    /// Fraction of the source read so far.
    #[wasm_bindgen(getter)]
    pub fn progress(&self) -> f64 {
        self.pipeline.progress()
    }

    /// Samples that went past full scale and were clipped.
    #[wasm_bindgen(getter)]
    pub fn clipped(&self) -> f64 {
        self.pipeline.clipped as f64
    }

    /// Processes the next piece. Returns encoded bytes, which can be empty, or
    /// nothing at the end.
    pub fn step(&mut self) -> std::result::Result<Option<Vec<u8>>, JsError> {
        self.advance().map_err(js)
    }

    /// Samples of the last step, for encoders that live in JavaScript.
    pub fn channel(&self, index: usize) -> Vec<f32> {
        self.block.get(index).cloned().unwrap_or_default()
    }

    /// Makes FLAC and Opus jobs return plain samples for `flac_chunk` and `opus_chunk`.
    pub fn split(&mut self) {
        self.encoder.iter_mut().for_each(Encoder::split);
    }

    /// Bytes of an Opus file for the next packets of a split job.
    pub fn join(
        &mut self,
        packets: &[u8],
        last: bool,
    ) -> std::result::Result<Vec<u8>, JsError> {
        self.encoder.as_mut().map_or(Ok(Vec::new()), |encoder| encoder.join(packets, last)).map_err(js)
    }

    pub fn set_frame_sizes(
        &mut self,
        smallest: usize,
        largest: usize,
    ) -> std::result::Result<(), JsError> {
        self.encoder
            .as_mut()
            .map_or(Ok(()), |encoder| encoder.set_frame_sizes(smallest, largest))
            .map_err(js)
    }

    /// File header, complete only after the last step.
    pub fn header(&self) -> std::result::Result<Vec<u8>, JsError> {
        self.encoder.as_ref().map_or(Ok(Vec::new()), Encoder::header).map_err(js)
    }
}

impl AudioJob {
    fn create(
        source: &dyn Fn() -> Box<dyn symphonia::core::io::MediaSource>,
        extension: &str,
        format: &str,
        bitrate: u32,
        settings: &Settings,
    ) -> Result<AudioJob> {
        let mut settings = settings.clone();
        if format == "opus" {
            settings.rate = 48000;
        }
        if matches!(format, "opus" | "pcm") {
            settings.max_channels = 2;
        }
        let dither = settings.dither;
        let pipeline = Pipeline::new(&|| Reader::open(source(), extension), settings)?;
        let encoder = match format {
            "pcm" => None,
            _ => Some(Encoder::new(
                format,
                pipeline.rate,
                pipeline.channels,
                bitrate,
                dither,
                pipeline.exact_bits,
            )?),
        };
        Ok(AudioJob { pipeline, encoder, block: Vec::new() })
    }

    fn advance(&mut self) -> Result<Option<Vec<u8>>> {
        match self.pipeline.next()? {
            Some(block) => {
                let bytes = match &mut self.encoder {
                    Some(encoder) => encoder.push(&block)?,
                    None => Vec::new(),
                };
                self.block = block;
                Ok(Some(bytes))
            }
            None => {
                self.block.clear();
                match &mut self.encoder {
                    Some(encoder) if !encoder.finished => encoder.finish().map(Some),
                    _ => Ok(None),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
