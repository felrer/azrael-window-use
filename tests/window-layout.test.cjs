'use strict';
const { fixtureExecutable } = require('./fixture-paths.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createLayout, rectangle, autoChoices, userCells } = require('../vendor/azrael/window-layout.cjs');
const { layoutSettings } = require('../src/layout-settings.cjs');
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
  assert.deepEqual([moved.cells, moved.previous, moved.grid, moved.rectangle], [[1], [1, 4], { columns: 3, rows: 2 }, { columns: 3, rows: 2, column: 0, row: 0, columnSpan: 1, rowSpan: 1 }]);
  const summary = b.summary('s2');
  assert.deepEqual(summary.freeAgentCells, [4]);
  assert.deepEqual(summary.held.map(h => [h.cells, h.workspaceName, h.isCurrentSession]), [[[1], 'A', false], [[2, 5], 'B', true], [[3, 6], 'B', true]]);
  assert.deepEqual(a.cellsOf(win(1), 's1'), { cells: [1], workspaceName: 'A', isCurrentSession: true });
  a.restore({ session: 's1', window: win(1), previous: [1, 4], grid: { columns: 3, rows: 2 } });
  assert.deepEqual(a.cellsOf(win(1), 's1').cells, [1, 4]);
  a.releaseSession();
  assert.equal(a.cellsOf(win(1), 's1'), undefined);
  // Windows missing from the live list or whose process exited lapse.
  assert.deepEqual([...b.claims(new Set([b.windowKey(win(2))])).keys()], [2, 5]);
  const dead = createLayout({ directory, alive: pid => pid !== 4242 });
  dead.reserve({ session: 's3', window: win(9, 4242), cells: [4] });
  assert.equal(dead.claims().has(4), false);
});

