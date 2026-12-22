// npm run tunnel: opens the ngrok tunnel that brings Recall's webhooks to this computer. It takes
// the domain and port from .env, so they can't differ from the ones the app uses. Leave it running.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

let env = {};
try {
  env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
} catch { /* no .env: reported below as a missing value */ }
const { NGROK_DOMAIN, WEBHOOK_PORT } = env;
if (!NGROK_DOMAIN || NGROK_DOMAIN.includes('your-') || !WEBHOOK_PORT) {
  console.log('FAILED: .env needs NGROK_DOMAIN and WEBHOOK_PORT. See .env.example.');
  process.exit(1);
}

const args = ['http', WEBHOOK_PORT, '--url', `https://${NGROK_DOMAIN}`];
const ngrok = spawn('ngrok', args, { stdio: 'inherit' });
ngrok.on('error', (err) => {
  const missing = err.code === 'ENOENT';
  console.log(`FAILED: ${missing ? 'install ngrok from https://ngrok.com/download' : err.message}`);
  process.exitCode = 1;
});
ngrok.on('exit', (code) => { process.exitCode = code ?? 0; });
// Ctrl+C reaches ngrok too. Wait for it to close the tunnel instead of exiting first.
process.on('SIGINT', () => {});
