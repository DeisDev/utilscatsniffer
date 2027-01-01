use imagequant::{Histogram, QuantizationResult};
use rgb::{ComponentBytes, FromSlice, RGBA8};
use wasm_bindgen::prelude::*;

use crate::err;

const CLEAR: RGBA8 = RGBA8 { r: 0, g: 0, b: 0, a: 0 };
/// Frames sampled for a shared palette. More adds time but hardly any quality.
const PALETTE_SAMPLES: usize = 24;

/// Collects full frames and writes a GIF. The slow steps, `gif_remap` and
/// `gif_pack`, stand on their own so that other workers can take frames off this
/// one. Their results are handed back in between:
///
/// 1. `palette`, unless every frame gets its own, and `gif_remap` for each frame
/// 2. `set_indices` for each frame
/// 3. `plan`, which is repeated for every `lossy` level, and `gif_pack` for each piece
/// 4. `finish`
///
/// Long videos would not fit in memory. They take `settle` for a few frames at a
/// time in place of steps 2 and 3, which forgets each frame when it is done.
#[wasm_bindgen]
pub struct GifBuilder {
    width: usize,
    height: usize,
    loops: i32,
    frames: Vec<Vec<RGBA8>>,
    delays: Vec<u32>,
    palettes: Vec<Vec<RGBA8>>,
    /// Which palette each frame uses.
    chosen: Vec<usize>,
    indices: Vec<Vec<u8>>,
    pieces: Vec<Piece>,
    redraw: bool,
    /// What the pieces so far add up to.
    shown: Vec<RGBA8>,
    elapsed: u32,
}

/// The changed part of a frame.
struct Piece {
    palette: usize,
    bounds: (usize, usize, usize, usize),
    pixels: Vec<u8>,
    /// Milliseconds from the start until the next piece.
    until: u32,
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
            palettes: Vec::new(),
            chosen: Vec::new(),
            indices: Vec::new(),
            pieces: Vec::new(),
            redraw: false,
            shown: Vec::new(),
            elapsed: 0,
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
        if self.frames.last() == Some(&frame) {
            *self.delays.last_mut().unwrap() += delay;
            // `settle` may have been there already.
            if self.chosen.len() == self.frames.len()
                && let Some(last) = self.pieces.last_mut()
            {
                self.elapsed += delay;
                last.until = self.elapsed;
            }
        } else {
            // Pixels can only be left alone between frames, never made clear again, so
            // animations that uncover their background redraw every frame from nothing.
            self.redraw |= self.frames.last().is_some_and(|last| {
                last.iter().zip(&frame).any(|(old, new)| old.a > 0 && new.a == 0)
            });
            self.frames.push(frame);
            self.delays.push(delay);
        }
        Ok(())
    }

    /// Number of different frames.
    #[wasm_bindgen(getter)]
    pub fn length(&self) -> usize {
        self.frames.len()
    }

    /// RGBA pixels of a frame, for `gif_remap`.
    pub fn frame(&self, index: usize) -> Vec<u8> {
        self.frames[index].as_bytes().to_vec()
    }

    /// Picks up to `colors` colors that suit all frames.
    pub fn palette(&self, colors: u32) -> Result<Vec<u8>, JsError> {
        let attributes = attributes(colors, 4).map_err(err)?;
        let mut histogram = Histogram::new(&attributes);
        let step = self.frames.len().div_ceil(PALETTE_SAMPLES).max(1);
        for frame in self.frames.iter().step_by(step) {
            let mut image = attributes
                .new_image_borrowed(frame, self.width, self.height, 0.0)
                .map_err(err)?;
            histogram.add_image(&attributes, &mut image).map_err(err)?;
        }
        let mut result = histogram.quantize(&attributes).map_err(err)?;
        Ok(result.palette().as_bytes().to_vec())
    }

    /// Takes the colors of a frame. Call it for every frame in order, starting over at 0.
    pub fn set_indices(&mut self, index: usize, palette: &[u8], indices: Vec<u8>) {
        if index == 0 {
            self.palettes.clear();
            self.chosen.clear();
            self.indices.clear();
        }
        let palette = palette.as_rgba();
        if self.palettes.last().is_none_or(|last| last != palette) {
            self.palettes.push(palette.to_vec());
        }
        self.chosen.push(self.palettes.len() - 1);
        self.indices.push(indices);
    }

    /// Finds what changes from frame to frame and returns the number of pieces.
    /// `lossy` 0 is exact; higher values up to 200 trade noise for size.
    pub fn plan(&mut self, lossy: u32) -> usize {
        self.pieces.clear();
        for i in 0..self.frames.len() {
            let indices = self.indices[i].clone();
            self.draw(i, indices, lossy);
        }
        self.pieces.len()
    }

    /// Takes the colors of a frame and adds its piece, when something changed.
    /// Returns the number of pieces. Only for frames without clear pixels.
    pub fn settle(&mut self, index: usize, palette: &[u8], indices: Vec<u8>, lossy: u32) -> usize {
        self.set_indices(index, palette, Vec::new());
        self.draw(index, indices, lossy);
        // The newest frame stays to be compared with the next one.
        if index > 0 {
            self.frames[index - 1] = Vec::new();
        }
        self.pieces.len()
    }

    /// Color numbers of a piece, for `gif_pack`.
    pub fn piece_pixels(&mut self, piece: usize) -> Vec<u8> {
        std::mem::take(&mut self.pieces[piece].pixels)
    }

    /// Palette of a piece, for `gif_pack`.
    pub fn piece_palette(&self, piece: usize) -> Vec<u8> {
        self.palettes[self.pieces[piece].palette].as_bytes().to_vec()
    }

    /// Writes the file from the packed pieces.
    pub fn finish(&self, packed: Vec<js_sys::Uint8Array>) -> Vec<u8> {
        self.write(packed.into_iter().map(|piece| piece.to_vec()))
    }
}

