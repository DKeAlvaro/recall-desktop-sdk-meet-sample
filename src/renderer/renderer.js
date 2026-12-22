// Draws the state that main.js publishes. Each button calls one named action from preload.cjs.
// All text is set with textContent, so meeting URLs and transcript words are never HTML.

// Every status the window can show, as [tone, title, what to do next if it isn't obvious].
// statusOf() below picks one of them.
const STATUS = {
  'setup-config': ['idle', 'Setup needed',
    'Fix these values in .env, then run npm start again.'],
  'setup-sdk': ['error', 'The Desktop SDK did not start',
    'Close this window, run npm rebuild @recallai/desktop-sdk, then npm start again.'],
  'setup-starting': ['busy', 'Starting the Desktop SDK',
    'If this takes over a minute, restart the app.'],
  // One per browser-automation permission-status other than granted.
  'permission-not_requested': ['idle', 'Enable Google Meet recording',
    'Do it before you join a meeting. Your browser may restart.'],
  'permission-denied': ['idle', 'Google Meet recording is not enabled',
    'Leave any meeting and try again. On macOS, allow it in Privacy & Security > Automation.'],
  'permission-not_installed': ['idle', 'No supported default browser',
    'Make Chrome or Edge your default browser, then click Enable recording.'],
  'permission-error': ['idle', 'Enabling Google Meet recording failed',
    'Leave any meeting and try again. If it still fails, send Recall support the terminal output.'],
  'no-meeting': ['idle', 'No meeting detected',
    'Start one at meet.new in Chrome or Edge.'],
  'meeting-other': ['idle', 'This meeting is not on Google Meet',
    'This app records only Google Meet.'],
  'meeting-google-meet': ['idle', 'Meeting detected'],
  'starting': ['busy', 'Starting recording'],
  // While recording, one per capture mode.
  'raw-media': ['live', 'Recording'],
  'legacy-capture': ['live', 'Recording',
    'Raw Media was unavailable. Keep the Meet window visible.'],
  'stopping': ['busy', 'Stopping',
    'If this takes over a minute, leave the meeting.'],
  'processing': ['busy', 'Processing',
    'If this takes minutes, check the tunnel and your endpoint.'],
  'webhook-rejected': ['error', 'Webhooks from Recall are rejected',
    'Fix RECALL_WEBHOOK_SECRET (README step 4), restart the app, and record again.'],
  'recording-ready': ['idle', 'Recording ready',
    'Waiting for the transcript.'],
  'transcript-ready': ['idle', 'Transcript ready'],
  'transcript-failed': ['idle', 'Recording ready, transcript failed',
    'The recording is not affected.'],
  // One per attempt.failure.cause from main.js.
  'upload-create': ['error', 'Could not create the SDK upload',
    'Check the API key and region in .env, restart the app, and try again.'],
  'start-failed': ['error', 'The Desktop SDK did not start recording',
    'Check that the Meet tab is still open, then click Start recording again.'],
  'stop-failed': ['error', 'Stop did not reach the Desktop SDK',
    'The recording may still be running. Leave the meeting to end it.'],
  'sdk-error': ['error', 'The Desktop SDK stopped',
    'It restarts itself. Start a new recording when the meeting is detected again.'],
  'meeting-closed': ['error', 'The meeting closed before recording started',
    'Rejoin the meeting and start again.'],
  'upload-failed': ['error', 'Recall could not process the upload',
    'Record again. If it fails again, give Recall support the SDK upload ID from the terminal.'],
};

// The statuses about the meeting you are about to record or are recording. They show its URL
// under the sentence.
const SHOWS_MEETING_URL = ['meeting-other', 'meeting-google-meet', 'starting', 'raw-media',
  'legacy-capture', 'stopping'];

const el = (id) => document.getElementById(id);

let lastState;
let brokenVideoUrl = null;

window.recorder.onState(render);
el('enable').addEventListener('click', () => window.recorder.enableRecording());
el('start').addEventListener('click', (e) => window.recorder.startRecording(e.target.dataset.id));
el('stop').addEventListener('click', () => window.recorder.stopRecording());
el('load-video').addEventListener('click', () => window.recorder.loadVideo());
// The URL expired or the download failed: offer Load video, which gets a fresh URL.
el('video').addEventListener('error', () => {
  brokenVideoUrl = el('video').src;
  renderVideo(lastState);
});

