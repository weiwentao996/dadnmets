import { spawn } from 'node:child_process';
import electronPath from 'electron';
import { createServer } from 'vite';

const server = await createServer({
  server: {
    port: 5174,
    strictPort: false,
    open: false,
  },
});

await server.listen();

const devUrl = server.resolvedUrls?.local?.[0];
if (!devUrl) {
  await server.close();
  throw new Error('Vite did not expose a local development URL.');
}

const desktopEnv = {
  ...process.env,
  DADNME_DESKTOP_DEV_URL: devUrl.replace(/\/$/, ''),
};
delete desktopEnv.ELECTRON_RUN_AS_NODE;

const desktop = spawn(electronPath, ['.'], {
  stdio: 'inherit',
  env: desktopEnv,
});

let shuttingDown = false;

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (!desktop.killed) desktop.kill();
  await server.close();
  process.exit(exitCode);
}

desktop.on('exit', (code) => {
  void shutdown(code ?? 0);
});

process.on('SIGINT', () => {
  void shutdown(0);
});

process.on('SIGTERM', () => {
  void shutdown(0);
});
