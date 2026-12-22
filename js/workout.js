// Active-session handling plus the progress maths (PRs, estimated 1RM, volume).

import { getState, commit, uid, now, list, get, upsert } from './state.js';

/* ---------------------------------------------------------------- helpers */

export function isTimeExercise(exerciseId) {
  const ex = get('exercises', exerciseId);
  return ex?.mode === 'time';
}

/**
 * Reps come in several flavours: a number, a range ("6-8"), a hold ("30s"),
 * or per-side work ("10 each"). Only a plain number can be prefilled into the
 * reps box; everything else is shown as a target.
 */
export function describeReps(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { label: '', prefill: null, perSide: false, isTime: false };
  const perSide = /\beach\b|\bper side\b|\be\/s\b/i.test(text);
  const core = text.replace(/\b(each|per side|e\/s)\b/gi, '').trim();
  const isTime = /^\d+(\.\d+)?\s*s(ec(onds?)?)?$/i.test(core);
  const plain = /^\d+$/.test(core);
  return {
    label: text.replace(/\s+/g, ' '),
    prefill: plain ? core : null,
    perSide,
    isTime,
  };
}


export function estimate1RM(weight, reps) {
  const w = Number(weight) || 0;
  const r = Number(reps) || 0;
  if (w <= 0 || r <= 0) return 0;
  if (r === 1) return w;
  return w * (1 + r / 30); // Epley
}

export function setVolume(set) {
  // time sets (secs > 0) don't contribute to volume
  if ((Number(set.secs) || 0) > 0) return 0;
  return (Number(set.weight) || 0) * (Number(set.reps) || 0);
}

function blankSet(prev) {
  return {
    id: uid(),
    weight: prev?.weight ?? '',
    reps: prev?.reps ?? '',
    secs: prev?.secs ?? '',
    warmup: false,
    done: false,
    doneAt: null,
  };
}

/* ------------------------------------------------------------ session life */

export function activeWorkout() {
  return getState().active;
}

export function startWorkout({ routineId = null, name = '', scheduled = null } = {}) {
  const s = getState();
  if (s.active) return s.active;

  const workout = {
    id: uid(),
    startedAt: now(),
    finishedAt: null,
    routineId,
    // which planned day this was started from, so the plan marks that day
    // done rather than every day with the same session
    ...(scheduled && { scheduled }),
    name: name || defaultSessionName(),
    notes: '',
    entries: [],
  };

  if (routineId) {
    const routine = get('routines', routineId);
    if (routine) {
      workout.name = routine.name;
      for (const item of routine.items || []) {
        const ex = get('exercises', item.exerciseId);
        if (!ex) continue;
        const entry = newEntry(item.exerciseId, item.restSec ?? ex.restSec);
        // what the plan asks for, shown as guidance on the set rows
        entry.target = {
          sets: Number(item.sets) || null,
          reps: item.reps === '' || item.reps == null ? null : String(item.reps),
          rpe: item.rpe || '',
          notes: item.notes || '',
        };
        const count = Math.max(1, Number(item.sets) || 3);
        const last = lastPerformance(item.exerciseId);
        for (let i = 0; i < count; i++) {
          const prior = last?.sets?.filter((x) => !x.warmup)[i];
          const set = blankSet(prior);
          // one rule for what may be prefilled: a range stays guidance, a plain
          // number goes in the box, and a hold fills seconds rather than reps
          const shape = describeReps(item.reps);
          if (shape.isTime) {
            const secs = String(item.reps).match(/\d+/);
            if (!set.secs && secs) set.secs = secs[0];
          } else if (set.reps === '' && shape.prefill !== null) {
            set.reps = shape.prefill;
          }
          entry.sets.push(set);
        }
        workout.entries.push(entry);
      }
    }
  }

  s.active = workout;
  commit({ immediate: true });
  return workout;
}

function defaultSessionName() {
  const h = new Date().getHours();
  if (h < 12) return 'Morning workout';
  if (h < 17) return 'Afternoon workout';
  return 'Evening workout';
}

function newEntry(exerciseId, restSec) {
  const ex = get('exercises', exerciseId);
  return {
    id: uid(),
    exerciseId,
    restSec: restSec ?? ex?.restSec ?? getState().settings.defaultRestSec,
    notes: '',
    sets: [],
  };
}

