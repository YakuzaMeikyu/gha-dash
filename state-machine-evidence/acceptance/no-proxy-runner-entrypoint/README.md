# no-proxy-runner-entrypoint — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`no-proxy-runner-entrypoint`
- 标题：无代理 runner 入口：DoH 解析与 hosts 看门狗 + 可选 Git over SSH 443
- 定义：`state-machine-evidence/acceptance/no-proxy-runner-entrypoint/acceptance.yaml`（`sha256: dc193846e72447c4af3ca67e77f7ab24c0108b2bdb48eef4aed8ba9751d63155`，23797 bytes）
- 证据记录：`state-machine-evidence/acceptance/no-proxy-runner-entrypoint/evidence.json`（`sha256: 80541dea45fd0dccf0ac5fba65abfb59eef8ef60a103e59932cf20cab090c574`，4019 bytes）
- 基线提交：`f7a8092b557ba12585ba471de7efdd8626574f50`
- 改动提交：`a5e05f3ec44292c5e20391544e8a1ac9b5303ae3`
- 绘制方式：由 subagent 直接读取最终源码（`scripts/runner-no-proxy-entrypoint.sh`）、测试（`scripts/runner-no-proxy-entrypoint.test.mjs`）、`git diff f7a8092..a5e05f3` 与 `docs/AUTOSCALING.md` 的 Proxy-less environments 章节后编写定义，运行 `npm run state-machine -- validate` 与 `npm run state-machine -- render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID           | 状态 / 迁移 | 场景                                                                                        | 附件                                                                                                                                                                            | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| ----------------- | ----------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `hosts-refresh`   | 13 / 23     | DoH 解析与 hosts 写回：固定 IP 复用 → 候选探测 → 失败回退 → 原标记行替换与原地覆盖          | [PNG](https://github.com/user-attachments/assets/c849441d-0b89-43c9-bc18-f95e4e629096) / [SVG](https://github.com/user-attachments/assets/536cd446-794a-4b9c-aa1b-b3233e69f83f) | PNG 4864×5634 · SVG 2432×2817 | PNG 1245647 · SVG 37630 | PNG `43f79febc4d5976e2b73f0081a80d4cdf7b9756ebeefcfe0189e067e7106d1e3` · SVG `49160b4d1c5b628264a7c861dc6e8947adf6521b9d50eb022c40e0451cd852d5` |
| `ssh-over-443`    | 11 / 16     | SSH over 443 配置：ssh drop-in、gitconfig insteadOf/safe.directory、ssh-keyscan 一次、chown | [PNG](https://github.com/user-attachments/assets/f7970f1d-a735-48c7-8b32-03242e88e515) / [SVG](https://github.com/user-attachments/assets/59f3d399-4658-42c9-aef3-4b6183c3b705) | PNG 3154×5740 · SVG 1577×2870 | PNG 975495 · SVG 29679  | PNG `f8b356d90a699eeed7b32b143ff59eab5317fd018f671daadbe9d53f2539308f` · SVG `b0340a35291fbb7314ac0b5f0f5d1f330e8d9416fa40e0176dd645cff96b42d9` |
| `entrypoint-flow` | 13 / 19     | 入口主流程：--once 退出、刷新/SSH 失败日志、看门狗条件与循环、exec 包装命令                 | [PNG](https://github.com/user-attachments/assets/94d06be0-b34e-4b27-9f82-b501995f82fb) / [SVG](https://github.com/user-attachments/assets/9407b0dd-2dec-4938-9c9f-a6fcba1b5544) | PNG 2532×6966 · SVG 1266×3483 | PNG 999105 · SVG 32130  | PNG `8b6a3ba1395d4d8e082fe45c8ab5194a82c0f07126316187397dfe937378b3c6` · SVG `e5d6b91785917e1ea37d0cb0f2cb662f0cc58048dae12d10c2bea21db6dd69ca` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 覆盖 issue #11 的无代理 runner 入口：DoH 开关与失败、既有固定 IP 可达复用、固定 IP 不可达时 DoH 与 fallback 候选探测、候选全部失败时保留非空原固定 IP 或告警省略主机、非标记行保留与 `cat tmp > hosts` 原地覆盖、watchdog 条件与循环、`--once` 退出、`exec` 包装命令，以及可选 Git over SSH 443 的 ssh drop-in、gitconfig、`ssh-keyscan` 一次性与 chown。
- 失败路径：hosts 刷新或 SSH 配置失败只打印日志并继续；`--once` 时不启动看门狗也不 `exec`；看门狗后台循环失败被忽略并继续重试。
- 重复渲染可复现 `evidence.json` 与图片哈希；当前 PNG/SVG 与 HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略；PR 附件见 [PR #17 验收评论](https://github.com/YakuzaMeikyu/gha-dash/pull/17#issuecomment-8253075248)。
