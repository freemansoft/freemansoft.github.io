// Plays a sequence the way Pololu's Maestro Control Center does: this computer sends each
// frame's targets to the Maestro over USB, then waits for the frame's duration. The Maestro
// only ever receives targets, so playback lasts only while this page runs and stays
// connected. No page code here.

// ---- Waiting ----

// Browsers slow down timers on a page in a background tab (to once a second, and later
// to once a minute in Chrome). Timers in a worker aren't slowed the same way, so waits run
// there when a worker can be made, and on the page otherwise.
let timerWorker, nextId = 0;
const waiting = new Map();   // id → resolve

function worker() {
  if (timerWorker === undefined) {
    try {
      const source = "onmessage = (e) => setTimeout(() => postMessage(e.data.id), e.data.ms);";
      timerWorker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
      timerWorker.onmessage = (e) => { waiting.get(e.data)?.(); waiting.delete(e.data); };
    } catch {
      timerWorker = null;
    }
  }
  return timerWorker;
}

function sleep(ms) {
  return new Promise((resolve) => {
    const w = worker();
    if (!w) return setTimeout(resolve, ms);
    const id = nextId++;
    waiting.set(id, resolve);
    w.postMessage({ id, ms: Math.max(0, ms) });
  });
}

// ---- Playing ----

// If sending falls this far behind the frame times (a slow USB transfer, a paused computer),
// timing restarts from now instead of rushing through the missed frames.
const MAX_LATE_MS = 250;

export class SequencePlayer {
  #run = 0;          // which play() is current; stopping or playing again starts a new one
  playing = false;

  // send(targets): sends one frame's targets, returns a promise.
  // onFrame(index): a frame's targets are being sent.
  // onEnd(reason, error): playback ended: "done", "stopped" or "failed".
  constructor({ send, onFrame = () => {}, onEnd = () => {} }) {
    Object.assign(this, { send, onFrame, onEnd });
  }

  // Play frames (copied, so edits during playback don't change it) from the first, once or
  // in a loop. A loop needs a frame with a duration, or it would never wait.
  play(frames, { loop = false } = {}) {
    frames = frames.map(f => ({ ...f, targets: [...f.targets] }));
    if (!frames.length) throw new Error("the sequence has no frames");
    if (loop && frames.every(f => f.duration === 0)) throw new Error("every frame has a duration of 0, so it can't loop");
    const run = ++this.#run;
    this.playing = true;
    this.#play(run, frames, loop);
  }

  stop() {
    if (!this.playing) return;
    this.#run++;
    this.playing = false;
    this.onEnd("stopped");
  }

  async #play(run, frames, loop) {
    let due = performance.now();
    try {
      for (let i = 0; ; i++) {
        if (i === frames.length) {
          if (!loop) break;
          i = 0;
        }
        this.onFrame(i);
        await this.send(frames[i].targets);
        if (run !== this.#run) return;
        due += frames[i].duration;
        if (performance.now() - due > MAX_LATE_MS) due = performance.now();
        await sleep(due - performance.now());
        if (run !== this.#run) return;
      }
    } catch (e) {
      if (run !== this.#run) return;
      this.playing = false;
      this.#run++;
      this.onEnd("failed", e);
      return;
    }
    this.playing = false;
    this.#run++;
    this.onEnd("done");
  }
}
