mod animation;
mod gif;
mod metadata;
mod still;
mod webp_mux;

pub use animation::Animation;
pub use gif::{GifBuilder, Remapped, gif_pack, gif_remap};
pub use metadata::{exif, with_exif};
pub use still::{Raster, decode, dimensions, encode, flatten, quantize_png, resize};
pub use webp_mux::WebpMuxer;

use wasm_bindgen::JsError;

pub(crate) fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}
