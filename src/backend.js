// The backend: every step that needs your Recall API key or receives Recall's webhooks.
// It imports nothing from Electron. In this template Electron's main process loads it and calls
// its functions directly. In production this module is the part that moves to your server: the
// desktop app asks that server for an upload token, and Recall sends webhooks to it.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parseEnv } from 'node:util';

export const WEBHOOK_PATH = '/webhooks/recall';
const MAX_BODY_BYTES = 1024 * 1024; // Recall's webhooks are a few KB
const REGIONS = ['us-west-2', 'us-east-1', 'eu-central-1', 'ap-northeast-1'];
const TIMEOUT_MS = 15_000;

let apiUrl, apiKey, webhookSecret;
let report; // main.js's callbacks: { onLog, onUpload, onSignature }
// One record per SDK upload created since the app started, keyed by recording ID. It starts as
// { uploadId, recordingId }. The webhook handlers below add recordingStatus, failureCode,
// transcriptStatus, transcriptError, and utterances.
// Kept in memory, so quitting the app forgets them.
const uploads = new Map();
const deliveredMessageIds = new Set();

// ---- Configuration -------------------------------------------------------------------------

export function loadConfig() {
  let env;
  try {
    // .env is read into an object, not into process.env, so a variable that is already set in
    // your shell can't silently replace the value in the file.
    env = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') return { problems: [`.env could not be read: ${err.message}`] };
    return { problems: ['There is no .env file. Copy .env.example to .env and fill it in.'] };
  }
  apiUrl = `https://${env.RECALL_REGION}.recall.ai`;
  apiKey = env.RECALL_API_KEY;
  webhookSecret = env.RECALL_WEBHOOK_SECRET;
  // The SDK package copies every RECALL_* variable from process.env into its native helper's
  // environment (see "forward all env starting with RECALL_" in its index.js). The two secrets
  // have no reason to be there, so they are removed in case your shell sets them.
  delete process.env.RECALL_API_KEY;
  delete process.env.RECALL_WEBHOOK_SECRET;
  const problems = findConfigProblems(env);
  return { problems, apiUrl, webhookPort: Number(env.WEBHOOK_PORT) };
}

// Each message says where the value comes from. On a first run it is all the user sees.
function findConfigProblems(env) {
  const problems = [];
  if (!REGIONS.includes(env.RECALL_REGION)) {
    problems.push(`RECALL_REGION: the region in your dashboard URL, one of ${REGIONS.join(', ')}`);
  } else if (!isSet(apiKey)) {
    // Checked once the region is valid, because the key's page is on that region's dashboard.
    problems.push(`RECALL_API_KEY: a key from ${apiUrl}/dashboard/developers/api-keys`);
  }
  if (!isSet(webhookSecret) || !webhookSecret.startsWith('whsec_')) {
    problems.push("RECALL_WEBHOOK_SECRET: your endpoint's Signing Secret (README step 4)");
  }
  if (!isSet(env.NGROK_DOMAIN) || /[/:]/.test(env.NGROK_DOMAIN)) {
    problems.push(
      'NGROK_DOMAIN: your domain from https://dashboard.ngrok.com/domains, without https://');
  }
  const port = Number(env.WEBHOOK_PORT);
  if (!/^\d+$/.test(env.WEBHOOK_PORT ?? '') || port < 1024 || port > 65535) {
    problems.push('WEBHOOK_PORT: a port from 1024 to 65535, such as 5823');
  }
  return problems;
}

// Every placeholder in .env.example contains "your-".
const isSet = (value) => Boolean(value) && !value.includes('your-');

// ---- Create the SDK upload -----------------------------------------------------------------

// One SDK upload per recording attempt. The upload token is all the desktop app needs to start
// recording. The recording ID is known before recording starts and matches webhooks to it later.
export async function createSdkUpload() {
  const upload = await callRecallApi('POST', '/api/v1/sdk_upload/', {
    recording_config: {
      video_mixed_mp4: {}, // the MP4 that the window plays
      participant_events: {}, // participant names and speaker events
      audio_separate_raw: {}, // separate audio per participant, which only Raw Media captures
    },
  });
  uploads.set(upload.recording_id, { uploadId: upload.id, recordingId: upload.recording_id });
  return {
    uploadId: upload.id, recordingId: upload.recording_id, uploadToken: upload.upload_token,
  };
}

// ---- Receive webhooks ----------------------------------------------------------------------

