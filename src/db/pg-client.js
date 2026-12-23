import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { config } from '../config.js';

const PG_SSL_REQUEST_CODE = 80877103;
const PG_PROTOCOL_VERSION = 196608; // 3.0
const QUERY_TIMEOUT_MS = 10_000;

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

function xorBuffers(a, b) {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i += 1) out[i] = a[i] ^ b[i];
  return out;
}

function parseScramAttrs(str) {
  const map = {};
  for (const part of str.split(',')) {
    const idx = part.indexOf('=');
    if (idx > 0) map[part.slice(0, idx)] = part.slice(idx + 1);
  }
  return map;
}

function frameMessage(type, payload) {
  const buf = Buffer.alloc(5 + payload.length);
  buf[0] = type.charCodeAt(0);
  buf.writeInt32BE(4 + payload.length, 1);
  payload.copy(buf, 5);
  return buf;
}

function parseErrorFields(body) {
  const fields = {};
  let offset = 0;
  while (offset < body.length) {
    const code = body[offset];
    if (code === 0) break;
    offset += 1;
    const end = body.indexOf(0, offset);
    if (end < 0) break;
    fields[String.fromCharCode(code)] = body.subarray(offset, end).toString('utf8');
    offset = end + 1;
  }
  const err = new Error(fields.M || 'PostgreSQL error');
  err.code = fields.C || 'PG_ERROR';
  err.detail = fields.D || null;
  err.constraint = fields.n || null;
  err.severity = fields.S || 'ERROR';
  return err;
}

function parseRowDescription(body) {
  const count = body.readInt16BE(0);
  const cols = [];
  let offset = 2;
  for (let i = 0; i < count; i += 1) {
    const end = body.indexOf(0, offset);
    const name = body.subarray(offset, end).toString('utf8');
    offset = end + 1;
    // tableOid(4) + attrNum(2) + typeOid(4) + typeSize(2) + typeMod(4) + format(2) = 18 bytes
    const typeOid = body.readInt32BE(offset + 6);
    offset += 18;
    cols.push({ name, typeOid });
  }
  return cols;
}

function decodeValue(raw, typeOid) {
  if (raw === null) return null;
  if (typeOid === 16) return raw === 't'; // bool
  if (typeOid === 114 || typeOid === 3802) {
    try { return JSON.parse(raw); } catch { return raw; }
  }
  if (typeOid === 21 || typeOid === 23) return Number(raw); // int2, int4
  if (typeOid === 20) {
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : raw;
  }
  if (typeOid === 700 || typeOid === 701 || typeOid === 1700) return Number(raw); // float/numeric
  return raw;
}

function encodeParam(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return Buffer.from(value ? 't' : 'f', 'utf8');
  if (typeof value === 'object') return Buffer.from(JSON.stringify(value), 'utf8');
  return Buffer.from(String(value), 'utf8');
}

function cString(str) {
  return Buffer.from(`${str}\0`, 'utf8');
}

