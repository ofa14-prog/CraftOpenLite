'use strict';
/**
 * Preload for the browser UI (tabs, toolbar, Spaces rail, AI panel).
 * Exposes a small, explicit API as window.craft; no Node access leaks through.
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel) => (fn) => {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('craft', {
  ready: invoke('ui:ready'),
  layout: invoke('ui:layout'),
  overlay: invoke('ui:overlay'),
  onState: on('state'),
  onToast: on('toast'),
  onCommand: on('ui-command'),
  onFound: on('found-in-page'),
  nav: {
    go: invoke('nav:go'),
    suggest: invoke('nav:suggest'),
    back: invoke('nav:back'),
    forward: invoke('nav:forward'),
    reload: invoke('nav:reload'),
    stop: invoke('nav:stop'),
  },
  tabs: {
    create: invoke('tab:new'),
    close: invoke('tab:close'),
    activate: invoke('tab:activate'),
    move: invoke('tab:move'),
  },
  spaces: {
    switch: invoke('space:switch'),
    create: invoke('space:create'),
    takeOver: invoke('space:takeover'),
    handBack: invoke('space:handback'),
    stop: invoke('space:stop'),
    close: invoke('space:close'),
    rename: invoke('space:rename'),
  },
  find: { start: invoke('find:start'), stop: invoke('find:stop') },
  bookmarks: { toggle: invoke('bookmark:toggle') },
  lib: {
    settings: invoke('lib:settings'),
    setSettings: invoke('lib:set-settings'),
    importChrome: invoke('lib:import-chrome'),
    installSkill: invoke('lib:install-skill'),
    open: invoke('lib:open'),
    appInfo: invoke('lib:app-info'),
  },
  agent: {
    backends: invoke('agent:backends'),
    models: invoke('agent:models'),
    commands: invoke('agent:commands'),
    send: invoke('agent:send'),
    stop: invoke('agent:stop'),
    pickFolder: invoke('agent:pick-folder'),
    onEvent: on('agent-event'),
  },
  chats: {
    list: invoke('chats:list'),
    get: invoke('chats:get'),
    create: invoke('chats:create'),
    save: invoke('chats:save'),
    rename: invoke('chats:rename'),
    remove: invoke('chats:delete'),
  },
  mentions: {
    files: invoke('mentions:files'),
    tab: invoke('mentions:tab'),
  },
  clipboard: { write: invoke('clipboard:write') },
  openLink: invoke('shell:open'),
});
