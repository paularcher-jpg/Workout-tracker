// "Copy for Claude": the plain-text summary of a session that gets pasted
// into a chat or a training log. The format is a contract, so it is pinned.

import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionText } from '../js/workout.js';

const NAMES = { bench: 'Bench Press', pullup: 'Pull-Up', plank: 'Plank', row: 'Barbell Row', curl: 'Curl' };
const nameOf = (id) => NAMES[id];
const at = (iso) => new Date(iso).getTime();

const workout = (extra = {}) => ({
  id: 'w1',
  startedAt: at('2026-12-22T18:05:00'),
  name: 'Push Day',
  notes: '',
  entries: [
    { exerciseId: 'bench', sets: [
      { weight: 60, reps: 10, warmup: true },
      { weight: 80, reps: 8, warmup: false },
      { weight: 80, reps: 8, warmup: false },
      { weight: 82.5, reps: 6, warmup: false },
    ] },
    { exerciseId: 'pullup', sets: [{ weight: 0, reps: 10 }, { weight: 0, reps: 8 }, { weight: 0, reps: 7 }] },
  ],
  ...extra,
});

test('the documented format, in kilograms', () => {
  assert.equal(sessionText(workout(), { nameOf }), [
    'Workout: 2026-12-22, Push Day',
    'Bench Press: 8 x 80 kg, 8 x 80 kg, 6 x 82.5 kg',
    'Pull-Up: 10, 8, 7',
  ].join('\n'));
});

test('RPE and notes when entered; notes kept to one line', () => {
  const text = sessionText(workout({ rpe: 8, notes: 'Felt strong.\nShoulder fine.' }), { nameOf });
  assert.match(text, /\nRPE: 8\nNotes: Felt strong\. Shoulder fine\.$/);
});

test('lines with no data are left out', () => {
  const text = sessionText(workout({
    rpe: null,
    notes: '   ',
    entries: [
      { exerciseId: 'row', sets: [{ weight: 60, reps: 5, warmup: true }] },   // warm-up only
      { exerciseId: 'curl', sets: [] },
      { exerciseId: 'bench', sets: [{ weight: 80, reps: 5 }] },
    ],
  }), { nameOf });
  assert.equal(text, 'Workout: 2026-12-22, Push Day\nBench Press: 5 x 80 kg');
});

test('a hold shows seconds, with load if any', () => {
  const text = sessionText(workout({
    entries: [{ exerciseId: 'plank', sets: [{ weight: 0, secs: 60 }, { weight: 10, secs: 45 }] }],
  }), { nameOf });
  assert.match(text, /\nPlank: 60 s, 45 s x 10 kg$/);
});

test('weights logged in pounds are converted to kilograms', () => {
  const text = sessionText(workout({
    entries: [{ exerciseId: 'bench', sets: [{ weight: 225, reps: 5 }, { weight: 135, reps: 10 }] }],
  }), { nameOf, units: 'lb' });
  assert.match(text, /\nBench Press: 5 x 102\.1 kg, 10 x 61\.2 kg$/);
});

test('a session with no name still has its date', () => {
  assert.match(sessionText(workout({ name: '' }), { nameOf }), /^Workout: 2026-12-22\n/);
});
