/**
 * Recording studio — Host half.
 *
 * Persists exported WAV files and lists/loads them for the browser studio.
 */
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createStudioApi } from './src/host/api.js';

const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.1.0';
  }
})();

export function apply(ctx, config = {}) {
  const configured = typeof config?.outputDir === 'string' ? config.outputDir.trim() : '';
  const outputDir = configured
    ? path.resolve(configured)
    : path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'recording-studio');
  const configuredLibrary = typeof config?.libraryDir === 'string' ? config.libraryDir.trim() : '';
  const api = createStudioApi({
    outputDir,
    version: VERSION,
    libraryDir: configuredLibrary ? path.resolve(configuredLibrary) : undefined,
  });

  ctx.inject(['webServer'], (scope) => {
    ctx.effect(() => scope.webServer.register({
      kind: 'prefix',
      path: '/recording-studio',
      auth: 'required',
      async handler(req, res) {
        await api.handle(req, res);
      },
    }), 'recording-studio:web');
  });
}