// The app's only HTTP listener, so the public tunnel can reach this route and nothing else.
export function startWebhookReceiver(port, callbacks) {
  report = callbacks;
  const server = createServer(handleWebhookRequest);
  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code !== 'EADDRINUSE') return reject(err);
      reject(new Error(`Port ${port} is already in use. Close any other copy of this app, or ` +
        'change WEBHOOK_PORT in .env and restart the tunnel.'));
    });
    // Loopback only: ngrok connects from this machine, and Windows Firewall does not prompt.
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function handleWebhookRequest(req, res) {
  const route = req.url.split('?')[0];
  if (req.method !== 'POST' || route !== WEBHOOK_PATH) return res.writeHead(404).end();
  let rawBody;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      // Anyone can reach this route, so don't let an unverified body fill the memory.
      if (size > MAX_BODY_BYTES) throw new Error('The body is too large.');
      chunks.push(chunk);
    }
    rawBody = Buffer.concat(chunks).toString('utf8');
    // Node lower-cases header names, which is what the reference function expects.
    verifyRequestFromRecall({ secret: webhookSecret, headers: req.headers, payload: rawBody });
  } catch (err) {
    // An unsigned request is either a stray hit on the public route or Recall itself, before
    // the workspace has a secret. The log line covers both. Only a signed request that fails
    // shows that RECALL_WEBHOOK_SECRET is wrong, so only that one reaches the window.
    const signed = req.headers['webhook-signature'] ?? req.headers['svix-signature'];
    if (signed) report.onSignature(err.message);
    report.onLog('Webhook', `Rejected a request: ${err.message}`);
    // A body that was cut off leaves the connection unusable, so ngrok must not reuse it.
    return res.writeHead(400, { connection: 'close' }).end('Request not verified');
  }
  report.onSignature(null);
  // Respond before doing any work: Recall treats a slow response as a failure and retries.
  res.writeHead(200).end();
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch (err) {
    // The signature held, so Recall sent this body, and a retry would carry the same one.
    return report.onLog('Webhook', `Verified, but the payload is unreadable: ${err.message}`);
  }
  const messageId = req.headers['webhook-id'] ?? req.headers['svix-id'];
  if (deliveredMessageIds.has(messageId)) {
    return report.onLog('Webhook', `${payload.event}: repeated delivery ${messageId}, ignored.`);
  }
  deliveredMessageIds.add(messageId);
  handleRecallEvent(payload).catch((err) => report.onLog('App', `${payload.event}: ${err}`));
}

// The reference function from Recall's "Verifying webhooks" guide, in JavaScript. It works for
// both secret types: the workspace secret (webhook-* headers) and the older per-endpoint Svix
// secret (svix-* headers). It must run on the raw body, before anything parses it. Like the
// reference, it does not check the timestamp's age: on a development machine whose clock is a
// few minutes off, the usual five-minute tolerance would reject real webhooks. On a server, add it.
function verifyRequestFromRecall({ secret, headers, payload }) {
  const msgId = headers['webhook-id'] ?? headers['svix-id'];
  const msgTimestamp = headers['webhook-timestamp'] ?? headers['svix-timestamp'];
  const msgSignature = headers['webhook-signature'] ?? headers['svix-signature'];
  if (!secret?.startsWith('whsec_')) throw new Error('RECALL_WEBHOOK_SECRET is missing.');
  if (!msgId || !msgTimestamp || !msgSignature) {
    throw new Error('No signature headers. Your workspace has no secret yet (see the README).');
  }
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const expected = createHmac('sha256', key).update(`${msgId}.${msgTimestamp}.${payload}`).digest();
  // During a secret rotation Recall sends several space-separated "v1,<signature>" values.
  for (const versionedSignature of msgSignature.split(' ')) {
    const [version, signature = ''] = versionedSignature.split(',');
    if (version !== 'v1') continue;
    const received = Buffer.from(signature, 'base64');
    if (received.length === expected.length && timingSafeEqual(received, expected)) return;
  }
  throw new Error('No matching signature. RECALL_WEBHOOK_SECRET is not the secret Recall uses.');
}

const EVENT_HANDLERS = {
  'sdk_upload.complete': onSdkUploadComplete,
  'sdk_upload.failed': onSdkUploadFailed,
  'transcript.done': onTranscriptDone,
  'transcript.failed': onTranscriptFailed,
};

