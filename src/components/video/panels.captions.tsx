"use client";

import { useMemo, useRef, useState } from "react";
import {
  autoBreak,
  captionStats,
  captionsFromTranscript,
  parseSrt,
  parseVtt,
  toSrt,
  toVtt,
} from "@/video/captions";
import type { Caption, Project } from "@/video/types";
import { DEFAULT_CAPTION_STYLE, uid } from "@/video/types";
import { BarButton, Chip, ColorField, Hint, Icon, Row, Slider } from "../editor/ui";
import { Group } from "./ui.video";
import type { EditorApi } from "./useEditor";
import { VIcon } from "./vicons";
import { clamp, downloadText, fmtTimecode, parseTimecode, totalDuration } from "./util";

/**
 * Subtitles.
 *
 * The reading-speed warning is the point of this panel. A cue that is on
 * screen for less time than it takes to read is the single most common fault
 * in hand-made subtitles, and it is invisible until someone watches the film,
 * so every cue carries its characters-per-second here where it can still be
 * fixed.
 */

/** Characters per second for one cue — the number the warning is about. */
function cpsOf(c: Caption): number {
  const chars = c.text.replace(/\s+/g, " ").trim().length;
  return chars / Math.max(0.1, c.end - c.start);
}

export function CaptionsPanel({ api }: { api: EditorApi }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [transcript, setTranscript] = useState("");
  const [showPaste, setShowPaste] = useState(false);
  const p = api.project;
  const cues = [...p.captions].sort((a, b) => a.start - b.start);
  const selectedId = api.selection.kind === "caption" ? api.selection.id : null;

  // `captionStats` is the authority on what counts as a problem; we only map
  // its findings back onto the cue they belong to.
  const problems = useMemo(() => {
    const byId = new Map<string, string[]>();
    try {
      for (const problem of captionStats(cues).problems) {
        const list = byId.get(problem.id);
        if (list) list.push(problem.message);
        else byId.set(problem.id, [problem.message]);
      }
    } catch {
      /* a malformed cue list should not blank the panel */
    }
    return byId;
  }, [cues]);

  function setCaptions(next: Caption[], label: string) {
    api.edit((q) => {
      const merged: Project = { ...q, captions: next };
      return { ...merged, duration: totalDuration(merged) };
    }, label);
  }

  function patchCue(id: string, patch: Partial<Caption>, label: string) {
    setCaptions(
      p.captions.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      label,
    );
  }

  function addCue() {
    const start = api.time;
    const cue: Caption = { id: uid("cap"), start, end: start + 2, text: "New caption" };
    setCaptions([...p.captions, cue], "Add caption");
    api.select({ kind: "caption", id: cue.id });
  }

  function splitCue(c: Caption) {
    const at = clamp(api.time, c.start + 0.1, c.end - 0.1);
    if (!(at > c.start && at < c.end)) {
      api.toast("Put the playhead inside the cue first", "bad");
      return;
    }
    const words = c.text.split(/\s+/);
    const half = Math.max(1, Math.round((words.length * (at - c.start)) / (c.end - c.start)));
    const a: Caption = { ...c, end: at, text: words.slice(0, half).join(" ") };
    const b: Caption = { id: uid("cap"), start: at, end: c.end, text: words.slice(half).join(" ") };
    setCaptions([...p.captions.filter((x) => x.id !== c.id), a, b], "Split caption");
  }

  function mergeWithNext(c: Caption) {
    const idx = cues.findIndex((x) => x.id === c.id);
    const next = cues[idx + 1];
    if (!next) {
      api.toast("Nothing after this cue to merge with", "bad");
      return;
    }
    const merged: Caption = {
      ...c,
      end: next.end,
      text: `${c.text.trim()} ${next.text.trim()}`.trim(),
    };
    setCaptions(
      [...p.captions.filter((x) => x.id !== c.id && x.id !== next.id), merged],
      "Merge captions",
    );
  }

  async function importFile(file: File) {
    const text = await file.text();
    const isVtt = /\.vtt$/i.test(file.name) || /^WEBVTT/m.test(text);
    const parsed = (isVtt ? parseVtt : parseSrt)(text);
    if (!Array.isArray(parsed) || !parsed.length) {
      api.toast("No cues found in that file", "bad");
      return;
    }
    setCaptions(
      parsed.map((c) => ({ ...c, id: c.id || uid("cap") })),
      "Import captions",
    );
    api.toast(`${parsed.length} cues imported`);
  }

  function exportAs(kind: "srt" | "vtt") {
    const text = (kind === "srt" ? toSrt : toVtt)(cues);
    downloadText(
      text,
      `${p.name || "captions"}.${kind}`,
      kind === "srt" ? "application/x-subrip" : "text/vtt",
    );
  }

  function fromTranscript() {
    const made = captionsFromTranscript(transcript, Math.max(1, p.duration || totalDuration(p)));
    if (!Array.isArray(made) || !made.length) {
      api.toast("Could not make cues from that text", "bad");
      return;
    }
    setCaptions(
      made.map((c) => ({ ...c, id: c.id || uid("cap") })),
      "Captions from transcript",
    );
    setShowPaste(false);
    setTranscript("");
    api.toast(`${made.length} cues created`);
  }

  function tidyBreaks() {
    setCaptions(
      p.captions.map((c) => ({ ...c, text: autoBreak(c.text, 42).join("\n") })),
      "Tidy caption lines",
    );
  }

  const flagged = cues.filter((c) => problems.has(c.id)).length;

  return (
    <>
      <Group
        title="Captions"
        right={<span className="font-mono text-[0.75rem] text-shell-text/70">{cues.length}</span>}
      >
        <Row>
          <BarButton onClick={addCue}>
            <Icon.Plus /> Add at playhead
          </BarButton>
          <BarButton onClick={() => fileRef.current?.click()}>Import .srt / .vtt</BarButton>
        </Row>
        <Row>
          <BarButton onClick={() => setShowPaste((v) => !v)}>
            <VIcon.Caption /> Paste a transcript
          </BarButton>
          <BarButton onClick={tidyBreaks} disabled={!cues.length}>
            Tidy line breaks
          </BarButton>
        </Row>
        <Row>
          <BarButton onClick={() => exportAs("srt")} disabled={!cues.length}>
            Export .srt
          </BarButton>
          <BarButton onClick={() => exportAs("vtt")} disabled={!cues.length}>
            Export .vtt
          </BarButton>
        </Row>
        <input
          ref={fileRef}
          type="file"
          accept=".srt,.vtt,text/vtt"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
            e.target.value = "";
          }}
        />
        {showPaste && (
          <div className="mt-2.5">
            <textarea
              value={transcript}
              rows={5}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="Paste what is said, one sentence per line…"
              aria-label="Transcript"
              className="w-full resize-y rounded-[8px] border border-shell-line bg-shell-3 px-2.5 py-2 text-[0.8125rem] text-shell-ink outline-none focus:border-green-on-shell"
            />
            <Row>
              <BarButton primary onClick={fromTranscript} disabled={!transcript.trim()}>
                Make cues
              </BarButton>
              <BarButton onClick={() => setShowPaste(false)}>Cancel</BarButton>
            </Row>
          </div>
        )}
        {flagged > 0 && (
          <p className="mt-2 flex items-center gap-1.5 text-[0.8125rem] text-coral">
            <VIcon.Warning /> {flagged} {flagged === 1 ? "cue needs" : "cues need"} a look — see the
            notes below.
          </p>
        )}
      </Group>

      <Group title="Cues" collapsible id="cap.cues">
        {!cues.length ? (
          <Hint>No captions yet. Add one at the playhead, import a file, or paste a transcript.</Hint>
        ) : (
          <ul className="epv-scroll max-h-[22rem] space-y-1.5 overflow-y-auto pr-1">
            {cues.map((c) => {
              const cps = cpsOf(c);
              const notes = problems.get(c.id) ?? [];
              const active = c.id === selectedId;
              return (
                <li
                  key={c.id}
                  className={`rounded-[9px] border p-2 ${
                    active ? "border-green-on-shell bg-shell-3" : "border-shell-line bg-shell-3/50"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <CueTime
                      label="from"
                      value={c.start}
                      fps={p.frameRate}
                      onCommit={(v) => patchCue(c.id, { start: clamp(v, 0, c.end - 0.1) }, "Caption timing")}
                    />
                    <CueTime
                      label="to"
                      value={c.end}
                      fps={p.frameRate}
                      onCommit={(v) => patchCue(c.id, { end: Math.max(c.start + 0.1, v) }, "Caption timing")}
                    />
                    <button
                      type="button"
                      title="Jump to this cue"
                      aria-label="Jump to this cue"
                      onClick={() => {
                        api.seek(c.start);
                        api.select({ kind: "caption", id: c.id });
                      }}
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                    >
                      <VIcon.Caption size={14} />
                    </button>
                    <button
                      type="button"
                      title="Delete this cue"
                      aria-label="Delete this cue"
                      onClick={() =>
                        setCaptions(p.captions.filter((x) => x.id !== c.id), "Delete caption")
                      }
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-coral-dim hover:text-coral"
                    >
                      <Icon.Trash />
                    </button>
                  </div>
                  <textarea
                    value={c.text}
                    rows={2}
                    onFocus={() => api.select({ kind: "caption", id: c.id })}
                    onChange={(e) => patchCue(c.id, { text: e.target.value }, "Edit caption")}
                    aria-label={`Caption at ${fmtTimecode(c.start, p.frameRate)}`}
                    className="mt-1.5 w-full resize-y rounded-[7px] border border-shell-line bg-shell px-2 py-1.5 text-[0.8125rem] text-shell-ink outline-none focus:border-green-on-shell"
                  />
                  <div className="mt-1 flex items-center gap-2">
                    <span
                      className={`font-mono text-[0.625rem] ${notes.length ? "text-coral" : "text-shell-text/70"}`}
                    >
                      {cps.toFixed(0)} chars/s
                    </span>
                    <button
                      type="button"
                      onClick={() => splitCue(c)}
                      className="ml-auto rounded-[5px] px-1.5 py-0.5 text-[0.6875rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                    >
                      Split
                    </button>
                    <button
                      type="button"
                      onClick={() => mergeWithNext(c)}
                      className="rounded-[5px] px-1.5 py-0.5 text-[0.6875rem] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                    >
                      Merge next
                    </button>
                  </div>
                  {notes.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[0.6875rem] text-coral">
                      {notes.map((n) => (
                        <li key={n}>{n}</li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Group>

      <CaptionStylePanel api={api} />
    </>
  );
}

function CueTime({
  label,
  value,
  fps,
  onCommit,
}: {
  label: string;
  value: number;
  fps: number;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      value={draft ?? fmtTimecode(value, fps)}
      aria-label={`Caption ${label}`}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null) {
          const v = parseTimecode(draft, fps);
          if (v !== null) onCommit(v);
        }
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
      className="h-7 w-full min-w-0 rounded-[6px] border border-shell-line bg-shell px-1.5 font-mono text-[0.6875rem] tabular-nums text-shell-ink outline-none focus:border-green-on-shell"
    />
  );
}

function CaptionStylePanel({ api }: { api: EditorApi }) {
  const s = api.project.captionStyle;
  const set = (patch: Partial<typeof s>, label: string) =>
    api.edit((p) => ({ ...p, captionStyle: { ...p.captionStyle, ...patch } }), label);

  return (
    <Group title="Caption style" collapsible id="cap.style" note="Font, size, colour, box and position for every cue.">
      <Slider
        label="Size"
        value={Math.round(s.size * 1000) / 10}
        min={2}
        max={16}
        step={0.2}
        suffix="%"
        onChange={(v) => set({ size: v / 100 }, "Caption size")}
      />
      <Slider
        label="Distance from the bottom"
        value={Math.round(s.bottom * 1000) / 10}
        min={0}
        max={40}
        step={0.5}
        suffix="%"
        onChange={(v) => set({ bottom: v / 100 }, "Caption position")}
      />
      <Slider
        label="Maximum width"
        value={Math.round(s.maxWidth * 100)}
        min={30}
        max={100}
        suffix="%"
        onChange={(v) => set({ maxWidth: v / 100 }, "Caption width")}
      />
      <Slider
        label="Weight"
        value={s.weight}
        min={300}
        max={900}
        step={100}
        onChange={(v) => set({ weight: v }, "Caption weight")}
      />
      <div className="mt-1.5 grid grid-cols-3 gap-1.5">
        {(["left", "center", "right"] as const).map((a) => (
          <Chip key={a} active={s.align === a} onClick={() => set({ align: a }, "Caption align")}>
            {a === "left" ? "Left" : a === "center" ? "Centre" : "Right"}
          </Chip>
        ))}
      </div>
      <ColorField label="Text" value={s.color} onChange={(v) => set({ color: v ?? "#ffffff" }, "Caption colour")} />
      <ColorField
        label="Plate"
        value={s.background}
        allowNone
        onChange={(v) => set({ background: v }, "Caption plate")}
      />
      <ColorField
        label="Outline"
        value={s.outline}
        allowNone
        onChange={(v) => set({ outline: v }, "Caption outline")}
      />
      <BarButton onClick={() => set({ ...DEFAULT_CAPTION_STYLE }, "Reset caption style")}>
        <Icon.Reset /> Reset style
      </BarButton>
    </Group>
  );
}
