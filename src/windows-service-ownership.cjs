'use strict';
const crypto = require('node:crypto');
const net = require('node:net');
const registry = require('./service-registry.cjs');

// This listener reserves ownership only; it offers no protocol.
async function acquire({ sid, session, desktop } = registry.windowsIdentity()) {
  const id = crypto.createHash('sha256').update(JSON.stringify([sid, session, desktop.toLowerCase()])).digest('hex');
  const address = '\\\\.\\pipe\\az-window-use-owner-' + id;
  const server = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    const failed = error => reject(error.code === 'EADDRINUSE'
      ? registry.error('service_busy', 'A Window Use service already owns this Windows desktop')
      : error);
    server.once('error', failed);
    server.listen(address, () => { server.off('error', failed); resolve(); });
  });
  let closing;
  return () => closing ??= new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
module.exports = { acquire };
