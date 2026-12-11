# 08:00 坐姿手部追踪 VR 演示

本轮实现原病房中的「08:00 坠床」与按铃安全分支，复用本地病房、家具、角色、道具、灯光与音频。VR 在死亡结算或进入 10:00 时自动结束，回到原页面操作重试或继续剧情。

**未经真机验证。** PICO 4 Ultra 浏览器的手部数据到达、端到端追踪延迟、实际帧率均待真机确认。桌面软件检查与模拟 XR 结果见下方验收记录。

## 启动与入口

推荐 Node 22.12+。本地验证版本为 Three.js 0.187.0 与 Vite 8.4.2。

```powershell
npm install
npm run dev -- --host 127.0.0.1
```

在浏览器打开 `http://localhost:5173/?xrdebug=1`，点原开场按钮进入 08:00，再点「进入 VR」。仅在支持 immersive-vr 且 08:00 空闲状态显示入口。设备退出、拒绝权限与会话初始化失败均可回到页面重试。

会话申请使用 `requestSession('immersive-vr', { optionalFeatures: ['hand-tracking', 'local-floor'] })`。先用 local 保障初始化，再尝试 local-floor。首个有效 pose 校准初始水平朝向，每帧把双眼中心固定在原 `PLAYER.position`。头部旋转和双眼间距保留，头与手共用相同世界变换。参考空间重置后重新校准水平朝向。

PICO 通过 USB 调试连接电脑后，可以使用设备 localhost 获取安全上下文。

```powershell
adb devices -l
adb reverse tcp:5173 tcp:5173
```

随后在头显浏览器打开 `http://localhost:5173/?xrdebug=1`。使用局域网地址时须提供头显信任的 HTTPS。诊断面板中的 `secure` 应为 true。

## 操作规则

- 左右手各渲染 25 个关节球与 24 段胶囊，使用实例化绘制。追踪丢失后立即禁用该手判定，视觉在约 0.15 秒内淡出，恢复时淡入。
- 同一只手的同一食指尖或中指尖连续 8 个有效 XR 帧进入水杯中心 0.12 米内，触发原 `startFall()`。离开范围、丢追踪、输入源移除均清除连续计数。
- 拇指尖与食指尖距离小于 0.02 米，且两者中点位于呼叫铃中心 0.15 米内，触发原 `pressBell()`。冷却为全局 0.3 秒，同时满足两种判定时按铃优先。
- 两种操作均由原 08:00 idle 状态门控。坠床状态、音效、闭眼和死亡计时复用原实现，XR 渲染机位持续保持坐姿锚定。
- 进入 XR 时隐藏原第一人称幼童手并隔离平面指针输入，退出后恢复原手显隐、相机和当前剧情允许的输入状态。
- 头部相对初始水平朝向超出原 yaw / pitch 范围时，双眼出现径向暗角，回到范围内即清除。

## 改动文件

| 文件 | 作用 |
| --- | --- |
| `src/xr/runtime.js` | 管理会话、参考空间回退、手部更新、剧情挂接、自动退出与失败恢复 |
| `src/xr/seatedRig.js` | 校准水平朝向，固定双眼中心，统一头手坐标并恢复桌面相机 |
| `src/xr/hands.js` | 从 XRHand 读取关节，实例化球与胶囊，处理追踪有效性及淡入淡出 |
| `src/xr/gestures.js` | 实现连续 8 帧接近与按铃捏合两项判定及冷却 |
| `src/xr/vignette.js` | 用普通场景 mesh 与局部 shader 实现逐眼径向暗角 |
| `src/xr/diagnostics.js` | 显示桌面与头显内诊断、有效关节数、wrist 世界坐标及失败原因 |
| `src/main.js` | 挂接 XR 入口、每帧更新和渲染计时 |
| `src/core/engine.js` | 移出旧会话和手柄入口，使会话由 XR 模块统一管理，并修正相机注释 |
| `src/core/input.js` | 增加独立 XR 输入隔离开关，保留剧情对 enabled 的控制 |
| `src/game/loop.js` | 暴露受原状态门控的两项 08:00 动作 |
| `assets/xr/hand/.gitkeep` | 保留手部资产空目录 |
| `tools/xr-check.mjs` | 检查手势阈值、追踪丢失、坐姿坐标、暗角与淡出回归 |
| `tools/xr-browser-check.mjs` | 通过真实页面入口和模拟 XR 数据回归桌面流程、双眼渲染、手势与失败恢复 |
| `tools/prod-check.mjs` | 支持测试浏览器路径和诊断 URL，发现错误或外部请求时返回失败 |
| `VR_HANDOFF.md` | 记录启动、实现边界、验收与真机验证方法 |

## 真机三项检查

完成 USB 连接、开启系统手部追踪、网页加载与进入 08:00 后开始计时。每项均可在约 30 秒内给出通过或失败结论。

