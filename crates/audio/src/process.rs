use ebur128::{EbuR128, Mode};
use rubato::{
    Fft, FixedSync, Indexing, Resampler, audioadapter_buffers::direct::SequentialSliceOfVecs,
};
use wasm_bindgen::prelude::*;

use crate::{Result, read::Reader, text};

/// One vector of samples per channel.
pub type Block = Vec<Vec<f32>>;

const CHUNK: usize = 4096;
/// Loudness normalization keeps peaks under this level, as streaming services do.
const CEILING_DB: f64 = -1.0;

#[wasm_bindgen]
#[derive(Clone, Default)]
pub struct Settings {
    /// Seconds. An `end` of 0 means the end of the file.
    pub start: f64,
    pub end: f64,
    /// Output sample rate, or 0 to keep it.
    pub rate: u32,
    /// 0 keeps the channels, 1 mono, 2 stereo, 3 only left, 4 only right.
    pub channels: u32,
    pub max_channels: usize,
    pub gain_db: f64,
    /// 0 off, 1 peak in dBFS, 2 loudness in LUFS.
    pub normalize: u32,
    pub target: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub dither: bool,
}

#[wasm_bindgen]
impl Settings {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Settings {
        Settings { max_channels: 8, dither: true, ..Default::default() }
    }
}

/// Loudness and peak of a stream.
pub struct Meter(EbuR128, usize);

impl Meter {
    pub fn new(channels: usize, rate: u32) -> Result<Meter> {
        let mode = Mode::I | Mode::SAMPLE_PEAK;
        Ok(Meter(EbuR128::new(channels as u32, rate, mode).map_err(text)?, channels))
    }

    pub fn add(&mut self, block: &Block) -> Result<()> {
        let planes: Vec<&[f32]> = block.iter().map(Vec::as_slice).collect();
        self.0.add_frames_planar_f32(&planes).map_err(text)
    }

    pub fn loudness(&self) -> f64 {
        self.0.loudness_global().unwrap_or(f64::NEG_INFINITY)
    }

    pub fn peak(&self) -> f32 {
        (0..self.1).filter_map(|c| self.0.sample_peak(c as u32).ok()).fold(0.0, f64::max) as f32
    }
}

/// Trims, mixes, resamples and adjusts the level of a decoded file.
pub struct Pipeline {
    input: Trimmed,
    resampler: Option<Resample>,
    gain: f32,
    fade_in: f64,
    fade_out: f64,
    /// Output frames written, and expected in total when known.
    written: u64,
    expected: Option<u64>,
    pub rate: u32,
    pub channels: usize,
    pub clipped: u64,
    /// Nothing changes the samples.
    untouched: bool,
    /// Bit depth of whole-number samples that pass through unchanged, otherwise 0.
    pub exact_bits: u32,
}

impl Pipeline {
    /// `open` starts reading the file from the beginning, and can be called twice.
    pub fn new(open: &dyn Fn() -> Result<Reader>, settings: Settings) -> Result<Pipeline> {
        if settings.end > 0.0 && settings.end <= settings.start {
            return Err("the end is before the start".into());
        }
        let reader = open()?;
        let source_rate = reader.rate;
        let source_bits = reader.bits;
        let mut input = Trimmed::new(reader, &settings);
        let channels = input.channels();
        let rate = if settings.rate == 0 { source_rate } else { settings.rate };

        let mut gain = 10f64.powf(settings.gain_db / 20.0);
        let needs_length = settings.fade_out > 0.0;
        let mut frames = input.expected();
        if settings.normalize != 0 || needs_length {
            // These need the whole file first, so it is decoded twice.
            let mut meter = Meter::new(channels, source_rate)?;
            let mut total = 0u64;
            while let Some(block) = input.next()? {
                meter.add(&block)?;
                total += block[0].len() as u64;
            }
            frames = Some(total);
            let peak = meter.peak() as f64;
            if settings.normalize == 1 && peak > 0.0 {
                gain = 10f64.powf(settings.target / 20.0) / peak;
            } else if settings.normalize == 2 && meter.loudness().is_finite() {
                let wanted = 10f64.powf((settings.target - meter.loudness()) / 20.0);
                gain = wanted.min(10f64.powf(CEILING_DB / 20.0) / peak.max(1e-9));
            }
            input = Trimmed::new(open()?, &settings);
        }

        let resampler = (rate != source_rate)
            .then(|| Resample::new(source_rate, rate, channels))
            .transpose()?;
        let gain = gain as f32;
        let untouched = resampler.is_none()
                && gain == 1.0
                && settings.fade_in <= 0.0
                && settings.fade_out <= 0.0
                && !input.mixes();
        Ok(Pipeline {
            untouched,
            exact_bits: if untouched { source_bits } else { 0 },
            input,
            resampler,
            gain,
            fade_in: settings.fade_in * rate as f64,
            fade_out: settings.fade_out * rate as f64,
            written: 0,
            expected: frames.map(|f| (f as f64 * rate as f64 / source_rate as f64).ceil() as u64),
            rate,
            channels,
            clipped: 0,
        })
    }

