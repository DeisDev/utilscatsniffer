//! Writes FLAC (RFC 9639). Loops are laid out so that the compiler uses SIMD.

use md5::{Digest, Md5};

pub const BLOCK: usize = 4096;
const MAX_ORDER: usize = 12;
/// Residuals get up to 2^6 groups, each with a Rice parameter of its own.
const MAX_SPLITS: u32 = 6;
/// Frames shorter than this are hardly worth predicting.
const SHORTEST: usize = 64;
/// Bits per number of the predictor, with sign.
const PRECISION: u32 = 14;

/// What the header says about the samples.
pub struct Info {
    rate: u32,
    channels: usize,
    bits: u32,
    frame_sizes: (usize, usize),
    md5: Md5,
}

impl Info {
    pub fn new(rate: u32, channels: usize, bits: u32) -> Info {
        Info { rate, channels, bits, frame_sizes: (0, 0), md5: Md5::new() }
    }

    pub fn set_frame_sizes(&mut self, smallest: usize, largest: usize) {
        self.frame_sizes = (smallest, largest);
    }

    /// Adds samples to the checksum in the header.
    pub fn sum(&mut self, samples: &[i32]) {
        let mut bytes = Vec::with_capacity(samples.len() * 3);
        if self.bits == 16 {
            bytes.extend(samples.iter().flat_map(|sample| (*sample as i16).to_le_bytes()));
        } else {
            for sample in samples {
                bytes.extend_from_slice(&sample.to_le_bytes()[..3]);
            }
        }
        self.md5.update(&bytes);
    }

    pub fn header(&self, frames: u64) -> Vec<u8> {
        let mut out = b"fLaC\x80\0\0\x22".to_vec();
        let mut bits = Bits { out: &mut out, buffer: 0, used: 0 };
        bits.put(BLOCK as u32, 16);
        bits.put(BLOCK as u32, 16);
        bits.put(self.frame_sizes.0 as u32, 24);
        bits.put(self.frame_sizes.1 as u32, 24);
        bits.put(self.rate, 20);
        bits.put(self.channels as u32 - 1, 3);
        bits.put(self.bits - 1, 5);
        bits.put((frames >> 32) as u32 & 0xF, 4);
        bits.put(frames as u32, 32);
        bits.flush();
        out.extend(self.md5.clone().finalize());
        out
    }
}

struct Bits<'a> {
    out: &'a mut Vec<u8>,
    buffer: u64,
    /// Always under 32 between calls.
    used: u32,
}

impl Bits<'_> {
    /// Writes up to 32 bits. The ones above have to be zero.
    #[inline]
    fn put(&mut self, value: u32, bits: u32) {
        self.buffer = self.buffer << bits | value as u64;
        self.used += bits;
        if self.used >= 32 {
            self.used -= 32;
            self.out.extend_from_slice(&((self.buffer >> self.used) as u32).to_be_bytes());
        }
    }

    fn signed(&mut self, value: i32, bits: u32) {
        self.put(value as u32 & (u32::MAX >> (32 - bits)), bits);
    }

    /// Fills up the last byte with zeros.
    fn flush(&mut self) {
        self.put(0, self.used.next_multiple_of(8) - self.used);
        for i in (0..self.used / 8).rev() {
            self.out.push((self.buffer >> (8 * i)) as u8);
        }
        self.used = 0;
    }
}

enum Method {
    Constant,
    Verbatim,
    Fixed,
    Linear { numbers: Vec<i32>, shift: u32 },
}

/// One channel, ready to be written.
struct Subframe {
    method: Method,
    samples: Vec<i32>,
    bits: u32,
    /// Zeros at the end of every sample, which are left out.
    wasted: u32,
    order: usize,
    rice: Rice,
}

#[derive(Default)]
struct Rice {
    residual: Vec<u32>,
    parameters: Vec<u32>,
    size: u64,
}

/// A channel with a guess of how many bits each sample takes.
struct Candidate {
    samples: Vec<i32>,
    bits: u32,
    wasted: u32,
    constant: bool,
    fixed: usize,
    linear: Option<Vec<f64>>,
    guess: f64,
}

/// Turns samples into frames.
pub struct Frames {
    rate: u32,
    channels: usize,
    bits: u32,
    /// Number of the next frame.
    pub count: usize,
    pub sizes: (usize, usize),
    window: Vec<f64>,
}

impl Frames {
    pub fn new(rate: u32, channels: usize, bits: u32) -> Frames {
        Frames { rate, channels, bits, count: 0, sizes: (usize::MAX, 0), window: Vec::new() }
    }