1. **数据与锚定**。进入 VR 后伸出双手，诊断应显示「手部追踪正常」以及左右手有效关节数，wrist 世界坐标随手移动。轻微平移头部时病床与眼高保持锚定。若停在「没有 hand 输入源」或「等待有效关节 pose」，本项失败并记录面板内容、PICO 系统版本与浏览器版本。
2. **丢追踪与颈椎暗角**。把一只手移出追踪范围再放回，应看到整手淡出、恢复淡入。左右转头超过 105° 后边缘变暗，回正消失。画面持续显示，丢追踪期间操作计数清零。
3. **两条剧情路径**。食指或中指靠近水杯，触发坠床并返回页面死亡卡。点重试，再进入 VR，在呼叫铃旁捏合，触发铃声与护栏升起，随后退出 XR 并进入原 10:00。观察手与视觉反馈的跟随，记录明显延迟与卡顿。

诊断同时提供输入源数量、hand 是否为空、关节数量、wrist 世界坐标、会话状态、参考空间和上一帧 CPU render 提交耗时。`frame` 为回调间隔，CPU 提交耗时与帧间隔用于现场定位卡顿。端到端追踪延迟与 GPU 时间需要真机专门测量。

## 本地素材与构建

运行时使用 `public/models/` 下 15 个原 GLB。models-assets 分支额外带有 mom 与 toddler_hand_r 的两个 draft 文件，本地演示仅保留指定的 15 个运行时文件。GLB 持续受原 .gitignore 忽略。

素材通过 `git archive` 从 models-assets 导出到工作区，避免把 GLB 加入索引。已有 `dist/` 受 Git 跟踪，本轮构建使用独立输出目录。

```powershell
npx vite build --outDir ../../outputs/vr-demo --emptyOutDir
npx vite preview --outDir ../../outputs/vr-demo --host 127.0.0.1
```

`outputs/vr-demo/` 为本次演示构建，已携带本地模型与其他 public 资源。带走演示时完整复制该目录，通过本地 HTTP 服务或 HTTPS 服务访问。

## 验收记录

| 项目 | 实际结果 |
| --- | --- |
| 独立生产构建 | Vite 构建成功，输出到 `outputs/vr-demo/` |
| `node tools/xr-check.mjs` | 通过连续 8 帧、手指独立计数、0.3 秒冷却、丢追踪清零、坐姿坐标、暗角与淡入淡出检查 |
| 桌面 Chrome 流程 | 通过实际鼠标拖拽与点击完成开场、够杯坠床、重试、按铃、进入 10:00 |
| 模拟 XR 会话 | 通过真实 VR 按钮与 Three.js XR 动画循环，覆盖请求拒绝、兼容初始化失败、图层初始化失败、local-floor 回退、无 hand、无关节 pose、左右手 25 关节、丢追踪恢复、机位锚定、暗角、坠床与按铃退出 |
| 生产普通 URL 自检 | consoleErrors 为 0，externalRequests 为 0，54 次请求均属于本地页面资源或 blob |
| 生产 `?xrdebug=1` 自检 | consoleErrors 为 0，externalRequests 为 0，诊断页面正常显示 |
| Git 差异核对 | storyData、音频、资源加载策略、依赖文件及已有 dist 的差异为空，索引中 GLB 数量为 0 |

检查使用独立下载的 Chrome for Testing 159.0.8154.59 与软件渲染器。模拟 XR 截图中的回调间隔属于该测试环境，设备帧率需在 PICO 上测量。

原文件新增行比例相对于起始提交 `9c66733` 计算。

| 原文件 | 原行数 | 新增行数 | 新增比例 |
| --- | --- | --- | --- |
| `src/core/engine.js` | 243 | 2 | 0.82% |
| `src/core/input.js` | 213 | 11 | 5.16% |
| `src/game/loop.js` | 1059 | 9 | 0.85% |
| `src/main.js` | 110 | 7 | 6.36% |
| `tools/prod-check.mjs` | 41 | 6 | 14.63% |

开发服务器运行时可重复执行浏览器回归。`CHROME_PATH` 指向本机 Chrome 可执行文件，缺省路径为原验收脚本使用的安装位置，回归截图与报告默认输出到受忽略的 `shots/`。

```powershell
node tools/xr-check.mjs
node tools/xr-browser-check.mjs
```

生产预览运行时执行以下检查。

```powershell
$env:BASE_URL = 'http://127.0.0.1:4173'
node tools/prod-check.mjs
$env:CHECK_PATH = '/?xrdebug=1'
node tools/prod-check.mjs
```

交付目录附有两份生产自检 JSON、浏览器回归 JSON、桌面诊断截图与模拟双眼手部截图。源码压缩包附带 15 个本地模型，演示压缩包为完整生产构建。

## 范围与交付决定

本轮采用「死亡或进入 10:00 自动退出 XR」的单场演示流程，重试由原页面按钮完成。XR 入口在原开场结束后开放。手势在同一帧同时满足时按铃优先，呼叫铃距离采用捏合中点。

当前机器通过 ADB 检查未发现连接设备。真机的手部数据、延迟与帧率属于待验证项。桌面模拟提供功能与异常恢复证据，设备兼容结论以头显实测为准。

所有提交位于 `feat/xr-hand-0800`。本地 Git 未配置作者身份，本轮提交使用 Codex 作者身份，未修改全局 Git 身份配置。
