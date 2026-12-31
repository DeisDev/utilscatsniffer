//! Picture formats few people use. Kept apart, because they make up a quarter of the image module.

#[path = "../../image/src/read.rs"]
mod read;

pub use read::{Raster, decode, dimensions};

use std::io::Cursor;

use image::{DynamicImage, ImageFormat, RgbaImage};
use wasm_bindgen::prelude::*;

pub(crate) fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

#[wasm_bindgen]
pub fn encode(data: Vec<u8>, width: u32, height: u32, format: &str) -> Result<Vec<u8>, JsError> {
    let opaque = data.iter().skip(3).step_by(4).all(|a| *a == 255);
    let rgba = RgbaImage::from_raw(width, height, data).ok_or_else(|| err("bad size"))?;
    let picture = DynamicImage::from(rgba);
    let mut out = Cursor::new(Vec::new());
    match format {
        "tiff" if opaque => picture.into_rgb8().write_to(&mut out, ImageFormat::Tiff),
        "tiff" => picture.write_to(&mut out, ImageFormat::Tiff),
        "tga" => picture.write_to(&mut out, ImageFormat::Tga),
        "qoi" => picture.write_to(&mut out, ImageFormat::Qoi),
        other => return Err(err(format!("cannot write {other}"))),
    }
    .map_err(err)?;
    Ok(out.into_inner())
}
