use std::io::{Read, Seek, SeekFrom};

use js_sys::{Function, Uint8Array};
use symphonia::core::io::MediaSource;
use wasm_bindgen::prelude::*;

const WINDOW: u64 = 256 * 1024;

/// Reads a browser file in pieces through a `(start, end) => Uint8Array`
/// callback, so large files are never loaded whole.
#[wasm_bindgen]
#[derive(Clone)]
pub struct FileSource {
    read: Function,
    size: u64,
    at: u64,
    window: Vec<u8>,
    window_start: u64,
}

// SAFETY: Symphonia requires Send and Sync, but this module is built without
// threads and each worker owns its own instance.
unsafe impl Send for FileSource {}
unsafe impl Sync for FileSource {}

#[wasm_bindgen]
impl FileSource {
    #[wasm_bindgen(constructor)]
    pub fn new(read: Function, size: f64) -> FileSource {
        FileSource { read, size: size as u64, at: 0, window: Vec::new(), window_start: 0 }
    }
}

impl Read for FileSource {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.size || out.is_empty() {
            return Ok(0);
        }
        let end = self.window_start + self.window.len() as u64;
        if self.at < self.window_start || self.at >= end {
            let until = (self.at + WINDOW.max(out.len() as u64)).min(self.size);
            let bytes = self
                .read
                .call2(&JsValue::NULL, &(self.at as f64).into(), &(until as f64).into())
                .map_err(|_| std::io::Error::other("the file could not be read"))?;
            self.window = Uint8Array::new(&bytes).to_vec();
            self.window_start = self.at;
        }
        let from = (self.at - self.window_start) as usize;
        let count = out.len().min(self.window.len() - from);
        out[..count].copy_from_slice(&self.window[from..from + count]);
        self.at += count as u64;
        Ok(count)
    }
}

impl Seek for FileSource {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let target = match to {
            SeekFrom::Start(at) => at as i64,
            SeekFrom::Current(by) => self.at as i64 + by,
            SeekFrom::End(by) => self.size as i64 + by,
        };
        self.at = u64::try_from(target)
            .map_err(|_| std::io::Error::other("seek before the start of the file"))?;
        Ok(self.at)
    }
}

impl MediaSource for FileSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        Some(self.size)
    }
}
