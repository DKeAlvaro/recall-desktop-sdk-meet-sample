// The only bridge between the window and the main process: four named actions and one state
// feed. The page gets no Node.js, no ipcRenderer, and never sees the API key.
// (.cjs because sandboxed preload scripts must be CommonJS.)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('recorder', {
  enableRecording: () => ipcRenderer.invoke('enable-recording'),
  startRecording: (windowId) => ipcRenderer.invoke('start-recording', windowId),
  stopRecording: () => ipcRenderer.invoke('stop-recording'),
  loadVideo: () => ipcRenderer.invoke('load-video'),
  onState: (callback) => ipcRenderer.on('state', (_event, state) => callback(state)),
});