    /// Writes one frame of up to `BLOCK` samples per channel.
    pub fn write(&mut self, interleaved: &[i32], out: &mut Vec<u8>) {
        let length = interleaved.len() / self.channels;
        if self.window.len() != length {
            self.window = window(length);
        }
        let channel = |i: usize| -> Vec<i32> { interleaved.iter().skip(i).step_by(self.channels).copied().collect() };
        let (assignment, subframes) = if self.channels == 2 {
            let (left, right) = (channel(0), channel(1));
            let middle = left.iter().zip(&right).map(|(l, r)| (l + r) >> 1).collect();
            let side = left.iter().zip(&right).map(|(l, r)| l - r).collect();
            let [left, right, middle, side] = [(left, 0), (right, 0), (middle, 0), (side, 1)]
                .map(|(samples, more)| Candidate::new(samples, self.bits + more, &self.window));
            let guesses = [
                left.guess + right.guess,
                left.guess + side.guess,
                side.guess + right.guess,
                middle.guess + side.guess,
            ];
            let best = (0..4).min_by(|a, b| guesses[*a].total_cmp(&guesses[*b])).unwrap();
            match best {
                0 => (1, vec![left, right]),
                1 => (8, vec![left, side]),
                2 => (9, vec![side, right]),
                _ => (10, vec![middle, side]),
            }
        } else {
            let all = (0..self.channels).map(|i| Candidate::new(channel(i), self.bits, &self.window));
            (self.channels as u32 - 1, all.collect())
        };

        let start = out.len();
        let mut bits = Bits { out, buffer: 0, used: 0 };
        bits.put(0b1111_1111_1111_1000, 16);
        bits.put(if length == BLOCK { 0b1100 } else { 0b0111 }, 4);
        let rates = [88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];
        bits.put(rates.iter().position(|rate| *rate == self.rate).map_or(0, |i| i as u32 + 1), 4);
        bits.put(assignment, 4);
        bits.put(if self.bits == 16 { 0b100 } else { 0b110 }, 3);
        bits.put(0, 1);
        put_number(&mut bits, self.count as u32);
        if length != BLOCK {
            bits.put(length as u32 - 1, 16);
        }
        bits.flush();
        let crc = crc8(&bits.out[start..]);
        bits.put(crc as u32, 8);
        for candidate in subframes {
            candidate.finish().write(&mut bits);
        }
        bits.flush();
        let crc = crc16(&out[start..]);
        out.extend(crc.to_be_bytes());

        self.count += 1;
        let size = out.len() - start;
        self.sizes = (self.sizes.0.min(size), self.sizes.1.max(size));
    }
}

/// Fades both ends of a block, so that its cut edges do not disturb the prediction.
fn window(length: usize) -> Vec<f64> {
    let fade = length as f64 / 4.0;
    (0..length)
        .map(|i| {
            let edge = (i.min(length - 1 - i) as f64 + 0.5) / fade;
            if edge < 1.0 { 0.5 - 0.5 * (edge * std::f64::consts::PI).cos() } else { 1.0 }
        })
        .collect()
}

impl Candidate {
    fn new(mut samples: Vec<i32>, bits: u32, window: &[f64]) -> Candidate {
        let first = samples[0];
        let constant = samples.iter().fold(0, |all, sample| all | (sample ^ first)) == 0;
        let used = samples.iter().fold(0, |all, sample| all | sample);
        let wasted = if constant { 0 } else { used.trailing_zeros() };
        if wasted > 0 {
            samples.iter_mut().for_each(|sample| *sample >>= wasted);
        }
        let bits = bits - wasted;
        let mut candidate =
            Candidate { samples, bits, wasted, constant, fixed: 0, linear: None, guess: if constant { 0.0 } else { bits as f64 } };
        if !constant && window.len() >= SHORTEST {
            candidate.choose(window);
        }
        candidate
    }

