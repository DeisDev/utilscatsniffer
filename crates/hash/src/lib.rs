use blake2::Blake2b512;
use md5::Md5;
use sha1::Sha1;
use sha2::{Digest, Sha224, Sha256, Sha384, Sha512};
use sha3::{Sha3_256, Sha3_512};
use wasm_bindgen::prelude::*;
use xxhash_rust::{xxh3::Xxh3, xxh64::Xxh64};

enum State {
    Crc32(crc32fast::Hasher),
    Md5(Md5),
    Sha1(Sha1),
    Sha224(Sha224),
    Sha256(Sha256),
    Sha384(Sha384),
    Sha512(Sha512),
    Sha3_256(Sha3_256),
    Sha3_512(Sha3_512),
    Blake2b(Blake2b512),
    Blake3(Box<blake3::Hasher>),
    Xxh64(Xxh64),
    Xxh3(Box<Xxh3>),
}

/// Hashes a stream of chunks with one algorithm.
#[wasm_bindgen]
pub struct Hasher(State);

#[wasm_bindgen]
impl Hasher {
    #[wasm_bindgen(constructor)]
    pub fn new(algorithm: &str) -> Result<Hasher, JsError> {
        Ok(Hasher(match algorithm {
            "crc32" => State::Crc32(crc32fast::Hasher::new()),
            "md5" => State::Md5(Md5::new()),
            "sha1" => State::Sha1(Sha1::new()),
            "sha224" => State::Sha224(Sha224::new()),
            "sha256" => State::Sha256(Sha256::new()),
            "sha384" => State::Sha384(Sha384::new()),
            "sha512" => State::Sha512(Sha512::new()),
            "sha3-256" => State::Sha3_256(Sha3_256::new()),
            "sha3-512" => State::Sha3_512(Sha3_512::new()),
            "blake2b" => State::Blake2b(Blake2b512::new()),
            "blake3" => State::Blake3(Box::new(blake3::Hasher::new())),
            "xxh64" => State::Xxh64(Xxh64::new(0)),
            "xxh3" => State::Xxh3(Box::new(Xxh3::new())),
            other => return Err(JsError::new(&format!("unknown algorithm: {other}"))),
        }))
    }

    pub fn update(&mut self, chunk: &[u8]) {
        match &mut self.0 {
            State::Crc32(h) => h.update(chunk),
            State::Md5(h) => h.update(chunk),
            State::Sha1(h) => h.update(chunk),
            State::Sha224(h) => h.update(chunk),
            State::Sha256(h) => h.update(chunk),
            State::Sha384(h) => h.update(chunk),
            State::Sha512(h) => h.update(chunk),
            State::Sha3_256(h) => h.update(chunk),
            State::Sha3_512(h) => h.update(chunk),
            State::Blake2b(h) => h.update(chunk),
            State::Blake3(h) => {
                h.update(chunk);
            }
            State::Xxh64(h) => h.update(chunk),
            State::Xxh3(h) => h.update(chunk),
        }
    }

    /// Lowercase hexadecimal digest.
    pub fn finish(self) -> String {
        match self.0 {
            State::Crc32(h) => format!("{:08x}", h.finalize()),
            State::Md5(h) => hex(&h.finalize()),
            State::Sha1(h) => hex(&h.finalize()),
            State::Sha224(h) => hex(&h.finalize()),
            State::Sha256(h) => hex(&h.finalize()),
            State::Sha384(h) => hex(&h.finalize()),
            State::Sha512(h) => hex(&h.finalize()),
            State::Sha3_256(h) => hex(&h.finalize()),
            State::Sha3_512(h) => hex(&h.finalize()),
            State::Blake2b(h) => hex(&h.finalize()),
            State::Blake3(h) => h.finalize().to_hex().to_string(),
            State::Xxh64(h) => format!("{:016x}", h.digest()),
            State::Xxh3(h) => format!("{:016x}", h.digest()),
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_digests_of_abc_in_two_chunks() {
        for (name, expected) in [
            ("crc32", "352441c2"),
            ("md5", "900150983cd24fb0d6963f7d28e17f72"),
            ("sha1", "a9993e364706816aba3e25717850c26c9cd0d89d"),
            ("sha256", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
            ("sha3-256", "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532"),
            ("blake3", "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85"),
            ("xxh64", "44bc2cf5ad770999"),
            ("xxh3", "78af5f94892f3950"),
        ] {
            let mut hasher = Hasher::new(name).ok().unwrap();
            hasher.update(b"a");
            hasher.update(b"bc");
            assert_eq!(hasher.finish(), expected, "{name}");
        }
    }
}
