use wasm_bindgen::prelude::*;

use crate::err;

/// Joins separately encoded still WebP files into one animated WebP.
#[wasm_bindgen]
pub struct WebpMuxer {
    width: u32,
    height: u32,
    loops: u16,
    alpha: bool,
    frames: Vec<u8>,
}

#[wasm_bindgen]
impl WebpMuxer {
    #[wasm_bindgen(constructor)]
    pub fn new(width: u32, height: u32, loops: u16) -> WebpMuxer {
        WebpMuxer { width, height, loops, alpha: false, frames: Vec::new() }
    }

    /// Adds a picture that replaces a part of the canvas. `x` and `y` must be even.
    #[allow(clippy::too_many_arguments)]
    pub fn add(&mut self, webp: &[u8], delay: u32, x: u32, y: u32, width: u32, height: u32) -> Result<(), JsError> {
        let mut payload = Vec::new();
        let mut at = 12;
        while let Some(header) = webp.get(at..at + 8) {
            let size = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
            let end = at + 8 + size + (size & 1);
            let chunk = webp.get(at..end.min(webp.len())).ok_or_else(|| err("bad WebP"))?;
            match &header[..4] {
                b"ALPH" => {
                    self.alpha = true;
                    payload.extend_from_slice(chunk);
                }
                b"VP8L" => {
                    // Bit 28 of the lossless header says whether alpha is used.
                    self.alpha |= chunk.get(12).is_some_and(|b| b & 0x10 != 0);
                    payload.extend_from_slice(chunk);
                }
                b"VP8 " => payload.extend_from_slice(chunk),
                _ => {}
            }
            at = end;
        }
        if payload.is_empty() {
            return Err(err("WebP without image data"));
        }
        if payload.len() % 2 == 1 {
            payload.push(0);
        }
        let mut frame = Vec::with_capacity(payload.len() + 16);
        frame.extend(u24(x / 2));
        frame.extend(u24(y / 2));
        frame.extend(u24(width - 1));
        frame.extend(u24(height - 1));
        frame.extend(u24(delay));
        // Replace the canvas instead of blending, so transparent pixels clear old ones.
        frame.push(0b10);
        frame.extend(payload);
        chunk(&mut self.frames, b"ANMF", &frame);
        Ok(())
    }

    pub fn finish(self) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        let mut header = vec![if self.alpha { 0x12 } else { 0x02 }, 0, 0, 0];
        header.extend(u24(self.width - 1));
        header.extend(u24(self.height - 1));
        chunk(&mut body, b"VP8X", &header);
        let mut control = vec![0; 4];
        control.extend(self.loops.to_le_bytes());
        chunk(&mut body, b"ANIM", &control);
        body.extend(self.frames);
        let mut out = Vec::new();
        chunk(&mut out, b"RIFF", &body);
        out
    }
}

fn u24(value: u32) -> [u8; 3] {
    let b = value.to_le_bytes();
    [b[0], b[1], b[2]]
}

fn chunk(out: &mut Vec<u8>, name: &[u8; 4], data: &[u8]) {
    out.extend(name);
    out.extend((data.len() as u32).to_le_bytes());
    out.extend(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}
