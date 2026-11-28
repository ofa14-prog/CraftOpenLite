'use strict';
/**
 * Preload for every tab. Only craft:// internal pages (new tab, history,
 * bookmarks, downloads, settings) get an API; ordinary websites get nothing.
 */
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'craft:') {
  const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
  contextBridge.exposeInMainWorld('craftPages', {
    settings: invoke('lib:settings'),
    setSettings: invoke('lib:set-settings'),
    history: invoke('lib:history'),
    deleteHistory: invoke('lib:history-delete'),
    clearHistory: invoke('lib:history-clear'),
    bookmarks: invoke('lib:bookmarks'),
    addBookmark: invoke('lib:bookmark-add'),
    removeBookmark: invoke('lib:bookmark-remove'),
    renameBookmark: invoke('lib:bookmark-rename'),
    downloads: invoke('lib:downloads'),
    cancelDownload: invoke('lib:download-cancel'),
    clearDownloads: invoke('lib:downloads-clear'),
    openDownload: invoke('lib:download-open'),
    showDownload: invoke('lib:download-show'),
    topSites: invoke('lib:top-sites'),
    open: invoke('lib:open'),
    spaces: invoke('lib:spaces'),
    switchSpace: invoke('lib:space-switch'),
    importChrome: invoke('lib:import-chrome'),
    installSkill: invoke('lib:install-skill'),
    appInfo: invoke('lib:app-info'),
  });
}
