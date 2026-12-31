/// <reference types="astro/client" />

declare class FileReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

declare module '*.wasm?url' {
  const url: string;
  export default url;
}

// These packages expose their files without an extension.
declare module '@ffmpeg/core?url' {
  const url: string;
  export default url;
}
declare module '@ffmpeg/core/wasm?url' {
  const url: string;
  export default url;
}
declare module '@ffmpeg/core-mt?url' {
  const url: string;
  export default url;
}
declare module '@ffmpeg/core-mt/wasm?url' {
  const url: string;
  export default url;
}

declare module 'libheif-js/libheif-wasm/libheif.js' {
  interface HeifImage {
    get_width(): number;
    get_height(): number;
    display(target: ImageData, done: (result: ImageData | null) => void): void;
  }
  interface LibHeif {
    HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
  }
  export default function (options: { wasmBinary: ArrayBuffer }): LibHeif | Promise<LibHeif>;
}
declare module 'libheif-js/libheif-wasm/libheif.wasm?url' {
  const url: string;
  export default url;
}
declare module 'mammoth/mammoth.browser.min.js' {
  export { default } from 'mammoth';
}
declare module 'wasm-media-encoders/wasm/mp3?url' {
  const url: string;
  export default url;
}
declare module 'wasm-media-encoders/wasm/ogg?url' {
  const url: string;
  export default url;
}

declare module '*/icodec/dist/jxl-enc.js' {
  export default function (options: { locateFile(): string }): Promise<{
    encode(data: Uint8ClampedArray, width: number, height: number, options: object): Uint8Array | string;
  }>;
}
declare module '*/icodec/dist/jxl-dec.js' {
  export default function (options: { locateFile(): string }): Promise<{
    decode(data: Uint8Array): ImageData | string;
  }>;
}
