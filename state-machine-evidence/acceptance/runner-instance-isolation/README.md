# runner-instance-isolation — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`runner-instance-isolation`
- 标题：自动扩容跨机器共享 runner 计数隔离验收状态机
- 定义：`state-machine-evidence/acceptance/runner-instance-isolation/acceptance.yaml`（`sha256: e60272568af1f92f2674220f429568b92d1f2bac8062afc42aab52981cd67926`，15609 bytes）
- 证据记录：`state-machine-evidence/acceptance/runner-instance-isolation/evidence.json`
- 基线提交：`fa7fe37`
- 改动提交：`5f5a798`
- 绘制方式：由 subagent 直接读取最终源码（`src/services/autoscaler.ts`、`src/state.ts`、`src/services/scalePool.ts`、`src/types.ts`、`src/services/config.ts`）、测试（`src/services/__tests__/autoscaler.test.ts`、`autoscaler-state.test.ts`、`scalePool.test.ts`、`types.test.ts`、`config.test.ts`、`scripts/verify-autoscaling.mjs`）与 `git diff fa7fe37..5f5a798` 后编写定义，运行 `npx pfk state-machine validate` 与 `npx pfk state-machine render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID                    | 状态 / 迁移 | 场景                                                                                                                                                                                                                                                                | 附件                       | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| -------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `panel-instance-autoscale` | 13 / 18     | 面板自动扩容：读取或生成机器实例 ID、拉取 runner 与队列快照、按 `gha-dash-instance-<id>` 过滤容量、`hold` / `scale-up` / `scale-down` / `prune` 计划、scale command 实例环境变量注入、成功冷却与失败重试                                                                       | 待 PR 附件上传后补充       | PNG 4250×4484 · SVG 2125×2242 | PNG 1017806 · SVG 33382 | PNG `f1828a243aeb4ba28b4328d54d9d4b4b598808536df137c18658c3de930b69ec` · SVG `53c73f8656dca0a4b573173a0a5391d015b0cf64b6ebed42e3b350f8773aadc3` |
| `scale-pool-isolation`     | 12 / 22     | 内置 scale-pool 实例隔离：读取 GitHub runners 与本地容器、池容器匹配、把无实例 label 的本地旧 runner 通过 `addLabels` 认领、own 集合过滤、`hold` / `prune` / `scale-down` / `scale-up` 各分支，忽略且不删除其他机器的 runner 与容器                                                | 待 PR 附件上传后补充       | PNG 4984×5702 · SVG 2492×2851 | PNG 1297928 · SVG 38178 | PNG `28496dd1c0f286526d325a92090f77fa2e7de70027dd7044923c30907f7ea7a0` · SVG `42bc6d47b2c3a59c81ac6d0b550597612026762b490a4bd3f40121c6510d0396` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 定义覆盖最终实现：`readConfig` / `initAppState` 的实例 ID 读取、环境变量覆盖与持久化，`planPoolScale` 与 `reconcileAutoscaling` 的按实例计数、计划分支、runner/队列/额度不可用时的 `hold`、scale command 实例环境变量、成功冷却与失败重试；以及 `resolveScalePoolSettings` 的实例 label 注入、`reconcilePoolScale` 的本地旧 runner 认领、own runner 与容器过滤、保活与缩扩容分支和失败退出。
- `panel-instance-autoscale` 由定时周期循环驱动，没有终态；`scale-pool-isolation` 的终态为成功输出 `done` 与失败退出 `failed`。
- 每张图的 SHA-256、bytes 与尺寸均取自 `evidence.json`，未手工填写；重复渲染可复现同一哈希。
- 当前 PNG / SVG / HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略，PR 附件上传后把上表附件列替换为实际链接。
