# autoscaling-pfk — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`autoscaling-pfk`
- 标题：Runner 池自动扩缩容控制面（含 PFK 接入）验收状态机
- 定义：`state-machine-evidence/acceptance/autoscaling-pfk/acceptance.yaml`（`sha256: ce84c214064338cbaa80a0cb2ae86718cfb2bc083908f1747f0f5420148cf6b3`，15898 bytes）
- 证据记录：`state-machine-evidence/acceptance/autoscaling-pfk/evidence.json`
- 基线提交：`5baa4ae95fccd8d6b0f40e566636978a505d359e`
- 改动提交：`924edf4294db7228767e534f0cec79d4709a6b96`
- 绘制方式：由 subagent 直接读取最终源码（`src/services/autoscaler.ts`、`src/services/jobs.ts`、`src/state.ts`）、测试（`autoscaler.test.ts`、`autoscaler-state.test.ts`、`jobs.test.ts`、`routes-local.test.ts`、`scripts/verify-autoscaling.mjs`）与 diff 后编写定义，运行 `npx pfk state-machine validate` 与 `npx pfk state-machine render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID                   | 状态 / 迁移 | 场景                                                                                       | 附件                                                                                                                                                                                                                            | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| ------------------------- | ----------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `reconcile-policy`        | 8 / 37      | 每周期池策略决策：禁用、门禁跳过、保持现状、扩容、冷却等待、缩容、清理离线、命令或周期失败 | [reconcile-policy.png](https://github.com/user-attachments/assets/44fe71d8-11e9-45c7-a897-b8535f7752e3) · [reconcile-policy.svg](https://github.com/user-attachments/assets/cf6e1698-975f-4e6d-908e-e6c631fea6f1)               | PNG 7580×3822 · SVG 3790×1911 | PNG 1477437 · SVG 48767 | PNG `c618de2b68304d67f103c078e4b6319e3662906045bd42bc14db6ae2e3215b2b` · SVG `afa4474b83bfa93918ab6c1e724e98c52ed22dc0ca1261009133bef885db5205` |
| `scale-command-lifecycle` | 9 / 15      | scale 命令生命周期：spawn、running、成功、失败、超时、输出上限、冷却中、错误已记录         | [scale-command-lifecycle.png](https://github.com/user-attachments/assets/29c6a7c8-37e9-49bf-b28b-e3ff280af270) · [scale-command-lifecycle.svg](https://github.com/user-attachments/assets/c6730587-0107-4c9b-979c-e1262d7c8862) | PNG 3410×3712 · SVG 1705×1856 | PNG 758095 · SVG 27698  | PNG `92cd20ca4ed577abbc2ab91776e6a01b64e44344aad99484e4b1a690c772d99f` · SVG `4dcd4ad9d6690a2975abd68953da9e1d14dff76959b830690a5e71f4094c236d` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 定义覆盖 `planPoolScale` 的禁用、目标钳制、在线容量比较、idle timeout、冷却与离线清理分支，`runScaleCommand` 的子进程生命周期（`spawn(command, { shell: true })`）、60 秒超时、65536 字节输出上限与失败处理，以及 `reconcileAutoscaling` 的并发去重、rate limit floor、队列/runner 获取失败和冷却回写。
- 重复渲染可复现 `evidence.json` 中的哈希；当前 PNG/SVG 与 HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略。