export function resolvePgConfig() {
  const poolerUrl = (config.supabasePoolerUrl || '').trim();
  const directUrl = (config.databaseUrl || '').trim();
  const raw = poolerUrl || directUrl;
  if (!raw) return null;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  let host = parsed.hostname;
  let port = Number(parsed.port || 5432);
  let user = decodeURIComponent(parsed.username || 'postgres');
  const password = decodeURIComponent(parsed.password || '');
  const database = (parsed.pathname || '/postgres').replace(/^\//, '') || 'postgres';

  // Auto-switch Supabase IPv6-only direct host (db.<ref>.supabase.co) to IPv4 Supavisor transaction pooler
  const directMatch = host.match(/^db\.([a-z0-9-]+)\.supabase\.co$/i);
  if (directMatch && !poolerUrl) {
    const ref = directMatch[1];
    host = config.supabasePoolerHost || 'aws-0-eu-west-1.pooler.supabase.com';
    port = 6543;
    if (!user.includes('.')) user = `${user}.${ref}`;
  }

  const isLocal = host === '127.0.0.1' || host === 'localhost';
  return {
    host,
    port,
    user,
    password,
    database,
    ssl: !isLocal,
    sslRejectUnauthorized: Boolean(process.env.PG_SSL_CA) || process.env.PG_SSL_VERIFY === 'true',
    sslCa: process.env.PG_SSL_CA || undefined,
  };
}

class PgConnection {
  constructor(connCfg) {
    this.cfg = connCfg;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.onMessage = null;
    this.onFatal = null;
  }

  async connect() {
    const { host, port, user, password, database, ssl, sslRejectUnauthorized, sslCa } = this.cfg;
    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (!settled) {
          settled = true;
          this.destroy();
          reject(err);
        }
      };

      const tcp = net.connect({ host, port, family: 4 });
      tcp.setNoDelay(true);
      tcp.setTimeout(QUERY_TIMEOUT_MS, () => fail(new Error(`PostgreSQL connection timeout (${host}:${port})`)));
      tcp.once('error', fail);

      const attachProtocol = (sock) => {
        this.socket = sock;
        sock.setTimeout(0);
        sock.on('error', (err) => {
          this.closed = true;
          if (!settled) fail(err);
          else this.onFatal?.(err);
        });
        sock.once('close', () => {
          this.closed = true;
          const err = new Error('PostgreSQL connection closed');
          if (!settled) fail(err);
          else this.onFatal?.(err);
        });
        sock.on('data', (chunk) => {
          this.buffer = Buffer.concat([this.buffer, chunk]);
          this._drain();
        });

        let clientFirstBare = '';
        let serverSignature = null;
        let authOk = false;

        this.onMessage = (type, body) => {
          if (type === 'E') {
            fail(parseErrorFields(body));
            return;
          }
          if (type === 'R') {
            const authCode = body.readInt32BE(0);
            if (authCode === 0) {
              authOk = true;
              return;
            }
            if (authCode === 3) {
              // CleartextPassword (only over TLS)
              sock.write(frameMessage('p', cString(password)));
              return;
            }
            if (authCode === 10) {
              // SASL SCRAM-SHA-256 initial
              const clientNonce = crypto.randomBytes(18).toString('base64');
              clientFirstBare = `n=,r=${clientNonce}`;
              const clientFirst = Buffer.from(`n,,${clientFirstBare}`, 'utf8');
              const mech = cString('SCRAM-SHA-256');
              const lenBuf = Buffer.alloc(4);
              lenBuf.writeInt32BE(clientFirst.length, 0);
              sock.write(frameMessage('p', Buffer.concat([mech, lenBuf, clientFirst])));
              return;
            }
            if (authCode === 11) {
              const serverFirst = body.subarray(4).toString('utf8');
              const attrs = parseScramAttrs(serverFirst);
              const salt = Buffer.from(attrs.s, 'base64');
              const iterations = parseInt(attrs.i, 10);
              const saltedPassword = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
              const clientKey = hmacSha256(saltedPassword, 'Client Key');
              const storedKey = sha256(clientKey);
              const serverKey = hmacSha256(saltedPassword, 'Server Key');
              const clientFinalWithoutProof = `c=biws,r=${attrs.r}`;
              const authMsg = `${clientFirstBare},${serverFirst},${clientFinalWithoutProof}`;
              const clientSig = hmacSha256(storedKey, authMsg);
              const proof = xorBuffers(clientKey, clientSig).toString('base64');
              serverSignature = hmacSha256(serverKey, authMsg).toString('base64');
              sock.write(frameMessage('p', Buffer.from(`${clientFinalWithoutProof},p=${proof}`, 'utf8')));
              return;
            }
            if (authCode === 12) {
              const serverFinal = body.subarray(4).toString('utf8');
              const attrs = parseScramAttrs(serverFinal);
              if (attrs.v !== serverSignature) {
                fail(new Error('SCRAM-SHA-256 server signature verification failed'));
              }
              return;
            }
            fail(new Error(`Unsupported PostgreSQL auth method: ${authCode}`));
            return;
          }
          if (type === 'Z' && authOk && !settled) {
            settled = true;
            this.onMessage = null;
            resolve();
          }
        };

        const params = Buffer.from(`user\0${user}\0database\0${database}\0client_encoding\0UTF8\0\0`, 'utf8');
        const startup = Buffer.alloc(8 + params.length);
        startup.writeInt32BE(startup.length, 0);
        startup.writeInt32BE(PG_PROTOCOL_VERSION, 4);
        params.copy(startup, 8);
        sock.write(startup);
      };

      tcp.once('connect', () => {
        if (!ssl) {
          attachProtocol(tcp);
          return;
        }
        const sslReq = Buffer.alloc(8);
        sslReq.writeInt32BE(8, 0);
        sslReq.writeInt32BE(PG_SSL_REQUEST_CODE, 4);
        tcp.write(sslReq);
        tcp.once('data', (resp) => {
          if (resp[0] !== 83) {
            fail(new Error('PostgreSQL server does not support SSL'));
            return;
          }
          const tlsSock = tls.connect({
            socket: tcp,
            servername: host,
            minVersion: 'TLSv1.2',
            rejectUnauthorized: sslRejectUnauthorized,
            ...(sslCa ? { ca: sslCa } : {}),
          });
          tlsSock.setTimeout(QUERY_TIMEOUT_MS, () => fail(new Error('PostgreSQL TLS handshake timeout')));
          tlsSock.once('error', fail);
          tlsSock.once('secureConnect', () => {
            if (resp.length > 1) {
              this.buffer = Buffer.concat([this.buffer, resp.subarray(1)]);
            }
            attachProtocol(tlsSock);
          });
        });
      });
    });
  }

  _drain() {
    while (this.buffer.length >= 5) {
      const type = String.fromCharCode(this.buffer[0]);
      const len = this.buffer.readInt32BE(1);
      if (this.buffer.length < 1 + len) break;
      const body = this.buffer.subarray(5, 1 + len);
      this.buffer = this.buffer.subarray(1 + len);
      if (type === 'S' || type === 'K' || type === 'N') continue;
      this.onMessage?.(type, body);
    }
  }

  query(sql, params = []) {
    if (this.closed || !this.socket) {
      return Promise.reject(new Error('PostgreSQL connection closed'));
    }
    return new Promise((resolve, reject) => {
      let cols = [];
      const rows = [];
      let pendingErr = null;
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.onMessage = null;
          this.onFatal = null;
          this.destroy();
          reject(new Error('PostgreSQL query timeout'));
        }
      }, QUERY_TIMEOUT_MS);

      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.onMessage = null;
        this.onFatal = null;
        if (err) reject(err);
        else resolve({ rows });
      };

      this.onFatal = (err) => finish(err);
      this.onMessage = (type, body) => {
        if (type === 'E') {
          pendingErr = parseErrorFields(body);
          return;
        }
        if (type === 'T') {
          cols = parseRowDescription(body);
          return;
        }
        if (type === 'D') {
          const colCount = body.readInt16BE(0);
          let offset = 2;
          const row = {};
          for (let i = 0; i < colCount; i += 1) {
            const valLen = body.readInt32BE(offset);
            offset += 4;
            const col = cols[i] || { name: `col_${i}`, typeOid: 25 };
            if (valLen === -1) {
              row[col.name] = null;
            } else {
              const raw = body.subarray(offset, offset + valLen).toString('utf8');
              offset += valLen;
              row[col.name] = decodeValue(raw, col.typeOid);
            }
          }
          rows.push(row);
          return;
        }
        if (type === 'Z') {
          finish(pendingErr);
        }
      };

      // Use unnamed Extended Query Protocol (compatible with Supavisor transaction pooling on port 6543)
      if (params.length === 0 && !sql.includes('$1') && sql.includes(';')) {
        this.socket.write(frameMessage('Q', cString(sql)));
        return;
      }

      const parsePayload = Buffer.concat([
        cString(''),
        cString(sql),
        Buffer.from([0, 0]), // 0 explicit param OIDs — let Postgres infer cleanly
      ]);

      const encodedParams = params.map(encodeParam);
      const headerBuf = Buffer.alloc(6);
      headerBuf[0] = 0; // portal ""
      headerBuf[1] = 0; // statement ""
      headerBuf.writeInt16BE(0, 2); // 0 param format codes => all text
      headerBuf.writeInt16BE(encodedParams.length, 4);
      const paramParts = [headerBuf];
      for (const ep of encodedParams) {
        if (ep === null) {
          const lenBuf = Buffer.alloc(4);
          lenBuf.writeInt32BE(-1, 0);
          paramParts.push(lenBuf);
        } else {
          const lenBuf = Buffer.alloc(4);
          lenBuf.writeInt32BE(ep.length, 0);
          paramParts.push(lenBuf, ep);
        }
      }
      const resFmt = Buffer.alloc(2);
      resFmt.writeInt16BE(0, 0); // all results as text
      paramParts.push(resFmt);

      const describePayload = Buffer.concat([Buffer.from('P', 'ascii'), cString('')]);
      const execPayload = Buffer.concat([cString(''), Buffer.alloc(4)]); // maxRows = 0 (unlimited)

      const packet = Buffer.concat([
        frameMessage('P', parsePayload),
        frameMessage('B', Buffer.concat(paramParts)),
        frameMessage('D', describePayload),
        frameMessage('E', execPayload),
        frameMessage('S', Buffer.alloc(0)),
      ]);
      this.socket.write(packet);
    });
  }

  destroy() {
    this.closed = true;
    try { this.socket?.destroy(); } catch { /* ignore */ }
    this.socket = null;
  }
}

