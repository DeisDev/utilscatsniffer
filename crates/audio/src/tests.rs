use std::io::Cursor;

use super::*;

fn tone(frames: usize, rate: u32) -> Vec<u8> {
    let mut encoder = Encoder::new("wav-s16", rate, 2, 0, false, 0).unwrap();
    let wave = |f: f64| {
        (0..frames).map(|i| ((i as f64 * f / rate as f64).sin() * 0.5) as f32).collect()
    };
    let mut out = encoder.push(&vec![wave(2764.0), wave(4000.0)]).unwrap();
    out.splice(0..0, encoder.header().unwrap());
    out
}

fn convert(source: &[u8], format: &str, settings: &Settings) -> (Vec<u8>, AudioJob) {
    let mut job =
        AudioJob::create(&|| Box::new(Cursor::new(source.to_vec())), "", format, 96000, settings)
            .unwrap();
    let mut body = Vec::new();
    while let Some(bytes) = job.advance().unwrap() {
        body.extend(bytes);
    }
    let mut out = job.encoder.as_ref().unwrap().header().unwrap();
    out.extend(body);
    (out, job)
}

fn samples(source: &[u8]) -> (Reader, Block) {
    let mut reader = Reader::open(Box::new(Cursor::new(source.to_vec())), "").unwrap();
    let mut all = vec![Vec::new(); reader.channels];
    while let Some(block) = reader.next().unwrap() {
        all.iter_mut().zip(block).for_each(|(all, new)| all.extend(new));
    }
    (reader, all)
}

/// Loudest difference between two signals.
fn difference(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(a, b)| (a - b).abs()).fold(0.0, f32::max)
}

#[test]
fn lossless_formats_are_exact() {
    // The odd length leaves FLAC a tail shorter than its smallest block.
    let source = tone(4096 * 3 + 7, 44100);
    let (_, original) = samples(&source);
    for format in ["wav-s16", "wav-s24", "wav-s32", "wav-f32", "aiff-s16", "aiff-s24", "flac-s16", "flac-s24"] {
        let (file, job) = convert(&source, format, &Settings::new());
        assert_eq!(job.pipeline.exact_bits, 16);
        let (reader, result) = samples(&file);
        assert_eq!((reader.rate, result[0].len()), (44100, original[0].len()), "{format}");
        assert_eq!(difference(&result[0], &original[0]), 0.0, "{format}");
        assert_eq!(difference(&result[1], &original[1]), 0.0, "{format}");
    }
}

#[test]
fn opus_keeps_length_and_sound() {
    let source = tone(48000 * 2 + 123, 48000);
    let (_, original) = samples(&source);
    let (file, _) = convert(&source, "opus", &Settings::new());
    let (reader, result) = samples(&file);
    assert_eq!(reader.codec, "opus");
    assert_eq!(result[0].len(), original[0].len());
    let middle = 24000..72000;
    assert!(difference(&result[0][middle.clone()], &original[0][middle]) < 0.05);
}

#[test]
fn resampling_keeps_length_and_timing() {
    let source = tone(44100, 44100);
    let settings = Settings { rate: 48000, ..Settings::new() };
    let (_, result) = samples(&convert(&source, "wav-f32", &settings).0);
    let (_, expected) = samples(&tone(48000, 48000));
    assert_eq!(result[0].len(), 48000);
    assert!(difference(&result[0][1000..47000], &expected[0][1000..47000]) < 0.001);
}

#[test]
fn trim_gain_mono_and_fades() {
    let source = tone(48000, 48000);
    let settings = Settings {
        start: 0.25,
        end: 0.75,
        channels: 1,
        gain_db: 12.0,
        fade_in: 0.1,
        fade_out: 0.1,
        ..Settings::new()
    };
    let (file, job) = convert(&source, "wav-s16", &settings);
    let (reader, result) = samples(&file);
    assert_eq!((reader.channels, result[0].len()), (1, 24000));
    assert!(job.pipeline.clipped > 0);
    assert!(result[0][..10].iter().chain(&result[0][23990..]).all(|s| s.abs() < 0.01));
}

#[test]
fn normalizing_reaches_the_target() {
    let source = tone(48000 * 3, 48000);
    let peak = Settings { normalize: 1, target: -3.0, ..Settings::new() };
    let (_, result) = samples(&convert(&source, "wav-f32", &peak).0);
    let loudest = result[0].iter().fold(0f32, |m, s| m.max(s.abs()));
    assert!((20.0 * loudest.log10() + 3.0).abs() < 0.01);

    let loudness = Settings { normalize: 2, target: -23.0, ..Settings::new() };
    let (reader, result) = samples(&convert(&source, "wav-f32", &loudness).0);
    let mut meter = process::Meter::new(2, reader.rate).unwrap();
    meter.add(&result).unwrap();
    assert!((meter.loudness() + 23.0).abs() < 0.1);
}

