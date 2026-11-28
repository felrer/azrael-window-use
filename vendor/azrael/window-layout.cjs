'use strict';
// Screen layout reservations over a columns x rows grid of the primary monitor
// work area (default 3x2, set in Window Use settings). Cells are numbered
// row-major from 1 (for 3x2: 1-3 top row, 4-6 bottom row). The user cells
// (set in settings by clicking the preview; default the right-most column) are
// the user's area and are assigned only on explicit request. Reservations are files shared by every
// Window Use host on the desktop; a reservation lapses when its host process
// exits, its session closes, its window disappears from the live list, or the
// grid size changes.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { windowError } = require('./window-control-errors.cjs');
const DEFAULT_GRID = Object.freeze({ columns: 3, rows: 2 });
const MAX_CELLS = 24;
const text = (v, max = 256) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\x00-\x1f]/.test(v);
const windowKey = w => createHash('sha256').update(JSON.stringify(['hwnd', 'pid', 'processCreated', 'executable'].map(k => w[k]))).digest('hex');
const gridName = g => g.columns + 'x' + g.rows;
const cellAt = (g, column, row) => row * g.columns + column + 1;
const numbering = g => Array.from({ length: g.rows }, (_, row) => cellAt(g, 0, row) + '-' + cellAt(g, g.columns - 1, row) + (row === 0 ? ' top row' : row === g.rows - 1 ? ' bottom row' : ' row ' + (row + 1))).join(', ');
const columnCells = (g, column) => Array.from({ length: g.rows }, (_, row) => cellAt(g, column, row));
const userCells = g => Array.isArray(g.userCells) ? [...g.userCells] : columnCells(g, g.columns - 1);
const agentCells = g => { const user = new Set(userCells(g)); return Array.from({ length: g.columns * g.rows }, (_, i) => i + 1).filter(c => !user.has(c)); };
// Auto-assignment order: each agent column at full height from the left, then
// single cells in the same order.
// Auto-assignment order: each column whose cells are all agent cells, at full
// height from the left, then single agent cells column by column.
const autoChoices = g => {
  const agent = new Set(agentCells(g)), columns = Array.from({ length: g.columns }, (_, c) => columnCells(g, c));
  const full = columns.filter(cells => cells.every(cell => agent.has(cell)));
  const singles = columns.flat().filter(cell => agent.has(cell)).map(cell => [cell]);
  return [...full, ...(g.rows > 1 || full.length === 0 ? singles : [])];
};
function rectangle(cells, g = DEFAULT_GRID) {
  const count = g.columns * g.rows;
  if (!Array.isArray(cells) || cells.length > count || cells.some(c => !Number.isInteger(c) || c < 1 || c > count) || new Set(cells).size !== cells.length) {
    throw windowError('invalid_request', 'cells must be distinct integers 1-' + count + ' (' + gridName(g) + ' grid: ' + numbering(g) + ')');
  }
  if (!cells.length) return null;
  const cols = cells.map(c => (c - 1) % g.columns), rows = cells.map(c => Math.floor((c - 1) / g.columns));
  const column = Math.min(...cols), row = Math.min(...rows);
  const columnSpan = Math.max(...cols) - column + 1, rowSpan = Math.max(...rows) - row + 1;
  if (columnSpan * rowSpan !== cells.length) throw windowError('invalid_request', 'cells must form one filled rectangle of the ' + gridName(g) + ' grid (' + numbering(g) + ')');
  return { columns: g.columns, rows: g.rows, column, row, columnSpan, rowSpan };
}
// Pixel rectangle of one cell, matching the native grid split.
function cellRect(area, g, cell) {
  const column = (cell - 1) % g.columns, row = Math.floor((cell - 1) / g.columns);
  const width = area.right - area.left, height = area.bottom - area.top;
  const x = c => area.left + Math.floor(width * c / g.columns), y = r => area.top + Math.floor(height * r / g.rows);
  return { left: x(column), top: y(row), right: x(column + 1), bottom: y(row + 1) };
}
// Work cells that a window's visible frame covers by at least a quarter.
function coveredCells(bounds, area, g) {
  if (!bounds || !area || ![bounds.left, bounds.top, bounds.right, bounds.bottom, area.left, area.top, area.right, area.bottom].every(Number.isFinite)) return [];
  return agentCells(g).filter(cell => {
    const r = cellRect(area, g, cell);
    const overlap = Math.max(0, Math.min(r.right, bounds.right) - Math.max(r.left, bounds.left)) * Math.max(0, Math.min(r.bottom, bounds.bottom) - Math.max(r.top, bounds.top));
    return overlap >= 0.25 * (r.right - r.left) * (r.bottom - r.top);
  });
}
// The largest filled rectangle inside the user priority cells (top-left first
// on ties), or [] when no user cells are set.
function userRectangle(g) {
  const user = new Set(userCells(g)); let best = [];
  for (let row = 0; row < g.rows; row++) for (let column = 0; column < g.columns; column++)
    for (let height = 1; row + height <= g.rows; height++) for (let width = 1; column + width <= g.columns; width++) {
      const cells = [];
      for (let r = row; r < row + height; r++) for (let c = column; c < column + width; c++) cells.push(cellAt(g, c, r));
      if (cells.length > best.length && cells.every(cell => user.has(cell))) best = cells;
    }
  return best.sort((a, b) => a - b);
}
const describe = s => 'Grid ' + s.grid + ' (' + s.numbering + '). Free agent cells: ' + (s.freeAgentCells.join(', ') || 'none') + '; user priority cells: ' + s.userCells.join(', ') + '; held: ' + (s.held.map(h => '[' + h.cells.join(',') + '] ' + (h.isCurrentSession ? 'this session' : h.workspaceName)).join('; ') || 'none') + '.';
function createLayout({ directory, workspaceName = 'Azrael', grid = () => DEFAULT_GRID, now = Date.now, alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } } }) {
  const owner = randomUUID();
  const file = cell => path.join(directory, 'cell-' + cell + '.json');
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
  function readCell(cell) {
    try {
      const stat = fs.lstatSync(file(cell));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) return null;
      const r = JSON.parse(fs.readFileSync(file(cell), 'utf8'));
      if (r.schema !== 1 || !text(r.owner) || !text(r.session) || !Number.isSafeInteger(r.pid) || r.pid <= 0 || !text(r.window, 64) || !Number.isSafeInteger(r.targetPid) || !Number.isSafeInteger(r.updatedAt)) return null;
      return r;
    } catch { return null; }
  }
  // Reads every cell of the current grid, dropping reservations whose host or
  // window is gone or that were made for another grid size. liveKeys, when
  // given, is the set of window keys currently on screen.
  function claims(liveKeys, g = currentGrid()) {
    const result = new Map(), count = g.columns * g.rows;
    for (let cell = 1; cell <= MAX_CELLS; cell++) {
      const r = readCell(cell);
      if (!r) continue;
      if (cell > count || r.grid !== gridName(g) || !alive(r.pid) || !alive(r.targetPid) || (liveKeys && !liveKeys.has(r.window))) { try { fs.unlinkSync(file(cell)); } catch {} continue; }
      result.set(cell, r);
    }
    return result;
  }
  const view = (r, session) => ({ workspaceName: text(r.workspaceName) ? r.workspaceName : 'Azrael', isCurrentSession: r.owner === owner && r.session === session });
  const record = (session, window, g) => ({ schema: 1, owner, session, pid: process.pid, workspaceName, grid: gridName(g), window: windowKey(window), targetPid: window.pid, updatedAt: now() });
  function summary(session, liveKeys, current, g = currentGrid()) {
    current ||= claims(liveKeys, g);
    const held = new Map();
    for (const [cell, r] of current) { const entry = held.get(r.window) || { cells: [], ...view(r, session) }; entry.cells.push(cell); held.set(r.window, entry); }
    return { grid: gridName(g), columns: g.columns, rows: g.rows, numbering: numbering(g), userCells: userCells(g), held: [...held.values()], freeAgentCells: agentCells(g).filter(c => !current.has(c)) };
  }
  return {
    claims, summary, windowKey,
    grid: currentGrid,
    rectangle: (cells, g = currentGrid()) => rectangle(cells, g),
    // Reserves cells for one window. Explicit cells fail when another window
    // holds any of them; omitted cells take the first free automatic choice.
    // Returns the grid used so placement and reservation always agree.
    reserve({ session, window, cells, liveKeys }) {
      const key = windowKey(window), g = currentGrid();
      if (cells) rectangle(cells, g);
      return locked(() => {
        const current = claims(liveKeys, g);
        const previous = [...current].filter(([, r]) => r.window === key).map(([cell]) => cell);
        const free = cell => !current.has(cell) || current.get(cell).window === key;
        let chosen = cells;
        if (chosen) {
          const taken = chosen.filter(cell => !free(cell));
          if (taken.length) throw windowError('window_busy', 'Cells ' + taken.join(', ') + ' are held by another window. ' + describe(summary(session, liveKeys, current, g)), { actionExecuted: false });
        } else {
          chosen = autoChoices(g).find(option => option.every(free));
          if (!chosen) throw windowError('window_busy', 'No free agent cell; pass cells explicitly or wait. ' + describe(summary(session, liveKeys, current, g)), { actionExecuted: false });
        }
        for (const cell of previous) if (!chosen.includes(cell)) { try { fs.unlinkSync(file(cell)); } catch {} }
        const value = JSON.stringify(record(session, window, g));
        for (const cell of chosen) fs.writeFileSync(file(cell), value, { mode: 0o600 });
        return { cells: [...chosen].sort((a, b) => a - b), previous, grid: g, rectangle: rectangle(chosen, g) };
      });
    },
    // Restores the cells a window held before a failed placement.
    restore({ session, window, previous, grid: g }) {
      const key = windowKey(window);
      locked(() => {
        for (const [cell, r] of claims(undefined, g)) if (r.window === key && r.owner === owner) { try { fs.unlinkSync(file(cell)); } catch {} }
        const value = JSON.stringify(record(session, window, g));
        for (const cell of previous) if (!readCell(cell)) fs.writeFileSync(file(cell), value, { mode: 0o600 });
      });
    },
    releaseWindow(window) {
      const key = windowKey(window);
      try { locked(() => { for (const [cell, r] of claims()) if (r.window === key && r.owner === owner) { try { fs.unlinkSync(file(cell)); } catch {} } }); } catch {}
    },
    releaseSession(session) {
      try { locked(() => { for (const [cell, r] of claims()) if (r.owner === owner && (session === undefined || r.session === session)) { try { fs.unlinkSync(file(cell)); } catch {} } }); } catch {}
    },
    cellsOf(window, session, current = claims()) {
      const key = windowKey(window), cells = [...current].filter(([, r]) => r.window === key);
      return cells.length ? { cells: cells.map(([cell]) => cell), ...view(cells[0][1], session) } : undefined;
    },
  };
}
module.exports = { createLayout, rectangle, windowKey, DEFAULT_GRID, MAX_CELLS, autoChoices, userCells, agentCells, describe, coveredCells, userRectangle, cellRect };
