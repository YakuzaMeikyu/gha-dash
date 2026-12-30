# autoscaling-pfk — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`autoscaling-pfk`
- 标题：Runner 池自动扩缩容控制面（含 PFK 接入）验收状态机
- 定义：`state-machine-evidence/acceptance/autoscaling-pfk/acceptance.yaml`（`sha256: a847925ad6c6092286dd02e5a86751209ce1677ade4e2a53f7408095e5b79eab`，15866 bytes）
- 证据记录：`state-machine-evidence/acceptance/autoscaling-pfk/evidence.json`
- 基线提交：`5baa4ae95fccd8d6b0f40e566636978a505d359e`
- 改动提交：`53f420be150644f03a51e54857c15e5b518dbb71`
- 绘制方式：由 subagent 直接读取最终源码（`src/services/autoscaler.ts`、`src/services/jobs.ts`、`src/state.ts`）、测试（`autoscaler.test.ts`、`autoscaler-state.test.ts`、`jobs.test.ts`、`routes-local.test.ts`、`scripts/verify-autoscaling.mjs`）与 diff 后编写定义，运行 `npx pfk state-machine validate` 与 `npx pfk state-machine render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID                   | 状态 / 迁移 | 场景                                                                                       | 附件                                                                                                                                                                                                                            | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| ------------------------- | ----------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `reconcile-policy`        | 8 / 37      | 每周期池策略决策：禁用、门禁跳过、保持现状、扩容、冷却等待、缩容、清理离线、命令或周期失败 | [reconcile-policy.png](https://github.com/user-attachments/assets/6c45e237-ffe9-4901-873a-2b0fbe0ddedb) · [reconcile-policy.svg](https://github.com/user-attachments/assets/86aaee98-8220-476b-99a2-b81abd0eb88a)               | PNG 7580×3822 · SVG 3790×1911 | PNG 1477485 · SVG 48767 | PNG `8fe4a832621a7f100d49b92a0d2a9d1f3e7d748de59712bbed5cafa17c7f9fc0` · SVG `d46ad1c8c460e9a164e63be001b980f66b69813f4f13af3efa48b146300ef239` |
| `scale-command-lifecycle` | 9 / 15      | scale 命令生命周期：spawn、running、成功、失败、超时、输出上限、冷却中、错误已记录         | [scale-command-lifecycle.png](https://github.com/user-attachments/assets/d201b45a-84da-4fe4-98b5-f207afab0b59) · [scale-command-lifecycle.svg](https://github.com/user-attachments/assets/e2f4c3d2-7823-4a3a-a938-ca8c7b58014e) | PNG 3410×3712 · SVG 1705×1856 | PNG 754387 · SVG 27666  | PNG `8679076cccb5c79d3b18e8b05dcfa4868c518703591b20ee1f778042be16452a` · SVG `1ad7fef3de009466ac1e352552887d27ad589223acac6c15ad8e7f8b56b4fd69` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 定义覆盖 `planPoolScale` 的禁用、目标钳制、在线容量比较、idle timeout、冷却与离线清理分支，`runScaleCommand` 的子进程生命周期、60 秒超时、65536 字节输出上限与失败处理，以及 `reconcileAutoscaling` 的并发去重、rate limit floor、队列/runner 获取失败和冷却回写。
- 重复渲染可复现 `evidence.json` 中的哈希；当前 PNG/SVG 与 HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略。
