// Electron main process. The Desktop Recording SDK lifecycle reads top to bottom in the order it
// runs: listen and init, enable Raw Media, detect the meeting, start, stop, receive the results,
// quit. Anything that needs the API key lives in backend.js, which this file calls directly.
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import RecallAiSdk from '@recallai/desktop-sdk';
import * as backend from './backend.js';

const ACTIVE_PHASES = ['starting', 'recording', 'stopping'];
const config = backend.loadConfig();
const state = {
  problems: config.problems,
  sdkReady: false,
  sdkError: null,
  notice: null,
  webhookRejection: null, // why Recall's signed requests fail, until one verifies
  permission: null, // from the latest browser-automation status
  permissionPending: false,
  meetings: new Map(), // SDK window ID -> window, for each meeting the SDK reports
  // One recording attempt: { windowId, url, phase, startAccepted, rawMedia, uploadId, failure }.
  // phase runs starting -> recording -> stopping -> ended, and can turn failed from any of them.
  attempt: null,
  upload: null, // the backend's record for attempt.uploadId, updated by webhooks
  videoUrl: null, // where the window plays the finished recording from
  videoFailed: false, // Recall gave no URL, so the window offers Load video
};
let mainWindow;
let quitting = false;
let onCaptureEnded = null; // set while quitting waits for an active recording to end
let pendingStart = null; // the startRecording() call in flight, which quitting waits for

app.whenReady().then(startApp);

async function startApp() {
  createWindow();
  if (state.problems.length) {
    log('App', `Setup needed:\n  ${state.problems.join('\n  ')}`);
    return;
  }
  try {
    await backend.startWebhookReceiver(config.webhookPort, { onLog: log, onUpload, onSignature });
  } catch (err) {
    state.problems.push(err.message);
    log('App', err.message);
    publish();
    return;
  }
  const url = `http://127.0.0.1:${config.webhookPort}${backend.WEBHOOK_PATH}`;
  log('App', `Webhook receiver listening on ${url}`);
  registerSdkListeners();
  await initSdk();
}

// ---- 1. Listen, then init ------------------------------------------------------------------

// Registered before init() so the first permission-status events, and meeting-detected for a
// meeting that is already open, are not missed.
function registerSdkListeners() {
  RecallAiSdk.addEventListener('permission-status', onPermissionStatus);
  RecallAiSdk.addEventListener('meeting-detected', onMeeting);
  RecallAiSdk.addEventListener('meeting-updated', onMeeting);
  RecallAiSdk.addEventListener('meeting-closed', onMeetingClosed);
  RecallAiSdk.addEventListener('recording-started', onRecordingStarted);
  RecallAiSdk.addEventListener('recording-ended', onRecordingEnded);
  RecallAiSdk.addEventListener('error', onSdkError);
  RecallAiSdk.addEventListener('log', onSdkLog);
}

// The SDK logs a lot. This keeps only why it chose Legacy capture, which no other event says.
function onSdkLog({ message }) {
  if (/raw media (not used|startup failed)/i.test(message)) log('SDK', message);
}

async function initSdk() {
  try {
    // apiUrl must be the URL of your workspace's region. An empty acquirePermissionsOnStartup
    // skips the macOS startup prompts; Windows ignores it.
    await RecallAiSdk.init({ apiUrl: config.apiUrl, acquirePermissionsOnStartup: [] });
    state.sdkReady = true;
    log('SDK', `init resolved for ${config.apiUrl}. Watching for meetings.`);
  } catch (err) {
    state.sdkError = err.message;
    log('SDK', `init failed: ${err.message}`);
  }
  publish();
}

// ---- 2. Enable Raw Media for Google Meet ---------------------------------------------------

function onPermissionStatus({ permission, status, error }) {
  if (permission !== 'browser-automation') return;
  state.permission = { status, error };
  log('SDK', `permission-status browser-automation: ${status}`);
  publish();
}

// Called from the Enable recording button and nowhere else: enabling can restart the browser,
// so the SDK requires a user action and refuses to run it during a meeting. The promise
// resolving does not mean access was granted. The answer arrives as a permission-status event.
async function enableRecording() {
  state.notice = null;
  state.permissionPending = true;
  publish();
  try {
    await RecallAiSdk.requestPermission('browser-automation');
  } catch (err) {
    state.notice = `Could not enable recording: ${err.message}`;
    log('SDK', state.notice);
  }
  state.permissionPending = false;
  publish();
}

// ---- 3. Detect the meeting -----------------------------------------------------------------

// meeting-detected and meeting-updated carry the same window object. Merging both keeps what
// the SDK learns late: the docs say a Meet URL can arrive in meeting-updated, though in a live
// run Meet's first meeting-detected already had it.
function onMeeting({ window }) {
  state.meetings.set(window.id, { ...state.meetings.get(window.id), ...window });
  log('SDK', `meeting detected or updated: ${window.url ?? `window ${window.id}`}`);
  publish();
}