// Every payload has data.recording.id, so that is the key. The upload's own ID sits under
// data.sdk_upload in sdk_upload.* events and under data.desktop_sdk_upload in the others.
async function handleRecallEvent({ event, data }) {
  const handler = EVENT_HANDLERS[event];
  if (!handler) return report.onLog('Webhook', `${event}: verified. This app does not use it.`);
  const upload = uploads.get(data?.recording?.id);
  if (!upload) {
    return report.onLog('Webhook', `${event}: verified, but not for a recording from this run.`);
  }
  report.onLog('Webhook', `${event}: verified.`);
  await handler(upload, data);
}

// sdk_upload.complete means the recording can be used, and Recall accepts the transcript request
// from that moment on.
async function onSdkUploadComplete(upload) {
  upload.recordingStatus = 'ready';
  await createTranscript(upload);
}

function onSdkUploadFailed(upload, data) {
  upload.recordingStatus = 'failed';
  upload.failureCode = data.data?.sub_code;
  report.onUpload({ ...upload });
}

// ---- Get the diarized transcript -----------------------------------------------------------

// A transcript costs credits, so it is requested once per recording. If Recall rejects the
// request, the window shows Recall's message.
async function createTranscript(upload) {
  if (upload.transcriptStatus) return;
  upload.transcriptStatus = 'requested';
  report.onUpload({ ...upload });
  const path = `/api/v1/recording/${upload.recordingId}/create_transcript/`;
  try {
    const transcript = await callRecallApi('POST', path, {
      provider: { recallai_async: { language_code: 'auto' } },
      // Perfect diarization: transcribe each participant's own audio stream and label the
      // words with that participant. Without separate streams Recall falls back to
      // speaker-timeline diarization, which uses Meet's active-speaker events.
      diarization: { use_separate_streams_when_available: true },
    });
    report.onLog('App', `Transcript ${transcript.id} requested.`);
  } catch (err) {
    upload.transcriptStatus = 'failed';
    upload.transcriptError = `Recall did not accept the transcript request. ${err.message}`;
    report.onUpload({ ...upload });
  }
}

async function onTranscriptDone(upload, data) {
  try {
    const transcript = await callRecallApi('GET', `/api/v1/transcript/${data.transcript.id}/`);
    // A pre-signed URL: fetch it without the Authorization header.
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const file = await fetch(transcript.data.download_url, { signal });
    if (!file.ok) throw new Error(`The transcript download returned HTTP ${file.status}.`);
    upload.utterances = toUtterances(await file.json());
    upload.transcriptStatus = 'done';
  } catch (err) {
    upload.transcriptStatus = 'failed';
    upload.transcriptError = `The transcript is done but could not be fetched. ${err.message}`;
  }
  report.onUpload({ ...upload });
}

function onTranscriptFailed(upload, data) {
  upload.transcriptStatus = 'failed';
  upload.transcriptError = `Recall sent transcript.failed (sub_code: ${data.data?.sub_code}).`;
  report.onUpload({ ...upload });
}

// Each entry in the transcript file holds one participant and the words they said.
// participant.name is the display name from Google Meet.
function toUtterances(entries) {
  return entries.map(({ participant, words }) => ({
    speaker: participant?.name ?? (participant ? `Participant ${participant.id}` : 'Unknown'),
    start: words[0]?.start_timestamp?.relative ?? 0,
    text: words.map((word) => word.text).join(' '),
  }));
}

// ---- Play the recording --------------------------------------------------------------------

// Download URLs expire, so the app asks for a fresh one each time it loads the video.
export async function getRecordingDownloadUrl(recordingId) {
  const recording = await callRecallApi('GET', `/api/v1/recording/${recordingId}/`);
  const video = recording.media_shortcuts?.video_mixed;
  if (video?.status?.code !== 'done') {
    throw new Error(`the MP4 is not ready yet (video_mixed: ${video?.status?.code ?? 'missing'}).`);
  }
  return video.data.download_url;
}

// ---- Call Recall's API ---------------------------------------------------------------------

async function callRecallApi(method, path, body) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Token ${apiKey}`,
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.ok) return response.json();
  const text = await response.text();
  throw new Error(`${method} ${path} returned HTTP ${response.status}: ${readableError(text)}`);
}

// Recall's error bodies are JSON with a "detail" sentence, and the window shows that sentence.
// Any other response (a field error, a proxy's HTML page) is shown as it came.
function readableError(text) {
  try {
    const { detail } = JSON.parse(text);
    if (typeof detail === 'string') return detail;
  } catch { /* not JSON */ }
  return text.slice(0, 300);
}
