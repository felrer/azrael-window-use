'use strict';
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const tasks = require('./window-task-macros.cjs');
const { normalizeInput, inputSchema } = require('./window-input-coordinates.cjs');
const { windowError, errorPayload } = require('./window-control-errors.cjs');

const physical = new Set(['click', 'press', 'text']);
const reads = new Set(['capture', 'inspect', 'wait', 'wait_for', 'assert']);
const MAX_IMAGES = 4, MAX_STEPS = 32, MIB = 1024 * 1024;
const invalid = message => { throw windowError('invalid_request', message, { actionExecuted: false }); };

function stepsSchema(definition) {
  const macro = definition.properties.steps.items.properties;
  const condition = { ...macro.condition, properties: { ...macro.condition.properties,
    equals: { anyOf: [{type:'string',maxLength:32768},{type:'boolean'}] } } };
  const variant = (actions, properties = {}, required = []) => ({
    type: 'object', additionalProperties: false, required: ['action', ...required],
    properties: { action: { type: 'string', enum: actions }, ...properties }
  });
  const element = (actions, properties = {}, required = []) => variant(actions,
    { selector: macro.selector, postcondition: condition, ...properties }, ['selector', ...required]);
  const { points, steps } = inputSchema(false, true).oneOf.find(d => d.properties.action?.enum.includes('batch')).properties;
  const inputs = steps.items.oneOf.map(d => {
    const [action] = d.properties.action.enum;
    if (action === 'wait') return d;
    return { ...d, properties: { ...d.properties, points },
      required: action === 'click' ? [...d.required, 'points'] : d.required };
  });
  return { type: 'array', minItems: 1, maxItems: MAX_STEPS, items: { oneOf: [
    ...inputs,
    variant(['capture'], { includeUIA: { type: 'boolean', default: false } }),
    variant(['inspect']),
    variant(['assert'], { condition }, ['condition']),
    variant(['wait_for'], { condition, timeoutMs: macro.timeoutMs }, ['condition']),
    element(['invoke','toggle','select','expand','collapse']),
    element(['set_value'], { value: macro.value.anyOf[0] }, ['value']),
    element(['scroll'], { value: macro.value.anyOf[2] }, ['value']),
    element(['press_key'], { key: macro.key }, ['key','postcondition'])
  ] } };
}

function capabilities(caps, input) {
  const mac = caps.platform === 'darwin', linux = caps.platform === 'linux';
  const capture = caps.windowCapture !== false && caps.selectedWindowCapture !== false && caps.sessionType !== 'wayland';
  const elements = caps.windowUIAControl !== false;
  return {
    physicalInput: !!input?.input && caps.coordinateInput !== false && caps.switchedInput !== false && !mac && !linux,
    capture, elements,
    combinedCapture: capture && elements && !mac && !linux,
    pressKey: elements && !mac && caps.windowKeyInput !== false && caps.sessionType !== 'wayland',
    scroll: elements && !mac
  };
}

function unsupported(steps, caps) {
  const index = steps.findIndex(({action, includeUIA}) => {
    if (physical.has(action)) return !caps.physicalInput;
    if (action === 'capture') return !caps.capture || (includeUIA && !caps.combinedCapture);
    if (action === 'wait') return false;
    return !caps.elements || (action === 'press_key' && !caps.pressKey) || (action === 'scroll' && !caps.scroll);
  });
  if (index < 0) return;
  const action = steps[index].action;
  return { runId: randomUUID(), status: 'failed', actionExecuted: false, steps: [], observations: [],
    error: { code: 'unsupported_action', stepIndex: index, action, actionExecuted: false,
      message: 'Batch step unavailable on this backend' } };
}

function checkStep(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) invalid('Invalid batch step');
  const { action } = step;
  if (action === 'capture' || action === 'inspect') {
    if (Object.keys(step).some(k => k !== 'action' && !(action === 'capture' && k === 'includeUIA' && typeof step[k] === 'boolean')))
      invalid('Invalid observation step');
  } else if (action === 'wait') {
    if (Object.keys(step).length !== 2 || !Number.isInteger(step.durationMs) || step.durationMs < 1 || step.durationMs > 1000)
      invalid('Wait requires durationMs 1..1000');
  } else if (!physical.has(action)) {
    tasks.definition({ schema: 1, steps: [step] });
    if (reads.has(action) && step.postcondition) invalid('Unexpected postcondition');
  }
}

