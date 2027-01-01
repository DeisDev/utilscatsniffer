import { correctColors } from './encoder-colors';

type Media = typeof import('mediabunny');

let ready: Promise<Media> | undefined;

/** Loads the library for video files, with an AAC encoder for browsers that have none, such as Firefox. */
export function loadMedia(): Promise<Media> {
  return (ready ??= (async () => {
    const [media] = await Promise.all([import('mediabunny'), correctColors()]);
    if (typeof AudioDecoder !== 'undefined' && !(await media.canEncodeAudio('aac'))) (await import('@mediabunny/aac-encoder')).registerAacEncoder();
    return media;
  })().catch((error) => {
    ready = undefined;
    throw error;
  }));
}
