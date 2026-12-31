//! Reads still pictures. The module for rare formats uses this file too.

use std::io::Cursor;

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use wasm_bindgen::prelude::*;

use crate::err;

/// An 8-bit RGBA picture.
#[wasm_bindgen]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    data: Vec<u8>,
}

#[wasm_bindgen]
impl Raster {
    /// Moves the pixels out to JavaScript.
    pub fn into_data(self) -> Vec<u8> {
        self.data
    }
}

fn reader<'a>(bytes: &'a [u8], format: &str) -> Result<ImageReader<Cursor<&'a [u8]>>, JsError> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(err)?;
    if reader.format().is_none()
        && let Some(format) = ImageFormat::from_extension(format)
    {
        reader.set_format(format);
    }
    reader.no_limits();
    Ok(reader)
}

/// Width and height from the file's header, without decoding any pixels.
#[wasm_bindgen]
pub fn dimensions(bytes: &[u8], format: &str) -> Result<Vec<u32>, JsError> {
    let (width, height) = reader(bytes, format)?.into_dimensions().map_err(err)?;
    Ok(vec![width, height])
}

/// Decodes a still image and applies its EXIF orientation. `format` is a file
/// extension, needed for formats without a signature such as TGA.
#[wasm_bindgen]
pub fn decode(bytes: &[u8], format: &str) -> Result<Raster, JsError> {
    let reader = reader(bytes, format)?;
    let mut decoder = reader.into_decoder().map_err(err)?;
    let orientation = decoder.orientation().map_err(err)?;
    let mut picture = DynamicImage::from_decoder(decoder).map_err(err)?;
    picture.apply_orientation(orientation);
    let rgba = picture.into_rgba8();
    Ok(Raster { width: rgba.width(), height: rgba.height(), data: rgba.into_raw() })
}
