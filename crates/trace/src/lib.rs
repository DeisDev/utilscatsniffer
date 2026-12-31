//! Turns pictures into drawings made of shapes.

use vtracer::{ColorImage, Config, FitMode, Preset};
use wasm_bindgen::prelude::*;

/// Returns an SVG. `detail` goes from 1 to 100. `colors` is the most colors to
/// use, 2 for black and white, or 0 to let the picture decide. `shapes` is
/// `curves`, `lines` or `pixels`.
#[wasm_bindgen]
pub fn trace(pixels: Vec<u8>, width: usize, height: usize, detail: u32, colors: usize, shapes: &str) -> Result<String, JsError> {
    let detail = detail.clamp(1, 100) as f64 / 100.0;
    let mut config = Config::from_preset(if colors == 2 { Preset::Bw } else { Preset::Poster });
    config.mode = match shapes {
        "pixels" => FitMode::Pixel,
        "lines" => FitMode::Polygon,
        _ => FitMode::Spline,
    };
    config.optimize = 2;
    config.path_precision = Some(if detail > 0.9 { 2 } else { 1 });
    if shapes == "pixels" {
        // Every pixel counts in pixel art.
        config.filter_speckle = 0;
        config.layer_difference = 0;
    } else {
        config.filter_speckle = (1.0 + (1.0 - detail) * 11.0).round() as usize;
        config.layer_difference = (6.0 + (1.0 - detail) * 58.0).round() as i32;
        config.simplify = Some(0.3 + (1.0 - detail) * 1.5);
    }
    if colors > 2 {
        config.max_colors = Some(colors);
    }
    let image = ColorImage { pixels, width, height };
    let pipeline = config.build().map_err(|e| JsError::new(&e.to_string()))?;
    pipeline.to_svg(&image).map_err(|e| JsError::new(&e.to_string()))
}
