import { SwfRuntime } from './swf/SwfRuntime';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Canvas #game-canvas not found');
}

const runtime = new SwfRuntime(canvas);
runtime.start();

const btnScheme = document.getElementById('btn-scheme');
const btnSkip = document.getElementById('btn-skip');
const btnMute = document.getElementById('btn-mute');
const btnRestart = document.getElementById('btn-restart');
const controlsHint = document.getElementById('controls-hint');

const updateSchemeUI = () => {
  const isClassic = runtime.scheme === 'classic';
  if (btnScheme) {
    btnScheme.textContent = isClassic ? '键位: 原版(方向+A/S)' : '键位: 改键(WASD+J/K)';
  }
  if (controlsHint) {
    controlsHint.innerHTML = isClassic
      ? `<span>移动: <kbd>方向键</kbd></span>
         <span>冲刺: <kbd>双击左/右</kbd></span>
         <span>轻拳: <kbd>A</kbd> / <kbd>J</kbd></span>
         <span>重拳: <kbd>S</kbd> / <kbd>K</kbd></span>
         <span>上勾: <kbd>A+S</kbd></span>
         <span>抓取: <kbd>走近自动</kbd></span>
         <span>加特林: <kbd>G</kbd> 装备 / <kbd>空格</kbd> 扫射</span>
         <span>暂停: <kbd>P</kbd></span>`
      : `<span>移动: <kbd>WASD</kbd> / <kbd>方向键</kbd></span>
         <span>冲刺: <kbd>双击左/右</kbd></span>
         <span>轻拳: <kbd>J</kbd></span>
         <span>重拳: <kbd>K</kbd></span>
         <span>上勾: <kbd>J+K</kbd></span>
         <span>抓取: <kbd>走近自动</kbd></span>
         <span>加特林: <kbd>G</kbd> 装备 / <kbd>空格</kbd> 扫射</span>
         <span>暂停: <kbd>P</kbd></span>`;
  }
};

updateSchemeUI();

btnScheme?.addEventListener('click', () => {
  runtime.toggleScheme();
  updateSchemeUI();
});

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