impl GifBuilder {
    fn draw(&mut self, i: usize, mut indices: Vec<u8>, lossy: u32) {
        let tolerance = (lossy * 3) as i32;
        if i == 0 {
            self.shown = vec![CLEAR; self.width * self.height];
            self.elapsed = 0;
        }
        let palette = self.chosen[i];
        let clear = self.palettes[palette].len() as u8;
        for ((index, pixel), shown) in indices.iter_mut().zip(&self.frames[i]).zip(&mut self.shown) {
            if pixel.a == 0 || !self.redraw && shown.a > 0 && distance(*pixel, *shown) <= tolerance {
                *index = clear;
            } else {
                *shown = *pixel;
            }
        }
        self.elapsed += self.delays[i];
        let until = self.elapsed;
        let bounds = bounds(&indices, self.width, clear);
        if bounds.is_none()
            && !self.redraw
            && let Some(last) = self.pieces.last_mut()
        {
            last.until = until;
            return;
        }
        let (x, y, w, h) = bounds.unwrap_or((0, 0, 1, 1));
        let pixels = (y..y + h)
            .flat_map(|row| &indices[row * self.width + x..row * self.width + x + w])
            .copied()
            .collect();
        self.pieces.push(Piece { palette, bounds: (x, y, w, h), pixels, until });
    }

