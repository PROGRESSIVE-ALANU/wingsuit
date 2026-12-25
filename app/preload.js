const { contextBridge, ipcRenderer } = require('electron');
const on = (name) => (fn) => ipcRenderer.on(name, (_e, m) => fn(m));
contextBridge.exposeInMainWorld('wing', {
  bar: (m) => ipcRenderer.send('bar', m),
  setup: (m) => ipcRenderer.invoke('setup', m),
  onUi: on('ui'), onGrab: on('grab'), onDraw: on('draw'), onNote: on('note'),
});