    fn choose(&mut self, window: &[f64]) {
        let length = self.samples.len() as f64;
        let sums = fixed_sums(&self.samples);
        self.fixed = (0..5).min_by_key(|order| sums[*order]).unwrap();
        // Bits per sample when they are spread like the difference of real sound from its prediction.
        self.guess = self.guess.min((sums[self.fixed] as f64 / length).max(0.2).log2() + 2.44);

        let correlation = correlate(&self.samples, window);
        if correlation[0] <= 0.0 {
            return;
        }
        let mut numbers = [0.0; MAX_ORDER];
        let mut error = correlation[0];
        let (mut best, mut best_order) = (f64::INFINITY, 0);
        let mut orders = [[0.0; MAX_ORDER]; MAX_ORDER];
        for order in 0..MAX_ORDER {
            let before: f64 = (0..order).map(|j| numbers[j] * correlation[order - j]).sum();
            let reflection = (correlation[order + 1] - before) / error;
            let old = numbers;
            numbers[order] = reflection;
            for j in 0..order {
                numbers[j] = old[j] - reflection * old[order - 1 - j];
            }
            error *= 1.0 - reflection * reflection;
            if error.is_nan() || error <= 0.0 {
                break;
            }
            orders[order] = numbers;
            let guess = 0.5 * (error / length).max(0.02).log2() + 1.94 + (order as f64 + 1.0) * (PRECISION + self.bits) as f64 / length;
            if guess < best {
                (best, best_order) = (guess, order + 1);
            }
        }
        if best_order > 0 {
            self.linear = Some(orders[best_order - 1][..best_order].to_vec());
            self.guess = self.guess.min(best);
        }
    }

    fn finish(self) -> Subframe {
        let Candidate { samples, bits, wasted, .. } = self;
        let plain = samples.len() as u64 * bits as u64;
        let mut subframe = Subframe { method: Method::Verbatim, samples, bits, wasted, order: 0, rice: Rice { size: plain, ..Default::default() } };
        if self.constant {
            subframe.method = Method::Constant;
            return subframe;
        }
        if subframe.samples.len() < SHORTEST {
            return subframe;
        }
        let head = |order: usize| (order as u32 * bits) as u64;
        if let Some(mut rice) = fixed_residual(&subframe.samples, self.fixed).and_then(|residual| Rice::new(&residual, self.fixed)) {
            rice.size += head(self.fixed);
            if rice.size < subframe.rice.size {
                (subframe.method, subframe.order, subframe.rice) = (Method::Fixed, self.fixed, rice);
            }
        }
        if let Some((numbers, shift)) = self.linear.and_then(|numbers| quantize(&numbers)) {
            let order = numbers.len();
            if let Some(mut rice) = linear_residual(&subframe.samples, &numbers, shift).and_then(|residual| Rice::new(&residual, order)) {
                rice.size += head(order) + 9 + (order as u32 * PRECISION) as u64;
                if rice.size < subframe.rice.size {
                    (subframe.method, subframe.order, subframe.rice) = (Method::Linear { numbers, shift }, order, rice);
                }
            }
        }
        subframe
    }
}

/// Sums of what is left after each of the five fixed predictors.
fn fixed_sums(samples: &[i32]) -> [u64; 5] {
    let mut sums = [0; 5];
    let mut start = 4;
    while start < samples.len() {
        // So few that the sums stay under 32 bits.
        let length = (samples.len() - start).min(8);
        let at = |back: usize| &samples[start - back..][..length];
        let (a, b, c, d, e) = (at(0), at(1), at(2), at(3), at(4));
        let mut part = [0u32; 5];
        for i in 0..length {
            let (a, b, c, d, e) = (a[i], b[i], c[i], d[i], e[i]);
            part[0] += a.unsigned_abs();
            part[1] += (a - b).unsigned_abs();
            part[2] += (a - 2 * b + c).unsigned_abs();
            part[3] += (a - 3 * b + 3 * c - d).unsigned_abs();
            part[4] += (a - 4 * b + 6 * c - 4 * d + e).unsigned_abs();
        }
        for (sum, part) in sums.iter_mut().zip(part) {
            *sum += part as u64;
        }
        start += length;
    }
    sums
}

fn fixed_residual(samples: &[i32], order: usize) -> Option<Vec<i32>> {
    let mut left = samples.to_vec();
    for _ in 0..order {
        left = left.windows(2).map(|pair| pair[1] - pair[0]).collect();
    }
    Some(left)
}

fn correlate(samples: &[i32], window: &[f64]) -> [f64; MAX_ORDER + 1] {
    let faded: Vec<f64> = samples.iter().zip(window).map(|(sample, weight)| *sample as f64 * weight).collect();
    let mut sums = [0.0; MAX_ORDER + 1];
    for (lag, sum) in sums.iter_mut().enumerate() {
        let mut parts = [0.0; 4];
        let (now, before) = (faded[lag..].as_chunks::<4>(), faded[..faded.len() - lag].as_chunks::<4>());
        for (a, b) in now.0.iter().zip(before.0) {
            for i in 0..4 {
                parts[i] += a[i] * b[i];
            }
        }
        let rest: f64 = now.1.iter().zip(before.1).map(|(a, b)| a * b).sum();
        *sum = parts.iter().sum::<f64>() + rest;
    }
    sums
}