function onMeetingClosed({ window }) {
  state.meetings.delete(window.id);
  log('SDK', `meeting-closed: ${window.url ?? `window ${window.id}`}`);
  const attempt = state.attempt;
  const recorded = attempt?.windowId === window.id;
  if (recorded && attempt.phase === 'starting') {
    fail(attempt, 'meeting-closed', 'The meeting closed before the SDK started recording.');
  } else if (recorded && ACTIVE_PHASES.includes(attempt.phase)) {
    // The SDK ends the recording itself, so capture is over even if recording-ended never comes.
    endCapture(attempt);
  } else {
    publish();
  }
}

// ---- 4. Start recording --------------------------------------------------------------------

// Runs only after canStart() (see the start-recording handler). The attempt is reserved before
// the first await, so a double click cannot start twice. After the upload exists, the attempt is
// checked again in case the meeting closed in the meantime.
async function startRecording(windowId) {
  // The attempt keeps the URL: meeting-closed drops the meeting, and the window still shows it.
  const attempt = { windowId, url: state.meetings.get(windowId).url, phase: 'starting' };
  state.attempt = attempt;
  state.upload = null;
  state.videoUrl = null;
  state.videoFailed = false;
  state.notice = null;
  state.webhookRejection = null;
  publish();
  let upload;
  try {
    upload = await backend.createSdkUpload();
  } catch (err) {
    fail(attempt, 'upload-create', err.message);
    return;
  }
  attempt.uploadId = upload.uploadId;
  // Recall support asks for these IDs.
  log('App', `SDK upload ${upload.uploadId} created for recording ${upload.recordingId}.`);
  publish();
  if (attempt.phase !== 'starting' || quitting) return;
  try {
    // Only the upload token reaches the SDK. The API key never leaves the backend.
    await RecallAiSdk.startRecording({ windowId, uploadToken: upload.uploadToken });
    attempt.startAccepted = true;
    log('SDK', 'startRecording accepted. Waiting for recording-started.');
    publish();
  } catch (err) {
    fail(attempt, 'start-failed', err.message);
  }
}

// rawMedia is the only reliable answer to "did Raw Media run?". The SDK falls back to Legacy
// capture by itself, and the capture mode stays fixed for the whole recording.
function onRecordingStarted({ window, rawMedia }) {
  log('SDK', `recording-started (rawMedia: ${rawMedia})`);
  const attempt = state.attempt;
  if (attempt?.windowId !== window.id) return;
  attempt.rawMedia = rawMedia;
  if (attempt.phase === 'starting') attempt.phase = 'recording';
  publish();
}

// ---- 5. Stop recording ---------------------------------------------------------------------

// Sent once. Its promise only confirms the SDK got the command; recording-ended confirms that
// capture ended. The upload then finishes in Recall's cloud and is reported by webhook.
async function stopRecording() {
  if (!canStop()) return;
  const attempt = state.attempt;
  attempt.phase = 'stopping';
  publish();
  try {
    await RecallAiSdk.stopRecording({ windowId: attempt.windowId });
  } catch (err) {
    fail(attempt, 'stop-failed', `stopRecording failed: ${err.message}`);
  }
}

function onRecordingEnded({ window }) {
  log('SDK', 'recording-ended. Waiting for the sdk_upload.complete webhook.');
  const attempt = state.attempt;
  if (attempt?.windowId === window.id && ACTIVE_PHASES.includes(attempt.phase)) endCapture(attempt);
}

function endCapture(attempt) {
  attempt.phase = 'ended';
  onCaptureEnded?.();
  publish();
}

// type "process" means the SDK's native process exited. The SDK restarts it on its own, and
// window IDs from the old process are no longer valid.
function onSdkError({ type, message, window }) {
  log('SDK', `error (${type}): ${message}`);
  if (type === 'process') state.meetings.clear();
  const attempt = state.attempt;
  const affected = type === 'process' || window?.id === attempt?.windowId;
  if (ACTIVE_PHASES.includes(attempt?.phase) && affected) {
    fail(attempt, 'sdk-error', message);
  } else {
    publish();
  }
}

// ---- 6. Webhook results and the finished recording -----------------------------------------

function onUpload(upload) {
  if (upload.uploadId !== state.attempt?.uploadId) return;
  const justReady = upload.recordingStatus === 'ready' && state.upload?.recordingStatus !== 'ready';
  state.upload = upload;
  if (justReady) loadVideo();
  if (upload.recordingStatus === 'failed') {
    const message = `The upload to Recall failed (sub_code: ${upload.failureCode}).`;
    fail(state.attempt, 'upload-failed', message);
  } else {
    publish();
  }
}