function render(state) {
  lastState = state;
  // The status sits in the middle of the window until the recording is ready.
  const ready = state.upload?.recordingStatus === 'ready';
  document.body.dataset.layout = ready ? 'result' : 'status';
  // The meeting Start applies to: the newest one that can start, else the newest one.
  const offered = state.meetings.findLast((m) => m.canStart) ?? state.meetings.at(-1);
  const [status, cause] = statusOf(state, offered);
  renderStatus(state, status, cause, offered);
  renderVideo(state);
  renderTranscript(state.upload);
}

// Webhook results outrank the SDK's capture phase: they arrive after it and say more.
function statusOf(state, offered) {
  const { problems, sdkReady, sdkError, upload, attempt, permission, webhookRejection } = state;
  if (problems.length) return ['setup-config'];
  if (sdkError) return ['setup-sdk', sdkError];
  if (!sdkReady) return ['setup-starting'];
  if (upload?.recordingStatus === 'ready') {
    if (upload.transcriptStatus === 'done') return ['transcript-ready'];
    if (upload.transcriptStatus === 'failed') return ['transcript-failed', upload.transcriptError];
    return ['recording-ready'];
  }
  if (attempt?.phase === 'failed') return [attempt.failure.cause, attempt.failure.message];
  // Shown as soon as it happens, even mid-recording: the first signed webhook arrives seconds
  // after Start.
  if (attempt && webhookRejection) return ['webhook-rejected', webhookRejection];
  if (attempt?.phase === 'recording') return [attempt.rawMedia ? 'raw-media' : 'legacy-capture'];
  if (attempt) return [attempt.phase === 'ended' ? 'processing' : attempt.phase];
  if (permission?.status !== 'granted') {
    return [`permission-${permission?.status ?? 'not_requested'}`, permission?.error];
  }
  if (offered?.canStart) return ['meeting-google-meet'];
  // Past the checks above, a meeting with a URL that cannot start is one that is not Google Meet.
  return [offered?.url ? 'meeting-other' : 'no-meeting'];
}

function renderStatus(state, status, cause, offered) {
  const { attempt } = state;
  const [tone, title, detail] = STATUS[status];
  el('status').dataset.tone = tone;
  el('status-title').textContent = title;
  showText('status-detail', detail);
  // The meeting statuses come before any attempt, so their URL is the offered meeting's.
  showText('meeting-url', SHOWS_MEETING_URL.includes(status) && (attempt?.url ?? offered?.url));
  showText('status-cause', cause);
  el('problems').hidden = status !== 'setup-config';
  el('problems').replaceChildren(...state.problems.map((text) => node('li', '', text)));
  const rawMedia = attempt?.rawMedia ?? null; // unknown until recording-started arrives
  el('capture-mode').hidden = rawMedia === null;
  el('capture-mode').dataset.mode = rawMedia ? 'raw-media' : 'legacy-capture';
  el('capture-mode').textContent = rawMedia ? 'Raw Media' : 'Legacy capture';
  el('enable').hidden = !status.startsWith('permission-');
  el('enable').disabled = state.permissionPending;
  el('start').hidden = !offered?.canStart;
  el('start').dataset.id = offered?.id ?? '';
  el('stop').hidden = !state.canStop;
  showText('notice', state.notice);
}

// The video element is touched only when the URL changes, so other updates don't restart playback.
function renderVideo({ videoUrl, videoFailed }) {
  const video = el('video');
  if (videoUrl && videoUrl !== video.src) {
    video.src = videoUrl;
  } else if (!videoUrl && video.src) {
    video.removeAttribute('src');
    video.load();
  }
  const broken = Boolean(videoUrl) && videoUrl === brokenVideoUrl;
  video.hidden = !videoUrl || broken;
  el('load-video').hidden = !broken && !videoFailed;
}

function renderTranscript(upload) {
  el('transcript').hidden = upload?.transcriptStatus !== 'done';
  const turns = (upload?.utterances ?? []).map((utterance) => node('li', '', '', [
    node('span', 'speaker', utterance.speaker),
    node('span', 'time', formatTime(utterance.start)),
    node('p', 'words', utterance.text),
  ]));
  if (turns.length === 0) {
    turns.push(node('li', 'empty', 'The transcript is empty. Recall found no speech.'));
  }
  el('transcript').replaceChildren(...turns);
}

// Seconds since the recording started, as minutes:seconds.
function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  const rest = String(Math.floor(seconds % 60)).padStart(2, '0');
  return `${minutes}:${rest}`;
}

function showText(id, text) {
  el(id).hidden = !text;
  el(id).textContent = text || '';
}

function node(tag, className, text, children = []) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  element.append(...children);
  return element;
}