test('the grid comes from settings: other sizes, automatic order, user column and grid changes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'window-layout-grid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settings = layoutSettings(directory);
  assert.deepEqual(settings.read(), { columns: 3, rows: 2, userCells: [3, 6] });
  for (const bad of [{ columns: 1, rows: 2 }, { columns: 7, rows: 2 }, { columns: 3, rows: 5 }, { columns: 3, rows: 2, extra: 1 }, { columns: 2.5, rows: 2 }]) assert.throws(() => settings.save(bad), { code: 'invalid_settings' });
  fs.writeFileSync(settings.file, '{broken');
  assert.deepEqual(settings.read(), { columns: 3, rows: 2, userCells: [3, 6] });
  assert.deepEqual(settings.save({ columns: 4, rows: 2 }), { columns: 4, rows: 2, userCells: [4, 8] });
  assert.deepEqual(autoChoices({ columns: 4, rows: 2 }), [[1, 5], [2, 6], [3, 7], [1], [5], [2], [6], [3], [7]]);
  assert.deepEqual(autoChoices({ columns: 2, rows: 1 }), [[1]]);
  assert.deepEqual(userCells({ columns: 4, rows: 3 }), [4, 8, 12]);
  assert.deepEqual(rectangle([2, 3, 6, 7], { columns: 4, rows: 2 }), { columns: 4, rows: 2, column: 1, row: 0, columnSpan: 2, rowSpan: 2 });
  assert.throws(() => rectangle([7], { columns: 3, rows: 2 }), err => err.code === 'invalid_request' && /1-6/.test(err.message));
  const cells = path.join(directory, 'layout');
  const layout = createLayout({ directory: cells, grid: () => settings.read() });
  assert.deepEqual(layout.reserve({ session: 's', window: win(1) }).cells, [1, 5]);
  assert.deepEqual(layout.reserve({ session: 's', window: win(2) }).cells, [2, 6]);
  assert.deepEqual(layout.reserve({ session: 's', window: win(3) }).cells, [3, 7]);
  const summary = layout.summary('s');
  assert.deepEqual([summary.grid, summary.numbering, summary.userCells, summary.freeAgentCells], ['4x2', '1-4 top row, 5-8 bottom row', [4, 8], []]);
  // User cells chosen in settings: agents skip them automatically.
  for (const bad of [[9], [1, 1], [1, 2, 3, 4, 5, 6, 7, 8], 'x']) assert.throws(() => settings.saveUserCells(bad), { code: 'invalid_settings' });
  assert.deepEqual(settings.saveUserCells([8, 7]), { columns: 4, rows: 2, userCells: [7, 8] });
  assert.deepEqual(layout.summary('s').userCells, [7, 8]);
  assert.deepEqual(layout.summary('s').freeAgentCells, [4]);
  layout.releaseSession();
  assert.deepEqual(layout.reserve({ session: 's', window: win(1) }).cells, [1, 5]);
  assert.deepEqual(layout.reserve({ session: 's', window: win(2) }).cells, [2, 6]);
  assert.deepEqual(layout.reserve({ session: 's', window: win(3) }).cells, [3]);
  assert.deepEqual(layout.reserve({ session: 's', window: win(4) }).cells, [4]);
  assert.throws(() => layout.reserve({ session: 's', window: win(5) }), { code: 'window_busy' });
  assert.deepEqual(settings.saveUserCells([]).userCells, []);
  assert.deepEqual(layout.summary('s').freeAgentCells, [7, 8]);
  layout.releaseSession();
  assert.deepEqual(settings.reset(), { columns: 3, rows: 2, userCells: [3, 6] });
  settings.save({ columns: 4, rows: 2 });
  assert.deepEqual(layout.reserve({ session: 's', window: win(1) }).cells, [1, 5]);
  // Changing the grid drops reservations made for the old size.
  settings.save({ columns: 3, rows: 3 });
  assert.equal(layout.claims().size, 0);
  const three = layout.summary('s');
  assert.deepEqual([three.numbering, three.userCells, three.freeAgentCells], ['1-3 top row, 4-6 row 2, 7-9 bottom row', [3, 6, 9], [1, 2, 4, 5, 7, 8]]);
  assert.deepEqual(layout.reserve({ session: 's', window: win(1) }).rectangle, { columns: 3, rows: 3, column: 0, row: 0, columnSpan: 1, rowSpan: 3 });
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
  const listed = parse({ candidates: [{ windowId: 'w', appName: 'a.exe', title: 't', minimized: false, layout: { cells: [1, 4], workspaceName: 'A', isCurrentSession: true, extra: 1 } }], layout: { held: [{ cells: [1, 4, 25], workspaceName: 'A', isCurrentSession: false }], freeAgentCells: [2, 5] } });
  assert.deepEqual(listed.candidates[0].layout, { cells: [1, 4], workspaceName: 'A', isCurrentSession: true });
  assert.deepEqual(listed.layout, { grid: '3x2', numbering: '', userCells: [], held: [{ cells: [1, 4], workspaceName: 'A', isCurrentSession: false }], freeAgentCells: [2, 5] });
  const wide = parse({ layout: { grid: '4x2', numbering: '1-4 top row, 5-8 bottom row', userCells: [4, 8], held: [], freeAgentCells: [1, 2, 3, 5, 6, 7] } });
  assert.deepEqual(wide.layout, { grid: '4x2', numbering: '1-4 top row, 5-8 bottom row', userCells: [4, 8], held: [], freeAgentCells: [1, 2, 3, 5, 6, 7] });
  const placed = parse({ windowId: 'w', state: 'ready', cells: [2, 5], fitted: false, observationRequired: true });
  assert.deepEqual([placed.cells, placed.fitted, placed.observationRequired], [[2, 5], false, true]);
  const changed = parse({ layoutChanged: { previousGrid: '3x2', grid: '4x2', previousUserCells: [3, 6], userCells: [4, 8, 99], reservationsCleared: true, extra: 1 } });
  assert.deepEqual(changed.layoutChanged, { previousGrid: '3x2', grid: '4x2', previousUserCells: [3, 6], userCells: [4, 8], reservationsCleared: true });
});

