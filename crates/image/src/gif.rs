use imagequant::{Histogram, QuantizationResult};
use rgb::{FromSlice, RGBA8};
use wasm_bindgen::prelude::*;

use crate::err;

const CLEAR: RGBA8 = RGBA8 { r: 0, g: 0, b: 0, a: 0 };
/// Frames sampled for a shared palette. More adds time but hardly any quality.
const PALETTE_SAMPLES: usize = 24;

struct Quantized {
    key: (u32, u32, bool),
    palettes: Vec<Vec<RGBA8>>,
    frames: Vec<Vec<u8>>,
}

/// Collects full frames and writes a GIF. Quantized frames are kept, so trying
/// several `lossy` levels while looking for a file size is cheap.
#[wasm_bindgen]
pub struct GifBuilder {
    width: usize,
    height: usize,
    loops: i32,
    frames: Vec<Vec<RGBA8>>,
    delays: Vec<u32>,
    quantized: Option<Quantized>,
}

#[wasm_bindgen]
impl GifBuilder {
    /// `loops`: 0 repeats forever, -1 plays once.
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32, loops: i32) -> Result<GifBuilder, JsError> {
        if width == 0 || height == 0 || width > 65535 || height > 65535 {
            return Err(err("GIF size out of range"));
        }
        Ok(GifBuilder {
            width: width as usize,
            height: height as usize,
            loops,
            frames: Vec::new(),
            delays: Vec::new(),
            quantized: None,
        })
    }

    /// Adds an RGBA frame shown for `delay` milliseconds.
    pub fn add(&mut self, rgba: &[u8], delay: u32) -> Result<(), JsError> {
        if rgba.len() != self.width * self.height * 4 {
            return Err(err("frame has the wrong size"));
        }
        // GIF pixels are either opaque or clear.
        let frame: Vec<RGBA8> = rgba
            .as_rgba()
            .iter()
            .map(|p| if p.a < 128 { CLEAR } else { RGBA8 { a: 255, ..*p } })
            .collect();
        self.quantized = None;
        if self.frames.last() == Some(&frame) {
            *self.delays.last_mut().unwrap() += delay;
        } else {
            self.frames.push(frame);
            self.delays.push(delay);
        }
        Ok(())
    }

    /// `lossy` 0 is exact; higher values up to 200 trade noise for size.
    /// `per_frame` gives every frame its own palette. `progress` receives 0 to 1.
    pub fn encode(
        &mut self,
        colors: u32,
        dither: f32,
        lossy: u32,
        per_frame: bool,
        progress: &js_sys::Function,
    ) -> Result<Vec<u8>, JsError> {
        self.build(colors, dither, lossy, per_frame, &|done| {
            let _ = progress.call1(&JsValue::NULL, &done.into());
        })
        .map_err(err)
    }
}

