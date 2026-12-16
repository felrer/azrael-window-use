'use strict';
// Shared model-facing text for context and MCP tool descriptions.
const CURVE_GUIDE = 'For straight drags use two points. For drawing or dragging around obstacles, give start/end plus a few shape-defining anchors in travel order; the curve passes through every anchor. Repeat the first point exactly to close a curve with cyclic tangents. For a near-circle use top, right, bottom, left, top at equal radii. Add anchors at tight bends, not per-pixel samples. Leave clearance around obstacles and window edges because the curve can bow between anchors; there is no automatic obstacle avoidance. Each call is one continuous stroke; use separate calls for separate strokes.';
const BATCH_CHOICE = 'Prefer batch over separate calls for known steps in one window, including verification. Check context.capabilities.batch first.';
const BATCH_BOUNDARY = 'Results arrive together. Split before switching windows, deciding from results or locating new coordinates.';
const BATCH_LIMITS = '1..32 steps, 20s total, 10s combined waits and condition timeouts. Only explicit capture steps return PNGs (0..4 in order).';
const BATCH_SAFETY = 'Only the last still-current observation has usable IDs. Failure stops the batch; never replay partial or unknown input.';

const BATCH_STRATEGY = [
  BATCH_CHOICE, BATCH_BOUNDARY,
  'Prefer supported element actions. Known unique selectors (exact name or automationId) need no preliminary inspect.',
  'For observable changes prefer wait_for over fixed waits (e.g. set_value -> invoke -> wait_for). A delay alone proves nothing.',
  'Add inspect for text, values or states. Include capture at visual checkpoints or for pointer coordinates, not after every action.',
  BATCH_LIMITS, BATCH_SAFETY
].join(' ');
const BATCH_INPUT_STRATEGY = 'Mix in clicks for known visual targets. Keep focus-dependent click -> text -> press adjacent; observations, element actions and condition checks break the keyboard reservation.';

const BATCH_GUIDE = [
  BATCH_CHOICE, BATCH_BOUNDARY,
  'Each element step resolves a unique exact name or automationId. Use assert for immediate checks, wait_for instead of a fixed wait for changes, inspect for an element summary. press_key requires a postcondition.',
  BATCH_LIMITS, BATCH_SAFETY,
  'Only with physicalInput:', BATCH_INPUT_STRATEGY,
  'Start each group from a preceding capture or, for the first group, a fresh image observationId. Supply points:[[x,y]] in image pixels on every click and on a leading text or press. Use integer virtual keys for press.',
  'Per group: 16 steps, 1024 text units and maxMs (default 750, up to 2000) including interleaved waits.'
].join(' ');
module.exports = { CURVE_GUIDE, BATCH_STRATEGY, BATCH_INPUT_STRATEGY, BATCH_GUIDE };