test('place_window reports layout changes and refuses cells chosen for an old grid size', { skip: process.platform !== 'win32' }, async t => {
  const root = path.resolve(__dirname, '../artifacts/verification/unit');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'layout-change-'));
  const permissions = new PermissionService({ directory, selfExecutables: [fixtureExecutable('WindowUse/WindowUse.exe')] });
  const window = { executable: fixtureExecutable('Apps/Editor.exe'), hwnd: '8', title: 'Doc', pid: process.pid, processCreated: 'abc', minimized: false, widthPx: 800, heightPx: 600, dpi: 96 };
  const places = [];
  const backend = {
    async request(method, args) {
      if (method === 'listWindows') return [window];
      if (method === 'status') return { window, captureGeometry: { originX: 0, originY: 0, widthPx: 800, heightPx: 600, dpi: 96 } };
      if (method === 'place') { places.push(args); return { window, fitted: true }; }
      throw new Error('Unexpected native operation: ' + method);
    },
    async dispose() {},
  };
  const runtime = createRuntime({ directory, permissions, backend });
  t.after(async () => { try { await runtime.dispose(); } finally { permissions.dispose(); fs.rmSync(directory, { recursive: true }); } });
  permissions.save({ mode: 'full' });
  const settings = layoutSettings(directory);
  const windowId = (await runtime.call('list_windows', {})).candidates[0].windowId;
  assert.deepEqual((await runtime.call('place_window', { windowId })).cells, [1, 4]);
  // A size change: explicit cells are refused once without moving anything.
  settings.save({ columns: 4, rows: 2 });
  const before = places.length;
  await assert.rejects(runtime.call('place_window', { windowId, cells: [2] }), err => err.code === 'state_changed' && /from 3x2 to 4x2/.test(err.message) && /Grid 4x2/.test(err.message));
  assert.equal(places.length, before);
  const retried = await runtime.call('place_window', { windowId, cells: [2] });
  assert.deepEqual([retried.cells, retried.layoutChanged], [[2], undefined]);
  assert.deepEqual(places.at(-1).columns, 4);
  // A user priority change is reported; reservations stay.
  settings.saveUserCells([2, 8]);
  const listed = await runtime.call('list_windows', {});
  assert.deepEqual(listed.layoutChanged, { previousGrid: '4x2', grid: '4x2', previousUserCells: [4, 8], userCells: [2, 8], reservationsCleared: false });
  assert.deepEqual(listed.candidates[0].layout.cells, [2]);
  // Automatic placement after a size change proceeds and reports the change.
  settings.save({ columns: 3, rows: 2 });
  const auto = await runtime.call('place_window', { windowId });
  assert.deepEqual([auto.cells, auto.layoutChanged.reservationsCleared, auto.layoutChanged.grid], [[1, 4], true, '3x2']);
});

