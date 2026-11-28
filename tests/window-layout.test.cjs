'use strict';
const { fixtureExecutable } = require('./fixture-paths.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createLayout, rectangle } = require('../vendor/azrael/window-layout.cjs');
const { PermissionService } = require('../src/permissions.cjs');
const { createRuntime } = require('../src/runtime.cjs');

const win = (hwnd, pid = process.pid) => ({ hwnd: String(hwnd), pid, processCreated: 'abc', executable: 'C:/Apps/App' + hwnd + '.exe' });

test('cells map to grid rectangles and reject non-rectangles', () => {
  assert.deepEqual(rectangle([1, 4]), { columns: 3, rows: 2, column: 0, row: 0, columnSpan: 1, rowSpan: 2 });
  assert.deepEqual(rectangle([5, 4, 1, 2]), { columns: 3, rows: 2, column: 0, row: 0, columnSpan: 2, rowSpan: 2 });
  assert.deepEqual(rectangle([6]), { columns: 3, rows: 2, column: 2, row: 1, columnSpan: 1, rowSpan: 1 });
  assert.equal(rectangle([]), null);
  for (const bad of [[1, 5], [1, 3], [0], [7], [1, 1], [1.5], 'x']) assert.throws(() => rectangle(bad), { code: 'invalid_request' });
});

test('layout auto-assigns agent cells, refuses held cells and releases with the session', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'window-layout-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const a = createLayout({ directory, workspaceName: 'A' }), b = createLayout({ directory, workspaceName: 'B' });
  assert.deepEqual(a.reserve({ session: 's1', window: win(1) }).cells, [1, 4]);
  assert.deepEqual(b.reserve({ session: 's2', window: win(2) }).cells, [2, 5]);
  // Neither column is free and the user column is never auto-assigned.
  assert.throws(() => b.reserve({ session: 's2', window: win(3) }), err => err.code === 'window_busy' && /Free agent cells: none/.test(err.message));
  assert.throws(() => b.reserve({ session: 's2', window: win(3), cells: [1] }), { code: 'window_busy' });
  assert.deepEqual(b.reserve({ session: 's2', window: win(3), cells: [3, 6] }).cells, [3, 6]);
  // Re-placing a window moves its reservation.
  const moved = a.reserve({ session: 's1', window: win(1), cells: [1] });
  assert.deepEqual(moved, { cells: [1], previous: [1, 4] });
  const summary = b.summary('s2');
  assert.deepEqual(summary.freeAgentCells, [4]);
  assert.deepEqual(summary.held.map(h => [h.cells, h.workspaceName, h.isCurrentSession]), [[[1], 'A', false], [[2, 5], 'B', true], [[3, 6], 'B', true]]);
  assert.deepEqual(a.cellsOf(win(1), 's1'), { cells: [1], workspaceName: 'A', isCurrentSession: true });
  a.restore({ session: 's1', window: win(1), previous: [1, 4] });
  assert.deepEqual(a.cellsOf(win(1), 's1').cells, [1, 4]);
  a.releaseSession();
  assert.equal(a.cellsOf(win(1), 's1'), undefined);
  // Windows missing from the live list or whose process exited lapse.
  assert.deepEqual([...b.claims(new Set([b.windowKey(win(2))])).keys()], [2, 5]);
  const dead = createLayout({ directory, alive: pid => pid !== 4242 });
  dead.reserve({ session: 's3', window: win(9, 4242), cells: [4] });
  assert.equal(dead.claims().has(4), false);
});

test('place_window reserves cells and sends the grid rectangle to the native backend', { skip: process.platform !== 'win32' }, async t => {
  const root = path.resolve(__dirname, '../artifacts/verification/unit');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'layout-'));
  const editor = fixtureExecutable('Apps/Editor.exe');
  const permissions = new PermissionService({ directory, selfExecutables: [fixtureExecutable('WindowUse/WindowUse.exe')] });
  const window = { executable: editor, hwnd: '7', title: 'Doc', pid: process.pid, processCreated: 'abc', minimized: false, widthPx: 800, heightPx: 600, dpi: 96 };
  const places = [];
  const backend = {
    async request(method, args) {
      if (method === 'listWindows') return [window];
      if (method === 'status') return { window, captureGeometry: { originX: 0, originY: 0, widthPx: 800, heightPx: 600, dpi: 96 } };
      if (method === 'place') { places.push(args); return { window, fitted: true }; }
      if (method === 'showOverlay' || method === 'overlayShow') return { visible: true, hotkeyRegistered: true };
      throw new Error('Unexpected native operation: ' + method);
    },
    async dispose() {},
  };
  const runtime = createRuntime({ directory, permissions, backend });
  t.after(async () => { try { await runtime.dispose(); } finally { permissions.dispose(); fs.rmSync(directory, { recursive: true }); } });
  permissions.save({ mode: 'full' });
  const list = await runtime.call('list_windows', {});
  assert.deepEqual(list.layout.freeAgentCells, [1, 2, 4, 5]);
  const windowId = list.candidates[0].windowId;
  const placed = await runtime.call('place_window', { windowId });
  assert.deepEqual(placed.cells, [1, 4]);
  assert.equal(placed.fitted, true);
  assert.deepEqual(places.at(-1), { columns: 3, rows: 2, column: 0, row: 0, columnSpan: 1, rowSpan: 2, window: places.at(-1).window });
  await assert.rejects(runtime.call('place_window', { windowId, cells: [1, 3] }), { code: 'invalid_request' });
  const again = await runtime.call('list_windows', {});
  assert.deepEqual(again.candidates[0].layout.cells, [1, 4]);
  assert.deepEqual(again.layout.freeAgentCells, [2, 5]);
  const released = await runtime.call('place_window', { windowId, cells: [] });
  assert.deepEqual(released.cells, []);
  assert.deepEqual(released.layout.freeAgentCells, [1, 2, 4, 5]);
});

test('MCP results carry layout, cells and fitted', () => {
  const { callResult } = require('../vendor/azrael/window-control-mcp.cjs');
  const parse = r => JSON.parse(callResult(r).content[0].text);
  const listed = parse({ candidates: [{ windowId: 'w', appName: 'a.exe', title: 't', minimized: false, layout: { cells: [1, 4], workspaceName: 'A', isCurrentSession: true, extra: 1 } }], layout: { held: [{ cells: [1, 4, 9], workspaceName: 'A', isCurrentSession: false }], freeAgentCells: [2, 5] } });
  assert.deepEqual(listed.candidates[0].layout, { cells: [1, 4], workspaceName: 'A', isCurrentSession: true });
  assert.deepEqual(listed.layout, { grid: '3x2', numbering: '1-3 top row, 4-6 bottom row', userCells: [3, 6], held: [{ cells: [1, 4], workspaceName: 'A', isCurrentSession: false }], freeAgentCells: [2, 5] });
  const placed = parse({ windowId: 'w', state: 'ready', cells: [2, 5], fitted: false, observationRequired: true });
  assert.deepEqual([placed.cells, placed.fitted, placed.observationRequired], [[2, 5], false, true]);
});
