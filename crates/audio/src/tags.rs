use std::io::Cursor;

use lofty::{
    config::WriteOptions,
    file::TaggedFileExt,
    probe::Probe,
    tag::{Tag, TagExt},
};
use wasm_bindgen::prelude::*;

use crate::source::FileSource;

/// Copies title, artist, cover art and other tags from `source` into `target`.
/// Returns nothing when there is nothing to copy or the format has no tags.
#[wasm_bindgen]
pub fn copy_tags(source: FileSource, target: Vec<u8>) -> Option<Vec<u8>> {
    let from = Probe::new(source).guess_file_type().ok()?.read().ok()?;
    let mut merged = from.primary_tag().or_else(|| from.first_tag())?.clone();
    if merged.is_empty() {
        return None;
    }
    write(&mut merged, target)
}

fn write(tag: &mut Tag, target: Vec<u8>) -> Option<Vec<u8>> {
    let file = Probe::new(Cursor::new(&target)).guess_file_type().ok()?.read().ok()?;
    tag.re_map(file.primary_tag_type());
    let mut out = Cursor::new(target);
    tag.save_to(&mut out, WriteOptions::default()).ok()?;
    Some(out.into_inner())
}

/// Embedded cover picture.
#[wasm_bindgen]
pub fn cover(source: FileSource) -> Option<Vec<u8>> {
    let file = Probe::new(source).guess_file_type().ok()?.read().ok()?;
    let tag = file.primary_tag().or_else(|| file.first_tag())?;
    Some(tag.pictures().first()?.data().to_vec())
}
