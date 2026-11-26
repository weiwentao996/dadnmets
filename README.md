# Dad N Me TS · 狂扁小朋友

一个基于原版 Flash 6 游戏《Dad 'n Me》（中文常称《狂扁小朋友》）反编译数据实现的原生 TypeScript / HTML5 Canvas 横版格斗项目。项目标识统一使用纯字母数字的 `dadnmets`，保留 **1:1 场景树 + 时间轴 + 全量编译 ActionScript**，并加入原生运行时与桌面版体验。

## 架构说明

不再采用手写近似状态机或离线烘焙序列帧（避免嵌套元件衣服/帽子逐帧闪烁、抓举/抱物动作失真、判定点偏移等问题），而是直接将原版 SWF 全量编译为原生 TypeScript 运行时：

- `scripts/build_swf_scene.py`：解析 `decompiled/swf_structure.xml` 与全部 **1,194 个矢量图形/形变/静态字体 SVG**（自动启用 2x HiDPI 矢量栅格化并保留精确到 `1/20 px` Twip 的注册点矩阵），生成 `public/assets/swfScene.json`（656 个 MovieClip 时间轴、15 个交互按钮、3 个动态文本、49 个导出符号）与 `public/assets/shapesBundle.json`。
- `scripts/compile_as1.py`：递归下降编译器，将 `decompiled/scripts/` 下全部 **568 个原版 ActionScript 脚本**（含 5,919 行主游戏逻辑 `DefineSprite_1745` 及所有元件帧脚本、按钮事件、`onClipEvent`）100% 编译为类型安全的 `src/swf/compiledScripts.ts`。
- `src/swf/MovieClip.ts` & `src/swf/SwfRuntime.ts`：完整实现 Flash Player 6 显示列表与时间轴生命周期（`-16384` 静态深度偏移、`swapDepths`、`attachMovie`、`localToGlobal` 精确拳头骨骼点碰撞、动态 `_width`/`_height`、`Path2D` 矢量遮罩裁剪、逐像素缓存 `Color.setTransform` 真实肤色变换）。
- `src/swf/SwfAssets.ts`：基于 Web Audio API 的 **74 路原版音频立体声混音器**，支持卡车/ATV 远近立体声声相平移（`setPan`）以及普通/暴怒吉他双轨无缝同步切换。

## 启动与构建

```bash
# 启动本地开发服务器
npm run dev

# 类型检查与生产构建
npm run build

# 启动桌面版
npm run desktop:dev

# 构建 Windows 桌面程序（输出到 release/）
npm run desktop:build
```

构建完成后运行 `release/DadNMeTS-win32-x64/DadNMeTS.exe`。桌面版使用 Electron 无边框、无标题栏窗口，拖动右侧标题区域可移动窗口，`Alt+F4` 关闭；游戏画面按原始 4:3 比例铺满左侧，操作说明、加特林信息和功能按钮集中在可折叠右侧栏。支持 `F11` 按比例适配窗口、`F12` 开发者工具，并针对游戏 Canvas 降低了桌面端最高渲染倍率和图像平滑质量以改善帧率。

## 操作说明

工具栏支持点击 **直达开局** 跳过片头直接进入公园，操作固定为原版键位：

- **移动**：`方向键`，双击左/右冲刺
- **攻击**：`A` 轻拳 · `S` 重拳 · `A+S` 上勾拳
- **抓取**：走近自动箍头抓取
- **加特林**：`G` 装备/收起 · 按住 `空格` 自动扫射
- **可破坏物**：子弹与拳头使用同一套目标规则，可击飞垃圾桶等道具并引爆煤气罐、割草机
- **暂停**：`P` 或 `Esc`