    pub fn progress(&self) -> f64 {
        match self.expected {
            Some(total) if total > 0 => (self.written as f64 / total as f64).min(1.0),
            _ => 0.0,
        }
    }

    pub fn next(&mut self) -> Result<Option<Block>> {
        let mut block = loop {
            let input = self.input.next()?;
            match &mut self.resampler {
                None => match input {
                    Some(block) => break block,
                    None => return Ok(None),
                },
                Some(resampler) => match input {
                    Some(block) => {
                        let out = resampler.push(block)?;
                        if !out[0].is_empty() {
                            break out;
                        }
                    }
                    None => match resampler.finish()? {
                        Some(block) => break block,
                        None => return Ok(None),
                    },
                },
            }
        };

        let frames = block[0].len();
        let start = self.written as f64;
        let fade_out_from = self.expected.map_or(f64::MAX, |total| total as f64 - self.fade_out);
        let fading = start < self.fade_in
            || self.fade_out > 0.0 && start + frames as f64 > fade_out_from;
        for channel in &mut block {
            if fading {
                for (i, sample) in channel.iter_mut().enumerate() {
                    let at = start + i as f64;
                    let mut level = self.gain as f64;
                    if at < self.fade_in {
                        level *= at / self.fade_in;
                    }
                    if self.fade_out > 0.0 && at > fade_out_from {
                        level *= (1.0 - (at - fade_out_from) / self.fade_out).max(0.0);
                    }
                    *sample *= level as f32;
                }
            } else if self.gain != 1.0 {
                channel.iter_mut().for_each(|s| *s *= self.gain);
            }
            if !self.untouched {
                self.clipped += channel.iter().filter(|s| s.abs() > 1.0).count() as u64;
            }
        }
        self.written += frames as u64;
        Ok(Some(block))
    }
}

/// The chosen part of the file, mixed to the chosen channels.
struct Trimmed {
    reader: Reader,
    at: u64,
    start: u64,
    end: Option<u64>,
    mode: u32,
    max_channels: usize,
}

impl Trimmed {
    fn new(reader: Reader, settings: &Settings) -> Trimmed {
        let rate = reader.rate as f64;
        Trimmed {
            at: 0,
            start: (settings.start * rate) as u64,
            end: (settings.end > 0.0).then_some((settings.end * rate) as u64),
            mode: settings.channels,
            max_channels: settings.max_channels,
            reader,
        }
    }

    fn mixes(&self) -> bool {
        self.mode > 2 || self.channels() != self.reader.channels
    }

    fn channels(&self) -> usize {
        match self.mode {
            0 => self.reader.channels.min(self.max_channels),
            2 => 2,
            _ => 1,
        }
    }

    fn expected(&self) -> Option<u64> {
        let total = self.reader.duration.map(|d| (d * self.reader.rate as f64) as u64);
        let end = match (total, self.end) {
            (Some(total), Some(end)) => total.min(end),
            (total, end) => total.or(end)?,
        };
        Some(end.saturating_sub(self.start))
    }

    fn next(&mut self) -> Result<Option<Block>> {
        loop {
            if self.end.is_some_and(|end| self.at >= end) {
                return Ok(None);
            }
            let Some(mut block) = self.reader.next()? else { return Ok(None) };
            let frames = block[0].len() as u64;
            let from = self.start.saturating_sub(self.at).min(frames) as usize;
            let to = self.end.map_or(frames, |end| (end - self.at).min(frames)) as usize;
            self.at += frames;
            if from >= to {
                continue;
            }
            for channel in &mut block {
                channel.truncate(to);
                channel.drain(..from);
            }
            return Ok(Some(self.mix(block)));
        }
    }

