import { SwfRuntime } from './swf/SwfRuntime';

interface DesktopWindowApi {
  toggleMaximize: () => void;
  setSidebarCollapsed: (collapsed: boolean) => Promise<void>;
}

type DesktopWindow = Window & { desktopWindow?: DesktopWindowApi };

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Canvas #game-canvas not found');
}

const sidebarDrag = document.getElementById('sidebar-drag');
const appShell = document.querySelector('.app-shell');
const sidebarToggle = document.getElementById('sidebar-toggle');
const sidebarToggleArrow = document.getElementById('sidebar-toggle-arrow');
const sidebarToggleLabel = document.getElementById('sidebar-toggle-label');
const modeStatus = document.getElementById('mode-status');
const desktopWindow = (window as DesktopWindow).desktopWindow;

if (desktopWindow) {
  document.body.classList.add('is-desktop');
  if (modeStatus) modeStatus.textContent = 'DESKTOP MODE';
  sidebarDrag?.addEventListener('dblclick', () => desktopWindow.toggleMaximize());
}

let sidebarCollapsed = false;
sidebarToggle?.addEventListener('click', async () => {
  sidebarCollapsed = !sidebarCollapsed;
  appShell?.classList.toggle('sidebar-collapsed', sidebarCollapsed);
  if (sidebarToggleArrow) sidebarToggleArrow.textContent = sidebarCollapsed ? '‹' : '›';
  if (sidebarToggleLabel) sidebarToggleLabel.textContent = sidebarCollapsed ? '展开' : '操作';
  sidebarToggle.title = sidebarCollapsed ? '展开侧边栏' : '收起侧边栏';
  sidebarToggle.setAttribute('aria-label', sidebarToggle.title);
  if (desktopWindow) {
    await desktopWindow.setSidebarCollapsed(sidebarCollapsed);
  }
});

const runtime = new SwfRuntime(canvas);
runtime.start();

const btnSkip = document.getElementById('btn-skip');
const btnMute = document.getElementById('btn-mute');
const btnRestart = document.getElementById('btn-restart');
const controlsHint = document.getElementById('controls-hint');

if (controlsHint) {
  controlsHint.innerHTML = `<span>移动: <kbd>方向键</kbd></span>
    <span>冲刺: <kbd>双击左/右</kbd></span>
    <span>轻拳: <kbd>A</kbd></span>
    <span>重拳: <kbd>S</kbd></span>
    <span>上勾: <kbd>A+S</kbd></span>
    <span>抓取: <kbd>走近自动</kbd></span>
    <span>加特林: <kbd>G</kbd> 装备 / <kbd>空格</kbd> 扫射</span>
    <span>暂停: <kbd>P</kbd></span>`;
}

btnSkip?.addEventListener('click', () => {
  runtime.skipToLevel1();
});

btnMute?.addEventListener('click', () => {
  runtime.assets.unlockAudio();
  const muted = runtime.assets.toggleMute();
  btnMute.textContent = muted ? '音效: 关' : '音效: 开';
  btnMute.classList.toggle('active', muted);
});

btnRestart?.addEventListener('click', () => {
  runtime.assets.unlockAudio();
  runtime.resetMovie();
  runtime.skipToLevel1();
});
