import { correctColors } from './encoder-colors';

type Media = typeof import('mediabunny');

let ready: Promise<Media> | undefined;

/** Whether AAC comes from the encoder below instead of the browser. */
export let ownAac = false;

/** Loads the library for video files, with an AAC encoder for browsers that have none, such as Firefox. */
export function loadMedia(): Promise<Media> {
  return (ready ??= (async () => {
    const media = await import('mediabunny');
    if (typeof AudioDecoder !== 'undefined' && !(await media.canEncodeAudio('aac'))) {
      (await import('@mediabunny/aac-encoder')).registerAacEncoder();
      ownAac = true;
    }
    return media;
  })().catch((error) => {
    ready = undefined;
    throw error;
  }));
}

let colors: Promise<void> | undefined;

/** The same, for writing videos. */
export async function loadVideoMedia(): Promise<Media> {
  await (colors ??= correctColors());
  return loadMedia();
}
