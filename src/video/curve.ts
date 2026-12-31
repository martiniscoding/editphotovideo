/**
 * Easing curves, and the integral under a speed ramp.
 *
 * A leaf module: it imports nothing, so `types.ts` — which every other file in
 * the engine depends on — can use it without a cycle. That is the whole reason
 * it exists. `clipDuration` needs the ramp integral, `anim.ts` needs it to draw
 * the curve, and the audio mixer needs it to warp the sound; if it lived in
 * `anim.ts` (which imports `types.ts`) the model could not reach it and a
 * second copy would have to grow in `types.ts`. Two copies of this maths would
 * drift, and a clip whose length disagrees with its own picture is how an
 * editor silently destroys an edit.
 *
 * Everything here is re-exported from `types.ts` and from `anim.ts`, so no
 * caller has to learn a new import path.
 */

export type Easing = "linear" | "hold" | "ease" | "easeIn" | "easeOut";

/**
 * One point on a speed curve. `t` is in clip-local *output* seconds — time as
 * the viewer experiences it — and `speed` multiplies the clip's own `speed`
 * field: 1 means "as the clip says", 0.25 is quarter-speed slow motion.
 */
export type RampPoint = { t: number; speed: number; ease: Easing };

/** Points sorted by `t`. Both producers (`speedRamp`, `migrateRamp`) sort. */
export type SpeedRamp = { points: RampPoint[] };

/**
 * A freeze is a near-zero speed, not zero: at a true zero, output time would
 * advance with no source consumed, so the clip would never end and the
 * duration solve would not terminate. The mixer turns anything this slow into
 * silence rather than a fifty-times drone — see `applyFreezeGate` in
 * `audio/warp.ts`.
 */
export const MIN_RAMP_SPEED = 0.02;
export const MAX_RAMP_SPEED = 8;

export function clampRampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return v < MIN_RAMP_SPEED ? MIN_RAMP_SPEED : v > MAX_RAMP_SPEED ? MAX_RAMP_SPEED : v;
}

/** A point's time, defended against the junk a hand-edited project can hold. */
function rampT(p: RampPoint): number {
  return Number.isFinite(p.t) && p.t > 0 ? p.t : 0;
}

/**
 * The eased fraction, 0..1.
 *
 * This is the canonical copy. `timeline.keyframes.ts` holds a private mirror
 * that drives the renderer; if the two ever drift, the curve the user is
 * editing lies about what will be exported.
 */
export function easeAt(u: number, kind: Easing): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  switch (kind) {
    case "hold":
      return 0;
    case "ease":
      return u * u * (3 - 2 * u);
    case "easeIn":
      return u * u * u;
    case "easeOut": {
      const v = 1 - u;
      return 1 - v * v * v;
    }
    default:
      return u;
  }
}

/**
 * ∫₀ˣ easeAt(u) du, in closed form — there is no numeric integration anywhere
 * in the ramp. Used by `rampArea`, where the area under the speed curve *is*
 * the amount of source media consumed.
 */
export function easeIntegral(x: number, kind: Easing): number {
  const u = x <= 0 ? 0 : x >= 1 ? 1 : x;
  switch (kind) {
    case "hold":
      return 0; // the value is held at the left key, so it contributes nothing
    case "ease":
      return u * u * u - (u * u * u * u) / 2; // ∫ 3u² - 2u³
    case "easeIn":
      return (u * u * u * u) / 4; // ∫ u³
    case "easeOut": {
      const v = 1 - u;
      return u - (1 - v * v * v * v) / 4; // ∫ 1 - (1-u)³
    }
    default:
      return (u * u) / 2; // ∫ u
  }
}

/**
 * The instantaneous speed multiplier at clip-local output time `t`. Held flat
 * before the first point and after the last, so a two-point ramp still has a
 * defined speed over the whole clip.
 */
export function rampSpeedAt(ramp: SpeedRamp, t: number): number {
  const p = ramp.points;
  if (!p.length) return 1;
  const at = Number.isFinite(t) ? t : 0;
  if (at <= rampT(p[0])) return clampRampSpeed(p[0].speed);
  const last = p[p.length - 1];
  if (at >= rampT(last)) return clampRampSpeed(last.speed);
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    const ta = rampT(a);
    const tb = rampT(b);
    if (at < ta || at > tb) continue;
    const span = tb - ta;
    if (span <= 1e-9) return clampRampSpeed(b.speed);
    const sa = clampRampSpeed(a.speed);
    const sb = clampRampSpeed(b.speed);
    return sa + (sb - sa) * easeAt((at - ta) / span, a.ease);
  }
  return clampRampSpeed(last.speed);
}

/**
 * ∫₀ᵀ ramp(u) du — source seconds consumed by output time T, before the clip's
 * own `speed` multiplier.
 *
 * Piecewise exact. On a segment [t0,t1] with speeds s0→s1 and easing e the
 * speed is s0 + (s1-s0)·e(x) with x = (u-t0)/span, so the area up to a fraction
 * x of the segment is span·(s0·x + (s1-s0)·E(x)), where E is `easeIntegral`.
 * Before the first point and after the last the speed is constant, so those
 * stretches are a plain rectangle.
 *
 * Doing this as a Riemann sum instead would leave an error that depends on the
 * frame rate — which is exactly how sound recorded alongside the picture drifts
 * away from it.
 */
