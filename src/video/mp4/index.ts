/**
 * The container layer, in one import.
 *
 * `demuxMp4` + `readSamples` open a real file; `Mp4Muxer` / `WebmMuxer` write
 * one. Nothing here touches the network, the DOM, or WebCodecs itself — it is
 * all plain bytes, which is what makes it testable and what keeps it usable
 * from a worker.
 */

export {
  Cursor,
  Mp4ParseError,
  type Box,
  type Part,
  box,
  findBox,
  findBoxes,
  flatten,
  fourcc,
  fullBox,
  parseBoxes,
  path,
  sniffContainer,
} from "./boxes";

export {
  type Mp4File,
  type Mp4Sample,
  type Mp4Track,
  type ReadSamplesOptions,
  demuxMp4,
  readSample,
  readSamples,
  sampleIndexAt,
  syncSampleBefore,
} from "./demux";

export { Mp4Muxer, type Mp4MuxerOptions } from "./mux";
export { WebmMuxer, type WebmMuxerOptions } from "./webm";
