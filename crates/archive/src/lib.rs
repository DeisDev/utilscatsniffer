//! Compresses blocks for archives, writes the ones with a password, and reads 7z
//! and RAR. Other formats are read by libarchive, which knows many more but
//! cannot decrypt these two.

use std::cell::RefCell;
use std::io::{Cursor, Read, Seek, SeekFrom, Write};

use flate2::{Compress, Compression, FlushCompress, Status};
use js_sys::{Function, Uint8Array};
use lzma_rust2::{Lzma2Options as BlockOptions, Lzma2Writer, XzOptions, XzWriter};
use rars::{ArchiveReadOptions, ErrorKind, ExtractionDecision, filename::LegacyNameEncoding};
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

// SAFETY: `rars` asks for `Send`, but this module is built without threads.
unsafe impl Send for Source {}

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
}

/// Writes archives with a password.
#[wasm_bindgen]
pub struct ArchiveWriter(Kind);

#[wasm_bindgen]
impl ArchiveWriter {
    /// `format`: zip or 7z. `level`: 0 to 9.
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
                methods.push(AesEncoderOptions::new(password.into()).into());
                methods.push(Lzma2Options::from_level(level).into());
                writer.set_content_methods(methods);
                Kind::SevenZip { writer: Box::new(writer), sink }
            }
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
                let options = options.with_aes_encryption(AesMode::Aes256, password);
                writer.start_file(path, options).map_err(err)?;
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
        };
        sink.flush().map_err(err)
    }
}

/// Compresses one block of a longer Deflate stream. Blocks made apart can be
/// joined, because each ends on a whole byte. Only the last one ends the stream.
#[wasm_bindgen]
pub fn deflate_block(data: &[u8], level: u32, last: bool) -> Result<Vec<u8>, JsError> {
    let mut encoder = Compress::new(Compression::new(level), false);
    let mut out = Vec::with_capacity(data.len() / 2 + 64);
    let flush = if last { FlushCompress::Finish } else { FlushCompress::Sync };
    loop {
        out.reserve(data.len() / 8 + 64);
        let input = &data[encoder.total_in() as usize..];
        let status = encoder.compress_vec(input, &mut out, flush).map_err(err)?;
        let done = encoder.total_in() as usize == data.len() && out.len() < out.capacity();
        if status == Status::StreamEnd || !last && done {
            return Ok(out);
        }
    }
}

#[wasm_bindgen]
pub fn crc32(data: &[u8]) -> u32 {
    crc32fast::hash(data)
}

/// Checksum of two joined pieces. `length` is the size of the second one.
#[wasm_bindgen]
pub fn crc32_join(first: u32, second: u32, length: f64) -> u32 {
    let mut whole = crc32fast::Hasher::new_with_initial(first);
    whole.combine(&crc32fast::Hasher::new_with_initial_len(second, length as u64));
    whole.finalize()
}

/// Compresses a block into an XZ file of its own. Joined XZ files count as one.
#[wasm_bindgen]
pub fn xz_block(data: &[u8], level: u32) -> Result<Vec<u8>, JsError> {
    let mut writer = XzWriter::new(Vec::new(), XzOptions::with_preset(level)).map_err(err)?;
    writer.write_all(data).map_err(err)?;
    writer.finish().map_err(err)
}

