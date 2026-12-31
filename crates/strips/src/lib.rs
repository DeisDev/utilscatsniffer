//! Compresses files for ZIP and the pixels of PNGs in strips, so several cores can share them.

use wasm_bindgen::prelude::*;
use zenflate::{
    CompressionLevel, Unstoppable, crc32,
    png::{StripCompressor, StripHistory, StripKind},
};

/// `data` starts with `history` bytes of the strip before, which are only looked at.
#[wasm_bindgen]
pub fn compress(data: &[u8], history: usize, last: bool, level: u32) -> Result<Vec<u8>, JsError> {
    let (before, strip) = data.split_at(history);
    let mut out = vec![0; StripCompressor::bound(strip.len())];
    let size = StripCompressor::new(CompressionLevel::libdeflate(level))
        .compress_with_history(StripHistory(before), strip, &mut out, StripKind::from_is_last(last), Unstoppable)
        .map_err(|e| JsError::new(&e.to_string()))?;
    out.truncate(size);
    Ok(out)
}

#[wasm_bindgen]
pub fn checksum(data: &[u8]) -> u32 {
    crc32(0, data)
}
