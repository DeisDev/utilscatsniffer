use std::io::Cursor;

use fast_image_resize::{
    FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer, images::Image, images::ImageRef,
};
use image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageFormat, ImageReader,
    RgbImage, RgbaImage,
};
use rgb::{FromSlice, RGBA};
use wasm_bindgen::prelude::*;

use crate::err;

/// An 8-bit RGBA picture.
#[wasm_bindgen]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    pub(crate) data: Vec<u8>,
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

pub(crate) fn resize_rgba(
    data: &[u8],
    (width, height): (u32, u32),
    (to_width, to_height): (u32, u32),
    filter: &str,
) -> Result<Vec<u8>, JsError> {
    let source = ImageRef::new(width, height, data, PixelType::U8x4).map_err(err)?;
    let mut target = Image::new(to_width, to_height, PixelType::U8x4);
    let algorithm = match filter {
        "nearest" => ResizeAlg::Nearest,
        "bilinear" => ResizeAlg::Convolution(FilterType::Bilinear),
        "mitchell" => ResizeAlg::Convolution(FilterType::Mitchell),
        _ => ResizeAlg::Convolution(FilterType::Lanczos3),
    };
    let opaque = data.as_rgba().iter().all(|p| p.a == 255);
    let options = ResizeOptions::new().resize_alg(algorithm).use_alpha(!opaque);
    Resizer::new().resize(&source, &mut target, &options).map_err(err)?;
    Ok(target.into_vec())
}

#[wasm_bindgen]
pub fn resize(
    data: &[u8],
    width: u32,
    height: u32,
    to_width: u32,
    to_height: u32,
    filter: &str,
) -> Result<Vec<u8>, JsError> {
    resize_rgba(data, (width, height), (to_width, to_height), filter)
}

/// Blends the picture onto a solid background, for formats without transparency.
#[wasm_bindgen]
pub fn flatten(data: &mut [u8], r: u8, g: u8, b: u8) {
    for p in data.as_rgba_mut() {
        let a = p.a as u32;
        if a == 255 {
            continue;
        }
        let mix = |c: u8, back: u8| ((c as u32 * a + back as u32 * (255 - a) + 127) / 255) as u8;
        *p = RGBA { r: mix(p.r, r), g: mix(p.g, g), b: mix(p.b, b), a: 255 };
    }
}

/// Encodes the simple formats that need no quality settings.
#[wasm_bindgen]
pub fn encode(data: Vec<u8>, width: u32, height: u32, format: &str) -> Result<Vec<u8>, JsError> {
    let mut out = Cursor::new(Vec::new());
    let opaque = data.as_rgba().iter().all(|p| p.a == 255);
    let rgba = || RgbaImage::from_raw(width, height, data.clone()).ok_or_else(|| err("bad size"));
    let rgb = || -> Result<RgbImage, JsError> { Ok(DynamicImage::from(rgba()?).into_rgb8()) };
    match format {
        "png" => {
            use image::codecs::png::{CompressionType, FilterType, PngEncoder};
            PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::Adaptive)
                .write_image(&data, width, height, ExtendedColorType::Rgba8)
                .map_err(err)?;
        }
        "ico" => {
            // Every size Windows picks from, down-scaled from the source and never enlarged.
            use image::codecs::ico::{IcoEncoder, IcoFrame};
            let sizes = [256u32, 128, 64, 48, 32, 24, 16];
            let longest = width.max(height);
            let mut square = RgbaImage::new(longest, longest);
            image::imageops::replace(
                &mut square,
                &rgba()?,
                ((longest - width) / 2) as i64,
                ((longest - height) / 2) as i64,
            );
            let mut frames = Vec::new();
            for size in sizes.into_iter().filter(|s| *s <= longest.max(16)) {
                let pixels = resize_rgba(square.as_raw(), (longest, longest), (size, size), "lanczos")?;
                frames.push(IcoFrame::as_png(&pixels, size, size, ExtendedColorType::Rgba8).map_err(err)?);
            }
            IcoEncoder::new(&mut out).encode_images(&frames).map_err(err)?;
        }
        "bmp" if opaque => rgb()?.write_to(&mut out, ImageFormat::Bmp).map_err(err)?,
        "bmp" => rgba()?.write_to(&mut out, ImageFormat::Bmp).map_err(err)?,
        "tiff" if opaque => rgb()?.write_to(&mut out, ImageFormat::Tiff).map_err(err)?,
        "tiff" => rgba()?.write_to(&mut out, ImageFormat::Tiff).map_err(err)?,
        "tga" => rgba()?.write_to(&mut out, ImageFormat::Tga).map_err(err)?,
        "qoi" => rgba()?.write_to(&mut out, ImageFormat::Qoi).map_err(err)?,
        other => return Err(err(format!("cannot write {other}"))),
    }
    Ok(out.into_inner())
}

/// Reduces the picture to a palette and writes an indexed PNG. The result still
/// benefits from a lossless optimizer pass. `speed` goes from 1 to 10.
#[wasm_bindgen]
pub fn quantize_png(
    data: &[u8],
    width: u32,
    height: u32,
    colors: u32,
    dither: f32,
    speed: i32,
) -> Result<Vec<u8>, JsError> {
    let mut attributes = imagequant::new();
    attributes.set_max_colors(colors.clamp(2, 256)).map_err(err)?;
    attributes.set_speed(speed).map_err(err)?;
    let mut picture = attributes
        .new_image_borrowed(data.as_rgba(), width as usize, height as usize, 0.0)
        .map_err(err)?;
    let mut quantized = attributes.quantize(&mut picture).map_err(err)?;
    quantized.set_dithering_level(dither).map_err(err)?;
    let (palette, indices) = quantized.remapped(&mut picture).map_err(err)?;

    let depth = match palette.len() {
        0..=2 => png::BitDepth::One,
        3..=4 => png::BitDepth::Two,
        5..=16 => png::BitDepth::Four,
        _ => png::BitDepth::Eight,
    };
    let bits = depth as usize;
    let packed = if bits == 8 {
        indices
    } else {
        indices
            .chunks(width as usize)
            .flat_map(|row| {
                row.chunks(8 / bits).map(|group| {
                    group.iter().enumerate().fold(0u8, |byte, (i, index)| {
                        byte | index << (8 - bits * (i + 1))
                    })
                })
            })
            .collect()
    };

    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width, height);
    encoder.set_color(png::ColorType::Indexed);
    encoder.set_depth(depth);
    encoder.set_palette(palette.iter().flat_map(|c| [c.r, c.g, c.b]).collect::<Vec<_>>());
    if palette.iter().any(|c| c.a < 255) {
        encoder.set_trns(palette.iter().map(|c| c.a).collect::<Vec<_>>());
    }
    let mut writer = encoder.write_header().map_err(err)?;
    writer.write_image_data(&packed).map_err(err)?;
    writer.finish().map_err(err)?;
    Ok(out)
}