/// Rounds the predictor to whole numbers that are shifted afterwards.
fn quantize(numbers: &[f64]) -> Option<(Vec<i32>, u32)> {
    let largest = numbers.iter().fold(0f64, |most, number| most.max(number.abs()));
    if largest == 0.0 || !largest.is_finite() {
        return None;
    }
    let shift = (PRECISION as i32 - 2 - largest.log2().floor() as i32).min(15);
    if shift < 2 {
        return None;
    }
    let limit = (1 << (PRECISION - 1)) - 1;
    let mut rest = 0.0;
    let rounded = numbers
        .iter()
        .map(|number| {
            // What rounding took away goes to the next one.
            let exact = number * (1 << shift) as f64 + rest;
            let whole = (exact.round() as i32).clamp(-limit - 1, limit);
            rest = exact - whole as f64;
            whole
        })
        .collect();
    Some((rounded, shift as u32))
}

/// Gives nothing when a number would be too big for the format.
fn linear_residual(samples: &[i32], numbers: &[i32], shift: u32) -> Option<Vec<i32>> {
    let order = numbers.len();
    let largest = samples.iter().fold(0, |most, sample| most.max(sample.unsigned_abs())) as u64;
    let reach = largest * numbers.iter().map(|number| number.unsigned_abs() as u64).sum::<u64>();
    let mut left = Vec::with_capacity(samples.len());
    let mut start = order;
    while start < samples.len() {
        let length = (samples.len() - start).min(256);
        let now = &samples[start..][..length];
        let past = numbers.iter().enumerate().map(|(back, number)| (&samples[start - 1 - back..][..length], *number));
        if reach < 1 << 31 {
            let mut sums = [0i32; 256];
            for (past, number) in past {
                for (sum, sample) in sums.iter_mut().zip(past) {
                    *sum = sum.wrapping_add(sample.wrapping_mul(number));
                }
            }
            left.extend(now.iter().zip(&sums).map(|(sample, sum)| sample - (sum >> shift)));
        } else {
            let mut sums = [0i64; 256];
            for (past, number) in past {
                for (sum, sample) in sums.iter_mut().zip(past) {
                    *sum += *sample as i64 * number as i64;
                }
            }
            if sums.iter().any(|sum| (sum >> shift).unsigned_abs() >= 1 << 28) {
                return None;
            }
            left.extend(now.iter().zip(&sums).map(|(sample, sum)| sample - (sum >> shift) as i32));
        }
        start += length;
    }
    Some(left)
}

impl Rice {
    /// Finds the best parameters by counting. Gives nothing when the numbers are too big to be worth it.
    fn new(residual: &[i32], order: usize) -> Option<Rice> {
        // Signs go to the lowest bit.
        let residual: Vec<u32> = residual.iter().map(|value| ((value << 1) ^ (value >> 31)) as u32).collect();
        let all = residual.iter().fold(0, |all, value| all | value);
        if all >= 1 << 28 {
            return None;
        }
        let length = residual.len() + order;
        let most = (32 - all.leading_zeros()) as usize;
        let mut splits = MAX_SPLITS.min(length.trailing_zeros());
        while length >> splits <= order {
            splits -= 1;
        }

        // Bits after shifting by each parameter, for the smallest groups.
        let mut sums: Vec<[u64; 29]> = Vec::with_capacity(1 << splits);
        let mut rest = &residual[..];
        for i in 0..1 << splits {
            let (group, after) = rest.split_at((length >> splits) - if i == 0 { order } else { 0 });
            rest = after;
            let mut sum = [0; 29];
            for part in group.chunks(16) {
                for (shift, sum) in sum[..=most].iter_mut().enumerate() {
                    *sum += part.iter().map(|value| value >> shift).sum::<u32>() as u64;
                }
            }
            sums.push(sum);
        }

        let mut best = (u64::MAX, Vec::new());
        loop {
            let group = (length >> splits) as u64;
            let mut size = 6;
            let parameters: Vec<u32> = sums
                .iter()
                .enumerate()
                .map(|(i, sum)| {
                    let count = group - if i == 0 { order as u64 } else { 0 };
                    let (bits, parameter) = (0..=most).map(|k| (sum[k] + count * (k as u64 + 1), k as u32)).min().unwrap();
                    size += bits;
                    parameter
                })
                .collect();
            size += parameters.len() as u64 * parameter_bits(&parameters) as u64;
            if size < best.0 {
                best = (size, parameters);
            }
            if splits == 0 {
                break;
            }
            splits -= 1;
            sums = sums.chunks(2).map(|pair| std::array::from_fn(|k| pair[0][k] + pair[1][k])).collect();
        }
        Some(Rice { residual, size: best.0, parameters: best.1 })
    }

