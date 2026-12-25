// main.js — renderer entry. Bundled by scripts/build.mjs into dist/renderer/app.js (no framework, no runtime deps).
import { initTranscript } from './transcript.js';
import { initComposer } from './composer.js';
import { initSessions } from './sessions.js';
import { initHome } from './home.js';
import { initMcp } from './mcp.js';
import { initSettings } from './settings.js';

initTranscript();
initComposer();
initSessions();
initHome();
initMcp();
initSettings();
