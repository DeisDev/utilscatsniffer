use symphonia::core::{
    audio::sample::SampleFormat,
    codecs::audio::{AudioDecoder, AudioDecoderOptions, well_known::CODEC_ID_OPUS},
    errors::Error,
    formats::{FormatOptions, FormatReader, TrackType, probe::Hint},
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
};

use crate::{Result, opus::OpusDecoder, process::Block, text};

enum Decoder {
    Symphonia(Box<dyn AudioDecoder>),
    Opus { decoder: OpusDecoder, skip: usize },
}

/// Decodes the first audio track of any supported file to planar floats.
pub struct Reader {
    format: Box<dyn FormatReader>,
    decoder: Decoder,
    track: u32,
    pub codec: String,
    pub rate: u32,
    pub channels: usize,
    pub bits: u32,
    pub duration: Option<f64>,
    /// Decoded before anyone asked, to learn the real channel count.
    first: Option<Block>,
}

impl Reader {
    pub fn open(source: Box<dyn MediaSource>, extension: &str) -> Result<Reader> {
        let mut hint = Hint::new();
        hint.with_extension(extension);
        let stream = MediaSourceStream::new(source, Default::default());
        let format = symphonia::default::get_probe()
            .probe(&hint, stream, FormatOptions::default(), MetadataOptions::default())
            .map_err(text)?;
        let track = format.default_track(TrackType::Audio).ok_or("no audio track")?;
        let params = track
            .codec_params
            .as_ref()
            .and_then(|p| p.audio())
            .ok_or("unknown audio codec")?;

        let duration = match (track.num_frames, params.sample_rate) {
            (Some(frames), Some(rate)) => Some(frames as f64 / rate as f64),
            _ => track.duration.zip(track.time_base).and_then(|(duration, base)| {
                base.calc_duration(duration).map(|time| time.as_secs_f64())
            }),
        };

        let id = track.id;
        let mut bits = 0;
        let codec;
        let decoder = if params.codec == CODEC_ID_OPUS {
            let channels = params.channels.as_ref().map_or(2, |c| c.count());
            if channels > 2 {
                return Err("surround Opus is not supported".into());
            }
            codec = "opus".to_string();
            Decoder::Opus {
                decoder: OpusDecoder::new(channels)?,
                skip: track.delay.unwrap_or(0) as usize,
            }
        } else {
            let decoder = symphonia::default::get_codecs()
                .make_audio_decoder(params, &AudioDecoderOptions::default())
                .map_err(text)?;
            codec = decoder.codec_info().short_name.to_string();
            let float = matches!(params.sample_format, Some(SampleFormat::F32 | SampleFormat::F64));
            if !float && (codec.starts_with("pcm") || matches!(&*codec, "flac" | "alac")) {
                bits = params.bits_per_sample.or(params.bits_per_coded_sample).unwrap_or(0);
            }
            Decoder::Symphonia(decoder)
        };

        let rate = params.sample_rate.unwrap_or(48000);
        let mut reader =
            Reader { format, decoder, track: id, codec, rate, channels: 0, bits, duration, first: None };
        // Containers can be wrong about channels and rate; the decoder is not.
        let first = reader.next()?.ok_or("no audio in this file")?;
        reader.channels = first.len();
        reader.first = Some(first);
        Ok(reader)
    }

    pub fn next(&mut self) -> Result<Option<Block>> {
        if let Some(first) = self.first.take() {
            return Ok(Some(first));
        }
        loop {
            let packet = match self.format.next_packet() {
                Ok(Some(packet)) => packet,
                Ok(None) => return Ok(None),
                // Truncated files end early; keep what was decoded.
                Err(Error::IoError(_)) => return Ok(None),
                Err(e) => return Err(text(e)),
            };
            if packet.track_id != self.track {
                continue;
            }
            let block = match &mut self.decoder {
                Decoder::Opus { decoder, skip } => {
                    let Ok(mut block) = decoder.decode(&packet.data) else { continue };
                    let end = packet.trim_end.get() as usize;
                    for channel in &mut block {
                        channel.truncate(channel.len().saturating_sub(end));
                        channel.drain(..(*skip).min(channel.len()));
                    }
                    let full = block[0].len();
                    let decoded = decoder.last_frames.saturating_sub(end);
                    *skip -= decoded - full;
                    block
                }
                Decoder::Symphonia(decoder) => match decoder.decode(&packet) {
                    Ok(buffer) => {
                        self.rate = buffer.spec().rate();
                        let mut block = Vec::new();
                        buffer.copy_to_vecs_planar::<f32>(&mut block);
                        block
                    }
                    Err(Error::DecodeError(_)) => continue,
                    Err(e) => return Err(text(e)),
                },
            };
            if block.first().is_some_and(|c| !c.is_empty()) {
                if self.channels > 0 && block.len() != self.channels {
                    return Err("the channel count changes inside the file".into());
                }
                return Ok(Some(block));
            }
        }
    }
}
