use std::io::Cursor;

use image::{
    AnimationDecoder,
    codecs::{gif::GifDecoder, png::PngDecoder, webp::WebPDecoder},
};
use wasm_bindgen::prelude::*;

use crate::{err, still::resize_rgba};

/// Fully composited frames of a GIF, animated WebP or APNG.
#[wasm_bindgen]
pub struct Animation {
    pub width: u32,
    pub height: u32,
    frames: Vec<Vec<u8>>,
    delays: Vec<u32>,
}

#[wasm_bindgen]
impl Animation {
    #[wasm_bindgen(constructor)]
    pub fn open(bytes: &[u8]) -> Result<Animation, JsError> {
        let source = Cursor::new(bytes);
        let frames = match bytes {
            [b'G', b'I', b'F', ..] => GifDecoder::new(source).map_err(err)?.into_frames(),
            [b'R', b'I', b'F', b'F', ..] => WebPDecoder::new(source).map_err(err)?.into_frames(),
            _ => PngDecoder::new(source).map_err(err)?.apng().map_err(err)?.into_frames(),
        };
        let mut animation =
            Animation { width: 0, height: 0, frames: Vec::new(), delays: Vec::new() };
        for frame in frames {
            // A damaged tail should not cost the frames before it.
            let frame = match frame {
                Ok(frame) => frame,
                Err(_) if !animation.frames.is_empty() => break,
                Err(e) => return Err(err(e)),
            };
            let (numerator, denominator) = frame.delay().numer_denom_ms();
            let delay = numerator / denominator.max(1);
            let pixels = frame.into_buffer();
            (animation.width, animation.height) = pixels.dimensions();
            animation.frames.push(pixels.into_raw());
            // Browsers play delays of 10 ms and below as 100 ms.
            animation.delays.push(if delay <= 10 { 100 } else { delay });
        }
        if animation.frames.is_empty() {
            return Err(err("no frames"));
        }
        Ok(animation)
    }

    #[wasm_bindgen(getter)]
    pub fn length(&self) -> usize {
        self.frames.len()
    }

    #[wasm_bindgen(getter)]
    pub fn delays(&self) -> Vec<u32> {
        self.delays.clone()
    }

    /// One frame, scaled when the requested size differs.
    pub fn frame(&self, index: usize, width: u32, height: u32) -> Result<Vec<u8>, JsError> {
        let frame = self.frames.get(index).ok_or_else(|| err("no such frame"))?;
        if (width, height) == (self.width, self.height) {
            return Ok(frame.clone());
        }
        resize_rgba(frame, (self.width, self.height), (width, height), "lanczos")
    }
}
