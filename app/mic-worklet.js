// Turns microphone samples into 40 ms chunks of 16-bit audio.
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(640); this.n = 0; this.sum = 0; }
  process([input]) {
    const ch = input[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const v = Math.max(-1, Math.min(1, ch[i]));
      this.sum += v * v;
      this.buf[this.n++] = v * 32767;
      if (this.n === 640) {
        this.port.postMessage({ pcm: this.buf.slice().buffer, level: Math.sqrt(this.sum / 640) });
        this.n = 0; this.sum = 0;
      }
    }
    return true;
  }
}
registerProcessor('mic', Mic);
