import test from 'node:test';
import {createServer} from 'node:http';
// Integration tests bind a loopback port; skip them only where the sandbox forbids that.
const canListen = await new Promise(resolve => {
  const s = createServer().once('error', () => resolve(false));
  s.listen(0, '127.0.0.1', () => s.close(() => resolve(true)));
});
export const integration = canListen ? test : test.skip;
