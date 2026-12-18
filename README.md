# dsh-recording-studio（录音室）

给 DeepSeek Harness 用的本地轻量录音室插件（v0.5.0 多轨工作台 + 素材库版）：录音 / 导入 → 单轨精剪 / 多轨编排 / 本地素材库 → 效果与调音 → 导出 WAV 到本机工作区。

仓库地址：[github.com/bqtree/dsh-recording-studio](https://github.com/bqtree/dsh-recording-studio)（私有仓库）

## 功能

- **录制**：选择麦克风，开始/停止录音，电平表 + 计时；单段最长 30 分钟。ASMR 模式下关闭浏览器回声消除/降噪/自动增益，请求双声道 48 kHz，优先走 AudioWorklet 无损 float32 PCM 采集（MediaRecorder 只作回退）。
- **导入**：本地音频文件，支持浏览器可解码的格式，上限 512 MB。
- **可缩放多轴时间线**：自绘 Canvas 波形时间线，内置自适应 1/2/5×10ⁿ 时间标尺、dBFS 振幅轴、可选瞬时响度 LUFS 轴（400 ms 窗 / 100 ms 步进，K 加权）、目标响度线、全段缩略总览、横向滚动条和像素级峰值金字塔。支持缩放按钮/滑块、`Ctrl/⌘+滚轮` 以鼠标为锚缩放、`Shift+滚轮` 横向平移、中键拖动平移、总览点击跳转/拖视口/拖边缩放、缩放当前选区、适应全段；播放时自动翻页跟随，手动浏览后点「回到播放头」恢复跟随。
- **本地素材库**：顶栏 `剪辑｜素材库` 切换。素材库页面有左侧导航（全部 / 收藏 / 最近 7 天 / 回收站 + 角色 / 标签筛选）、卡片/列表两种视图、搜索、排序；卡片用导入时生成的摘要峰值直接画波形缩略图；右侧 Inspector 可试听、查看时长/采样率/声道/位深/大小/峰值/LUFS，编辑名称/角色/标签/备注/收藏；支持移入回收站、恢复、彻底删除（内联确认）。素材以 sha256 去重存入 `outputDir/library/blobs/`，索引原子写；可把素材「加载到编辑器 / 替换当前音频 / 追加到末尾」，追加与替换都进撤销栈（单轨阶段）。拖音频文件到素材库页面即可批量导入；不支持的格式逐行报错，已入库文件直接复用。角色会按文件名关键词自动推断（人声/环境/音乐/音效/参考），可手动修改。
- **统一创作工作台（单界面）**：不再有独立的「多轨」「剪辑」「素材库」页面——现在是 CapCut 式一屏：**左侧素材库（导入/搜索/收藏/试听/拖拽）→ 中间多轨时间线（轨道头 + 共享标尺泳道 + 片段 + 走带/导出）→ 右侧 `属性｜录音` 面板**。素材可直接拖到轨道上按落点时间落位，拖到空白区域会新建一条轴；文件拖进左侧素材区即入库；「导入到时间线」Sheet 仍支持批量、拆声道、指定轨/播放头。**调音是录音的子设置**：右侧「录音」标签内先给麦克风与录音控制，下面是「录音与调音设置」——完整 ASMR 预设、均衡、齿音、压缩、混响、延迟、输出/限幅与 LUFS 目标都在这里调好，再开始录音或试听；采集完成后自动入库并在播放头新建人声轴。布局响应式堆叠，右侧面板可折叠。
- **录音容错与中途自动保存**：录音开始前先在 Host 创建 `.recording-draft/` 检查点（创建失败则不允许开始录音）；录制中每约 1 秒把已采音频追加写入本机 `outputDir/.recording-draft/current.bin` 并原子更新 `meta.json`（AudioWorklet 走无损 float32 PCM 追加；MediaRecorder 回退走编码块追加）。右上显示「已自动保存到本机 时间」，自动保存失败会保留待写块并重试；麦克风设备中途断开、MediaRecorder 报错或达到 30 分钟上限会自动停止并保存已录内容。面板重新打开时如发现未完成检查点，会显示「发现未完成录音」，可一键恢复为素材并加入新轨道，或丢弃草稿；正常上传入库成功后自动清理检查点，上传失败则保留检查点可恢复。
- **录音服务预检**：打开录音面板先检查 Host 检查点接口，`checking / ready / missing / error` 状态明确；未就绪时「开始录音」保持禁用并提示重载/重启插件，可点「重新检查」，不会先申请麦克风再报「接口不存在」。Host `/health` 附带 `apiRevision: 2` 与 `recording-draft-v1` 能力标记，便于发现客户端热更新但 Host 仍是旧版本的状态不同步。
- **波形剪辑**：拖选、拖选区两端手柄微调、单击定位播放头、裁剪为选区、删除选区、静音选区、淡入/淡出（毫秒）、峰值归一化、LUFS 响度归一化（-18 / -16 / -14 LUFS）、撤销/重做；换文件/重新录音会清空上一份音频的撤销历史。
- **键盘操作**：聚焦波形后，方向键按可见窗口约 1% 自适应步进（1 ms–1 s），`Alt` + 方向键固定 1 ms 微调（保留选区），`Shift` + 方向键从锚点扩展选区，`Home`/`End` 到首尾，`+`/`-` 缩放，`0` 适应全段。
- **效果与调音**：低切、三段均衡（低 220 Hz / 中 1 kHz / 高 6.5 kHz）、齿音均衡（7.5 kHz）、压缩器（阈值 / 压缩比）、混响（衰减 / 混响量）、延迟（时间 / 反馈 / 延迟量）、输出增益、限幅；预设：原声 / ASMR 近耳（默认）/ 耳语贴耳 / 极简干声 / 触发细节 / 暖声 / 人声清晰 / 播客净化；先点调音卡右上角的播放，再拖动滑块实时试听。
- **导出**：离线渲染同一效果链并导出 24-bit 或 16-bit PCM WAV；可保存到本机目录，或直接浏览器下载；最近保存列表支持载入和下载；修改后显示“已修改，未导出”。
- **草稿恢复**：编辑后的干声会在 1.5 秒防抖后自动保存为草稿；下次打开面板时若存在未导出的草稿，可一键恢复或忽略（不保存调音参数）。
- **ASMR 调音配方**：预设的调研来源与推荐工作流见 [docs/ASMR-RECIPES.md](docs/ASMR-RECIPES.md)。
- **本地优先**：录音和渲染都在浏览器完成；Host 只负责把 WAV 写到本机目录。

## 界面预览

![多轴时间线：dBFS 波形轴与 LUFS 瞬时响度轴共用时间轴](docs/assets/timeline-editor.png)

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

- Host：`index.js` 注册 `/recording-studio` 的 webServer 前缀路由（health / recordings / file / save / draft / library / trash / tags / stats / project draft 后续），把 WAV 与草稿原子写入 `outputDir`；`src/host/library.js` 管理素材库索引、`blobs/<sha256>.<ext>`、去重、回收站、引用保护与 Range 音频读取。
- Client：React（宿主模块表提供）+ 自绘 Canvas 单轨时间线（`TimelineEditor.jsx`）+ 多轨工作台（`MultiTrackWorkspace.jsx`、`ImportSheet.jsx`、`WorkspaceTabs.jsx`、`WaveThumb.jsx`）+ 素材库工作区（`LibraryWorkspace.jsx`）与 `library-client.js` + 原生 Web Audio 效果链（实时试听与 `OfflineAudioContext` 离线导出）。WaveSurfer 已移除。
- 共享：`src/shared/` 的 PCM 剪辑/拼接（`concatPcm`）、WAV 编码与头部解析（`readWavInfo`）、效果参数、视口/刻度/时间线几何（`timeline.js`）、多分辨率峰值查询与缩略摘要（`peaks.js` / `summarizePeaks`）、瞬时响度包络（`loudness.js`）、素材元数据/补丁/筛选/统计（`library-model.js`）、多轨工程模型（`project-model.js`）与混音（`mixdown.js`），纯函数可在 Node 里跑单测。
- 客户端包由 `esbuild` 打包进 `lib/client.js`（单一 lazy factory，`react` 保持 external）。

## 开发

```powershell
npm ci
npm run build        # 生成 lib/client.js
npm test             # 127 项单测 + 集成测试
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
- [docs/MULTI-TRACK-LIBRARY.md](docs/MULTI-TRACK-LIBRARY.md) — 多音频 / 分轴导入 / 素材库与先进 UI 设计稿

## 已知边界

- **多轨是 MVP（B 阶段核心）**：已实现多轨工程模型、轨道头、共享时间线、分轴 ImportSheet、片段拖动/拆分/删除、M/S/增益/声像/参考轨导出开关、纯函数混音、母带效果链试听/导出。每轨独立效果、鼓点式录音叠录、Project v2 草稿自动保存/恢复、跨轨拖拽（用 Inspector 改所属轨道替代）、拖入 OS 文件到多轨时间线、素材库多选/媒体抽屉与 usage 计数接线仍属后续阶段。单轨 `剪辑` 与素材库保持原有能力。
- 多轨预览/导出采用离线 bounce 混音（每次播放从共享解码缓存取 PCM、`mixProjectToPcm` 纯函数混音后用 `StudioEngine` 播放；导出走同一 mixdown + `renderProcessedPcm` + LUFS 对齐），长素材首次播放/每次编辑后重新播放会有 bounce 延迟；分块/Worker 优化在后续阶段。
- 素材库 A 阶段已实现；Host 的 `usageProvider` 引用保护已具备，当前多轨工程尚未接入持久化项目草稿，卡片使用数仍为 0。
- 录制来源为麦克风输入；系统声音采集未包含。
- 效果是 Web Audio 原生节点（非 VST/AU），未包含变调/变速。
- 只导出 WAV（24-bit / 16-bit PCM）；MP3/M4A 导出未包含。
- 音效素材库、频谱级降噪、动态齿音检测、多段压缩、噪声门未包含；齿音控制是静态 7.5 kHz 峰值均衡。
- 长音频性能：已去掉每次 PCM 变化时的整段 WaveSurfer 重编码/重解码，峰值金字塔按视口查询；但峰值金字塔和可选的响度包络仍在主线程同步计算，音频资源尚未分块，录音中的实时波形/Worker 计算/增量重绘属于后续 M4。建议当前版本先按分钟级素材使用，30 分钟素材的首次打开与响度轴计算需要目标机压测。
- 触摸端目前支持拖动选择/点击定位/总览拖拽，双指捏合缩放和移动端底部 Transport 尚未实现；鼠标/触控板的缩放与平移已覆盖。
- 草稿只保留一份当前干声，不保存调音参数、撤销历史和多版本；重新录音 / 载入文件会覆盖草稿。
- 依赖 Chromium/Electron 的 Web Audio / MediaRecorder / getUserMedia / OfflineAudioContext；首次录音需授权麦克风。
- 历史记录按内存控制（上限 300 MB / 30 步）；长录音的早期撤销步骤可能被释放。30 分钟整段 PCM 与离线渲染比较占内存，长录建议分段并尽早导出。

## License

MIT