test('list_windows flags user windows over work cells and userArea tidies them into the user cells', { skip: process.platform !== 'win32' }, async t => {
  const root = path.resolve(__dirname, '../artifacts/verification/unit');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'layout-tidy-'));
  const permissions = new PermissionService({ directory, selfExecutables: [fixtureExecutable('WindowUse/WindowUse.exe')] });
  const base = { pid: process.pid, processCreated: 'abc', minimized: false, widthPx: 800, heightPx: 600, dpi: 96 };
  const report = { ...base, executable: fixtureExecutable('Apps/Report.exe'), hwnd: '9', title: 'Report' };
  const memo = { ...base, executable: fixtureExecutable('Apps/Memo.exe'), hwnd: 'a', title: 'Memo' };
  const tool = { ...base, executable: fixtureExecutable('Apps/Overlay.exe'), hwnd: 'b', title: 'Overlay' };
  let bounds = { report: { left: 0, top: 0, right: 3840, bottom: 2088 } };
  const places = [];
  const backend = {
    async request(method, args) {
      if (method === 'listWindows') {
        const list = [{ ...report, bounds: bounds.report, maximized: true, arrangeable: true }, { ...memo, bounds: { left: 2600, top: 100, right: 3800, bottom: 900 }, maximized: false, arrangeable: true }, { ...tool, bounds: { left: 0, top: 0, right: 3840, bottom: 2088 }, maximized: false, arrangeable: false }];
        Object.defineProperty(list, 'workArea', { value: { left: 0, top: 0, right: 3840, bottom: 2088 }, enumerable: false });
        return list;
      }
      const window = [report, memo, tool].find(w => w.hwnd === args.window.hwnd);
      if (method === 'status') return { window, captureGeometry: { originX: 0, originY: 0, widthPx: 800, heightPx: 600, dpi: 96 } };
      if (method === 'place') { places.push(args); if (window === report) bounds = { report: { left: 2560, top: 0, right: 3840, bottom: 2088 } }; return { window, fitted: true }; }
      throw new Error('Unexpected native operation: ' + method);
    },
    async dispose() {},
  };
  const runtime = createRuntime({ directory, permissions, backend });
  t.after(async () => { try { await runtime.dispose(); } finally { permissions.dispose(); fs.rmSync(directory, { recursive: true }); } });
  permissions.save({ mode: 'full' });
  const list = await runtime.call('list_windows', {});
  const byTitle = title => list.candidates.find(c => c.title === title);
  // The maximized report covers every work cell; the memo sits in the user
  // column and the click-through overlay is not an arrangeable window.
  assert.deepEqual(byTitle('Report').coversWorkCells, [1, 2, 4, 5]);
  assert.equal(byTitle('Memo').coversWorkCells, undefined);
  assert.equal(byTitle('Overlay').coversWorkCells, undefined);
  await assert.rejects(runtime.call('place_window', { windowId: byTitle('Report').windowId, userArea: true, cells: [3] }), { code: 'invalid_request' });
  const tidied = await runtime.call('place_window', { windowId: byTitle('Report').windowId, userArea: true });
  assert.deepEqual([tidied.cells, tidied.userArea, tidied.layout.held], [[3, 6], true, []]);
  assert.deepEqual(places.at(-1), { columns: 3, rows: 2, column: 2, row: 0, columnSpan: 1, rowSpan: 2, window: places.at(-1).window });
  const after = await runtime.call('list_windows', {});
  assert.equal(after.candidates.find(c => c.title === 'Report').coversWorkCells, undefined);
  // Without user priority cells there is nowhere to tidy to.
  layoutSettings(directory).saveUserCells([]);
  await assert.rejects(runtime.call('place_window', { windowId: byTitle('Report').windowId, userArea: true }), err => err.code === 'invalid_request' && /No user priority cells/.test(err.message));
});

test('placing a window tidies other windows over work cells into the user cells automatically', { skip: process.platform !== 'win32' }, async t => {
  const root = path.resolve(__dirname, '../artifacts/verification/unit');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'layout-auto-tidy-'));
  const permissions = new PermissionService({ directory, selfExecutables: [fixtureExecutable('WindowUse/WindowUse.exe')] });
  const base = { pid: process.pid, processCreated: 'abc', minimized: false, widthPx: 800, heightPx: 600, dpi: 96 };
  const report = { ...base, executable: fixtureExecutable('Apps/Report.exe'), hwnd: 'c', title: 'Report' };
  const memo = { ...base, executable: fixtureExecutable('Apps/Memo.exe'), hwnd: 'd', title: 'Memo' };
  const hidden = { ...base, executable: fixtureExecutable('Apps/Hidden.exe'), hwnd: 'e', title: 'Hidden', minimized: true };
  const full = { left: 0, top: 0, right: 3840, bottom: 2088 };
  const places = [];
  const backend = {
    async request(method, args) {
      if (method === 'listWindows') {
        const list = [{ ...report, bounds: full, maximized: true, arrangeable: true }, { ...memo, bounds: { left: 500, top: 250, right: 1300, bottom: 800 }, maximized: false, arrangeable: true }, { ...hidden, bounds: full, maximized: false, arrangeable: true }];
        Object.defineProperty(list, 'workArea', { value: full, enumerable: false });
        return list;
      }
      const window = [report, memo, hidden].find(w => w.hwnd === args.window.hwnd);
      if (method === 'status') return { window, captureGeometry: { originX: 0, originY: 0, widthPx: 800, heightPx: 600, dpi: 96 } };
      if (method === 'place') { places.push({ title: window.title, column: args.column, columnSpan: args.columnSpan, rowSpan: args.rowSpan }); return { window, fitted: true }; }
      throw new Error('Unexpected native operation: ' + method);
    },
    async dispose() {},
  };
  const runtime = createRuntime({ directory, permissions, backend });
  t.after(async () => { try { await runtime.dispose(); } finally { permissions.dispose(); fs.rmSync(directory, { recursive: true }); } });
  permissions.save({ mode: 'full' });
  const list = await runtime.call('list_windows', {});
  const placed = await runtime.call('place_window', { windowId: list.candidates.find(c => c.title === 'Memo').windowId });
  assert.deepEqual(placed.cells, [1, 4]);
  // The maximized report moved to the user column; the minimized window and
  // the agent's own window were not tidied.
  assert.deepEqual(placed.tidied.map(w => [w.title, w.cells]), [['Report', [3, 6]]]);
  assert.deepEqual(places, [{ title: 'Memo', column: 0, columnSpan: 1, rowSpan: 2 }, { title: 'Report', column: 2, columnSpan: 1, rowSpan: 2 }]);
  // Observe-only mode allows no control, so nothing is tidied.
  permissions.save({ mode: 'observe' });
  places.length = 0;
  await assert.rejects(runtime.call('place_window', { windowId: list.candidates.find(c => c.title === 'Memo').windowId }));
  assert.deepEqual(places, []);
});

