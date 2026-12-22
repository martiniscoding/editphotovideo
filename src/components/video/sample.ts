"use client";

/**
 * A sample clip, generated on the device.
 *
 * The first screen asks for a file before it will show anybody anything, which
 * is a poor trade for someone who arrived to find out whether this editor is
 * worth their holiday footage. "Try a sample" removes that gate — and, because
 * the whole product claim is that nothing is uploaded, the sample cannot be
 * fetched from a server either. So it is drawn here: a canvas animation
 * recorded through `MediaRecorder`, which produces a real encoded file with
 * real timestamps that goes through exactly the same import path as a file the
 * user picked. Nothing downstream can tell the difference, which is the point —
 * a fake sample that took a special path would prove nothing about the editor.
 *
 * It records in real time (there is no way to make `MediaRecorder` do otherwise
 * without lying about timestamps), hence the progress callback and the short
 * duration. Everything is feature-detected; a browser that cannot do this gets
 * told to pick a file instead, never an exception.
 */

const WIDTH = 960;
const HEIGHT = 540;
const FPS = 30;
const SECONDS = 5;

/** Container/codec candidates, best first. Safari records MP4; the rest WebM. */
const TYPES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

export function canMakeSample(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof MediaRecorder === "undefined") return false;
  if (typeof HTMLCanvasElement === "undefined") return false;
  if (!HTMLCanvasElement.prototype.captureStream) return false;
  return TYPES.some((t) => {
    try {
      return MediaRecorder.isTypeSupported(t);
    } catch {
      return false;
    }
  });
}

/** Draws one frame of the sample scene. `t` is 0..1 through the clip. */
function drawFrame(g: CanvasRenderingContext2D, t: number) {
  const w = WIDTH;
  const h = HEIGHT;

  // A slow horizon wash, so a grade has something to actually do.
  const sky = g.createLinearGradient(0, 0, 0, h);
  const hue = 212 + Math.sin(t * Math.PI * 2) * 14;
  sky.addColorStop(0, `hsl(${hue} 62% ${30 + t * 10}%)`);
  sky.addColorStop(0.62, `hsl(${hue + 24} 58% ${52 + t * 8}%)`);
  sky.addColorStop(1, `hsl(${hue + 46} 48% ${72 - t * 6}%)`);
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  // Sun: a clipped highlight, so the scopes and the highlight recovery have
  // something real to show.
  const sx = w * (0.18 + t * 0.52);
  const sy = h * (0.52 - Math.sin(t * Math.PI) * 0.26);
  const glow = g.createRadialGradient(sx, sy, 0, sx, sy, 150);
  glow.addColorStop(0, "rgba(255,255,255,0.98)");
  glow.addColorStop(0.35, "rgba(255,226,170,0.55)");
  glow.addColorStop(1, "rgba(255,200,140,0)");
  g.fillStyle = glow;
  g.fillRect(sx - 160, sy - 160, 320, 320);

  // Parallax ridges: moving edges give the stabiliser and the sharpener
  // something to bite on, and make a speed ramp visible.
  const ridges: Array<[number, number, string]> = [
    [0.68, 0.22, "hsl(206 34% 34%)"],
    [0.78, 0.46, "hsl(208 38% 24%)"],
    [0.9, 0.9, "hsl(210 44% 14%)"],
  ];
  for (const [base, speed, fill] of ridges) {
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, h);
    const shift = t * speed * w * 0.5;
    for (let x = 0; x <= w; x += 16) {
      const u = (x + shift) / w;
      const y =
        h * base -
        Math.sin(u * 5.1) * 34 -
        Math.sin(u * 11.7 + 1.3) * 16 -
        Math.sin(u * 23.3) * 7;
      g.lineTo(x, y);
    }
    g.lineTo(w, h);
    g.closePath();
    g.fill();
  }

  // A moving marker: proves the playhead, and gives motion tracking a target.
  const bx = w * (0.12 + t * 0.74);
  const by = h * (0.74 + Math.sin(t * Math.PI * 3) * 0.05);
  g.fillStyle = "hsl(8 84% 60%)";
  g.beginPath();
  g.arc(bx, by, 17, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "rgba(255,255,255,0.85)";
  g.lineWidth = 3;
  g.stroke();

  // A timecode burn-in, so it is obvious which frame is on screen while
  // someone is learning the trim handles.
  g.font = "600 26px ui-monospace, SFMono-Regular, Menlo, monospace";
  g.textBaseline = "top";
  g.fillStyle = "rgba(0,0,0,0.42)";
  g.fillRect(24, 24, 196, 42);
  g.fillStyle = "#fff";
  const frame = Math.round(t * SECONDS * FPS);
  g.fillText(
    `${String(Math.floor(frame / FPS)).padStart(2, "0")}:${String(frame % FPS).padStart(2, "0")}  SAMPLE`,
    36,
    32,
  );
}

