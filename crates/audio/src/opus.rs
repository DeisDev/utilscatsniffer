use unsafe_libopus::*;

use crate::{Result, process::Block};

/// Longest Opus packet: 120 ms at 48 kHz.
const MAX_FRAMES: usize = 5760;

pub struct OpusDecoder {
    state: *mut unsafe_libopus::OpusDecoder,
    channels: usize,
    buffer: Vec<f32>,
    pub last_frames: usize,
}

impl OpusDecoder {
    pub fn new(channels: usize) -> Result<Self> {
        let mut error = 0;
        // SAFETY: plain constructor; the result is checked before use.
        let state = unsafe { opus_decoder_create(48000, channels as i32, &mut error) };
        if state.is_null() || error != OPUS_OK {
            return Err(format!("Opus decoder error {error}"));
        }
        Ok(Self { state, channels, buffer: vec![0.0; MAX_FRAMES * channels], last_frames: 0 })
    }

    pub fn decode(&mut self, packet: &[u8]) -> Result<Block> {
        // SAFETY: the buffer holds the longest possible packet for all channels.
        let frames = unsafe {
            opus_decode_float(
                &mut *self.state,
                packet.as_ptr(),
                packet.len() as i32,
                self.buffer.as_mut_ptr(),
                MAX_FRAMES as i32,
                0,
            )
        };
        if frames < 0 {
            return Err(format!("Opus decoder error {frames}"));
        }
        self.last_frames = frames as usize;
        let samples = &self.buffer[..self.last_frames * self.channels];
        Ok((0..self.channels)
            .map(|c| samples.iter().skip(c).step_by(self.channels).copied().collect())
            .collect())
    }
}

impl Drop for OpusDecoder {
    fn drop(&mut self) {
        // SAFETY: created by opus_decoder_create and dropped once.
        unsafe { opus_decoder_destroy(self.state) }
    }
}

pub struct OpusEncoder {
    state: *mut unsafe_libopus::OpusEncoder,
    /// Frames the encoder delays its input by.
    pub lookahead: u32,
}

impl OpusEncoder {
    pub fn new(channels: usize, bitrate: u32) -> Result<Self> {
        let mut error = 0;
        let mut lookahead = 0i32;
        // SAFETY: the state is checked before the control calls use it.
        unsafe {
            let state =
                opus_encoder_create(48000, channels as i32, OPUS_APPLICATION_AUDIO, &mut error);
            if state.is_null() || error != OPUS_OK {
                return Err(format!("Opus encoder error {error}"));
            }
            opus_encoder_ctl!(&mut *state, OPUS_SET_BITRATE_REQUEST, bitrate as i32);
            opus_encoder_ctl!(&mut *state, OPUS_SET_COMPLEXITY_REQUEST, 10);
            opus_encoder_ctl!(&mut *state, OPUS_GET_LOOKAHEAD_REQUEST, &mut lookahead);
            Ok(Self { state, lookahead: lookahead as u32 })
        }
    }

    /// Encodes one 20 ms frame of interleaved samples.
    pub fn encode(&mut self, samples: &[f32], frames: usize) -> Result<Vec<u8>> {
        let mut packet = vec![0; 4000];
        // SAFETY: callers pass `frames` full frames and the packet length is given.
        let size = unsafe {
            opus_encode_float(
                self.state,
                samples.as_ptr(),
                frames as i32,
                packet.as_mut_ptr(),
                packet.len() as i32,
            )
        };
        if size < 0 {
            return Err(format!("Opus encoder error {size}"));
        }
        packet.truncate(size as usize);
        Ok(packet)
    }
}

impl Drop for OpusEncoder {
    fn drop(&mut self) {
        // SAFETY: created by opus_encoder_create and dropped once.
        unsafe { opus_encoder_destroy(self.state) }
    }
}