impl GifBuilder {
    fn build(
        &mut self,
        colors: u32,
        dither: f32,
        lossy: u32,
        per_frame: bool,
        progress: &dyn Fn(f64),
    ) -> Result<Vec<u8>, imagequant::Error> {
        // One slot stays free for the transparent index.
        let colors = colors.clamp(3, 256) - 1;
        let key = (colors, dither.to_bits(), per_frame);
        let quantized = match self.quantized.take() {
            Some(q) if q.key == key => q,
            _ => self.quantize(key, dither, progress)?,
        };

        let mut out = b"GIF89a".to_vec();
        out.extend((self.width as u16).to_le_bytes());
        out.extend((self.height as u16).to_le_bytes());
        if per_frame {
            out.extend([0x70, 0, 0]);
        } else {
            out.extend([0xF0 | table_bits(&quantized.palettes[0]) as u8 - 1, 0, 0]);
            write_palette(&mut out, &quantized.palettes[0]);
        }
        if self.loops >= 0 && self.frames.len() > 1 {
            out.extend(b"\x21\xFF\x0BNETSCAPE2.0\x03\x01");
            out.extend((self.loops as u16).to_le_bytes());
            out.push(0);
        }

        // Pixels can only be left alone between frames, never made clear again, so
        // animations that uncover their background redraw every frame from nothing.
        let redraw = self.frames.windows(2).any(|pair| {
            pair[0].iter().zip(&pair[1]).any(|(old, new)| old.a > 0 && new.a == 0)
        });
        let tolerance = (lossy * 3) as i32;
        let mut shown = vec![CLEAR; self.width * self.height];
        let mut lzw = Lzw::new();
        let mut elapsed = 0u32;
        let mut written = 0u32;
        // The previous frame waits here until its delay is final.
        let mut pending: Option<Vec<u8>> = None;
        let total = self.frames.len();

        for (i, frame) in self.frames.iter().enumerate() {
            let palette = &quantized.palettes[if per_frame { i } else { 0 }];
            let clear = palette.len() as u8;
            let mut indices = quantized.frames[i].clone();
            for ((index, pixel), shown) in indices.iter_mut().zip(frame).zip(&mut shown) {
                if pixel.a == 0 || !redraw && shown.a > 0 && distance(*pixel, *shown) <= tolerance {
                    *index = clear;
                } else {
                    *shown = *pixel;
                }
            }

            let bounds = bounds(&indices, self.width, clear);
            if bounds.is_none() && pending.is_some() && !redraw {
                elapsed += self.delays[i];
                continue;
            }
            if let Some(block) = pending.take() {
                write_frame(&mut out, block, elapsed, &mut written, redraw, total > 1);
            }
            elapsed += self.delays[i];

            let (x, y, w, h) = bounds.unwrap_or((0, 0, 1, 1));
            let cropped: Vec<u8> = (y..y + h)
                .flat_map(|row| &indices[row * self.width + x..row * self.width + x + w])
                .copied()
                .collect();
            let bits = table_bits(palette);
            // First byte carries the transparent index to the control block.
            let mut block = vec![clear, 0x2C];
            for value in [x, y, w, h] {
                block.extend((value as u16).to_le_bytes());
            }
            if per_frame {
                block.push(0x80 | bits as u8 - 1);
                write_palette(&mut block, palette);
            } else {
                block.push(0);
            }
            block.push(bits.max(2) as u8);
            for sub_block in lzw.encode(&cropped, palette, bits.max(2), lossy).chunks(255) {
                block.push(sub_block.len() as u8);
                block.extend(sub_block);
            }
            block.push(0);
            pending = Some(block);
            progress(0.6 + 0.4 * (i + 1) as f64 / total as f64);
        }
        if let Some(block) = pending {
            write_frame(&mut out, block, elapsed, &mut written, redraw, total > 1);
        }
        out.push(0x3B);
        self.quantized = Some(quantized);
        Ok(out)
    }

    fn quantize(
        &self,
        key: (u32, u32, bool),
        dither: f32,
        progress: &dyn Fn(f64),
    ) -> Result<Quantized, imagequant::Error> {
        let (colors, _, per_frame) = key;
        let mut attributes = imagequant::new();
        attributes.set_max_colors(colors)?;
        attributes.set_speed(if per_frame { 7 } else { 4 })?;
        let image = |frame| attributes.new_image_borrowed(frame, self.width, self.height, 0.0);

        let mut shared: Option<QuantizationResult> = None;
        if !per_frame {
            let mut histogram = Histogram::new(&attributes);
            let step = self.frames.len().div_ceil(PALETTE_SAMPLES).max(1);
            for frame in self.frames.iter().step_by(step) {
                histogram.add_image(&attributes, &mut image(frame)?)?;
            }
            shared = Some(histogram.quantize(&attributes)?);
        }

        let mut quantized = Quantized { key, palettes: Vec::new(), frames: Vec::new() };
        for (i, frame) in self.frames.iter().enumerate() {
            let mut picture = image(frame)?;
            let mut own;
            let result = match &mut shared {
                Some(result) => result,
                None => {
                    own = attributes.quantize(&mut picture)?;
                    &mut own
                }
            };
            result.set_dithering_level(dither)?;
            let (palette, indices) = result.remapped(&mut picture)?;
            if per_frame || i == 0 {
                quantized.palettes.push(palette);
            }
            quantized.frames.push(indices);
            progress(0.6 * (i + 1) as f64 / self.frames.len() as f64);
        }
        Ok(quantized)
    }
}

