'use strict';
// Screen slots over a columns x rows grid of the primary monitor work area
// (default 3x2, set in Window Use settings). Cells are numbered row-major from
// 1. The user priority cells (default the right-most column) are never
// assigned to agents. A slot is a filled rectangle of agent cells; each cell
// holds at most two agent windows, because an agent brings its window to the
// front while it works and captures it from behind, so two windows can share
// a cell without hiding the user's area.
// Reservations are one file per window, shared by every Window Use host on the
// desktop. A reservation lapses when its host process exits, its session
// closes, its window disappears from the live list, or the grid size changes.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { windowError } = require('./window-control-errors.cjs');
const DEFAULT_GRID = Object.freeze({ columns: 3, rows: 2 });
const MAX_CELLS = 24;
const WINDOWS_PER_CELL = 2;
const text = (v, max = 256) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\x00-\x1f]/.test(v);
const windowKey = w => createHash('sha256').update(JSON.stringify(['hwnd', 'pid', 'processCreated', 'executable'].map(k => w[k]))).digest('hex');
const gridName = g => g.columns + 'x' + g.rows;
const cellAt = (g, column, row) => row * g.columns + column + 1;
const numbering = g => Array.from({ length: g.rows }, (_, row) => cellAt(g, 0, row) + '-' + cellAt(g, g.columns - 1, row) + (row === 0 ? ' top row' : row === g.rows - 1 ? ' bottom row' : ' row ' + (row + 1))).join(', ');
const userCells = g => Array.isArray(g.userCells) ? [...g.userCells] : Array.from({ length: g.rows }, (_, row) => cellAt(g, g.columns - 1, row));
const agentCells = g => { const user = new Set(userCells(g)); return Array.from({ length: g.columns * g.rows }, (_, i) => i + 1).filter(c => !user.has(c)); };
// Every filled rectangle of agent cells, as { cells, column, row, columnSpan, rowSpan }.
function slots(g) {
  const agent = new Set(agentCells(g)), result = [];
  for (let column = 0; column < g.columns; column++) for (let row = 0; row < g.rows; row++)
    for (let columnSpan = 1; column + columnSpan <= g.columns; columnSpan++) for (let rowSpan = 1; row + rowSpan <= g.rows; rowSpan++) {
      const cells = [];
      for (let r = row; r < row + rowSpan; r++) for (let c = column; c < column + columnSpan; c++) cells.push(cellAt(g, c, r));
      if (cells.every(cell => agent.has(cell))) result.push({ cells: cells.sort((a, b) => a - b), column, row, columnSpan, rowSpan });
    }
  return result;
}
// Pixel size of a slot, matching the native grid split.
function slotSize(area, g, s) {
  const width = area.right - area.left, height = area.bottom - area.top;
  const x = c => Math.floor(width * c / g.columns), y = r => Math.floor(height * r / g.rows);
  return { width: x(s.column + s.columnSpan) - x(s.column), height: y(s.row + s.rowSpan) - y(s.row) };
}
const validArea = a => !!a && [a.left, a.top, a.right, a.bottom].every(Number.isFinite) && a.right > a.left && a.bottom > a.top;
const placement = (g, s) => ({ columns: g.columns, rows: g.rows, column: s.column, row: s.row, columnSpan: s.columnSpan, rowSpan: s.rowSpan });
function createLayout({ directory, workspaceName = 'Azrael', grid = () => DEFAULT_GRID, now = Date.now, alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } } }) {
  const owner = randomUUID();
  const file = key => path.join(directory, 'window-' + key.slice(0, 32) + '.json');
  const currentGrid = () => {
    const g = grid();
    if (!(g && Number.isInteger(g.columns) && Number.isInteger(g.rows) && g.columns >= 1 && g.rows >= 1 && g.columns * g.rows <= MAX_CELLS)) return { ...DEFAULT_GRID };
    const count = g.columns * g.rows, cells = g.userCells;
    const valid = Array.isArray(cells) && cells.length < count && new Set(cells).size === cells.length && cells.every(c => Number.isInteger(c) && c >= 1 && c <= count);
    return { columns: g.columns, rows: g.rows, ...(valid ? { userCells: [...cells].sort((a, b) => a - b) } : {}) };
  };
  function locked(fn) {
    fs.mkdirSync(directory, { recursive: true });
    if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw new Error('Invalid layout directory');
    const mutex = path.join(directory, 'layout.lock');
    const deadline = now() + 2000;
    for (;;) {
      try { fs.mkdirSync(mutex); break; }
      catch (e) {
        if (e.code !== 'EEXIST') throw e;
        // A lock left by a crashed host is reclaimed after 10s.
        try { if (Date.now() - fs.statSync(mutex).mtimeMs > 10000) { fs.rmdirSync(mutex); continue; } } catch {}
        if (now() > deadline) throw windowError('window_busy', 'Screen layout is busy; retry', { actionExecuted: false });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    try { return fn(); } finally { fs.rmdirSync(mutex); }
  }
  function readRecord(name) {
    try {
      const target = path.join(directory, name), stat = fs.lstatSync(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) return null;
      const r = JSON.parse(fs.readFileSync(target, 'utf8'));
      if (r.schema !== 2 || !text(r.owner) || !text(r.session) || !Number.isSafeInteger(r.pid) || r.pid <= 0 || !/^[a-f0-9]{64}$/.test(r.window || '') || !Number.isSafeInteger(r.targetPid) || !Array.isArray(r.cells) || !r.cells.length || !r.cells.every(c => Number.isInteger(c) && c >= 1 && c <= MAX_CELLS)) return null;
      return r;
    } catch { return null; }
  }
  // Live reservations of the current grid by window key. Records whose host or
  // window is gone, made for another grid size, or left by an older version
  // are removed. liveKeys, when given, is the set of window keys on screen.
  function claims(liveKeys, g = currentGrid()) {
    const result = new Map(), count = g.columns * g.rows;
    let names = [];
    try { names = fs.readdirSync(directory).filter(name => name.endsWith('.json')); } catch {}
    for (const name of names) {
      const r = name.startsWith('window-') ? readRecord(name) : null;
      if (!r || r.grid !== gridName(g) || r.cells.some(c => c > count) || !alive(r.pid) || !alive(r.targetPid) || (liveKeys && !liveKeys.has(r.window)) || file(r.window) !== path.join(directory, name)) { try { fs.unlinkSync(path.join(directory, name)); } catch {} continue; }
      result.set(r.window, r);
    }
    return result;
  }
  const view = (r, session) => ({ cells: [...r.cells], workspaceName: text(r.workspaceName) ? r.workspaceName : 'Azrael', isCurrentSession: r.owner === owner && r.session === session });
  const write = (session, window, g, cells) => {
    const key = windowKey(window);
    fs.writeFileSync(file(key), JSON.stringify({ schema: 2, owner, session, pid: process.pid, workspaceName, grid: gridName(g), window: key, targetPid: window.pid, cells, updatedAt: now() }), { mode: 0o600 });
  };
  function summary(session, liveKeys, current, g = currentGrid(), area) {
    current ||= claims(liveKeys, g);
    const one = slots(g).find(s => s.cells.length === 1);
    return { grid: gridName(g), numbering: numbering(g), userCells: userCells(g), held: [...current.values()].map(r => view(r, session)), ...(validArea(area) && one ? { cellSize: slotSize(area, g, one) } : {}) };
  }
  return {
    claims, summary, windowKey,
    grid: currentGrid,
    // Assigns a slot to one window: the smallest slot of at least minWidth x
    // minHeight physical pixels, preferring empty cells, then cells holding
    // one window, left column first. keep:true returns an existing
    // reservation unchanged. Returns the grid used so placement and
    // reservation always agree.
    reserve({ session, window, liveKeys, area, minWidth = 0, minHeight = 0, keep = false }) {
      const key = windowKey(window), g = currentGrid();
      return locked(() => {
        const current = claims(liveKeys, g), own = current.get(key);
        if (keep && own) return { cells: [...own.cells], previous: [...own.cells], grid: g, rectangle: null, existing: true };
        const load = new Map();
        for (const r of current.values()) if (r.window !== key) for (const cell of r.cells) load.set(cell, (load.get(cell) || 0) + 1);
        const all = slots(g).map(s => ({ ...s, size: validArea(area) ? slotSize(area, g, s) : null }));
        const fits = all.filter(s => !s.size || (s.size.width >= minWidth && s.size.height >= minHeight));
        if (!all.length) throw windowError('invalid_request', 'The user priority cells cover the whole grid; no agent slot exists', { actionExecuted: false });
        if (!fits.length) {
          const largest = all.reduce((a, b) => a.size.width * a.size.height >= b.size.width * b.size.height ? a : b);
          throw windowError('invalid_request', 'No agent slot is ' + minWidth + 'x' + minHeight + ' px; the largest is ' + largest.size.width + 'x' + largest.size.height + ' px (cells ' + largest.cells.join(', ') + ')', { actionExecuted: false });
        }
        const rank = s => { const loads = s.cells.map(c => load.get(c) || 0); return [Math.max(...loads), s.cells.length, loads.reduce((a, b) => a + b, 0), s.column, s.row]; };
        const order = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
        const chosen = fits.filter(s => rank(s)[0] < WINDOWS_PER_CELL).sort(order)[0];
        if (!chosen) throw windowError('window_busy', 'Every agent slot of that size already holds ' + WINDOWS_PER_CELL + ' windows; wait or close a window', { actionExecuted: false });
        write(session, window, g, chosen.cells);
        return { cells: chosen.cells, previous: own ? [...own.cells] : [], grid: g, rectangle: placement(g, chosen) };
      });
    },
    // Restores the reservation a window held before a failed placement.
    restore({ session, window, previous, grid: g }) {
      const key = windowKey(window);
      locked(() => { if (previous.length) write(session, window, g, previous); else try { fs.unlinkSync(file(key)); } catch {} });
    },
    releaseSession(session) {
      try { locked(() => { for (const r of claims().values()) if (r.owner === owner && (session === undefined || r.session === session)) { try { fs.unlinkSync(file(r.window)); } catch {} } }); } catch {}
    },
    cellsOf(window, session, current = claims()) {
      const r = current.get(windowKey(window));
      return r ? view(r, session) : undefined;
    },
  };
}
module.exports = { createLayout, slots, slotSize, windowKey, DEFAULT_GRID, MAX_CELLS, WINDOWS_PER_CELL, userCells, agentCells };