export function addExerciseToActive(exerciseId) {
  const w = activeWorkout();
  if (!w) return null;
  const entry = newEntry(exerciseId);
  const last = lastPerformance(exerciseId);
  const priorSets = last?.sets?.filter((x) => !x.warmup) || [];
  const count = Math.max(1, Math.min(priorSets.length || 3, 8));
  for (let i = 0; i < count; i++) entry.sets.push(blankSet(priorSets[i]));
  w.entries.push(entry);
  commit();
  return entry;
}

export function removeEntry(entryId) {
  const w = activeWorkout();
  if (!w) return;
  w.entries = w.entries.filter((e) => e.id !== entryId);
  commit();
}

export function moveEntry(entryId, delta) {
  const w = activeWorkout();
  if (!w) return;
  const i = w.entries.findIndex((e) => e.id === entryId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= w.entries.length) return;
  [w.entries[i], w.entries[j]] = [w.entries[j], w.entries[i]];
  commit();
}

export function addSet(entryId) {
  const w = activeWorkout();
  const entry = w?.entries.find((e) => e.id === entryId);
  if (!entry) return;
  const reversed = [...entry.sets].reverse();
  const prev = reversed.find((s) => !s.warmup && (s.weight !== '' || s.reps !== ''))
    || reversed.find((s) => !s.warmup)
    || entry.sets.at(-1);
  entry.sets.push(blankSet(prev));
  commit();
}

export function removeSet(entryId, setId) {
  const w = activeWorkout();
  const entry = w?.entries.find((e) => e.id === entryId);
  if (!entry) return;
  entry.sets = entry.sets.filter((s) => s.id !== setId);
  commit();
}

export function patchSet(entryId, setId, patch) {
  const w = activeWorkout();
  const entry = w?.entries.find((e) => e.id === entryId);
  const set = entry?.sets.find((s) => s.id === setId);
  if (!set) return null;
  Object.assign(set, patch);
  commit();
  return set;
}

export function patchEntry(entryId, patch) {
  const w = activeWorkout();
  const entry = w?.entries.find((e) => e.id === entryId);
  if (!entry) return;
  Object.assign(entry, patch);
  commit();
}

export function discardWorkout() {
  const s = getState();
  s.active = null;
  commit({ immediate: true });
}

/** Save the active session into history. Empty sets are dropped. */
export function finishWorkout() {
  const s = getState();
  const w = s.active;
  if (!w) return null;

  const entries = w.entries
    .map((e) => ({
      ...e,
      sets: e.sets
        .filter((set) => set.done && (Number(set.reps) > 0 || Number(set.secs) > 0 || Number(set.weight) > 0))
        .map((set) => {
          const record = {
            id: set.id,
            weight: Number(set.weight) || 0,
            warmup: !!set.warmup,
          };
          // include reps or secs depending on what's present
          if ((Number(set.secs) || 0) > 0) {
            record.secs = Number(set.secs) || 0;
          } else {
            record.reps = Number(set.reps) || 0;
          }
          return record;
        }),
    }))
    .filter((e) => e.sets.length > 0);

  if (entries.length === 0) {
    s.active = null;
    commit({ immediate: true });
    return null;
  }

  const record = {
    id: w.id,
    startedAt: w.startedAt,
    finishedAt: now(),
    routineId: w.routineId,
    ...(w.scheduled && { scheduled: w.scheduled }),
    name: w.name,
    notes: w.notes,
    entries,
  };
  upsert('workouts', record);
  s.active = null;
  commit({ immediate: true });
  return record;
}

/* ----------------------------------------------------------------- history */

export function workoutsSorted() {
  return list('workouts').sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}

/** Most recent completed entry for an exercise (used for the "prev" column). */
export function lastPerformance(exerciseId, beforeTs = Infinity) {
  for (const w of workoutsSorted()) {
    if ((w.startedAt || 0) >= beforeTs) continue;
    const entry = w.entries?.find((e) => e.exerciseId === exerciseId);
    if (entry && entry.sets.length) return { workout: w, sets: entry.sets };
  }
  return null;
}

