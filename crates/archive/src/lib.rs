//! Writes archives and reads 7z. Other formats are read by libarchive, which
//! knows many more but cannot decrypt 7z.

use std::io::{Cursor, Read, Seek, SeekFrom, Write};

use flate2::{Compression, write::GzEncoder};
use js_sys::{Function, Uint8Array};
use lzma_rust2::{XzOptions, XzWriter};
use sevenz_rust2::{
    ArchiveEntry, ArchiveReader, ArchiveWriter as SevenZip, EncoderConfiguration, Error, NtTime, Password,
    encoder_options::{AesEncoderOptions, Lzma2Options},
};
use wasm_bindgen::prelude::*;
use zip::{AesMode, CompressionMethod, DateTime, ZipWriter, write::SimpleFileOptions, write::StreamWriter};

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

/// Hands finished bytes to JavaScript in pieces of about a megabyte.
struct Sink {
    emit: Function,
    buffer: Vec<u8>,
}

impl Sink {
    fn new(emit: Function) -> Sink {
        Sink { emit, buffer: Vec::new() }
    }
}

impl Write for Sink {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.buffer.extend_from_slice(bytes);
        if self.buffer.len() >= 1 << 20 {
            self.flush()?;
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if !self.buffer.is_empty() {
            self.emit
                .call1(&JsValue::NULL, &Uint8Array::from(&self.buffer[..]))
                .map_err(|_| std::io::Error::other("output failed"))?;
            self.buffer.clear();
        }
        Ok(())
    }
}

/// Reads a browser file through a `(start, end) => Uint8Array` callback.
struct Source {
    read: Function,
    at: u64,
    size: u64,
    window: Cursor<Vec<u8>>,
}

impl Read for Source {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.window.position() == self.window.get_ref().len() as u64 {
            if self.at >= self.size {
                return Ok(0);
            }
            let end = (self.at + (1 << 20)).min(self.size);
            let bytes = self
                .read
                .call2(&JsValue::NULL, &(self.at as f64).into(), &(end as f64).into())
                .map_err(|_| std::io::Error::other("the file could not be read"))?;
            self.window = Cursor::new(Uint8Array::new(&bytes).to_vec());
            self.at = end;
        }
        self.window.read(out)
    }
}

impl Seek for Source {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let unread = self.window.get_ref().len() as u64 - self.window.position();
        let position = self.at - unread;
        let target = match to {
            SeekFrom::Start(target) => Some(target),
            SeekFrom::Current(by) => position.checked_add_signed(by),
            SeekFrom::End(by) => self.size.checked_add_signed(by),
        }
        .ok_or(std::io::ErrorKind::InvalidInput)?;
        let start = self.at - self.window.get_ref().len() as u64;
        if (start..=self.at).contains(&target) {
            self.window.set_position(target - start);
        } else {
            self.at = target;
            self.window = Cursor::new(Vec::new());
        }
        Ok(target)
    }
}

enum Kind {
    Zip { writer: Box<ZipWriter<StreamWriter<Sink>>>, level: i64, password: String },
    // The 7z header comes first and is written last, so this one stays in memory.
    SevenZip { writer: Box<SevenZip<Cursor<Vec<u8>>>>, sink: Sink },
    Tar(tar::Builder<Sink>),
    TarGz(tar::Builder<GzEncoder<Sink>>),
    TarXz(Box<tar::Builder<XzWriter<Sink>>>),
}

#[wasm_bindgen]
pub struct ArchiveWriter(Kind);

#[wasm_bindgen]
impl ArchiveWriter {
    /// `format`: zip, 7z, tar, tar.gz or tar.xz. `level`: 1 to 9.
    /// Only zip and 7z use the password.
    #[wasm_bindgen(constructor)]
    pub fn new(format: &str, level: u32, password: &str, emit: Function) -> Result<ArchiveWriter, JsError> {
        let sink = Sink::new(emit);
        Ok(ArchiveWriter(match format {
            "zip" => Kind::Zip {
                writer: Box::new(ZipWriter::new_stream(sink)),
                level: level as i64,
                password: password.into(),
            },
            "7z" => {
                let mut writer = SevenZip::new(Cursor::new(Vec::new())).map_err(err)?;
                let mut methods: Vec<EncoderConfiguration> = Vec::new();
                if !password.is_empty() {
                    methods.push(AesEncoderOptions::new(password.into()).into());
                }
                methods.push(Lzma2Options::from_level(level).into());
                writer.set_content_methods(methods);
                Kind::SevenZip { writer: Box::new(writer), sink }
            }
            "tar" => Kind::Tar(tar::Builder::new(sink)),
            "tar.gz" => Kind::TarGz(tar::Builder::new(GzEncoder::new(sink, Compression::new(level)))),
            "tar.xz" => Kind::TarXz(Box::new(tar::Builder::new(
                XzWriter::new(sink, XzOptions::with_preset(level)).map_err(err)?,
            ))),
            other => return Err(err(format!("unknown format {other}"))),
        }))
    }

