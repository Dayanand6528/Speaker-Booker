import { createServer } from '../src/server.js';

let serverInstance = null;

function getServer() {
  if (!serverInstance) {
    serverInstance = createServer({ quiet: true });
  }
  return serverInstance;
}

export default function handler(req, res) {
  const server = getServer();
  server.emit('request', req, res);
}