#[test]
fn split_flac_is_the_same_file() {
    let source = tone(4096 * 64 * 2 + 4096 + 7, 44100);
    let (whole, _) = convert(&source, "flac-s16", &Settings::new());
    let open =
        || Box::new(Cursor::new(source.clone())) as Box<dyn symphonia::core::io::MediaSource>;
    let mut job = AudioJob::create(&open, "", "flac-s16", 0, &Settings::new()).unwrap();
    job.encoder.as_mut().unwrap().split();
    let (mut body, mut blocks, mut sizes) = (Vec::new(), 0, (usize::MAX, 0));
    while let Some(samples) = job.advance().unwrap() {
        if samples.is_empty() {
            continue;
        }
        let (bytes, smallest, largest) =
            encode::flac_chunk(&samples, 2, 44100, 16, blocks);
        blocks += samples.len() / 8 / 4096;
        sizes = (sizes.0.min(smallest), sizes.1.max(largest));
        body.extend(bytes);
    }
    let encoder = job.encoder.as_mut().unwrap();
    encoder.set_frame_sizes(sizes.0, sizes.1);
    let mut file = encoder.header().unwrap();
    assert_eq!(file[26..42], whole[26..42], "checksum of the samples");
    file.extend(body);
    assert_eq!(file[42..], whole[42..]);
    assert_eq!(samples(&file).1, samples(&whole).1);
}

#[test]
fn split_opus_has_no_seams() {
    // Longer than one chunk, with a tail that needs padding.
    let source = tone(48000 * 24 + 123, 48000);
    let (_, original) = samples(&source);
    let whole = convert(&source, "opus", &Settings::new()).0;
    let open = || Box::new(Cursor::new(source.clone())) as Box<dyn symphonia::core::io::MediaSource>;
    let mut job = AudioJob::create(&open, "", "opus", 96000, &Settings::new()).unwrap();
    job.encoder.as_mut().unwrap().split();
    let mut chunks = Vec::new();
    while let Some(samples) = job.advance().unwrap() {
        if !samples.is_empty() {
            chunks.push(encode::opus_chunk(&samples, 2, 96000, !chunks.is_empty()).unwrap());
        }
    }
    assert_eq!(chunks.len(), 2);
    let encoder = job.encoder.as_mut().unwrap();
    let mut file = encoder.join(&chunks[0], false).unwrap();
    file.extend(encoder.join(&chunks[1], true).unwrap());
    let (split, whole) = (samples(&file).1, samples(&whole).1);
    assert_eq!(split[0].len(), original[0].len());
    let error = |made: &[f32]| -> f32 {
        let seam = 48000 * 20 - 2400..48000 * 20 + 9600;
        made[seam.clone()].iter().zip(&original[0][seam]).map(|(a, b)| (a - b).powi(2)).sum()
    };
    assert!(error(&split[0]) < error(&whole[0]) * 1.5);
}

#[test]
fn flac_keeps_difficult_sounds() {
    let mut seed = 1u32;
    let mut random = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed as i32
    };
    for bits in [16u32, 24] {
        let top = (1i32 << (bits - 1)) - 1;
        for channels in [1, 2, 6] {
            for frames in [1, 17, 63, 64, 100, 4096, 4097, 9000] {
                let count = frames * channels;
                let sounds: [(&str, Vec<i32>); 6] = [
                    ("silence", vec![0; count]),
                    ("noise", (0..count).map(|_| random() >> (32 - bits)).collect()),
                    ("extremes", (0..count).map(|_| if random() < 0 { top } else { -top - 1 }).collect()),
                    ("opposites", (0..count).map(|i| if (i / 50 + i % channels) % 2 == 0 { top } else { -top - 1 }).collect()),
                    ("steps", (0..count).map(|i| (i / channels % 300) as i32 * 16 - 2000).collect()),
                    ("click", (0..count).map(|i| if i == count / 2 { top } else { 0 }).collect()),
                ];
                for (name, sound) in sounds {
                    let mut info = flac::Info::new(44100, channels, bits);
                    let mut encoder = flac::Frames::new(44100, channels, bits);
                    let mut body = Vec::new();
                    for block in sound.chunks(flac::BLOCK * channels) {
                        info.sum(block);
                        encoder.write(block, &mut body);
                    }
                    let mut file = info.header(frames as u64);
                    file.extend(body);
                    let (_, result) = samples(&file);
                    let scale = (1u32 << (bits - 1)) as f32;
                    for (i, sample) in sound.iter().enumerate() {
                        let made = (result[i % channels][i / channels] * scale) as i32;
                        assert_eq!(made, *sample, "{name} with {frames} of {channels}x{bits}, sample {i}");
                    }
                }
            }
        }
    }
}