/// Compresses one block of a longer LZMA2 stream, for 7z.
#[wasm_bindgen]
pub fn lzma2_block(data: &[u8], level: u32, last: bool) -> Result<Vec<u8>, JsError> {
    let mut writer = Lzma2Writer::new(Vec::new(), BlockOptions::with_preset(level));
    writer.write_all(data).map_err(err)?;
    let mut out = writer.finish().map_err(err)?;
    // A zero byte ends the stream.
    if !last {
        out.pop();
    }
    Ok(out)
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

fn rar_code(error: rars::Error, password: &str) -> JsError {
    JsError::new(match error.kind() {
        ErrorKind::PasswordRequired => "password",
        ErrorKind::BadPassword => "wrongPassword",
        // Old archives cannot tell a wrong password from damage.
        ErrorKind::ChecksumMismatch | ErrorKind::InvalidArchive if !password.is_empty() => "wrongPassword",
        ErrorKind::ResourceLimit => "memory",
        _ => "archive",
    })
}

/// Passes unpacked bytes on as `emit(path, bytes)`.
struct Member {
    path: JsValue,
    emit: Function,
}

impl Write for Member {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.emit
            .call2(&JsValue::NULL, &self.path, &Uint8Array::from(bytes))
            .map_err(|_| std::io::Error::other("output failed"))?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[wasm_bindgen]
pub struct RarReader {
    inner: rars::Archive,
    password: String,
    encoding: Option<LegacyNameEncoding>,
    files: Vec<(String, u64)>,
}

#[wasm_bindgen]
impl RarReader {
    #[wasm_bindgen(constructor)]
    pub fn new(read: Function, size: f64, password: String) -> Result<RarReader, JsError> {
        let source = Source { read, at: 0, size: size as u64, window: Cursor::new(Vec::new()) };
        let inner = rars::ArchiveReader::read_reader_with_options(source, rar_options(&password))
            .map_err(|error| rar_code(error, &password))?;
        if inner.is_volume() {
            return Err(JsError::new("volume"));
        }
        let members = || inner.members().filter(|member| is_file(member));
        if password.is_empty() && members().any(|member| member.meta.is_encrypted) {
            return Err(JsError::new("password"));
        }
        let encoding = inner.detect_legacy_name_encoding();
        let files = members()
            .map(|member| (rar_path(encoding, &member), member.meta.unpacked_size))
            .collect();
        Ok(RarReader { inner, password, encoding, files })
    }

    pub fn paths(&self) -> Vec<String> {
        self.files.iter().map(|(path, _)| path.clone()).collect()
    }

    pub fn sizes(&self) -> Vec<f64> {
        self.files.iter().map(|(_, size)| *size as f64).collect()
    }

    /// Works like `SevenZipReader::extract`.
    pub fn extract(&mut self, path: Option<String>, emit: &Function) -> Result<(), JsError> {
        let current = RefCell::new(None::<JsValue>);
        let finish = || match current.take() {
            Some(name) => emit.call2(&JsValue::NULL, &name, &JsValue::UNDEFINED).map(|_| ()),
            None => Ok(()),
        };
        let mut found = false;
        self.inner
            .extract_with_control(rar_options(&self.password), |member| {
                if found && path.is_some() {
                    return Ok(ExtractionDecision::Stop);
                }
                let name = rar_path(self.encoding, member);
                if !is_file(member) || path.as_ref().is_some_and(|path| *path != name) {
                    return Ok(ExtractionDecision::Skip);
                }
                finish().map_err(|_| std::io::Error::other("output failed"))?;
                found = true;
                let name = JsValue::from_str(&name);
                current.replace(Some(name.clone()));
                Ok(ExtractionDecision::Extract(Box::new(Member { path: name, emit: emit.clone() })))
            })
            .map_err(|error| rar_code(error, &self.password))?;
        finish().map_err(|_| JsError::new("archive"))
    }
}

fn rar_options(password: &str) -> ArchiveReadOptions<'_> {
    let password = (!password.is_empty()).then_some(password.as_bytes());
    // Bigger dictionaries do not fit in the memory a page can use.
    ArchiveReadOptions::with_optional_password(password).with_max_rar50_dictionary_bytes(1 << 30)
}

fn is_file(member: &rars::ArchiveMember) -> bool {
    !member.meta.is_directory && !member.meta.is_redirection
}

fn rar_path(encoding: Option<LegacyNameEncoding>, member: &rars::ArchiveMember) -> String {
    let name = member
        .decoded_name(encoding)
        .map_or_else(|_| member.meta.name_lossy(), |name| String::from_utf8_lossy(&name).into_owned());
    // Windows versions of RAR 4 and older store backslashes.
    if member.meta.family == rars::ArchiveFamily::Rar50Plus { name } else { name.replace('\\', "/") }
}
