// Preloaded into the test runner, its workers, and every CLI child started by tests.
import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';

function blocked() {
  throw new Error('Network disabled in offline tests');
}
net.Socket.prototype.connect = blocked;
net.connect = net.createConnection = tls.connect = blocked;
globalThis.fetch = blocked;
syncBuiltinESMExports();

// UDP and DNS can bypass net.Socket. SDKs may also use Node's native fetch.
const { default: dgram } = await import('node:dgram');
const { default: dns } = await import('node:dns');
dgram.Socket.prototype.connect = dgram.Socket.prototype.send = blocked;
for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const key of Object.getOwnPropertyNames(api))
    if (/^(lookup|resolve|reverse)/.test(key) && typeof api[key] === 'function') api[key] = blocked;
}
syncBuiltinESMExports();
