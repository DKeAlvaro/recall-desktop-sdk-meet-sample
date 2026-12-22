# Agent guide

Electron sample for Recall.ai's Desktop Recording SDK. It records a Google Meet call on Windows with Raw Media, learns from webhooks when the recording is ready, and shows a diarized transcript. Junior engineers read this code to learn the SDK, so clarity beats cleverness.

## Commands

- `npm install`: also downloads Electron and the SDK's native files.
- `npm start`: runs the app. It stays open, so run it in the background. SDK events and webhooks are logged to its output.
- `npm run tunnel`: starts ngrok with the domain and port in `.env`. It stays open, so run it in the background.
- `npm run test-webhook`: with the app and the tunnel running, sends a signed request through the tunnel. It can't tell whether the secret in `.env` is the one Recall signs with.
- `node --check <file>`: syntax check. There is no build, linter, or test suite.

## Setting it up for someone

Do every step yourself and say briefly what you're doing. Stop only for the steps marked **Human**: give them the exact link or command, wait, then check that it worked. Skip whatever is already done.

Secrets: write them straight into `.env`. Never print them or `.env`, repeat them in chat, or ask the human to paste them there. If the human has to provide one, they edit `.env` themselves.

### 1. Requirements

Check each one, and install what's missing. Open a new shell afterwards if a command isn't found.

| Needs | Check | Install |
|---|---|---|
| Windows | | Stop if it's another system: this sample is only tested on Windows 11. |
| Node.js 22.12+ | `node -v` | `winget install --id OpenJS.NodeJS.LTS -e` |
| ngrok | `ngrok version` | `winget install --id 9MVS1J51GMK6 -s msstore --accept-package-agreements --accept-source-agreements` |
| Google Chrome or Microsoft Edge | look for `chrome.exe` or `msedge.exe` | Only if both are missing: `winget install --id Google.Chrome -e` |

Don't ask them to change their default browser: Raw Media also worked in Chrome with Brave as the default. Just mention, without waiting for an answer: "For your calls, I recommend Google Chrome, the browser this app has been tested with. Microsoft Edge should work too: Recall supports it on Windows."

Then run `npm install`.

### 2. `.env`

If there is no `.env`, copy `.env.example`. If there is one, keep its values. This shows what's missing without printing any value:

```sh
node -e "const e=require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8'));for(const k in e)console.log(k,e[k]&&!e[k].includes('your-')?'set':'missing')"
```

A value that is set can still be wrong. This checks the API key and region: 200 is right, 401 means a wrong key or region.

```sh
node -e "const e=require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8'));fetch('https://'+e.RECALL_REGION+'.recall.ai/api/v1/sdk_upload/',{headers:{Authorization:e.RECALL_API_KEY}}).then(r=>console.log(r.status))"
```

### 3. Region and ngrok domain

