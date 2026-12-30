# runner-instance-isolation — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`runner-instance-isolation`
- 标题：自动扩容跨机器共享 runner 计数隔离验收状态机
- 定义：`state-machine-evidence/acceptance/runner-instance-isolation/acceptance.yaml`（`sha256: d369465833ef082c78fd0c1a5f79463500a00346bbc36b5babc1c611228d2146`，15639 bytes）
- 证据记录：`state-machine-evidence/acceptance/runner-instance-isolation/evidence.json`
- 基线提交：`fa7fe37`
- 改动提交：`5f5a798`
- 绘制方式：由 subagent 直接读取最终源码（`src/services/autoscaler.ts`、`src/state.ts`、`src/services/scalePool.ts`、`src/types.ts`、`src/services/config.ts`）、测试（`src/services/__tests__/autoscaler.test.ts`、`autoscaler-state.test.ts`、`scalePool.test.ts`、`types.test.ts`、`config.test.ts`、`scripts/verify-autoscaling.mjs`）与 `git diff fa7fe37..5f5a798` 后编写定义，运行 `npx pfk state-machine validate` 与 `npx pfk state-machine render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID                    | 状态 / 迁移 | 场景                                                                                                                                                                                                                                | 附件                                                                                                                                                                                                                              | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| -------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `panel-instance-autoscale` | 13 / 18     | 面板自动扩容：读取或生成机器实例 ID、拉取 runner 与队列快照、按 `gha-dash-instance-<id>` 过滤容量、`hold` / `scale-up` / `scale-down` / `prune` 计划、scale command 实例环境变量注入、成功冷却与失败重试                            | [panel-instance-autoscale.png](https://github.com/user-attachments/assets/dbdc37ce-8960-4c29-ac80-67d08656161c) · [panel-instance-autoscale.svg](https://github.com/user-attachments/assets/758bbfa4-1b04-4502-9a9c-811c44d2e824) | PNG 4250×4516 · SVG 2125×2258 | PNG 1030339 · SVG 33431 | PNG `8e5cce20f98925a798448bbd3fb4f06ba94751845907f23b4892f6a2a53a7498` · SVG `c44f10af70ddc225e51fd82cd4fde3ea6e74661b01835d263089725db6256324` |
| `scale-pool-isolation`     | 12 / 22     | 内置 scale-pool 实例隔离：读取 GitHub runners 与本地容器、池容器匹配、把无实例 label 的本地旧 runner 通过 `addLabels` 认领、own 集合过滤、`hold` / `prune` / `scale-down` / `scale-up` 各分支，忽略且不删除其他机器的 runner 与容器 | [scale-pool-isolation.png](https://github.com/user-attachments/assets/82487a32-f7be-4bb8-bcc0-25c03d8b9b19) · [scale-pool-isolation.svg](https://github.com/user-attachments/assets/8940293e-8a28-437d-9504-1dd103ac9a3c)         | PNG 4984×5702 · SVG 2492×2851 | PNG 1297845 · SVG 38178 | PNG `e143402adc5dd47df3f3ba617757a89ca8d35d8cae751e3f1543b55e20319410` · SVG `c3cda0c53f21924d783c46b40cf8412d32de8c5d0bd7d07eae1ae161b0434292` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 定义覆盖最终实现：`readConfig` / `initAppState` 的实例 ID 读取、环境变量覆盖与持久化，`planPoolScale` 与 `reconcileAutoscaling` 的按实例计数、计划分支、runner/队列/额度不可用时的 `hold`、scale command 实例环境变量、成功冷却与失败重试；以及 `resolveScalePoolSettings` 的实例 label 注入、`reconcilePoolScale` 的本地旧 runner 认领、own runner 与容器过滤、保活与缩扩容分支和失败退出。
- `panel-instance-autoscale` 由定时周期循环驱动，没有终态；`scale-pool-isolation` 的终态为成功输出 `done` 与失败退出 `failed`。
- 每张图的 SHA-256、bytes 与尺寸均取自 `evidence.json`，未手工填写；重复渲染可复现同一哈希。
- 当前 PNG / SVG / HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略，图片通过 PR #10 附件提供。