// Called for every request that carries a signature. A failure while a recording is under way
// almost always means RECALL_WEBHOOK_SECRET is not the secret Recall signs with, and the window
// shows it as a status. The next request that verifies clears it.
function onSignature(rejection) {
  state.webhookRejection = rejection;
  publish();
}

// The window plays the MP4 straight from Recall. Its download URL expires after a few hours, so the
// Load video button runs this again for a fresh one.
async function loadVideo() {
  const { attempt, upload } = state;
  state.notice = null;
  try {
    const url = await backend.getRecordingDownloadUrl(upload.recordingId);
    if (attempt !== state.attempt) return; // a new recording started in the meantime
    state.videoUrl = url;
    state.videoFailed = false;
  } catch (err) {
    if (attempt !== state.attempt) return;
    state.videoFailed = true;
    state.notice = `Could not load the video: ${err.message}`;
    log('App', state.notice);
  }
  publish();
}

// ---- 7. Quit -------------------------------------------------------------------------------

// A recording can outlive the app, and only this process knows the window ID needed to stop
// it. So quitting lets a start in flight settle, stops an active recording, waits up to 10 s for
// capture to end, and only then shuts the SDK down.
async function quitSafely(event) {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  await pendingStart; // startRecording() handles its own errors, so this never rejects
  const attempt = state.attempt;
  if (attempt?.startAccepted && ACTIVE_PHASES.includes(attempt.phase)) {
    log('App', 'Quitting: stopping the recording before shutting the SDK down.');
    const ended = new Promise((resolve) => {
      onCaptureEnded = resolve;
    });
    await stopRecording();
    if (attempt.phase === 'stopping') await Promise.race([ended, sleep(10_000)]);
  }
  if (state.sdkReady) await RecallAiSdk.shutdown().catch((err) => log('SDK', err.message));
  // app.quit() fires before-quit again. quitting is now true, so this handler lets it through.
  app.quit();
}

// ---- State for the window ------------------------------------------------------------------

// On Windows the SDK detects the Zoom and Teams desktop apps, and Google Meet in Chrome or Edge.
// window.platform's values are not documented, so Meet is identified by its URL. An attempt blocks
// Start until its transcript arrives or fails: after Stop the SDK detects the same meeting again
// under a new window ID, and a new start would drop the finished recording.
function canStart(windowId) {
  const url = state.meetings.get(windowId)?.url;
  const isGoogleMeet = Boolean(url?.startsWith('https://meet.google.com/'));
  const settled = ['done', 'failed'].includes(state.upload?.transcriptStatus);
  const free = !state.attempt || state.attempt.phase === 'failed' || settled;
  return state.sdkReady && state.permission?.status === 'granted' && isGoogleMeet && free;
}

// Stop applies from the moment the SDK accepts the start until a stop has been sent.
function canStop() {
  const attempt = state.attempt;
  return Boolean(attempt?.startAccepted) && ['starting', 'recording'].includes(attempt.phase);
}

function fail(attempt, cause, message) {
  attempt.phase = 'failed';
  attempt.failure = { cause, message };
  log('App', `Recording failed (${cause}): ${message}`);
  publish();
}

// The terminal is the app's event log.
function log(source, text) {
  console.log(`[${source}] ${text}`);
}

// Sends the window the whole state, plus what canStart() and canStop() decide. renderer.js turns
// it into one status. Every function that changes state calls this, directly or through fail()
// and endCapture().
function publish() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const meetings = [...state.meetings.values()].map((m) => ({ ...m, canStart: canStart(m.id) }));
  mainWindow.webContents.send('state', { ...state, meetings, canStop: canStop() });
}

// ---- Electron wiring -----------------------------------------------------------------------

function createWindow() {
  const preload = path.join(import.meta.dirname, 'preload.cjs');
  mainWindow = new BrowserWindow({
    title: 'Meet Recorder',
    width: 560,
    height: 760,
    minWidth: 440,
    minHeight: 420,
    autoHideMenuBar: true,
    backgroundColor: '#111111', // the page's color, so it loads without a flash
    // The page runs isolated, without Node.js; preload.cjs exposes only named actions.
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('did-finish-load', publish);
  mainWindow.loadFile(path.join(import.meta.dirname, 'renderer', 'index.html'));
}

ipcMain.handle('enable-recording', () => enableRecording());
// A click that cannot start leaves pendingStart alone, so quitting still waits for the real start.
ipcMain.handle('start-recording', (_event, id) => {
  if (canStart(id)) pendingStart = startRecording(id);
});
ipcMain.handle('stop-recording', () => stopRecording());
ipcMain.handle('load-video', () => loadVideo());
// Closing the window quits the app (Electron's default), which runs quitSafely.
app.on('before-quit', quitSafely);
// Ctrl+C in the terminal quits the same way.
process.on('SIGINT', () => app.quit());
