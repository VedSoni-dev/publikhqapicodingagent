import { contextBridge, ipcRenderer } from 'electron';
const invoke = async (channel: string, ...args: unknown[]) => {
  const result = await ipcRenderer.invoke(channel, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
contextBridge.exposeInMainWorld('publik', {
  state: () => invoke('state'), provision: (accepted: boolean) => invoke('provision', accepted),
  refresh: () => invoke('refresh'), saveOwn: (value: unknown) => invoke('save-own', value),
  usePublik: () => invoke('use-publik'), openLink: (kind: string) => invoke('open-link', kind),
  launch: (tier: string, folder?: string) => invoke('launch', tier, folder), home: () => invoke('home'),
  resume: () => invoke('resume'), stop: () => invoke('stop'),
  prompt: (text: string, images: unknown[] = []) => invoke('prompt', text, images), abort: () => invoke('abort'),
  approve: (id: string, ok: boolean, always: boolean) => invoke('approve', id, ok, always),
  setThink: (level: string) => invoke('set-think', level), compact: () => invoke('compact'), setName: (name: string) => invoke('set-name', name),
  sessions: () => invoke('sessions'), resumeSession: (path: string) => invoke('resume-session', path),
  forkSession: (path: string) => invoke('fork-session', path), renameSession: (path: string, name: string) => invoke('rename-session', path, name),
  mcpList: () => invoke('mcp-list'), mcpSave: (input: unknown) => invoke('mcp-save', input), mcpRemove: (name: string) => invoke('mcp-remove', name),
  mcpToggle: (name: string, enabled: boolean) => invoke('mcp-toggle', name, enabled), mcpUntrust: () => invoke('mcp-untrust'),
  setTier: (tier: string) => invoke('set-tier', tier), newChat: () => invoke('new-chat'),
  onEngine: (callback: (value: unknown) => void) => ipcRenderer.on('engine', (_event, value) => callback(value)),
  onHistory: (callback: (value: unknown) => void) => ipcRenderer.on('history', (_event, value) => callback(value)),
  onState: (callback: (value: unknown) => void) => ipcRenderer.on('state', (_event, value) => callback(value)),
  onHome: (callback: () => void) => ipcRenderer.on('home', callback),
  onSettings: (callback: () => void) => ipcRenderer.on('settings', callback),
  onWorkspace: (callback: () => void) => ipcRenderer.on('workspace', callback),
});