    fn write(&self, packed: impl Iterator<Item = Vec<u8>>) -> Vec<u8> {
        let shared = self.palettes.len() == 1;
        let mut out = b"GIF89a".to_vec();
        out.extend((self.width as u16).to_le_bytes());
        out.extend((self.height as u16).to_le_bytes());
        if shared {
            out.extend([0xF0 | table_bits(&self.palettes[0]) as u8 - 1, 0, 0]);
            write_palette(&mut out, &self.palettes[0]);
        } else {
            out.extend([0x70, 0, 0]);
        }
        if self.loops >= 0 && self.frames.len() > 1 {
            out.extend(b"\x21\xFF\x0BNETSCAPE2.0\x03\x01");
            out.extend((self.loops as u16).to_le_bytes());
            out.push(0);
        }
        let mut written = 0;
        for (piece, data) in self.pieces.iter().zip(packed) {
            let palette = &self.palettes[piece.palette];
            // Rounding against the running total keeps long animations in time.
            let delay = if self.frames.len() > 1 {
                ((piece.until + 5) / 10).saturating_sub(written).max(2)
            } else {
                0
            };
            written += delay;
            let disposal = if self.redraw { 2 } else { 1 };
            out.extend([0x21, 0xF9, 4, disposal << 2 | 1]);
            out.extend((delay.min(65535) as u16).to_le_bytes());
            out.extend([palette.len() as u8, 0, 0x2C]);
            let (x, y, w, h) = piece.bounds;
            for value in [x, y, w, h] {
                out.extend((value as u16).to_le_bytes());
            }
            let bits = table_bits(palette);
            if shared {
                out.push(0);
            } else {
                out.push(0x80 | bits as u8 - 1);
                write_palette(&mut out, palette);
            }
            out.push(bits.max(2) as u8);
            for block in data.chunks(255) {
                out.push(block.len() as u8);
                out.extend(block);
            }
            out.push(0);
        }
        out.push(0x3B);
        out
    }
}

fn attributes(colors: u32, speed: i32) -> Result<imagequant::Attributes, imagequant::Error> {
    let mut attributes = imagequant::new();
    // One slot stays free for the transparent index.
    attributes.set_max_colors(colors.clamp(3, 256) - 1)?;
    attributes.set_speed(speed)?;
    Ok(attributes)
}

/// A frame drawn with a palette.
#[wasm_bindgen]
pub struct Remapped {
    palette: Vec<RGBA8>,
    indices: Vec<u8>,
}

#[wasm_bindgen]
impl Remapped {
    #[wasm_bindgen(getter)]
    pub fn palette(&self) -> Vec<u8> {
        self.palette.as_bytes().to_vec()
    }

    pub fn into_indices(self) -> Vec<u8> {
        self.indices
    }
}

/// Draws a frame with `palette`, or with up to `colors` of its own when that is empty.
#[wasm_bindgen]
pub fn gif_remap(
    rgba: &[u8],
    width: u32,
    height: u32,
    palette: &[u8],
    colors: u32,
    dither: f32,
) -> Result<Remapped, JsError> {
    remap(rgba.as_rgba(), width as usize, height as usize, palette.as_rgba(), colors, dither)
        .map_err(err)
}

pub(crate) fn remap(
    frame: &[RGBA8],
    width: usize,
    height: usize,
    palette: &[RGBA8],
    colors: u32,
    dither: f32,
) -> Result<Remapped, imagequant::Error> {
    let mut attributes = attributes(colors, if palette.is_empty() { 7 } else { 4 })?;
    let mut picture = attributes.new_image_borrowed(frame, width, height, 0.0)?;
    let mut result = if palette.is_empty() {
        attributes.quantize(&mut picture)?
    } else {
        attributes.set_max_colors((palette.len() as u32).max(2))?;
        QuantizationResult::from_palette(&attributes, palette, 0.0)?
    };
    result.set_dithering_level(dither)?;
    let (found, mut indices) = result.remapped(&mut picture)?;
    if palette.is_empty() {
        return Ok(Remapped { palette: found, indices });
    }
    // The library sorts the colors its own way.
    let order: Vec<u8> = found
        .iter()
        .map(|color| {
            let nearest = palette.iter().enumerate().min_by_key(|(_, other)| {
                distance(*color, **other) + (color.a as i32 - other.a as i32).pow(2)
            });
            nearest.map_or(0, |(i, _)| i as u8)
        })
        .collect();
    for index in &mut indices {
        *index = order[*index as usize];
    }
    Ok(Remapped { palette: palette.to_vec(), indices })
}