    fn write(&self, order: usize, bits: &mut Bits) {
        let wide = parameter_bits(&self.parameters);
        bits.put(wide - 4, 2);
        bits.put(self.parameters.len().ilog2(), 4);
        let group = (self.residual.len() + order) / self.parameters.len();
        let mut rest = &self.residual[..];
        for (i, &parameter) in self.parameters.iter().enumerate() {
            bits.put(parameter, wide);
            let (now, after) = rest.split_at(group - if i == 0 { order } else { 0 });
            rest = after;
            for value in now {
                let mut zeros = value >> parameter;
                while zeros + parameter >= 32 {
                    let some = zeros.min(32);
                    bits.put(0, some);
                    zeros -= some;
                }
                bits.put(1 << parameter | value & ((1 << parameter) - 1), zeros + 1 + parameter);
            }
        }
    }
}

fn parameter_bits(parameters: &[u32]) -> u32 {
    if parameters.iter().any(|parameter| *parameter > 14) { 5 } else { 4 }
}

impl Subframe {
    fn write(&self, bits: &mut Bits) {
        bits.put(
            match &self.method {
                Method::Constant => 0,
                Method::Verbatim => 1,
                Method::Fixed => 8 | self.order as u32,
                Method::Linear { .. } => 32 | (self.order as u32 - 1),
            },
            7,
        );
        if self.wasted > 0 {
            bits.put(1, 1);
            // The number of zeros is written in unary, less one.
            bits.put(1, self.wasted);
        } else {
            bits.put(0, 1);
        }
        let plain = match self.method {
            Method::Constant => 1,
            Method::Verbatim => self.samples.len(),
            _ => self.order,
        };
        for sample in &self.samples[..plain] {
            bits.signed(*sample, self.bits);
        }
        if let Method::Linear { numbers, shift } = &self.method {
            bits.put(PRECISION - 1, 4);
            bits.put(*shift, 5);
            for number in numbers {
                bits.signed(*number, PRECISION);
            }
        }
        if matches!(self.method, Method::Fixed | Method::Linear { .. }) {
            self.rice.write(self.order, bits);
        }
    }
}

/// Numbers are written like characters in UTF-8.
fn put_number(bits: &mut Bits, value: u32) {
    if value < 0x80 {
        return bits.put(value, 8);
    }
    let mut extra = 1;
    while value >> (5 * extra + 6) != 0 {
        extra += 1;
    }
    bits.put((0xFF00 >> (extra + 1)) & 0xFF | value >> (6 * extra), 8);
    for i in (0..extra).rev() {
        bits.put(0x80 | value >> (6 * i) & 0x3F, 8);
    }
}

fn crc8(data: &[u8]) -> u8 {
    data.iter().fold(0, |crc, byte| (0..8).fold(crc ^ byte, |c, _| if c & 0x80 != 0 { c << 1 ^ 0x07 } else { c << 1 }))
}

/// Checksums of each byte with up to seven zeros after it, to take eight bytes at once.
const CRC16: [[u16; 256]; 8] = {
    let mut tables = [[0; 256]; 8];
    let mut byte = 0;
    while byte < 256 {
        let mut crc = (byte as u16) << 8;
        let mut table = 0;
        while table < 8 {
            let mut bit = 0;
            while bit < 8 {
                crc = if crc & 0x8000 != 0 { crc << 1 ^ 0x8005 } else { crc << 1 };
                bit += 1;
            }
            tables[table][byte] = crc;
            table += 1;
        }
        byte += 1;
    }
    tables
};

fn crc16(data: &[u8]) -> u16 {
    let (words, rest) = data.as_chunks::<8>();
    let crc = words.iter().fold(0u16, |crc, word| {
        let start = [crc >> 8, crc & 0xFF];
        (0..8).fold(0, |all, i| all ^ CRC16[7 - i][(word[i] as u16 ^ if i < 2 { start[i] } else { 0 }) as usize])
    });
    rest.iter().fold(crc, |crc, byte| crc << 8 ^ CRC16[0][(crc >> 8 ^ *byte as u16) as usize])
}