    /// `modified` is in Unix milliseconds; `date` is the same moment as local
    /// year, month, day, hour, minute and second, which is what ZIP stores.
    pub fn add(
        &mut self,
        path: &str,
        size: f64,
        modified: f64,
        date: &[u16],
        read: Function,
    ) -> Result<(), JsError> {
        let size = size as u64;
        let mut source = Source { read, at: 0, size, window: Cursor::new(Vec::new()) };
        match &mut self.0 {
            Kind::Zip { writer, level, password } => {
                let mut options = SimpleFileOptions::default()
                    .compression_method(CompressionMethod::Deflated)
                    .compression_level(Some(*level))
                    .large_file(size >= u32::MAX as u64);
                if let [year, rest @ ..] = date
                    && let Ok(rest) = <[u16; 5]>::try_from(rest)
                {
                    let [month, day, hour, minute, second] = rest.map(|v| v as u8);
                    // ZIP dates start in 1980; older files keep the default date.
                    if let Ok(time) =
                        DateTime::from_date_and_time(*year, month, day, hour, minute, second)
                    {
                        options = options.last_modified_time(time);
                    }
                }
                if password.is_empty() {
                    writer.start_file(path, options).map_err(err)?;
                } else {
                    let options = options.with_aes_encryption(AesMode::Aes256, password);
                    writer.start_file(path, options).map_err(err)?;
                }
                std::io::copy(&mut source, writer).map_err(err)?;
            }
            Kind::SevenZip { writer, .. } => {
                let ticks = modified as i64 * 10_000 + 116_444_736_000_000_000;
                let entry = ArchiveEntry {
                    name: path.into(),
                    has_stream: size > 0,
                    has_last_modified_date: ticks > 0,
                    last_modified_date: NtTime::new(ticks.max(0) as u64),
                    ..Default::default()
                };
                writer.push_archive_entry(entry, (size > 0).then_some(source)).map_err(err)?;
            }
            Kind::Tar(tar) => append(tar, path, size, modified, source)?,
            Kind::TarGz(tar) => append(tar, path, size, modified, source)?,
            Kind::TarXz(tar) => append(tar, path, size, modified, source)?,
        }
        Ok(())
    }

    pub fn finish(self) -> Result<(), JsError> {
        let mut sink = match self.0 {
            Kind::Zip { writer, .. } => writer.finish().map_err(err)?.into_inner(),
            Kind::SevenZip { writer, mut sink } => {
                sink.write_all(writer.finish().map_err(err)?.get_ref()).map_err(err)?;
                sink
            }
            Kind::Tar(tar) => tar.into_inner().map_err(err)?,
            Kind::TarGz(tar) => tar.into_inner().and_then(GzEncoder::finish).map_err(err)?,
            Kind::TarXz(tar) => tar.into_inner().and_then(XzWriter::finish).map_err(err)?,
        };
        sink.flush().map_err(err)
    }
}

fn append<W: Write>(
    tar: &mut tar::Builder<W>,
    path: &str,
    size: u64,
    modified: f64,
    source: Source,
) -> Result<(), JsError> {
    let mut header = tar::Header::new_gnu();
    header.set_size(size);
    header.set_mode(0o644);
    header.set_mtime((modified / 1000.0).max(0.0) as u64);
    tar.append_data(&mut header, path, source).map_err(err)
}

/// Error messages here are codes that the page translates.
fn code(error: Error) -> JsError {
    JsError::new(match error {
        Error::PasswordRequired => "password",
        Error::MaybeBadPassword(_) => "wrongPassword",
        _ => "archive",
    })
}

#[wasm_bindgen]
pub struct SevenZipReader {
    inner: ArchiveReader<Source>,
    locked: bool,
}

#[wasm_bindgen]
impl SevenZipReader {
    #[wasm_bindgen(constructor)]
    pub fn new(read: Function, size: f64, password: &str) -> Result<SevenZipReader, JsError> {
        let source = Source { read, at: 0, size: size as u64, window: Cursor::new(Vec::new()) };
        // Listing works without a password unless the names are encrypted too.
        let inner = ArchiveReader::new(source, Password::from(password)).map_err(code)?;
        let archive = inner.archive();
        let locked = (0..archive.files.len()).any(|index| archive.is_file_encrypted(index));
        if locked && password.is_empty() {
            return Err(code(Error::PasswordRequired));
        }
        Ok(SevenZipReader { inner, locked })
    }

    pub fn paths(&self) -> Vec<String> {
        self.files().map(|file| file.name.clone()).collect()
    }

    pub fn sizes(&self) -> Vec<f64> {
        self.files().map(|file| file.size as f64).collect()
    }

    /// Unpacks one path, or everything, through `emit(path, bytes)`. Bytes are
    /// missing once a file is complete.
    pub fn extract(&mut self, path: Option<String>, emit: &Function) -> Result<(), JsError> {
        let locked = self.locked;
        let mut buffer = vec![0; 1 << 20];
        let mut done = false;
        self.inner
            .for_each_entries(|entry, data| {
                if done || entry.is_directory || path.as_ref().is_some_and(|path| *path != entry.name) {
                    return Ok(!done);
                }
                let name = JsValue::from_str(&entry.name);
                let send = |bytes: &JsValue| {
                    emit.call2(&JsValue::NULL, &name, bytes)
                        .map_err(|_| std::io::Error::other("output failed"))
                };
                loop {
                    let count = data.read(&mut buffer)?;
                    if count == 0 {
                        break;
                    }
                    send(&Uint8Array::from(&buffer[..count]))?;
                }
                send(&JsValue::UNDEFINED)?;
                done = path.is_some();
                Ok(!done)
            })
            // A wrong password shows up as data that does not decompress.
            .map_err(|error| if locked { JsError::new("wrongPassword") } else { code(error) })
    }

    fn files(&self) -> impl Iterator<Item = &ArchiveEntry> {
        self.inner.archive().files.iter().filter(|file| !file.is_directory)
    }
}
