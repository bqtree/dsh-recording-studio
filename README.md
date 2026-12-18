# dsh-recording-studio（录音室）

给 DeepSeek Harness 用的本地轻量录音室插件（v0.2.0 ASMR 单人版）：录音 / 导入 → 波形剪辑 → 效果与调音 → 导出 WAV 到本机工作区。

仓库地址：[github.com/bqtree/dsh-recording-studio](https://github.com/bqtree/dsh-recording-studio)（私有仓库）

## 功能

- **录制**：选择麦克风，开始/停止录音，电平表 + 计时；单段最长 30 分钟。ASMR 模式下关闭浏览器回声消除/降噪/自动增益，请求双声道 48 kHz，优先走 AudioWorklet 无损 float32 PCM 采集（MediaRecorder 只作回退）。
- **导入**：本地音频文件，支持浏览器可解码的格式，上限 512 MB。
- **波形剪辑**：拖选、单击定位、裁剪为选区、删除选区、静音选区、淡入/淡出（毫秒）、峰值归一化、LUFS 响度归一化（-18 / -16 / -14 LUFS）、撤销/重做；换文件/重新录音会清空上一份音频的撤销历史。
- **键盘选区**：Tab 聚焦波形后，方向键移动 0.1 秒，`Shift` + 方向键移动 1 秒并创建/扩展选区，`Home`/`End` 到首尾。
- **效果与调音**：低切、三段均衡（低 220 Hz / 中 1 kHz / 高 6.5 kHz）、齿音均衡（7.5 kHz）、压缩器（阈值 / 压缩比）、混响（衰减 / 混响量）、延迟（时间 / 反馈 / 延迟量）、输出增益、限幅；预设：原声 / ASMR 近耳（默认）/ 耳语贴耳 / 极简干声 / 触发细节 / 暖声 / 人声清晰 / 播客净化；先点调音卡右上角的播放，再拖动滑块实时试听。
- **导出**：离线渲染同一效果链并导出 24-bit 或 16-bit PCM WAV；可保存到本机目录，或直接浏览器下载；最近保存列表支持载入和下载；修改后显示“已修改，未导出”。
- **草稿恢复**：编辑后的干声会在 1.5 秒防抖后自动保存为草稿；下次打开面板时若存在未导出的草稿，可一键恢复或忽略（不保存调音参数）。
- **ASMR 调音配方**：预设的调研来源与推荐工作流见 [docs/ASMR-RECIPES.md](docs/ASMR-RECIPES.md)。
- **本地优先**：录音和渲染都在浏览器完成；Host 只负责把 WAV 写到本机目录。

## 界面位置

左侧栏出现“录音室”图标，点击后在主面板打开（`sidebar.panellist` + `main` 插槽，id/key 都是 `recording-studio`）。

## 安装

```powershell
dsh plugin --profile desktop add "F:\asmr\dsh-recording-studio"
```

或在 DSH 的 Plugins → Add plugin 里填本目录的绝对路径。安装后重启/刷新 DSH。

## 配置

`cordis.patch.yml` 里的 `config.outputDir` 决定导出保存目录，默认是 `F:\asmr\recordings`；改动后需要重载插件。

## 技术实现

- Host：`index.js` 注册 `/recording-studio` 的 webServer 前缀路由（health / recordings / file / save / draft），把 WAV 与草稿原子写入 `outputDir`。
- Client：React（宿主模块表提供）+ `wavesurfer.js`（波形显示与光标）+ 原生 Web Audio 效果链（实时试听与 `OfflineAudioContext` 离线导出）。
- 共享：`src/shared/` 的 PCM 剪辑、WAV 编码与效果参数定义，纯函数可在 Node 里跑单测。
- 客户端包由 `esbuild` 打包进 `lib/client.js`（单一 lazy factory，`react` 保持 external）。

## 开发

```powershell
npm ci
npm run build        # 生成 lib/client.js
npm test             # 47 项单测 + 集成测试
npm run test:coverage
npm run check        # build + test
```

工程结构、架构和测试说明：

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [docs/TESTING.md](docs/TESTING.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CHANGELOG.md](CHANGELOG.md)
- [docs/ASMR-RECIPES.md](docs/ASMR-RECIPES.md)
- [docs/EDITOR-REDESIGN.md](docs/EDITOR-REDESIGN.md) — v3 多轴/长音频工作台整体设计稿

## 已知边界

- 单轨编辑器，未包含多轨混音/多轨叠加。
- 录制来源为麦克风输入；系统声音采集未包含。
- 效果是 Web Audio 原生节点（非 VST/AU），未包含变调/变速。
- 只导出 WAV（24-bit / 16-bit PCM）；MP3/M4A 导出未包含。
- 音效素材库、频谱级降噪、动态齿音检测、多段压缩、噪声门未包含；齿音控制是静态 7.5 kHz 峰值均衡。
- 草稿只保留一份当前干声，不保存调音参数、撤销历史和多版本；重新录音 / 载入文件会覆盖草稿。
- 依赖 Chromium/Electron 的 Web Audio / MediaRecorder / getUserMedia / OfflineAudioContext；首次录音需授权麦克风。
- 历史记录按内存控制（上限 300 MB / 30 步）；长录音的早期撤销步骤可能被释放。30 分钟整段 PCM 与离线渲染比较占内存，长录建议分段并尽早导出。

## License

MIT
