'use strict';
// Screen layout reservations: the primary monitor work area is a 3x2 grid.
// Cells are numbered row-major (1-3 top row, 4-6 bottom row). Agents work in
// the left and middle columns; the right column (3, 6) is the user's area and
// is assigned only on explicit request. Reservations are files shared by every
// Window Use host on the desktop; a reservation lapses when its host process
// exits, its session closes, or its window disappears from the live list.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { windowError } = require('./window-control-errors.cjs');
const COLUMNS = 3, ROWS = 2, CELLS = COLUMNS * ROWS;
const USER_CELLS = Object.freeze([3, 6]);
// Auto-assignment order: a full-height left column, then the middle column,
// then single cells in the same columns.
const AUTO = Object.freeze([[1, 4], [2, 5], [1], [4], [2], [5]]);
const text = (v, max = 256) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\x00-\x1f]/.test(v);
const windowKey = w => createHash('sha256').update(JSON.stringify(['hwnd', 'pid', 'processCreated', 'executable'].map(k => w[k]))).digest('hex');
function rectangle(cells) {
  if (!Array.isArray(cells) || cells.length > CELLS || cells.some(c => !Number.isInteger(c) || c < 1 || c > CELLS) || new Set(cells).size !== cells.length) {
    throw windowError('invalid_request', 'cells must be distinct integers 1-6 (1-3 top row, 4-6 bottom row)');
  }
  if (!cells.length) return null;
  const cols = cells.map(c => (c - 1) % COLUMNS), rows = cells.map(c => Math.floor((c - 1) / COLUMNS));
  const column = Math.min(...cols), row = Math.min(...rows);
  const columnSpan = Math.max(...cols) - column + 1, rowSpan = Math.max(...rows) - row + 1;
  if (columnSpan * rowSpan !== cells.length) throw windowError('invalid_request', 'cells must form one filled rectangle, for example [1,4], [1,2] or [1,2,4,5]');
  return { columns: COLUMNS, rows: ROWS, column, row, columnSpan, rowSpan };
}
const describe = s => 'Free agent cells: ' + (s.freeAgentCells.join(', ') || 'none') + '; held: ' + (s.held.map(h => '[' + h.cells.join(',') + '] ' + (h.isCurrentSession ? 'this session' : h.workspaceName)).join('; ') || 'none') + '.';
function createLayout({ directory, workspaceName = 'Azrael', now = Date.now, alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } } }) {
  const owner = randomUUID();
  const file = cell => path.join(directory, 'cell-' + cell + '.json');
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
  // Reads every cell, dropping reservations whose host or window is gone.
  // liveKeys, when given, is the set of window keys currently on screen.
  function claims(liveKeys) {
    const result = new Map();
    for (let cell = 1; cell <= CELLS; cell++) {
      const r = readCell(cell);
      if (!r) continue;
      if (!alive(r.pid) || !alive(r.targetPid) || (liveKeys && !liveKeys.has(r.window))) { try { fs.unlinkSync(file(cell)); } catch {} continue; }
      result.set(cell, r);
    }
    return result;
  }
  const view = (r, session) => ({ workspaceName: text(r.workspaceName) ? r.workspaceName : 'Azrael', isCurrentSession: r.owner === owner && r.session === session });
  return {
    COLUMNS, ROWS, USER_CELLS, claims,
    rectangle,
    // Reserves cells for one window. Explicit cells fail when another window
    // holds any of them; omitted cells take the first free AUTO choice.
    reserve({ session, window, cells, liveKeys }) {
      const key = windowKey(window);
      return locked(() => {
        const current = claims(liveKeys);
        const previous = [...current].filter(([, r]) => r.window === key).map(([cell]) => cell);
        const free = cell => !current.has(cell) || current.get(cell).window === key;
        let chosen = cells;
        if (chosen) {
          const taken = chosen.filter(cell => !free(cell));
          if (taken.length) throw windowError('window_busy', 'Cells ' + taken.join(', ') + ' are held by another window. ' + describe(this.summary(session, liveKeys, current)), { actionExecuted: false });
        } else {
          chosen = AUTO.find(option => option.every(free));
          if (!chosen) throw windowError('window_busy', 'No free agent cell; pass cells explicitly (3 and 6 are the user area) or wait. ' + describe(this.summary(session, liveKeys, current)), { actionExecuted: false });
        }
        for (const cell of previous) if (!chosen.includes(cell)) { try { fs.unlinkSync(file(cell)); } catch {} }
        const record = { schema: 1, owner, session, pid: process.pid, workspaceName, window: key, targetPid: window.pid, updatedAt: now() };
        for (const cell of chosen) fs.writeFileSync(file(cell), JSON.stringify(record), { mode: 0o600 });
        return { cells: [...chosen].sort((a, b) => a - b), previous };
      });
    },
    // Restores the cells a window held before a failed placement.
    restore({ session, window, previous }) {
      const key = windowKey(window);
      locked(() => {
        for (const [cell, r] of claims()) if (r.window === key && r.owner === owner) { try { fs.unlinkSync(file(cell)); } catch {} }
        const record = { schema: 1, owner, session, pid: process.pid, workspaceName, window: key, targetPid: window.pid, updatedAt: now() };
        for (const cell of previous) if (!readCell(cell)) fs.writeFileSync(file(cell), JSON.stringify(record), { mode: 0o600 });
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
    summary(session, liveKeys, current = claims(liveKeys)) {
      const held = new Map();
      for (const [cell, r] of current) { const entry = held.get(r.window) || { cells: [], ...view(r, session) }; entry.cells.push(cell); held.set(r.window, entry); }
      const taken = new Set(current.keys());
      return { grid: COLUMNS + 'x' + ROWS, numbering: '1-3 top row, 4-6 bottom row', userCells: [...USER_CELLS], held: [...held.values()], freeAgentCells: [1, 2, 4, 5].filter(c => !taken.has(c)) };
    },
    windowKey,
  };
}
module.exports = { createLayout, rectangle, windowKey, USER_CELLS };
