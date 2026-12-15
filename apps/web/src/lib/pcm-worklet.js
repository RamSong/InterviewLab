// The Web Audio graph supplies a single channel at the device's native rate.
// Integrate over fractional sample boundaries so 44.1 kHz does not drift.
class InterviewPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / 16000
    this.remaining = this.ratio
    this.sum = 0
    this.packet = new DataView(new ArrayBuffer(3200 * 2))
    this.offset = 0
    this.finished = false
    this.port.onmessage = () => {
      this.finished = true
      if (this.offset) this.flush()
      this.port.postMessage(null)
    }
  }

  flush() {
    const bytes = this.packet.buffer.slice(0, this.offset)
    this.port.postMessage(bytes, [bytes])
    this.offset = 0
  }

  /** @param {Float32Array[][]} inputs */
  process(inputs) {
    if (this.finished) return false
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (const input of channel) {
      let weight = 1
      while (weight > 0) {
        const used = Math.min(weight, this.remaining)
        this.sum += input * used
        this.remaining -= used
        weight -= used
        if (this.remaining < 1e-8) {
          const sample = Math.max(-1, Math.min(1, this.sum / this.ratio))
          this.packet.setInt16(this.offset, sample * (sample < 0 ? 32768 : 32767), true)
          this.offset += 2
          if (this.offset === this.packet.byteLength) this.flush()
          this.remaining = this.ratio
          this.sum = 0
        }
      }
    }
    return true
  }
}

registerProcessor('interview-pcm', InterviewPcmProcessor)