// A native FIFO is indivisible: do not split it at the size or time limit.
function inputGroup(group, maxMs) {
  const steps = group.map((s, i) => {
    if (s.action === 'click') {
      if (!s.points) invalid('Batch click requires one image point');
      return s;
    }
    if (i && Object.hasOwn(s,'points')) invalid('Only clicks and the start of an input group take points');
    const { points, ...step } = s;
    return step;
  });
  const packet = normalizeInput({ action: 'batch', points: group[0].points, steps, ...(maxMs === undefined ? {} : {maxMs}) });
  for (const step of packet.steps) {
    if (step.action !== 'press') continue;
    const keys = step.keys;
    if (keys.some(k => [16,17,18,44,91,92,93,164,165,229,231].includes(k) || (k >= 166 && k <= 183)) ||
        (keys.includes(27) && keys.some(k => k === 162 || k === 163))) invalid('Unsupported batch shortcut');
  }
  return packet;
}

function prepare(args) {
  if (!Array.isArray(args?.steps) || !args.steps.length || args.steps.length > MAX_STEPS) invalid('Batch requires 1..32 steps');
  const steps = structuredClone(args.steps);
  let waits = 0, images = 0;
  for (const step of steps) {
    checkStep(step);
    if (step.action === 'capture' && ++images > MAX_IMAGES) invalid('At most four captures per batch');
    if (step.action === 'wait') waits += step.durationMs;
    if (step.action === 'wait_for') waits += step.timeoutMs ?? 10000;
  }
  if (waits > 10000) invalid('Batch waits exceed 10 seconds');
  const groups = new Map();
  let source = args.observationId ? 'initial' : null, usesInitialImage = false, missingImage = false;
  for (let i = 0; i < steps.length; i++) {
    if (physical.has(steps[i].action)) {
      if (!source) missingImage = true;
      let end = i + 1;
      while (end < steps.length && (physical.has(steps[end].action) || steps[end].action === 'wait')) end++;
      while (steps[end-1].action === 'wait') end--;
      if (source === 'initial') usesInitialImage = true;
      groups.set(i, inputGroup(steps.slice(i, end), args.maxMs));
      source = null;
      i = end - 1;
    } else if (steps[i].action !== 'wait') {
      source = steps[i].action === 'capture' ? 'captured' : null;
    }
  }
  if (!groups.size && args.maxMs !== undefined) invalid('maxMs applies to physical input groups only');
  return { steps, groups, usesInitialImage, missingImage, observationId: args.observationId, control: steps.some(s => !reads.has(s.action)) };
}

// Keep references only while the owner still holds this exact observation.
function archive(snapshot) {
  if (!snapshot) return;
  delete snapshot.observationId;
  for (const element of snapshot.elements) {
    delete element.id;
    delete element.parentId;
  }
}

