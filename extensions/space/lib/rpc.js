// Channel from an extension page (chat sidebar, Space Manager) to the helper.
const listeners = new Map();
let ws = null;
let ready = null;
let nextId = 1;
const pending = new Map();

async function portCandidates() {
  const { helperPort } = await chrome.storage.session.get('helperPort').catch(() => ({}));
  const all = Array.from({ length: 10 }, (_, i) => 47821 + i);
  return helperPort ? [helperPort, ...all.filter((p) => p !== helperPort)] : all;
}

function open() {
  if (ready) return ready;
  ready = (async () => {
    for (;;) {
      for (const port of await portCandidates()) {
        try {
          ws = await new Promise((resolve, reject) => {
            const s = new WebSocket(`ws://127.0.0.1:${port}/ui`);
            s.onopen = () => resolve(s);
            s.onerror = () => reject(new Error('no helper'));
          });
          ws.onmessage = (e) => {
            const msg = JSON.parse(e.data);
            if (msg.event) {
              for (const fn of listeners.get(msg.event) || []) fn(msg.data);
              return;
            }
            const p = pending.get(msg.id);
            if (!p) return;
            pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error));
            else p.resolve(msg.result);
          };
          ws.onclose = () => {
            ready = null;
            for (const p of pending.values()) p.reject(new Error('CraftOpenLite helper disconnected'));
            pending.clear();
            for (const fn of listeners.get('disconnected') || []) fn();
            setTimeout(() => open().then(() => { for (const fn of listeners.get('reconnected') || []) fn(); }), 1500);
          };
          return ws;
        } catch {
          /* next port */
        }
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  })();
  return ready;
}

export async function call(method, ...params) {
  await open();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

export { open };
