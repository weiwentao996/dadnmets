import { spawn } from 'node:child_process';
import electronPath from 'electron';

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const desktop = spawn(electronPath, ['.'], {
  stdio: 'inherit',
  env,
});

desktop.on('exit', (code) => {
  process.exit(code ?? 0);
});
