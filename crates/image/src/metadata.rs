use img_parts::{Bytes, ImageEXIF, jpeg::Jpeg, png::Png, webp::WebP};
use wasm_bindgen::prelude::*;

use crate::err;

/// Raw EXIF block of a JPEG, PNG or WebP file, with its orientation reset
/// because decoded pixels are already upright.
#[wasm_bindgen]
pub fn exif(bytes: Vec<u8>) -> Option<Vec<u8>> {
    let bytes = Bytes::from(bytes);
    let mut exif = Jpeg::from_bytes(bytes.clone())
        .ok()
        .and_then(|f| f.exif())
        .or_else(|| Png::from_bytes(bytes.clone()).ok().and_then(|f| f.exif()))
        .or_else(|| WebP::from_bytes(bytes).ok().and_then(|f| f.exif()))?
        .to_vec();
    reset_orientation(&mut exif);
    Some(exif)
}

#[wasm_bindgen]
pub fn with_exif(bytes: Vec<u8>, format: &str, exif: Vec<u8>) -> Result<Vec<u8>, JsError> {
    let (bytes, exif) = (Bytes::from(bytes), Some(Bytes::from(exif)));
    let mut out = Vec::new();
    match format {
        "jpeg" => {
            let mut file = Jpeg::from_bytes(bytes).map_err(err)?;
            file.set_exif(exif);
            file.encoder().write_to(&mut out).map_err(err)?;
        }
        "png" => {
            let mut file = Png::from_bytes(bytes).map_err(err)?;
            file.set_exif(exif);
            file.encoder().write_to(&mut out).map_err(err)?;
        }
        "webp" => {
            let mut file = WebP::from_bytes(bytes).map_err(err)?;
            file.set_exif(exif);
            file.encoder().write_to(&mut out).map_err(err)?;
        }
        other => return Err(err(format!("cannot store EXIF in {other}"))),
    }
    Ok(out)
}

/// Sets tag 0x0112 of the first directory to 1 (upright).
fn reset_orientation(exif: &mut [u8]) -> Option<()> {
    let little = match exif.get(..4)? {
        [b'I', b'I', 42, 0] => true,
        [b'M', b'M', 0, 42] => false,
        _ => return None,
    };
    let u16_at = |e: &[u8], at: usize| {
        let b: [u8; 2] = e.get(at..at + 2)?.try_into().ok()?;
        Some(if little { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
    };
    let b: [u8; 4] = exif.get(4..8)?.try_into().ok()?;
    let directory = if little { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) } as usize;
    let count = u16_at(exif, directory)? as usize;
    for i in 0..count {
        let entry = directory + 2 + i * 12;
        if u16_at(exif, entry)? == 0x0112 {
            let one = if little { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() };
            exif.get_mut(entry + 8..entry + 10)?.copy_from_slice(&one);
        }
    }
    Some(())
}
