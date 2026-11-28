'use strict';
// Screen layout grid for place_window, kept apart from permissions.json so a
// grid change never revokes app grants. Default: 3 columns x 2 rows. The
// right-most column is the user's area, so at least two columns are needed.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fail = (code, message) => Object.assign(new Error(message), { code, actionExecuted: false });
const DEFAULT_GRID = Object.freeze({ columns: 3, rows: 2 });
const LIMITS = Object.freeze({ columns: [2, 6], rows: [1, 4] });
function validGrid(value) {
  return !!value && Number.isInteger(value.columns) && Number.isInteger(value.rows)
    && value.columns >= LIMITS.columns[0] && value.columns <= LIMITS.columns[1]
    && value.rows >= LIMITS.rows[0] && value.rows <= LIMITS.rows[1];
}
function layoutSettings(directory) {
  const file = path.join(directory, 'layout.json');
  // A missing or invalid file falls back to the default grid.
  function read() {
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return { ...DEFAULT_GRID };
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      return value?.schema === 1 && validGrid(value) ? { columns: value.columns, rows: value.rows } : { ...DEFAULT_GRID };
    } catch { return { ...DEFAULT_GRID }; }
  }
  function save(grid) {
    if (!validGrid(grid) || Object.keys(grid).some(key => !['columns', 'rows'].includes(key))) throw fail('invalid_settings', `격자는 가로 ${LIMITS.columns[0]}-${LIMITS.columns[1]}칸, 세로 ${LIMITS.rows[0]}-${LIMITS.rows[1]}칸이어야 합니다.`);
    fs.mkdirSync(directory, { recursive: true });
    const temp = file + '.' + crypto.randomUUID() + '.tmp';
    try { fs.writeFileSync(temp, JSON.stringify({ schema: 1, columns: grid.columns, rows: grid.rows }) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, file); }
    finally { try { fs.unlinkSync(temp); } catch {} }
    return read();
  }
  return { read, save, file };
}
module.exports = { layoutSettings, DEFAULT_GRID, LIMITS, validGrid };