fn distance(a: RGBA8, b: RGBA8) -> i32 {
    let [r, g, b] = [a.r as i32 - b.r as i32, a.g as i32 - b.g as i32, a.b as i32 - b.b as i32];
    r * r + g * g + b * b
}

/// Bits needed to index the palette plus its transparent entry.
fn table_bits(palette: &[RGBA8]) -> u32 {
    (palette.len() as u32).max(1).ilog2() + 1
}

fn write_palette(out: &mut Vec<u8>, palette: &[RGBA8]) {
    for i in 0..1usize << table_bits(palette) {
        let color = palette.get(i).copied().unwrap_or(CLEAR);
        out.extend([color.r, color.g, color.b]);
    }
}

fn write_frame(
    out: &mut Vec<u8>,
    block: Vec<u8>,
    elapsed: u32,
    written: &mut u32,
    redraw: bool,
    animated: bool,
) {
    // Rounding against the running total keeps long animations in time.
    let delay = if animated { ((elapsed + 5) / 10).saturating_sub(*written).max(2) } else { 0 };
    *written += delay;
    let disposal = if redraw { 2 } else { 1 };
    out.extend([0x21, 0xF9, 4, disposal << 2 | 1]);
    out.extend((delay.min(65535) as u16).to_le_bytes());
    out.extend([block[0], 0]);
    out.extend(&block[1..]);
}

/// Smallest rectangle containing every drawn pixel, as x, y, width, height.
fn bounds(indices: &[u8], width: usize, clear: u8) -> Option<(usize, usize, usize, usize)> {
    let drawn = |row: &[u8]| row.iter().any(|i| *i != clear);
    let top = indices.chunks(width).position(drawn)?;
    let bottom = indices.chunks(width).rposition(drawn)?;
    let (mut left, mut right) = (width, 0);
    for row in indices.chunks(width).skip(top).take(bottom - top + 1) {
        if let Some(first) = row.iter().position(|i| *i != clear) {
            left = left.min(first);
            right = right.max(row.iter().rposition(|i| *i != clear).unwrap());
        }
    }
    Some((left, top, right - left + 1, bottom - top + 1))
}

const MAX_CODES: usize = 4096;
const NONE: u16 = u16::MAX;

/// GIF's LZW with an optional search for the longest run of similar colors.
struct Lzw {
    child: Vec<u16>,
    sibling: Vec<u16>,
    value: Vec<u8>,
    /// Exact lookup of (code, next value), used when nothing may change.
    table: Vec<(u32, u16)>,
    stack: Vec<Step>,
}

#[derive(Clone, Copy)]
struct Step {
    node: u16,
    length: usize,
    carry: [i32; 3],
    error: i32,
}

struct Bits {
    out: Vec<u8>,
    buffer: u32,
    used: u32,
}

impl Bits {
    fn push(&mut self, code: u16, size: u32) {
        self.buffer |= (code as u32) << self.used;
        self.used += size;
        while self.used >= 8 {
            self.out.push(self.buffer as u8);
            self.buffer >>= 8;
            self.used -= 8;
        }
    }
}

impl Lzw {
    fn new() -> Lzw {
        Lzw {
            child: vec![NONE; MAX_CODES],
            sibling: vec![NONE; MAX_CODES],
            value: vec![0; MAX_CODES],
            table: vec![(u32::MAX, 0); MAX_CODES * 4],
            stack: Vec::new(),
        }
    }

