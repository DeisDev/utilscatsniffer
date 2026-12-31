mod animation;
mod gif;
mod metadata;
mod read;
mod still;
mod webp_mux;

pub use animation::Animation;
pub use gif::{GifBuilder, Remapped, gif_pack, gif_remap};
pub use metadata::{exif, with_exif};
pub use read::{Raster, decode, dimensions};
pub use still::{encode, flatten, png_join, png_palette, png_remap, quantize_png, resize};
pub use webp_mux::WebpMuxer;

use wasm_bindgen::JsError;

pub(crate) fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}