    fn mix(&self, mut block: Block) -> Block {
        let wanted = self.channels();
        match self.mode {
            3 => return vec![block.swap_remove(0)],
            4 => {
                let right = 1.min(block.len() - 1);
                return vec![block.swap_remove(right)];
            }
            _ if block.len() == wanted => return block,
            _ => {}
        }
        if block.len() == 1 {
            let only = block.swap_remove(0);
            return vec![only; wanted];
        }
        let stereo = if block.len() > 2 { downmix(&block) } else { block };
        if wanted == 1 {
            let mono = stereo[0].iter().zip(&stereo[1]).map(|(l, r)| (l + r) * 0.5).collect();
            return vec![mono];
        }
        stereo
    }
}

/// Folds surround into stereo with the usual ITU weights. Channels are ordered
/// left, right, center, bass, then surrounds in pairs.
fn downmix(block: &Block) -> Block {
    let frames = block[0].len();
    let mut out = vec![vec![0f32; frames]; 2];
    let side = std::f32::consts::FRAC_1_SQRT_2;
    let has_bass = block.len() >= 6;
    for (index, channel) in block.iter().enumerate() {
        let weights = match index {
            0 => [1.0, 0.0],
            1 => [0.0, 1.0],
            2 if block.len() != 4 => [side, side],
            3 if has_bass => [0.0, 0.0],
            i if (i - if has_bass { 4 } else { 2 }).is_multiple_of(2) => [side, 0.0],
            _ => [0.0, side],
        };
        for (out, weight) in out.iter_mut().zip(weights) {
            if weight > 0.0 {
                out.iter_mut().zip(channel).for_each(|(o, s)| *o += s * weight);
            }
        }
    }
    // Scale so that full-scale surround cannot clip.
    let scale = 1.0 / (1.0 + 2.0 * side);
    out.iter_mut().flatten().for_each(|s| *s *= scale);
    out
}

/// Feeds arbitrary block sizes through a fixed-size resampler and removes its delay.
struct Resample {
    inner: Fft<f32>,
    waiting: Block,
    skip: usize,
    received: u64,
    sent: u64,
    ratio: f64,
}

impl Resample {
    fn new(from: u32, to: u32, channels: usize) -> Result<Resample> {
        let inner = Fft::new(from as usize, to as usize, CHUNK, channels, FixedSync::Input)
            .map_err(text)?;
        Ok(Resample {
            skip: inner.output_delay(),
            inner,
            waiting: vec![Vec::new(); channels],
            received: 0,
            sent: 0,
            ratio: to as f64 / from as f64,
        })
    }

    fn push(&mut self, block: Block) -> Result<Block> {
        self.received += block[0].len() as u64;
        for (waiting, new) in self.waiting.iter_mut().zip(&block) {
            waiting.extend(new);
        }
        self.run()
    }

    fn run(&mut self) -> Result<Block> {
        let channels = self.waiting.len();
        let mut out = vec![Vec::new(); channels];
        let mut used = 0;
        let available = self.waiting[0].len();
        while available - used >= self.inner.input_frames_next() {
            let frames = self.inner.output_frames_next();
            let mut piece = vec![vec![0f32; frames]; channels];
            let input = SequentialSliceOfVecs::new(&self.waiting, channels, available).map_err(text)?;
            let mut output =
                SequentialSliceOfVecs::new_mut(&mut piece, channels, frames).map_err(text)?;
            let indexing = Indexing { input_offset: used, ..Default::default() };
            let (read, written) = self
                .inner
                .process_into_buffer(&input, &mut output, Some(&indexing))
                .map_err(text)?;
            used += read;
            let skip = self.skip.min(written);
            self.skip -= skip;
            for (out, piece) in out.iter_mut().zip(&piece) {
                out.extend(&piece[skip..written]);
            }
        }
        for waiting in &mut self.waiting {
            waiting.drain(..used);
        }
        self.sent += out[0].len() as u64;
        Ok(out)
    }

    /// Pushes silence until every received frame has come out.
    fn finish(&mut self) -> Result<Option<Block>> {
        let total = (self.received as f64 * self.ratio).round() as u64;
        if self.sent >= total {
            return Ok(None);
        }
        let before = self.sent;
        let mut out: Block = vec![Vec::new(); self.waiting.len()];
        while self.sent < total {
            for waiting in &mut self.waiting {
                waiting.resize(waiting.len() + CHUNK, 0.0);
            }
            for (out, more) in out.iter_mut().zip(self.run()?) {
                out.extend(more);
            }
        }
        out.iter_mut().for_each(|c| c.truncate((total - before) as usize));
        self.sent = total;
        Ok(Some(out))
    }
}
