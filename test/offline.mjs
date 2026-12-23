// Preloaded into the test runner, its workers, and every CLI child started by tests.
import net from 'node:net';
import tls from 'node:tls';
import { syncBuiltinESMExports } from 'node:module';

function blocked() { throw new Error('Network disabled in offline tests'); }
net.Socket.prototype.connect = blocked;
net.connect = net.createConnection = tls.connect = blocked;
globalThis.fetch = blocked;
syncBuiltinESMExports();
