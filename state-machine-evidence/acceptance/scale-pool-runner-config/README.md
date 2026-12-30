# scale-pool-runner-config — 状态机验收证据

- 验收类型：`feature`
- 验收 ID：`scale-pool-runner-config`
- 标题：scale-pool runner 缓存与 Docker 作业配置（runnerWorkdir / hostNetwork / gitMirror）验收状态机
- 定义：`state-machine-evidence/acceptance/scale-pool-runner-config/acceptance.yaml`（`sha256: cfd60741d1266fd62991bcde0e13daacf3572bd402211bb5f12b8681a53de2b7`，23316 bytes）
- 证据记录：`state-machine-evidence/acceptance/scale-pool-runner-config/evidence.json`
- 基线提交：`dcce1c370986dfc9fe9da5270fd209d329107ed2`
- 改动提交：`3d1806e5e3e403e238855518757c65a035af1b27`
- 绘制方式：由 subagent 直接读取最终源码（`src/services/scalePool.ts`）、测试（`src/services/__tests__/scalePool.test.ts`、`scripts/verify-autoscaling.mjs`）与 diff 后编写定义，运行 `npm run state-machine -- validate` 与 `npm run state-machine -- render` 生成；图片与 HTML 不入 git，通过 PR 附件提供。

## 状态机图

| 机器 ID             | 状态 / 迁移 | 场景                                                                                 | 附件                                                                                                                                                                            | 尺寸                          | Bytes                   | SHA-256                                                                                                                                         |
| ------------------- | ----------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `config-parse`      | 8 / 15      | 配置解析：旧字段与未知键 → runnerWorkdir / hostNetwork / gitMirror → pools，失败抛错 | [PNG](https://github.com/user-attachments/assets/1783cd7e-ec90-41e7-b8a3-8f649eccca0f) / [SVG](https://github.com/user-attachments/assets/a3affe5b-c93c-4aa6-8312-170b5cddb75b) | PNG 2868×5052 · SVG 1434×2526 | PNG 930200 · SVG 27832  | PNG `381e8c45cefdad1832893daff2041ad6e559b79eba922725c584ff17bbec2da5` · SVG `876d23557cc67798d19e04030d0bd7d49984dd8be9b663830abdf1cfc86f53c2` |
| `settings-derive`   | 14 / 20     | 环境变量覆盖 → labels / runnerEnv / hostConfig → Binds / NetworkMode / GIT_CONFIG_*  | [PNG](https://github.com/user-attachments/assets/eb65eb67-5cb8-4d18-b514-8e19cb7ea9bf) / [SVG](https://github.com/user-attachments/assets/d9015e36-cb5c-4f64-8a08-b0c19708e696) | PNG 2790×8684 · SVG 1395×4342 | PNG 1399351 · SVG 41005 | PNG `d3b1058071012ca2b624af9f7153f9507a7b4a051d2ade99b8828879ff9bdd03` · SVG `5a934c0b644f7281e1473366c0086b828f87c45fe30bff5d020f881f1766ccad` |
| `container-request` | 12 / 19     | 容器创建：env 渲染 → labels / hostConfig 透传 → create（404 拉镜像重试）→ start      | [PNG](https://github.com/user-attachments/assets/46ba8046-9482-4d1c-a6b4-785541857e8c) / [SVG](https://github.com/user-attachments/assets/e805980d-c3ad-45ae-87dc-2799fc559a58) | PNG 4726×4564 · SVG 2363×2282 | PNG 1146410 · SVG 33637 | PNG `511136f1043191595bec74581fde5a6a05bdb9084ec0dc8a75d2371edd7373b1` · SVG `41d5132647631e36f9e123d5cba031ec4f926050ff11a7058bbbf4ed17457b7a` |

## 说明

- 状态机只作为人类验收材料，不接入站点菜单、路由或配置，也不代表 Agent 自审通过。
- 覆盖 issue #11/#14 的 `runnerWorkdir`、`hostNetwork`、`gitMirror`：配置校验失败与重复/冲突、环境变量覆盖、已有 `GIT_CONFIG_KEY_n` / `GIT_CONFIG_COUNT` 保留、默认行为不变，以及容器创建时 env / hostConfig / labels 的生成与失败清理。
- 重复渲染可复现 `evidence.json` 中的哈希；当前 PNG/SVG 与 HTML 由 `pfk state-machine render` 本地生成并按 `.gitignore` 忽略；PR 附件见 [PR #16 验收评论](https://github.com/YakuzaMeikyu/gha-dash/pull/16#issuecomment-8223564405)。