export function rampArea(ramp: SpeedRamp, T: number): number {
  const p = ramp.points;
  if (!p.length || !(T > 0)) return 0;
  const t0 = rampT(p[0]);
  let area = (T < t0 ? T : t0) * clampRampSpeed(p[0].speed);
  if (T <= t0) return area;

  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    const ta = rampT(a);
    const tb = rampT(b);
    if (T <= ta) break;
    const span = tb - ta;
    if (span <= 1e-9) continue;
    const sa = clampRampSpeed(a.speed);
    const sb = clampRampSpeed(b.speed);
    const x = Math.min(1, (T - ta) / span);
    area += span * (sa * x + (sb - sa) * easeIntegral(x, a.ease));
    if (T <= tb) return area;
  }

  const last = p[p.length - 1];
  const tl = rampT(last);
  if (T > tl) area += (T - tl) * clampRampSpeed(last.speed);
  return area;
}

/**
 * The inverse of `rampArea`: the output time at which the integral reaches
 * `area`. This is what makes a ramped clip's length computable at all.
 *
 * Walked segment by segment rather than bisected over the whole curve, so the
 * answer is exact everywhere the speed is constant — the head, the tail, and
 * every `hold` run — and only the one segment that actually contains the answer
 * is solved numerically. The integrand is the speed, which `clampRampSpeed`
 * holds at or above MIN_RAMP_SPEED, so the area is strictly increasing and 40
 * halvings put the answer ~1e-12 of a segment out: far inside one audio sample,
 * let alone one frame.
 */
export function rampTimeFor(ramp: SpeedRamp, area: number): number {
  const p = ramp.points;
  if (!(area > 0)) return 0;
  if (!p.length) return area;

  const s0 = clampRampSpeed(p[0].speed);
  const t0 = rampT(p[0]);
  const head = t0 * s0;
  if (area <= head) return area / s0;

  let acc = head;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    const ta = rampT(a);
    const tb = rampT(b);
    const span = tb - ta;
    if (span <= 1e-9) continue;
    const sa = clampRampSpeed(a.speed);
    const sb = clampRampSpeed(b.speed);
    const whole = span * (sa + (sb - sa) * easeIntegral(1, a.ease));
    if (area <= acc + whole) {
      const want = (area - acc) / span;
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if (sa * mid + (sb - sa) * easeIntegral(mid, a.ease) < want) lo = mid;
        else hi = mid;
      }
      return ta + span * ((lo + hi) / 2);
    }
    acc += whole;
  }

  const last = p[p.length - 1];
  return rampT(last) + (area - acc) / clampRampSpeed(last.speed);
}

/**
 * Source seconds consumed by the first `len` output seconds at this base speed
 * and ramp. Unclamped by any in/out span, which is what a trim needs when it is
 * handing media back to a clip rather than taking it away.
 */
export function rampMedia(speed: number, ramp: SpeedRamp | null, len: number): number {
  const s = Number.isFinite(speed) ? Math.max(0.01, speed) : 1;
  const t = Number.isFinite(len) && len > 0 ? len : 0;
  return s * (ramp ? rampArea(ramp, t) : t);
}

/**
 * The ramp as it reads from output time `cut` onwards, rebased so that `cut`
 * becomes 0. The razor and an in-edge trim both need this: the piece that is
 * kept has to carry the part of the speed curve that was actually over it, or
 * its length changes the instant it is cut.
 *
 * A negative `cut` — the head being handed media back — is an exact shift,
 * because the curve is held flat before its first point, which is precisely
 * what `rampArea` already does. A positive `cut` landing on a point, or inside
 * a `linear` or `hold` run, is exact too: a piece of a straight line is a
 * straight line. A cut inside a smooth ease is the one inexact case, since the
 * remainder of a smoothstep is not itself a smoothstep; it is emitted as four
 * straight pieces, which keeps the length error around a tenth of a
 * millisecond and keeps the curve editor from filling with dots.
 */
export function rampAfter(ramp: SpeedRamp, cut: number): SpeedRamp {
  const p = ramp.points;
  if (!p.length || !Number.isFinite(cut) || Math.abs(cut) < 1e-9) return ramp;
  if (cut < 0) {
    return { points: p.map((q) => ({ t: rampT(q) - cut, speed: q.speed, ease: q.ease })) };
  }

  // The segment the cut lands in, if any; its remainder has to be rebuilt.
  let straddleEase: Easing | null = null;
  let straddleEnd = 0;
  for (let i = 0; i < p.length - 1; i++) {
    const ta = rampT(p[i]);
    const tb = rampT(p[i + 1]);
    if (cut >= ta && cut < tb - 1e-9) {
      straddleEase = p[i].ease;
      straddleEnd = tb;
      break;
    }
  }

  const smooth = straddleEase !== null && straddleEase !== "linear" && straddleEase !== "hold";
  const out: RampPoint[] = [
    // The point on the cut carries the speed the curve had there, so neither
    // the picture nor the sound jumps at the join.
    { t: 0, speed: rampSpeedAt(ramp, cut), ease: smooth ? "linear" : (straddleEase ?? "linear") },
  ];
  if (smooth) {
    const pieces = 4;
    for (let k = 1; k < pieces; k++) {
      const at = cut + ((straddleEnd - cut) * k) / pieces;
      out.push({ t: at - cut, speed: rampSpeedAt(ramp, at), ease: "linear" });
    }
  }
  for (const q of p) {
    const t = rampT(q);
    if (t > cut + 1e-9) out.push({ t: t - cut, speed: q.speed, ease: q.ease });
  }
  // One point left means a constant speed from here on, which `rampArea`
  // handles — but `migrateRamp` throws away a one-point ramp, so the speed
  // would quietly vanish on reload. Two points at the same speed survive.
  if (out.length === 1) out.push({ ...out[0], t: 1e-3 });
  return { points: out };
}