1. **Human:** ask for whatever is missing in `.env`, all in one message. Neither value is a secret, so they can answer in the chat.
   - **Recall region:** the first part of their dashboard URL, for example `eu-central-1` in `https://eu-central-1.recall.ai/dashboard`. It is one of `us-west-2`, `us-east-1`, `eu-central-1`, or `ap-northeast-1`. If they don't have an account, they [sign up](https://www.recall.ai) first. Never guess it: each region has its own login, and in the wrong one their credentials just fail.
   - **ngrok domain:** they copy it from [their domains](https://dashboard.ngrok.com/domains), or claim the free one there. If they don't have an account, they [sign up](https://dashboard.ngrok.com/signup) first. Don't take it from `ngrok http 5823`: without `--url`, it can open a random URL that changes every time.
2. Save them in `.env` as `RECALL_REGION` and `NGROK_DOMAIN`, without `https://`.
3. Run `npm run tunnel` in the background, and check that `http://127.0.0.1:4040/api/endpoints` shows that domain. If another tunnel is already running there, ask before you stop it.
4. If it fails with `ERR_NGROK_4018`, `105`, or `107`, there is no valid authtoken. **Human:** copy the [authtoken](https://dashboard.ngrok.com/get-started/your-authtoken) and run `ngrok config add-authtoken <token>` in their own terminal. `ngrok config check` passes even without a token, so start the tunnel again to check.

### 4. Recall.ai

Use Recall's [MCP server](https://docs.recall.ai/docs/mcp.md) to create what's missing. There is no official CLI, and the REST API has no documented way to do this. If you already have its tools, go to step 3.

1. Add the server with the `RECALL_REGION` from `.env`. In Claude Code, run `claude mcp add --scope user --transport http recall-ai https://<region>.recall.ai/mcp`. In Codex, run `codex mcp add recall-ai --url https://<region>.recall.ai/mcp`. If `recall-ai` already exists with another region, tell them, remove it, and add it again.
2. Start the login, which opens their browser. **Human:** approve write and developer access there. If the tools don't appear afterwards, ask them to restart your session and tell you to continue.
   - Claude Code: the login needs an interactive terminal and fails in a background shell, so open a window for it: `powershell -NoProfile -Command "Start-Process cmd -ArgumentList '/k','claude mcp login recall-ai'"`. It worked when `claude mcp get recall-ai` says `Connected`.
   - Codex: `codex mcp login recall-ai --scopes mcp.read,mcp.write,mcp.dev`.
3. If the API key is missing or wrong, create a REST API key with `create_api_key` and save it as `RECALL_API_KEY`.
4. Look for this app's endpoint with `list_webhook_endpoints`. If it isn't there, create it with `create_webhook_endpoint`. The URL is `https://<NGROK_DOMAIN>/webhooks/recall`, and the events are `sdk_upload.recording_started`, `sdk_upload.complete`, `sdk_upload.failed`, `transcript.done`, and `transcript.failed`.
5. Get the signing secret with `get_webhook_verification_secret` and save it as `RECALL_WEBHOOK_SECRET`. If there isn't one, **Human:** create it in the dashboard, under Developers, API Keys & Secrets. In accounts from before December 15, 2025, the secret is on the endpoint's page instead, and the human copies it into `.env`.

If the MCP server doesn't work or a tool is missing, don't get stuck: give the human the matching step of "By hand" in `README.md`.

### 5. Run it

1. Run `npm start` in the background, then `npm run test-webhook`. It should print `PASSED`.
2. Send a test event with `send_test_webhook_endpoint` and look at the app's output. `Rejected a request` means the secret in `.env` isn't the one Recall signs with. Restart the app whenever you change `.env`.
3. **Human:** click **Enable recording** before joining a call. It may restart their browser.
4. **Human:** with the app open, start a call at [meet.new](https://meet.new) in Chrome or Edge, tell the participants it is being recorded, and click Start and Stop.

Setup works when the window shows **Raw Media** while recording and **Transcript ready** afterwards.

## Where things are

| File | Owns |
|---|---|
| `src/main.js` | SDK lifecycle, app state, quitting. Sections are numbered in the order they run. |
| `src/backend.js` | Everything that needs the API key: SDK uploads, webhooks, transcript. No Electron imports, so it can move to a server. |
| `src/preload.cjs` | The only bridge to the window: four actions and one state feed. |
| `src/renderer/` | Draws the state that `main.js` publishes. `STATUS` in `renderer.js` holds every message. |

## Rules

- The API key stays in `backend.js`. The SDK gets only an upload token, and the window gets neither.
- Register SDK listeners before `RecallAiSdk.init()`, or early events are missed.
- Create a new SDK upload for every recording attempt.
- Call `requestPermission('browser-automation')` only from a user click, before the meeting.
- `rawMedia` in `recording-started` is the only proof that Raw Media ran. The SDK falls back to local capture on its own.
- `recording-ended` means capture ended, not that the recording is ready. Wait for the `sdk_upload.complete` webhook.
- Verify the webhook signature on the raw body, before `JSON.parse`, and respond before doing any work.
- Don't load `.env` into `process.env`: the SDK passes every `RECALL_*` variable to its helper process.
- Use `textContent` in the renderer, never `innerHTML`. Names and transcript text come from other people.
- Keep it plain JavaScript with no build step, and don't add a dependency without a strong reason.

## Extending it

- **Zoom or Teams:** request that app's [permission](https://docs.recall.ai/docs/desktop-recording-sdk-raw-media) in `enableRecording`, and let it through `onPermissionStatus` and `canStart`. All three are in `src/main.js` and only handle Google Meet.
- **Live transcript:** add [real-time transcription](https://docs.recall.ai/docs/dsdk-realtime-transcription) to the upload in `createSdkUpload`, listen for `realtime-event` in `src/main.js`, and show the text in the window.
- **Summaries or CRM notes:** start from `onTranscriptDone` in `src/backend.js`, which has the full text with speakers.

## Known problems

- **"No meeting detected" with a call open:** the call must be in Chrome or Edge, in a browser window on the same virtual desktop as the app. The app must also be open before the call starts: Recall's docs say the SDK detects a call already in progress, but here it didn't. Leave the call and join again.
- **"Legacy capture" in the window:** Raw Media didn't start. Either the browser permission isn't granted, or Raw Media isn't enabled for the workspace. It also happened twice with both in order, for an unknown reason, and Raw Media worked again in a new call. Look for `raw media not used` or `raw media startup failed` in the app's output, then start a new call and record again.
- **`Rejected a request: No signature headers`:** the workspace has no secret yet. The human creates one under Developers, API Keys & Secrets.
- **The workspace secret is masked:** the API keys page hides it once it exists. The webhook endpoint's page still shows it as Signing Secret, so there is no need to rotate it.
- **Create fails on the webhook form:** it says "Receiving all events", but at least one event must be selected.
- **Two "complete" events in the list:** this app handles `sdk_upload.complete`, not `sdk_upload.completed`.
- **Stuck on "Starting the Desktop SDK":** seen once, right after `npm install`. Restart the app.
- **Two people under one name in the transcript:** they joined with the same Google account.

## Recall's docs

The SDK changes often, so check the docs before you use an API that isn't already in this repo. Add `.md` to a docs URL to get Markdown. The index is https://docs.recall.ai/llms.txt.

- [Set up the meeting app](https://docs.recall.ai/docs/desktop-recording-sdk-raw-media.md): Raw Media, permissions, live audio and video per participant
- [Methods](https://docs.recall.ai/docs/desktop-recording-sdk-methods.md), [events](https://docs.recall.ai/docs/desktop-recording-sdk-event-types.md), and [webhooks](https://docs.recall.ai/docs/desktop-recording-sdk-webhooks.md)
- [Real-time transcription](https://docs.recall.ai/docs/dsdk-realtime-transcription.md)
- [Supported platforms](https://docs.recall.ai/docs/dsdk-supported-platforms.md)

`node_modules/@recallai/desktop-sdk/index.d.ts` has the types for the installed version. Recall's [agent quickstart](https://docs.recall.ai/docs/agent-quickstarts.md) covers meeting bots, not this SDK, so don't create a bot here.

Recall's [MCP server](https://docs.recall.ai/docs/mcp.md) can also search the docs, list webhook deliveries, and read the SDK's logs, which helps when something fails.
