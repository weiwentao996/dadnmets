# Dad N Me TS · 狂扁小朋友

> 使用 TypeScript 与 HTML5 Canvas 重建 Flash 横版格斗游戏《Dad 'n Me》的原生运行体验，同时提供 Electron 桌面客户端。

* **我的开源项目已链接认可 LINUX DO 社区：** [linux.do](https://linux.do/)

本项目不是简单的页面复刻，也不是 WASM 版 Flash 模拟器。项目从原版 Flash 6 SWF 的反编译数据出发，重新实现显示列表、时间轴生命周期、ActionScript 运行环境、矢量渲染和音频混合，让游戏可以直接运行在现代浏览器与桌面环境中。

仓库已包含预生成场景、矢量图形、编译脚本与音频资源，克隆后无需准备原版 SWF 或反编译文件即可启动。

## 项目特性

- **原生浏览器运行**：不依赖 Flash 插件，使用 Canvas 2D 与 Web Audio API 运行游戏。
- **原版场景与时间轴**：保留 MovieClip 场景树、嵌套元件、帧脚本、按钮事件和动态文本等 Flash 运行时行为。
- **完整动作与交互**：支持移动、冲刺、轻重拳、上勾拳、自动抓取、可破坏物和场景触发器。
- **加特林扩展**：在保留原版玩法的基础上加入可装备加特林、扫射、冲量与瞄准反馈。
- **桌面客户端**：Electron 无边框窗口，游戏画面与可折叠操作侧栏并排显示。
- **性能优化**：固定 30Hz 逻辑更新、按需渲染、离屏裁剪、深度排序缓存和桌面端渲染倍率限制。

## 快速开始

### 环境要求

- Node.js 22.12 或更高版本
- npm 10 或更高版本
- Windows 10/11（仅构建 Windows 桌面版时需要）

### 浏览器开发模式

```bash
npm install
npm run dev
```

启动后访问 Vite 输出的本地地址，默认通常为 `http://localhost:5173`。

### 生产构建

```bash
npm run build
```

构建结果输出到 `dist/`。

### 桌面版开发

```bash
npm run desktop:dev
```

该命令会启动 Vite 开发服务器和 Electron 窗口，关闭窗口后开发服务器会一并退出。

### 构建 Windows 桌面程序

```bash
npm run desktop:build
```

打包结果输出到 `release/DadNMeTS-win32-x64/`，可执行文件为 `DadNMeTS.exe`。

桌面版支持拖动右侧标题区域移动窗口，`F11` 按比例适配当前屏幕，`F12` 打开开发者工具，`Alt+F4` 关闭窗口。当前构建目标为 Windows x64，且未配置代码签名，首次运行时可能出现系统安全提示。

## 操作说明

| 操作 | 按键 |
| --- | --- |
| 移动 | `方向键` |
| 冲刺 | 双击 `左方向键` 或 `右方向键` |
| 轻拳 | `A` |
| 重拳 | `S` |
| 上勾拳 | `A + S` |
| 抓取 | 靠近敌人后自动触发 |
| 装备/收起加特林 | `G` |
| 加特林扫射 | 按住 `空格` |
| 暂停 | `P` 或 `Esc` |

侧栏中的 **直达开局** 可以跳过片头动画，直接进入公园场景。

## 技术架构

项目核心是一个面向 Flash Player 6 行为的最小原生运行时，而不是手写近似状态机或离线烘焙的逐帧动画。这样可以避免嵌套元件服装闪烁、抓取与抱物动作失真、骨骼判定点偏移等问题。

| 模块 | 作用 |
| --- | --- |
| `src/swf/SwfRuntime.ts` | 游戏循环、输入映射、暂停、按钮命中和渲染调度 |
| `src/swf/MovieClip.ts` | 显示列表、时间轴、深度管理、矢量渲染与视口裁剪 |
| `src/swf/SwfAssets.ts` | 场景资源、SVG 图形、动态文本与 Web Audio 混音 |
| `src/swf/compiledScripts.ts` | 由原版 ActionScript 编译生成的原生 TypeScript 脚本 |
| `src/game/GatlingWeapon.ts` | 加特林武器、子弹、目标判定与粒子效果 |
| `desktop/` | Electron 主进程与安全的 preload 桥接 |
| `scripts/` | SWF 场景解析与 ActionScript 编译工具 |

场景生成阶段会解析原版 SWF 结构、矢量图形、形变图形和静态字体，并生成 `public/assets/swfScene.json` 与 `public/assets/shapesBundle.json`。脚本编译阶段会将帧脚本、按钮事件和 `onClipEvent` 转换为可执行的 TypeScript。对应生成脚本需要本地反编译数据才能重新运行，但生成结果已经包含在仓库中。

## 目录结构

```text
.
├─ desktop/                 Electron 桌面端入口与 preload
├─ public/assets/           场景数据、矢量图形与音频
├─ scripts/                 SWF 资源生成与 ActionScript 编译脚本
├─ src/game/                加特林等玩法扩展
├─ src/swf/                 SWF 运行时、显示列表与资源系统
├─ index.html               应用界面与游戏页面
├─ package.json             开发、构建和桌面打包命令
├─ tsconfig.json            TypeScript 配置
└─ vite.config.ts           Vite 配置
```

## 免责声明

本项目是非官方、非商业的粉丝技术项目，与《Dad 'n Me》的原作者、发行方及其他权利人无隶属或授权关系。

原版游戏名称、角色、美术、音频、商标及相关素材的权利归各自权利人所有。本仓库中包含的相关资源仅用于技术研究、兼容性验证和学习交流，不应被视为对复制、再分发或商业使用的授权。如需公开分发包含原版资源的构建，请先确认你拥有相应权利或授权。

本仓库目前未指定统一的开源许可证。源代码与第三方游戏资源的授权状态不同，请勿在未获得许可的情况下将原版素材用于商业用途或再次分发。