    fn encode(&mut self, pixels: &[u8], palette: &[RGBA8], bits: u32, lossy: u32) -> Vec<u8> {
        let clear_code = 1u16 << bits;
        let mut out = Bits { out: Vec::new(), buffer: 0, used: 0 };
        let mut next = clear_code + 2;
        let mut size = bits + 1;
        self.reset(clear_code);
        out.push(clear_code, size);

        let mut at = 0;
        while at < pixels.len() {
            let (node, length) = if lossy == 0 {
                self.longest_exact(&pixels[at..])
            } else {
                self.longest_similar(&pixels[at..], palette, clear_code, (lossy * 10) as i32)
            };
            out.push(node, size);
            at += length;
            let Some(&value) = pixels.get(at) else { break };
            if (next as usize) < MAX_CODES {
                self.insert(node, value, next);
                // A new code is usable by the decoder one step later.
                if next == 1 << size && size < 12 {
                    size += 1;
                }
                next += 1;
            } else {
                out.push(clear_code, size);
                self.reset(clear_code);
                next = clear_code + 2;
                size = bits + 1;
            }
        }
        // The decoder has added one more entry by now, which can widen the end code.
        if next == 1 << size && size < 12 {
            size += 1;
        }
        out.push(clear_code + 1, size);
        out.push(0, 7);
        out.out
    }

    fn reset(&mut self, clear_code: u16) {
        self.child.fill(NONE);
        self.table.fill((u32::MAX, 0));
        for i in 0..clear_code {
            self.value[i as usize] = i as u8;
        }
    }

    fn slot(&self, key: u32) -> usize {
        let mask = self.table.len() - 1;
        let mut slot = (key.wrapping_mul(0x9E37_79B1) >> 16) as usize & mask;
        while self.table[slot].0 != u32::MAX && self.table[slot].0 != key {
            slot = (slot + 1) & mask;
        }
        slot
    }

    fn insert(&mut self, node: u16, value: u8, code: u16) {
        self.value[code as usize] = value;
        self.sibling[code as usize] = self.child[node as usize];
        self.child[node as usize] = code;
        let key = (node as u32) << 8 | value as u32;
        let slot = self.slot(key);
        // The lossy search can stop short of an exact match that already exists.
        if self.table[slot].0 == u32::MAX {
            self.table[slot] = (key, code);
        }
    }

    fn longest_exact(&self, pixels: &[u8]) -> (u16, usize) {
        let mut node = pixels[0] as u16;
        for (i, value) in pixels.iter().enumerate().skip(1) {
            let (key, code) = self.table[self.slot((node as u32) << 8 | *value as u32)];
            if key == u32::MAX {
                return (node, i);
            }
            node = code;
        }
        (node, pixels.len())
    }

    /// Walks every dictionary branch whose colors stay within `limit`, carrying
    /// part of the error to the next pixel so gradients do not turn into bands.
    fn longest_similar(
        &mut self,
        pixels: &[u8],
        palette: &[RGBA8],
        clear_code: u16,
        limit: i32,
    ) -> (u16, usize) {
        let mut best = Step { node: pixels[0] as u16, length: 1, carry: [0; 3], error: 0 };
        self.stack.clear();
        for code in 0..(palette.len() as u16 + 1).min(clear_code) {
            if let Some((carry, error)) = compare(pixels[0], code as u8, [0; 3], palette, limit) {
                self.stack.push(Step { node: code, length: 1, carry, error });
            }
        }
        while let Some(step) = self.stack.pop() {
            if step.length > best.length || step.length == best.length && step.error < best.error {
                best = step;
            }
            let Some(&wanted) = pixels.get(step.length) else { continue };
            let mut child = self.child[step.node as usize];
            while child != NONE {
                let value = self.value[child as usize];
                if let Some((carry, error)) = compare(wanted, value, step.carry, palette, limit) {
                    self.stack.push(Step {
                        node: child,
                        length: step.length + 1,
                        carry,
                        error: step.error + error,
                    });
                }
                child = self.sibling[child as usize];
            }
        }
        (best.node, best.length)
    }
}