export function workoutStats(w) {
  let volume = 0;
  let sets = 0;
  let reps = 0;
  let seconds = 0;
  for (const e of w.entries || []) {
    for (const s of e.sets) {
      if (s.warmup) continue;
      volume += setVolume(s);
      sets += 1;
      reps += Number(s.reps) || 0;
      seconds += Number(s.secs) || 0;
    }
  }
  const durationMs = (w.finishedAt || w.startedAt) - w.startedAt;
  return { volume, sets, reps, seconds, durationMs, exercises: (w.entries || []).length };
}

/** Per-session series for one exercise, oldest first. */
export function exerciseSeries(exerciseId) {
  const isTime = isTimeExercise(exerciseId);
  const out = [];
  for (const w of workoutsSorted().slice().reverse()) {
    const entry = w.entries?.find((e) => e.exerciseId === exerciseId);
    if (!entry) continue;
    const working = entry.sets.filter((s) => !s.warmup);
    if (!working.length) continue;
    let topWeight = 0;
    let topReps = 0;
    let topSecs = 0;
    let best1RM = 0;
    let volume = 0;
    for (const s of working) {
      if (isTime) {
        topSecs = Math.max(topSecs, Number(s.secs) || 0);
        if ((Number(s.secs) || 0) > 0 && (Number(s.weight) || 0) > topWeight) topWeight = Number(s.weight) || 0;
      } else {
        // reps must come from the heaviest set, not whichever set came last
        if ((Number(s.weight) || 0) > topWeight || topReps === 0) {
          topWeight = Math.max(topWeight, Number(s.weight) || 0);
          topReps = Number(s.reps) || 0;
        }
        best1RM = Math.max(best1RM, estimate1RM(s.weight, s.reps));
      }
      volume += setVolume(s);
    }
    out.push({
      t: w.startedAt,
      date: new Date(w.startedAt),
      topWeight,
      topReps,
      ...(isTime && { topSecs }),
      est1RM: best1RM,
      volume,
      sets: working.length,
    });
  }
  return out;
}

export function personalBests(exerciseId) {
  const series = exerciseSeries(exerciseId);
  if (!series.length) return null;
  const isTime = isTimeExercise(exerciseId);
  if (isTime) {
    const best = { secs: 0, weight: 0, secsAt: 0, weightAt: 0 };
    for (const p of series) {
      if (p.topSecs > best.secs) { best.secs = p.topSecs; best.secsAt = p.t; }
      if (p.topWeight > best.weight) { best.weight = p.topWeight; best.weightAt = p.t; }
    }
    return best;
  }
  const best = { weight: 0, est1RM: 0, volume: 0, weightAt: 0, est1RMAt: 0, volumeAt: 0, reps: 0 };
  for (const p of series) {
    if (p.topWeight > best.weight) { best.weight = p.topWeight; best.reps = p.topReps; best.weightAt = p.t; }
    if (p.est1RM > best.est1RM) { best.est1RM = p.est1RM; best.est1RMAt = p.t; }
    if (p.volume > best.volume) { best.volume = p.volume; best.volumeAt = p.t; }
  }
  return best;
}

/** True if this set beats every previous session's best for the exercise. */
export function isPR(exerciseId, set) {
  if (set.warmup) return false;
  const pbs = personalBests(exerciseId);
  if (!pbs) return (Number(set.weight) || 0) > 0 || (Number(set.secs) || 0) > 0;
  const isTime = isTimeExercise(exerciseId);
  if (isTime) {
    const secs = Number(set.secs) || 0;
    if (secs > pbs.secs) return true;
    if (secs === pbs.secs && (Number(set.weight) || 0) > pbs.weight) return true;
    return false;
  }
  return estimate1RM(set.weight, set.reps) > pbs.est1RM + 0.01;
}

export function weeklyVolume(weeks = 12) {
  const buckets = new Map();
  const msWeek = 7 * 86400000;
  const startOfWeek = (ts) => {
    const d = new Date(ts);
    const day = (d.getDay() + 6) % 7; // Monday-first
    d.setHours(0, 0, 0, 0);
    return d.getTime() - day * 86400000;
  };
  for (const w of list('workouts')) {
    const key = startOfWeek(w.startedAt);
    buckets.set(key, (buckets.get(key) || 0) + workoutStats(w).volume);
  }
  const end = startOfWeek(Date.now());
  const out = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const t = end - i * msWeek;
    out.push({ t, date: new Date(t), value: buckets.get(t) || 0 });
  }
  return out;
}

