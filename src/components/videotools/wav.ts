"use client";

/**
 * An AudioBuffer written out as a RIFF/WAVE file, 16-bit PCM.
 *
 * The engine can encode AAC and Opus; it has no uncompressed path, because
 * nothing inside the editor ever wanted one. The extract-audio page does: WAV
 * is what you hand to a transcription service, a DAW or anything that is
 * going to re-encode afterwards, and re-encoding an AAC is a generation of
 * quality thrown away for nothing.
 *
 * 16-bit rather than 24 or float: every program on earth reads 16-bit PCM,
 * and the source was a lossy soundtrack to begin with, so the extra bits
 * would be storing the decoder's rounding error at 50% more size.
 */
export function wavFromAudioBuffer(buffer: AudioBuffer): Blob {
  const channels = Math.max(1, buffer.numberOfChannels);
  const frames = buffer.length;
  const rate = buffer.sampleRate;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = frames * blockAlign;

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const ascii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // format 1 = PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * blockAlign, true); // byte rate
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);

  // Interleave straight into one typed array. A 10-minute stereo mix is
  // 115 MB here, which is why this is a single allocation and not a growing
  // array of chunks.
  const samples = new Int16Array(frames * channels);
  const planes: Float32Array[] = [];
  for (let c = 0; c < channels; c++) planes.push(buffer.getChannelData(c));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const v = planes[c][i];
      // Clamp before scaling: a mix that went over 0 dBFS must wrap to the
      // rail, not wrap around to the opposite sign.
      const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
      samples[i * channels + c] = Math.round(clamped * (clamped < 0 ? 32768 : 32767));
    }
  }

  return new Blob([header, samples.buffer], { type: "audio/wav" });
}
