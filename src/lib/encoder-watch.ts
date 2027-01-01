/** Set once the graphics card failed at a video, after which the processor does the rest. */
export const card = { failed: false };

/** Runs a check that tries the graphics card, which may fail while it does. */
export const onCard = async (check: () => Promise<boolean>) => !card.failed && (await check()) && !card.failed;

/** Seconds. */
const patience = 10;
/** More frames than any encoder looks ahead. */
const mostHeld = 200;

/** Drivers of some graphics cards stop answering without an error, which would leave a video waiting forever. */
export function watchEncoder() {
  if (typeof VideoEncoder === 'undefined') return;
  globalThis.VideoEncoder = class extends VideoEncoder {
    #onCard = false;
    #held = 0;
    #quiet = 0;
    #flushing = false;
    #timer: ReturnType<typeof setInterval> | undefined;
    #stuck = Promise.withResolvers<never>();
    #fail: (error: DOMException) => void;

    constructor(init: VideoEncoderInit) {
      let heard = () => {};
      let failed = () => {};
      super({
        output: (chunk, meta) => {
          heard();
          init.output(chunk, meta);
        },
        error: (error) => {
          failed();
          init.error(error);
        },
      });
      heard = () => {
        this.#held--;
        this.#quiet = 0;
      };
      failed = () => {
        clearInterval(this.#timer);
        if (this.#onCard) card.failed = true;
      };
      this.#fail = (error) => {
        failed();
        this.#stuck.reject(error);
        init.error(error);
      };
      this.#stuck.promise.catch(() => {});
      this.addEventListener('dequeue', () => (this.#quiet = 0));
    }

    override configure(config: VideoEncoderConfig) {
      this.#onCard = config.hardwareAcceleration === 'prefer-hardware';
      if (this.#onCard && card.failed) throw new DOMException('The graphics card failed before', 'NotSupportedError');
      try {
        super.configure(config);
      } catch (error) {
        if (this.#onCard) card.failed = true;
        throw error;
      }
      // Counting ticks instead of time leaves out a phone that was asleep.
      this.#timer ??= setInterval(() => {
        const waiting = this.#flushing || this.encodeQueueSize > 0 || this.#held > mostHeld;
        this.#quiet = waiting ? this.#quiet + 1 : 0;
        if (this.#quiet < patience) return;
        this.#fail(new DOMException('The encoder stopped answering', 'EncodingError'));
        if (this.state !== 'closed') super.close();
      }, 1000);
    }

    override encode(frame: VideoFrame, options?: VideoEncoderEncodeOptions) {
      this.#held++;
      super.encode(frame, options);
    }

    override async flush() {
      this.#flushing = true;
      try {
        await Promise.race([super.flush(), this.#stuck.promise]);
      } finally {
        this.#flushing = false;
      }
    }

    override close() {
      clearInterval(this.#timer);
      super.close();
    }
  };
}
