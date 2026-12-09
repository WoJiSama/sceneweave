# 剩余事项

这里只记录当前未完成工作与待实机验证项。完成后从本页移除，并在 [已完成功能](completed.md) 补一句能力说明。用户独立的 [todo.md](../todo.md) 保留在仓库根目录。

<a id="remaining"></a>
## 外部软件与真实环境验收项

| 事项 | 剩下要解决什么 |
|---|---|
| 外部 VTT 与回声岛实机导入 | 在真实 Foundry VTT（Universal Battlemap Importer，核对 ARGB 灯色与物件 `objects_line_of_sight`）及真实回声岛 3D 房间中实机导入验证比例、墙门、灯光与玩家视角。 |
| 真实云端/本地大模型联调 | 用真实 OpenAI / Gemini / DeepSeek / Ollama 端点实测长指令与参考图出图质量。 |
| 视觉美术签收 | 由用户审阅并签收 4 套首页示范场景、16 件内置 MIT `.glb` 主角模型与 5 套主题包（含克苏鲁/现代都市/远洋海岛）在 2D/3D 下的最终观感。 |
| 真实移动端设备手势核验 | 目前已在 Chrome 触控模拟下验证 `390×844` / `820×1180` 双指捏合与底部抽屉；后续可在实体 iOS Safari / Android Chrome 平板与手机上核验真实触控手感。 |

<a id="perf-next"></a>
## 后续性能优化方向

| 事项 | 现状与优化目标 |
|---|---|
| 超大场景（2,000+ 物件）3D 实例化合批 | `npm run bench:perf` 实测 500 物件下 2D 约 129 FPS、3D 约 37–39 FPS，2,000 物件下 2D 约 41 FPS、3D 约 12–14 FPS（瓶颈在主题包程序化同类物件逐件生成独立几何体与 Draw Call）。后续可为同品类静态物件引入 `THREE.InstancedMesh` 合批，把 2,000 物件 3D 推向 60 FPS。 |
