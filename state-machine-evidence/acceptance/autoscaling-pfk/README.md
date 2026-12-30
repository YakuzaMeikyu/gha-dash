# autoscaling-pfk — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`autoscaling-pfk`
- 标题：Runner 池自动扩缩容控制面（含 PFK 接入）验收状态机
- 定义：`state-machine-evidence/acceptance/autoscaling-pfk/acceptance.yaml`（`sha256: 3581ab1a0c38b6e9c1fc67a56506dbddfe8e582badc696159daceb193ebf5404`，15866 bytes）
- 证据记录：`state-machine-evidence/acceptance/autoscaling-pfk/evidence.json`
- 基线提交：`047fcd69d88d85a85f0cab85a0b06a00115d1da8`
- 改动提交：`ceb704f77eb3cc53735576a55ddf0d2f3b73a9d6`
- 绘制方式：由 subagent 直接读取最终源码（`src/services/autoscaler.ts`、`src/services/jobs.ts`、`src/state.ts`）、测试（`autoscaler.test.ts`、`autoscaler-state.test.ts`、`jobs.test.ts`、`routes-local.test.ts`、`scripts/verify-autoscaling.mjs`）与 diff 后编写定义，运行 `npx pfk state-machine validate` 与 `npx pfk state-machine render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID                   | 状态 / 迁移 | 场景                                                                                       | 附件                                                                                                                                                                                                                            | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| ------------------------- | ----------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `reconcile-policy`        | 8 / 37      | 每周期池策略决策：禁用、门禁跳过、保持现状、扩容、冷却等待、缩容、清理离线、命令或周期失败 | [reconcile-policy.png](https://github.com/user-attachments/assets/9648bc74-045c-4b2a-bacd-fd6cd3902ba7) · [reconcile-policy.svg](https://github.com/user-attachments/assets/3ccd9349-5e90-4486-a68c-0815b7c3b438)               | PNG 7580×3822 · SVG 3790×1911 | PNG 1477258 · SVG 48767 | PNG `b3ee49a9b583a1caea7d5ee71c0b614d958bc5caa6a077828ef975c9d59d149d` · SVG `6c1dcf7327ab0d127a4da19661ec7c81224e01e0dd3027ec0ca0c789bfa838a3` |
| `scale-command-lifecycle` | 9 / 15      | scale 命令生命周期：spawn、running、成功、失败、超时、输出上限、冷却中、错误已记录         | [scale-command-lifecycle.png](https://github.com/user-attachments/assets/80f0e6a9-8c55-48aa-b5ee-6834b49e5b76) · [scale-command-lifecycle.svg](https://github.com/user-attachments/assets/bc1ddfd4-8370-472a-b7b2-b0645a6fccf7) | PNG 3410×3712 · SVG 1705×1856 | PNG 754197 · SVG 27666  | PNG `11885573e242589b5df638c3605fb03f5afcf4c0e6a8f4c823e21b5591a5e637` · SVG `f512b3a229c04601fe38cabd4570a6ad0aaed37c89fa6fe160b1baa704c300dc` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 定义覆盖 `planPoolScale` 的禁用、目标钳制、在线容量比较、idle timeout、冷却与离线清理分支，`runScaleCommand` 的子进程生命周期、60 秒超时、65536 字节输出上限与失败处理，以及 `reconcileAutoscaling` 的并发去重、rate limit floor、队列/runner 获取失败和冷却回写。
- 重复渲染可复现 `evidence.json` 中的哈希；当前 PNG/SVG 与 HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略。