let activeConn = null;
let queueTail = Promise.resolve();

async function getConnection() {
  if (activeConn && !activeConn.closed) return activeConn;
  const cfg = resolvePgConfig();
  if (!cfg) throw new Error('PostgreSQL connection URL is not configured');
  const conn = new PgConnection(cfg);
  await conn.connect();
  activeConn = conn;
  return conn;
}

function runSerialized(fn) {
  const next = queueTail.then(fn, fn);
  queueTail = next.then(() => undefined, () => undefined);
  return next;
}

export async function pgQuery(sql, params = [], { retries = 1 } = {}) {
  return runSerialized(async () => {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const conn = await getConnection();
        return await conn.query(sql, params);
      } catch (err) {
        lastErr = err;
        const isConnErr = !err.code || err.code === 'PG_ERROR' || /closed|timeout|ECONNRESET|EPIPE/i.test(err.message);
        if (activeConn) {
          activeConn.destroy();
          activeConn = null;
        }
        if (!isConnErr || attempt >= retries) throw err;
      }
    }
    throw lastErr;
  });
}

export async function pgTransaction(fn, { retries = 1 } = {}) {
  return runSerialized(async () => {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      let conn;
      let began = false;
      try {
        conn = await getConnection();
        await conn.query('BEGIN');
        began = true;
        const result = await fn((sql, params = []) => conn.query(sql, params));
        await conn.query('COMMIT');
        return result;
      } catch (err) {
        lastErr = err;
        const isConnErr = !err.code || err.code === 'PG_ERROR' || /closed|timeout|ECONNRESET|EPIPE/i.test(err.message);
        if (began && conn && !conn.closed) {
          try { await conn.query('ROLLBACK'); } catch {
            conn.destroy();
            if (activeConn === conn) activeConn = null;
          }
        } else if (conn) {
          conn.destroy();
          if (activeConn === conn) activeConn = null;
        }
        if (!isConnErr || attempt >= retries || began) throw err;
      }
    }
    throw lastErr;
  });
}

export function closePgPool() {
  if (activeConn) {
    activeConn.destroy();
    activeConn = null;
  }
}