/**
 * Builds the sample and resolves with a `File` ready for `importFiles`.
 * Rejects with a message fit to show a person. `onProgress` gets 0..1.
 */
export async function makeSampleClip(onProgress?: (p: number) => void): Promise<File> {
  if (!canMakeSample()) {
    throw new Error("This browser cannot build a sample — choose a file instead.");
  }

  const type = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  if (!type) throw new Error("This browser cannot build a sample — choose a file instead.");

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) throw new Error("This browser cannot build a sample — choose a file instead.");

  drawFrame(g, 0);
  const stream = canvas.captureStream(FPS);

  /* A quiet pad on the sample, so the waveform, the meters and the audio
     panel all have something real to show. Optional: a browser without
     WebAudio still gets a usable silent clip rather than nothing. */
  let audio: AudioContext | null = null;
  try {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctor) {
      audio = new Ctor();
      const dest = audio.createMediaStreamDestination();
      const gain = audio.createGain();
      gain.gain.value = 0.0001;
      gain.gain.setValueAtTime(0.0001, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.09, audio.currentTime + 0.5);
      gain.gain.setValueAtTime(0.09, audio.currentTime + SECONDS - 0.7);
      gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + SECONDS);
      gain.connect(dest);
      for (const hz of [196, 294, 392]) {
        const osc = audio.createOscillator();
        osc.type = "sine";
        osc.frequency.value = hz;
        osc.connect(gain);
        osc.start();
        osc.stop(audio.currentTime + SECONDS + 0.1);
      }
      for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
    }
  } catch {
    audio = null;
  }

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };

  const done = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error("The sample could not be recorded here."));
  });

  recorder.start();
  const started = performance.now();

  /* A timer, not `requestAnimationFrame`: rAF stops entirely in a hidden tab,
     so a user who switches away mid-recording would come back to a job frozen
     at whatever percentage it reached. `setTimeout` is throttled to about a
     second in the background but never stops, so the clip always finishes —
     with fewer frames, which the encoder handles, rather than never. */
  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsed = (performance.now() - started) / 1000;
      const t = Math.min(1, elapsed / SECONDS);
      drawFrame(g, t);
      onProgress?.(t);
      if (t >= 1) resolve();
      else window.setTimeout(tick, 1000 / FPS);
    };
    tick();
  });

  recorder.stop();
  await done;
  for (const track of stream.getTracks()) track.stop();
  if (audio) void audio.close().catch(() => {});

  if (!chunks.length) throw new Error("The sample came out empty — choose a file instead.");
  const blob = new Blob(chunks, { type: type.split(";")[0] });

  /* `MediaRecorder.isTypeSupported` is a promise about the container, not
     about this machine actually having an encoder, and some environments
     (headless browsers, locked-down corporate builds, a few Linux setups)
     answer yes and then hand back a few hundred bytes of nothing. Recorded
     WebM also routinely carries an unknown duration. So the sample is checked
     before it is handed on: either it is a real, playable, finite clip or the
     user is told plainly to pick a file. Importing a broken sample and
     letting the editor explain it would be the worse failure by far. */
  if (!(await playable(blob))) {
    throw new Error("This browser could not record a sample — choose a file instead.");
  }

  const ext = type.startsWith("video/mp4") ? "mp4" : "webm";
  return new File([blob], `Sample clip.${ext}`, { type: blob.type });
}

/** True when the browser can read a finite duration and a frame size back. */
function playable(blob: Blob): Promise<boolean> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const v = document.createElement("video");
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    v.preload = "metadata";
    v.muted = true;
    v.onloadedmetadata = () =>
      finish(Number.isFinite(v.duration) && v.duration > 0.2 && v.videoWidth > 0);
    v.onerror = () => finish(false);
    window.setTimeout(() => finish(false), 5000);
    v.src = url;
  });
}