/// Compresses color numbers. Higher `lossy` levels swap colors for similar ones.
#[wasm_bindgen]
pub fn gif_pack(pixels: &[u8], palette: &[u8], lossy: u32) -> Vec<u8> {
    let palette = palette.as_rgba();
    Lzw::new().encode(pixels, palette, table_bits(palette).max(2), lossy)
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
    /// Single colors similar to each color of the palette.
    starts: Vec<Vec<Step>>,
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
            starts: Vec::new(),
        }
    }

    fn encode(&mut self, pixels: &[u8], palette: &[RGBA8], bits: u32, lossy: u32) -> Vec<u8> {
        let clear_code = 1u16 << bits;
        let mut out = Bits { out: Vec::new(), buffer: 0, used: 0 };
        let mut next = clear_code + 2;
        let mut size = bits + 1;
        self.reset(clear_code);
        out.push(clear_code, size);
        let limit = (lossy * 10) as i32;
        if lossy > 0 {
            let codes = (palette.len() as u16 + 1).min(clear_code);
            self.starts = (0..codes)
                .map(|wanted| {
                    let step = |code| {
                        let (carry, error) = compare(wanted as u8, code as u8, [0; 3], palette, limit)?;
                        Some(Step { node: code, length: 1, carry, error })
                    };
                    (0..codes).filter_map(step).collect()
                })
                .collect();
        }

        let mut at = 0;
        while at < pixels.len() {
            let (node, length) = if lossy == 0 {
                self.longest_exact(&pixels[at..])
            } else {
                self.longest_similar(&pixels[at..], palette, limit)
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
        limit: i32,
    ) -> (u16, usize) {
        let mut best = Step { node: pixels[0] as u16, length: 1, carry: [0; 3], error: 0 };
        self.stack.clear();
        self.stack.extend_from_slice(&self.starts[pixels[0] as usize]);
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
        let palette = if per_frame { Vec::new() } else { builder.palette(256).ok().unwrap() };
        for i in 0..builder.length() {
            let made = gif_remap(&builder.frame(i), 97, 50, &palette, 256, 0.0).ok().unwrap();
            builder.set_indices(i, &made.palette(), made.into_indices());
        }
        let packed: Vec<_> = (0..builder.plan(lossy))
            .map(|i| gif_pack(&builder.piece_pixels(i), &builder.piece_palette(i), lossy))
            .collect();
        let gif = builder.write(packed.into_iter());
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
    fn batches_make_the_same_file() {
        let mut frames: Vec<_> = (0..9).map(|i| picture(97, 50, i * 3)).collect();
        frames.insert(4, frames[3].clone());
        let mut builder = GifBuilder::new(97, 50, 0).ok().unwrap();
        frames.iter().for_each(|frame| builder.add(frame, 70).ok().unwrap());
        let palette = builder.palette(256).ok().unwrap();
        let mut whole = GifBuilder::new(97, 50, 0).ok().unwrap();
        let mut parts = GifBuilder::new(97, 50, 0).ok().unwrap();
        let made = |builder: &GifBuilder, i| {
            gif_remap(&builder.frame(i), 97, 50, &palette, 256, 0.0).ok().unwrap().into_indices()
        };
        let pack = |builder: &mut GifBuilder, i| {
            gif_pack(&builder.piece_pixels(i), &builder.piece_palette(i), 20)
        };
        frames.iter().for_each(|frame| whole.add(frame, 70).ok().unwrap());
        for i in 0..whole.length() {
            let indices = made(&whole, i);
            whole.set_indices(i, &palette, indices);
        }
        let expected: Vec<_> = (0..whole.plan(20)).map(|i| pack(&mut whole, i)).collect();
        let (mut packed, mut done) = (Vec::new(), 0);
        for batch in frames.chunks(4) {
            batch.iter().for_each(|frame| parts.add(frame, 70).ok().unwrap());
            while done < parts.length() {
                let indices = made(&parts, done);
                let pieces = parts.settle(done, &palette, indices, 20);
                done += 1;
                packed.extend((packed.len()..pieces).map(|i| pack(&mut parts, i)).collect::<Vec<_>>());
            }
        }
        assert!(whole.write(expected.into_iter()) == parts.write(packed.into_iter()));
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
