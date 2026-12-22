# Desktop Recording SDK sample: record Google Meet with Raw Media

A small Electron app that records a Google Meet call from your computer with Recall.ai's [Desktop Recording SDK](https://docs.recall.ai/docs/desktop-sdk) and [Raw Media](https://docs.recall.ai/docs/desktop-recording-sdk-raw-media).

- **Start and stop** recording when it detects your call.
- **See the status**, including whether Raw Media is really running.
- **Watch the video** once Recall's webhook says it's ready.
- **Read the transcript** with each speaker's name.

It's a template in plain JavaScript, with no build step: run it, read it, and take the parts you need for your own app.

**2-minute walkthrough:**

https://github.com/user-attachments/assets/ef5adb29-4789-48e0-b177-313a17eed894

## Run it

You need Windows, Google Chrome or Microsoft Edge (Recall [supports both](https://docs.recall.ai/docs/dsdk-supported-platforms), but I've only tested Chrome), Node.js 22.12 or later, a Recall.ai account, and [ngrok](https://ngrok.com/download) with a free [static domain](https://dashboard.ngrok.com/domains), so Recall's webhooks can reach your computer.

**With a coding agent:** paste this into Claude Code or Codex. You don't need to clone anything first.

```text
Clone https://github.com/DKeAlvaro/recall-desktop-sdk-meet-sample
(skip this if you're already in it), read its AGENTS.md, and get
the app running. Do every step you can yourself, and stop with
exact instructions only when you need me.
Don't ask me to paste secrets in the chat.
```

<details>
<summary><b>By hand:</b> 7 steps</summary>

1. Run `npm install`, copy `.env.example` to `.env`, and fill in the region, API key, and ngrok domain.
2. The first time you use ngrok, run `ngrok config add-authtoken <token>` with [your authtoken](https://dashboard.ngrok.com/get-started/your-authtoken). Then, in a second terminal, run `npm run tunnel` and leave it open.
3. In `https://<region>.recall.ai/dashboard/webhooks/`, add the endpoint `https://your-domain.ngrok-free.app/webhooks/recall` with these events: `sdk_upload.recording_started`, `sdk_upload.complete`, `sdk_upload.failed`, `transcript.done`, `transcript.failed`.
4. Copy your workspace's secret into `.env` as `RECALL_WEBHOOK_SECRET`. In a new account, create it first under Developers, API Keys & Secrets. If it already exists, the endpoint's page shows it as **Signing Secret**. Without it, Recall's webhooks arrive unsigned and the app rejects them.
5. Run `npm start` and click **Enable recording** before you join a call. Your browser may restart.
6. Run `npm run test-webhook` in another terminal. It should print `PASSED`.
7. Start a call at [meet.new](https://meet.new), tell the participants it is being recorded, click **Start recording**, talk, and click **Stop recording**.

</details>

**If the app doesn't detect your call,** check that the call is in Chrome or Edge and that you opened the app before joining. If you were already in the call, leave it and join again with the app open.

While it records, the window should say **Raw Media**. If it says **Legacy capture**, check that you clicked **Enable recording** and that Raw Media is enabled for your workspace. If something fails, it tells you what to do, and the terminal logs what happens.

## How it works

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/how-it-works-dark.png">
  <img src="docs/how-it-works-light.png" width="600" alt="On your computer, main.js controls the Desktop SDK and gets an upload token from backend.js, the only place with the API key. First, backend.js creates an upload in Recall.ai. Second, the SDK sends it the call's audio and video. Third, a webhook says the recording is ready. Fourth, backend.js requests the transcript. Fifth, another webhook says the transcript is ready. In production, backend.js runs on your server.">
</picture>
</p>

No bot joins the call, but while Raw Media records, Meet lists you a second time, as a companion.

## Raw Media or Legacy capture

The SDK has two ways to record. This app asks for Raw Media, and the SDK uses Legacy capture if Raw Media isn't available.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/raw-media-vs-legacy-dark.png">
  <img src="docs/raw-media-vs-legacy-light.png" width="540" alt="Raw Media compared with Legacy capture. What it records: the call's own audio and video streams, or the meeting window, the mic and the system audio. Who joins the call: no bot, but Meet can list you twice, as a companion, or no bot. Speaker names: one audio stream per person, each with its own name, or names matched from mixed audio, which can fail if people overlap. Meet tab in the background: video keeps recording, or it stops without picture-in-picture. Setup on Windows: one permission before the first call, or no permission prompts.">
</picture>
</p>

Because Raw Media gives one audio stream per person, the app has each stream transcribed separately, so every sentence gets the right name. You have to ask for it, with [`use_separate_streams_when_available`](https://docs.recall.ai/docs/diarization). Without it, Recall works out who is talking from Meet's active speaker, which can fail when people talk at once. The downside is that two people sharing a mic get the same name.

## Decisions

- **The backend runs inside the app.** You can try it without setting up a server. Don't ship it like that: anyone who installs the app could read your API key, and webhooks only arrive while it's open. `src/backend.js` doesn't use Electron, so you can move it to your server.
- **If Raw Media doesn't start, the app keeps recording.** The SDK switches to [Legacy capture](https://docs.recall.ai/docs/specialized-configurations) and the app lets it continue, so you don't lose the call. But the speaker names are less reliable, and you can lose video if you switch tabs. The app shows which one you got.
- **One recording at a time, until its transcript arrives.** A new one would replace it before you saw the result. It keeps the code simple, but if a webhook never arrives, you have to restart the app.

## Extending it

Some ideas for your own app. If you ask an agent to build one, [`AGENTS.md`](AGENTS.md) tells it where to start, the rules to follow, and the problems I ran into.

- **Zoom or Teams.** The SDK records them too. This app only handles Google Meet, to keep the code simple.
- **A live transcript.** Recall can send you the text [while people talk](https://docs.recall.ai/docs/dsdk-realtime-transcription), instead of after the call.
- **Summaries or CRM notes.** When the call ends you have the full text with each speaker's name, ready to send to an LLM or your CRM.

The app keeps nothing after you close it, but the recording stays in Recall until you delete it or set a [retention](https://docs.recall.ai/docs/storage-and-playback) period. I've only tested it on Windows 11 with Chrome.

## License

[MIT](LICENSE)
