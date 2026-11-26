import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packager } from '@electron/packager';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronVersion = JSON.parse(
  fs.readFileSync(path.join(projectDir, 'node_modules', 'electron', 'package.json'), 'utf8'),
).version;

function findElectronZipDir() {
  const cacheRoot = path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
    'electron',
    'Cache',
  );
  if (!fs.existsSync(cacheRoot)) return null;

  const targetName = `electron-v${electronVersion}-win32-x64.zip`;
  const pending = [cacheRoot];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(entryPath);
      else if (entry.name === targetName) return current;
    }
  }
  return null;
}

const electronZipDir = findElectronZipDir();

const outputPaths = await packager({
  dir: projectDir,
  name: 'DadNMeTS',
  executableName: 'DadNMeTS',
  electronVersion,
  platform: 'win32',
  arch: 'x64',
  out: path.join(projectDir, 'release'),
  overwrite: true,
  asar: true,
  ...(electronZipDir ? { electronZipDir } : {}),
  ignore: [
    /^\/\.git($|\/)/,
    /^\/node_modules($|\/)/,
    /^\/public($|\/)/,
    /^\/release($|\/)/,
    /^\/scripts($|\/)/,
    /^\/src($|\/)/,
    /^\/index\.html$/,
    /^\/package-lock\.json$/,
    /^\/tsconfig\.json$/,
    /^\/vite\.config\.ts$/,
    /^\/README\.md$/,
  ],
});

for (const outputPath of outputPaths) {
  console.log(`Desktop app: ${outputPath}`);
}
