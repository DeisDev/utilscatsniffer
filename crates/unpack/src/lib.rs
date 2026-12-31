//! Unpacks the parts of LibreOffice. Kept apart from the archive module, which is far bigger.

use std::io::Read;

use lzma_rust2::XzReader;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn unpack(data: &[u8], size: usize) -> Result<Vec<u8>, JsError> {
    let mut out = Vec::with_capacity(size);
    XzReader::new(data, false).read_to_end(&mut out).map_err(|e| JsError::new(&e.to_string()))?;
    Ok(out)
}