test('automatic tidy moves only the frontmost user window, never windows behind it', { skip: process.platform !== 'win32' }, async t => {
  const root = path.resolve(__dirname, '../artifacts/verification/unit');
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, 'layout-front-'));
  const permissions = new PermissionService({ directory, selfExecutables: [fixtureExecutable('WindowUse/WindowUse.exe')] });
  const base = { pid: process.pid, processCreated: 'abc', minimized: false, widthPx: 800, heightPx: 600, dpi: 96 };
  const make = (hwnd, title) => ({ ...base, executable: fixtureExecutable('Apps/' + title + '.exe'), hwnd, title });
  const memo = make('f1', 'Memo'), front = make('f2', 'Front'), behind = make('f3', 'Behind');
  const full = { left: 0, top: 0, right: 3840, bottom: 2088 }, right = { left: 2560, top: 0, right: 3840, bottom: 2088 };
  let order;
  const places = [];
  const backend = {
    async request(method, args) {
      if (method === 'listWindows') { const list = order.map(([w, bounds]) => ({ ...w, bounds, maximized: false, arrangeable: true })); Object.defineProperty(list, 'workArea', { value: full, enumerable: false }); return list; }
      const window = [memo, front, behind].find(w => w.hwnd === args.window.hwnd);
      if (method === 'status') return { window, captureGeometry: { originX: 0, originY: 0, widthPx: 800, heightPx: 600, dpi: 96 } };
      if (method === 'place') { places.push(window.title); return { window, fitted: true }; }
      throw new Error('Unexpected native operation: ' + method);
    },
    async dispose() {},
  };
  const runtime = createRuntime({ directory, permissions, backend });
  t.after(async () => { try { await runtime.dispose(); } finally { permissions.dispose(); fs.rmSync(directory, { recursive: true }); } });
  permissions.save({ mode: 'full' });
  // Z-order: the agent's own window on top, then the user's window, then another.
  order = [[memo, { left: 500, top: 250, right: 1300, bottom: 800 }], [front, full], [behind, full]];
  const id = title => list.candidates.find(c => c.title === title).windowId;
  let list = await runtime.call('list_windows', {});
  let placed = await runtime.call('place_window', { windowId: id('Memo') });
  assert.deepEqual([placed.tidied.map(w => w.title), places], [['Front'], ['Memo', 'Front']]);
  // The frontmost user window already sits in the user column: nothing behind it moves.
  places.length = 0; order = [[front, right], [memo, { left: 0, top: 0, right: 1280, bottom: 2088 }], [behind, full]];
  list = await runtime.call('list_windows', {});
  placed = await runtime.call('place_window', { windowId: id('Memo') });
  assert.deepEqual([placed.tidied, places], [undefined, ['Memo']]);
});
