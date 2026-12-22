// npm run test-webhook: checks, before your first meeting, that a request to your public webhook
// URL travels through ngrok to the running app and passes signature verification. It signs a
// test message with RECALL_WEBHOOK_SECRET the same way Recall signs its webhooks, so it can't
// tell you whether that is the secret Recall uses. Only a request signed by Recall can, and the
// first one arrives seconds after you start a recording.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

let env = {};
try {
  env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
} catch { /* no .env: reported below as missing values */ }
const { NGROK_DOMAIN, RECALL_WEBHOOK_SECRET = '' } = env;
if (!NGROK_DOMAIN || !RECALL_WEBHOOK_SECRET.startsWith('whsec_')) {
  console.log('FAILED: .env needs NGROK_DOMAIN and RECALL_WEBHOOK_SECRET. See .env.example.');
  process.exit(1);
}

const url = `https://${NGROK_DOMAIN}/webhooks/recall`;
const body = JSON.stringify({ event: 'local.test', data: {} });
const id = `msg_test_${randomUUID()}`;
const timestamp = String(Math.floor(Date.now() / 1000));
const key = Buffer.from(RECALL_WEBHOOK_SECRET.replace(/^whsec_/, ''), 'base64');
const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
const headers = {
  'content-type': 'application/json',
  'webhook-id': id,
  'webhook-timestamp': timestamp,
  'webhook-signature': `v1,${signature}`,
};

console.log(`Sending a signed test request to ${url}`);
let status, reason;
try {
  const signal = AbortSignal.timeout(10_000);
  const response = await fetch(url, { method: 'POST', headers, body, signal });
  status = response.status;
  reason = `HTTP ${status}`;
} catch (err) {
  // fetch throws when it gets no response at all, for example ENOTFOUND or a timeout.
  reason = err.cause?.code ?? err.message;
}
if (status === 200) {
  console.log('PASSED: the tunnel reaches the app, and the app accepts the secret in .env.');
} else if (status === 400) {
  console.log('FAILED: the app rejected the signature. Run npm start again so it reads this .env.');
} else {
  console.log(`FAILED: ${reason}. Check that npm start and npm run tunnel are both running.`);
}
process.exit(status === 200 ? 0 : 1);