#[inline]
fn compare(
    wanted: u8,
    offered: u8,
    carry: [i32; 3],
    palette: &[RGBA8],
    limit: i32,
) -> Option<([i32; 3], i32)> {
    if wanted == offered {
        return Some((carry.map(|c| c / 2), 0));
    }
    // The transparent index lies past the palette and must match exactly.
    let (want, offer) = (palette.get(wanted as usize)?, palette.get(offered as usize)?);
    let miss = [
        want.r as i32 + carry[0] - offer.r as i32,
        want.g as i32 + carry[1] - offer.g as i32,
        want.b as i32 + carry[2] - offer.b as i32,
    ];
    let error = miss.iter().map(|m| m * m).sum();
    (error <= limit).then(|| (miss.map(|m| m / 2), error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Animation;

    fn picture(width: usize, height: usize, shift: usize) -> Vec<u8> {
        (0..width * height)
            .flat_map(|i| {
                let (x, y) = (i % width, i / width);
                let inside = (x + shift) % 40 < 20 && y > 10;
                if inside { [(x * 3) as u8, (y * 5) as u8, 90, 255] } else { [20, 40, 60, 255] }
            })
            .collect()
    }

    fn round_trip(frames: &[Vec<u8>], lossy: u32, per_frame: bool) -> (Animation, usize) {
        let mut builder = GifBuilder::new(97, 50, 0).ok().unwrap();
        for frame in frames {
            builder.add(frame, 70).ok().unwrap();
        }
        let gif = builder.build(256, 0.0, lossy, per_frame, &|_| {}).unwrap();
        (Animation::open(&gif).ok().unwrap(), gif.len())
    }

    #[test]
    fn frames_survive_encoding() {
        let frames: Vec<_> = (0..6).map(|i| picture(97, 50, i * 3)).collect();
        for per_frame in [false, true] {
            let (decoded, _) = round_trip(&frames, 0, per_frame);
            assert_eq!(decoded.length(), 6);
            assert_eq!(decoded.delays(), [70; 6]);
            for (i, frame) in frames.iter().enumerate() {
                let result = decoded.frame(i, 97, 50).ok().unwrap();
                let worst =
                    result.iter().zip(frame).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
                assert!(worst < 40, "frame {i} is off by {worst}");
            }
        }
    }

    #[test]
    fn long_noise_fills_the_dictionary() {
        let mut seed = 1u32;
        let noise: Vec<u8> = (0..97 * 50)
            .flat_map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                [(seed >> 24) as u8 & 0xE0, (seed >> 16) as u8 & 0xE0, (seed >> 8) as u8 & 0xC0, 255]
            })
            .collect();
        let (exact, exact_size) = round_trip(&[noise.clone()], 0, false);
        let (_, lossy_size) = round_trip(&[noise.clone()], 200, false);
        assert_eq!(exact.frame(0, 97, 50).ok().unwrap().len(), noise.len());
        assert!(lossy_size < exact_size);
    }

    #[test]
    fn transparent_pixels_come_back() {
        let mut second = picture(97, 50, 0);
        second[..97 * 4 * 5].fill(0);
        let (decoded, _) = round_trip(&[picture(97, 50, 0), second], 0, false);
        assert_eq!(decoded.frame(0, 97, 50).ok().unwrap()[3], 255);
        assert_eq!(decoded.frame(1, 97, 50).ok().unwrap()[3], 0);
    }

    #[test]
    fn repeated_frames_become_a_longer_delay() {
        let frame = picture(97, 50, 0);
        let (decoded, _) = round_trip(&[frame.clone(), frame, picture(97, 50, 9)], 0, false);
        assert_eq!(decoded.delays(), [140, 70]);
    }
}