export function overallStats() {
  const workouts = list('workouts');
  let volume = 0;
  let sets = 0;
  for (const w of workouts) {
    const st = workoutStats(w);
    volume += st.volume;
    sets += st.sets;
  }
  // consecutive weeks with at least one session
  const weeks = new Set(
    workouts.map((w) => {
      const d = new Date(w.startedAt);
      const day = (d.getDay() + 6) % 7;
      d.setHours(0, 0, 0, 0);
      return d.getTime() - day * 86400000;
    }),
  );
  let streak = 0;
  const msWeek = 7 * 86400000;
  const d = new Date();
  const day = (d.getDay() + 6) % 7;
  d.setHours(0, 0, 0, 0);
  let cursor = d.getTime() - day * 86400000;
  while (weeks.has(cursor)) { streak++; cursor -= msWeek; }
  return { workouts: workouts.length, volume, sets, streak };
}

/**
 * Which routines were logged between two dates, inclusive.
 *
 * Used to tick off sessions on the plan. Matching is by routine across the
 * window rather than by exact date, so doing Friday's session on Wednesday
 * still marks it done for that week.
 */
export function routinesLoggedBetween(from, to) {
  const start = new Date(from).setHours(0, 0, 0, 0);
  const end = new Date(to).setHours(23, 59, 59, 999);
  const done = new Map();
  for (const w of list('workouts')) {
    if (!w.routineId) continue;
    if (w.startedAt < start || w.startedAt > end) continue;
    if (!done.has(w.routineId)) done.set(w.routineId, w);
  }
  return done;
}

/** Finished workouts started within the given days, oldest first. */
export function workoutsBetween(from, to) {
  const start = new Date(from).setHours(0, 0, 0, 0);
  const end = new Date(to).setHours(23, 59, 59, 999);
  return list('workouts')
    .filter((w) => w.startedAt >= start && w.startedAt <= end)
    .sort((a, b) => a.startedAt - b.startedAt);
}

/** Save the session's overall effort (RPE 1–10) and notes, after it is finished. */
export function updateFinished(id, patch) {
  const w = get('workouts', id);
  if (!w) return null;
  return upsert('workouts', { ...w, ...patch });
}

const LB = 0.45359237;

/**
 * A plain-text summary of one finished session, for pasting into a chat with
 * Claude or a training log. Always in kilograms; warm-ups left out; a set with
 * no load shows reps (or seconds) only; lines with nothing in them are dropped.
 *
 *   Workout: 2026-12-22, Push Day
 *   Bench Press: 8 x 80 kg, 8 x 80 kg, 6 x 80 kg
 *   Pull-Up: 10, 8, 7
 *   RPE: 8
 *   Notes: felt strong
 */
export function sessionText(workout, { units = 'kg', nameOf = (id) => get('exercises', id)?.name } = {}) {
  const kg = (value) => {
    const n = Number(value) || 0;
    const v = units === 'lb' ? Math.round(n * LB * 10) / 10 : n;
    return `${Number(v.toFixed(2))} kg`;
  };
  const setText = (s) => {
    const secs = Number(s.secs) || 0;
    const reps = Number(s.reps) || 0;
    const load = Number(s.weight) || 0;
    const amount = secs > 0 ? `${secs} s` : reps > 0 ? String(reps) : '';
    if (!amount) return '';
    return load > 0 ? `${amount} x ${kg(load)}` : amount;
  };

  const d = new Date(workout.startedAt);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const lines = [`Workout: ${date}${workout.name ? `, ${workout.name}` : ''}`];

  for (const entry of workout.entries || []) {
    const sets = (entry.sets || []).filter((s) => !s.warmup).map(setText).filter(Boolean);
    if (!sets.length) continue;
    lines.push(`${nameOf(entry.exerciseId) || 'Exercise'}: ${sets.join(', ')}`);
  }
  const rpe = Number(workout.rpe);
  if (rpe >= 1 && rpe <= 10) lines.push(`RPE: ${rpe}`);
  const notes = String(workout.notes || '').replace(/\s+/g, ' ').trim();
  if (notes) lines.push(`Notes: ${notes}`);
  return lines.join('\n');
}

export function exercisesUsed() {
  const counts = new Map();
  for (const w of list('workouts')) {
    for (const e of w.entries || []) counts.set(e.exerciseId, (counts.get(e.exerciseId) || 0) + 1);
  }
  return counts;
}
