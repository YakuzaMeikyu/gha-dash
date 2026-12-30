# scale-pool — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`scale-pool`
- 标题：内置 Docker Socket 扩缩容脚本（bundled scale-pool）验收状态机
- 定义：`state-machine-evidence/acceptance/scale-pool/acceptance.yaml`（`sha256: 22109f7b4199876005cbcf59cf754195d471ac570e445508aa929919409dc8fa`，14710 bytes）
- 证据记录：`state-machine-evidence/acceptance/scale-pool/evidence.json`
- 基线提交：`3e21bb389d7b5008f4f6dc82a97e40da46556458`
- 改动提交：`5a29d1c042cbbeb4170052f8d6a9c4266d4569a1`
- 绘制方式：由 subagent 直接读取最终源码（`src/scale-pool.ts`、`src/services/scalePool.ts`）、测试（`src/services/__tests__/scalePool.test.ts`、`scripts/verify-autoscaling.mjs`）与 diff 后编写定义，运行 `npx pfk state-machine validate` 与 `npx pfk state-machine render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID              | 状态 / 迁移 | 场景                                                                                                       | 附件                                                                                                                                                                                                                  | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| -------------------- | ----------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `scale-reconcile`    | 9 / 24      | 调和流程：解析配置 → 读取 GitHub/Docker → 匹配容器 → hold / scale-up / scale-down / prune / 失败           | [scale-reconcile.png](https://github.com/user-attachments/assets/5ab84375-f335-4801-8295-b7dfea18f007) · [scale-reconcile.svg](https://github.com/user-attachments/assets/7ec0d1fd-d606-41f2-84b3-547ab247f3c3)       | PNG 7200×4110 · SVG 3600×2055 | PNG 1351626 · SVG 40470 | PNG `9fa4d52849aca03d7a0ecc97d95c0e8830456524f38bf30297b4bbe58acb3e2c` · SVG `942c7da4945da1f432c85658f64cc22b8a19518cdd6c4096e43a94168bacc086` |
| `scale-up-container` | 8 / 12      | 单个新 runner 容器创建生命周期：准备名称/环境 → create → 404 拉取镜像 → 重试一次 → start → 成功 / 清理失败 | [scale-up-container.png](https://github.com/user-attachments/assets/c2bd7555-9cda-46ed-af06-fbd2f82c49ed) · [scale-up-container.svg](https://github.com/user-attachments/assets/1f12b244-bb09-4794-8380-f96173908ce0) | PNG 2698×5354 · SVG 1349×2677 | PNG 847120 · SVG 25947  | PNG `5bb7e2fd2871ac7d6aff234de5f051123cf2d0dcba9ca6f617849309ebc05a11` · SVG `869052982cfa2a103b39a47671387f3e5ab3af54109a47ababde35a645c926f3` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 定义覆盖 `reconcilePoolScale` 的配置与调用协议解析、GitHub runners 与本地容器拉取、池成员筛选与容器认领、`hold` / `prune` / `scale-down` / `scale-up` 各分支及失败退出，以及单容器 `create` → `pull` → 重试 → `start` 与失败清理生命周期。
- 重复渲染可复现 `evidence.json` 中的哈希；当前 PNG/SVG 与 HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略。