async function run(plan, io) {
  const { steps, groups } = plan;
  const result = { runId: randomUUID(), status: 'completed', steps: [], observations: [], observationRequired: true };
  const deadline = performance.now() + 20000;
  let i = 0, imageIndex = 0, imageBytes = 0, metadataBytes = 0;
  let current, observationId = plan.observationId, pendingMutation = false, delivered = false;
  const timeout = () => windowError('timeout','Batch time limit exceeded', { stage:'batch' });
  function checkTime() { if (performance.now() >= deadline) throw timeout(); }
  async function check() { checkTime(); await io.guard(); checkTime(); }
  async function delay(ms) {
    const until = performance.now() + ms;
    do {
      await sleep(Math.min(100, Math.ceil(until - performance.now())));
      await check();
    } while (performance.now() < until);
  }
  async function inspect() {
    await check();
    const view = await io.inspect();
    if (view.elementsTruncated !== false) throw windowError('condition_failed','Task requires a complete accessibility observation');
    return view;
  }
  async function condition(expected, waitMs) {
    const until = performance.now() + waitMs;
    while (!tasks.evaluate((await inspect()).elements, expected, {})) {
      if (performance.now() >= until) throw windowError('condition_failed','Task condition not met');
      await delay(Math.min(100, until - performance.now()));
    }
  }
  function collect(view) {
    const { image, occupancy, targetId, ...snapshot } = view;
    const bytes = image?.data.length || 0;
    imageBytes += bytes;
    metadataBytes += Buffer.byteLength(JSON.stringify(snapshot));
    // Reserve space for the envelope, step outcomes and escaped MCP text.
    if (imageBytes > 24*MIB || metadataBytes > 2*MIB)
      throw windowError('invalid_request','Batch result exceeds the response limit');
    observationId = snapshot.observationId;
    result.observations.push({ stepIndex:i, ...snapshot, ...(image ? {imageIndex:imageIndex++,image} : {}) });
    current = result.observations.at(-1);
  }
  const outcome = index => ({ index, action:steps[index].action, status:'completed' });
  async function execute() {
    await io.begin();
    for (; i < steps.length; i++) {
      delivered = false;
      await check();
      const step = steps[i], {action} = step;
      await io.progress(i, action);
      checkTime();
      if (action !== 'wait') {
        archive(current);
        current = undefined;
      }
      if (groups.has(i)) {
        const packet = groups.get(i);
        await check();
        pendingMutation = true;
        const input = await io.input(packet, observationId);
        if (input.delivered === false || input.batch?.completed === false ||
            (Number.isInteger(input.batch?.completedSteps) && input.batch.completedSteps !== packet.steps.length))
          throw windowError('state_changed','Input group did not complete',{switchedInputDetails:input});
        pendingMutation = false;
        for (let j=0; j<packet.steps.length; j++)
          result.steps.push({ ...outcome(i+j), ...(steps[i+j].action !== 'wait' ? { delivered:input.delivered } : {}) });
        i += packet.steps.length-1;
        continue;
      }
      const record = outcome(i);
      if (action === 'capture' || action === 'inspect') {
        const view = action === 'capture' ? await io.capture(step.includeUIA === true) : await io.summary();
        checkTime();
        collect(view);
      }
      else if (action === 'wait') await delay(step.durationMs);
      else if (action === 'assert' || action === 'wait_for')
        await condition(step.condition, action === 'assert' ? 0 : step.timeoutMs ?? 10000);
      else {
        const view = await inspect();
        const element = tasks.resolve(view.elements, step.selector);
        if (element.isPassword) throw windowError('condition_failed','Password control excluded');
        await check();
        pendingMutation = true;
        await io.act({ observationId:view.observationId, elementId:element.id,
          action:action === 'set_value' ? 'setValue' : action === 'press_key' ? 'pressKey' : action,
          ...(step.key !== undefined ? {value:step.key} : step.value !== undefined ? {value:step.value} : {}) });
        pendingMutation = false;
        delivered = record.delivered = true;
        if (step.postcondition) await condition(step.postcondition, 0);
      }
      result.steps.push(record);
    }
    // Every read and input already verifies the exact window on return. Only
    // a trailing pause has an interval with no backend identity check.
    if (steps.at(-1).action === 'wait') await io.verify();
    await check();
  }

  let timer;
  const expiry = new Promise((_,reject) => {
    timer = setTimeout(() => { io.cancel(); reject(timeout()); }, 20000);
  });
  try {
    await Promise.race([execute(), expiry]);
    if (current && io.current(current.observationId)) result.observationRequired = false;
    else { archive(current); io.invalidate(); }
  } catch (error) {
    archive(current);
    io.invalidate();
    result.status = 'failed';
    const failure = errorPayload(error);
    if (pendingMutation && failure.actionExecuted !== false) failure.mutationOutcome = 'unknown';
    const group = groups.get(i);
    const completed = Math.min(failure.switchedInputDetails?.batch?.completedSteps || 0, group?.steps.length || 0);
    for (let j=0; j<completed; j++)
      result.steps.push({ ...outcome(i+j), ...(steps[i+j].action !== 'wait' ? {delivered:true} : {}) });
    if (i < steps.length && (!group || completed < group.steps.length)) {
      i += completed;
      failure.stepIndex = i;
      failure.action = steps[i].action;
      result.steps.push({index:i, action:failure.action, status:'failed', ...(delivered ? {delivered:true} : {})});
    }
    result.error = failure;
    if (['cancelled','permission_denied','security_app_blocked','timeout'].includes(failure.code) ||
        ['protected-target','unobservable-target'].includes(failure.nativeCode))
      result.observations = [];
    else if (result.observations.length) {
      try { await Promise.race([io.verify().then(check), expiry]); }
      catch { result.observations = []; }
    }
  } finally { clearTimeout(timer); }
  return result;
}

module.exports = { stepsSchema, prepare, capabilities, unsupported, run };
