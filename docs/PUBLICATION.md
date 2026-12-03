# 发布范围与隐私说明

公开版本采用当前工程的已跟踪源码白名单，不包含原 Git 历史。保留源码、合成测试、SQL 迁移、脚本、CI、构建配置、依赖清单及锁文件。

## 排除范围

- 私人运行数据库、文章、图片、封面和平台浏览器会话。
- 日志、网络捕获、截图、诊断、安装备份、打包产物和依赖目录。
- Agent 工作记录和 `.superpowers` 临时审查材料。
- 原 `docs/process/` 的现场验收记录、真实文章/门店清单、截图资产。
- 原 `docs/superpowers/` 历史规格、计划及私人批准记录。
- 原产品与架构文档中混入的个人路径、账号/门店和现场接续状态。

上述历史文档未逐条公开；此处重新整理产品、架构和开发流程摘要，避免通过交叉链接泄露私人材料。需要继续私人部署工作时，应在本地查阅原始记录，不能把公开摘要当作历史审批凭据。

## 源码调整

`src/desktop/main/index.ts` 移除了私有门店绑定、已保存任务确认和历史恢复批准的组合参数。通用恢复机制和受控合成测试保留；公开版本遵循原有未知状态暂停规则，不会自动继承私人账号或历史任务的放行权限。

`tests/fixtures/library-historical-data.ts` 不再包含个人备份绝对路径，改为显式环境变量 `DRAFT_ASSISTANT_SCHEMA6_BACKUP`。未配置时不读取任何历史库，相关个人备份测试跳过；合成迁移测试保留。

`tests/integration/editor-upgrade.test.ts` 删除了依赖私人 schema2 备份、真实业务 UUID 和内容指纹的历史用例，保留合成升级测试。依赖同一私人备份的 `tests/e2e/continuous-editor-native.spec.ts` 也未发布。

`tests/fixtures/judongche-pages/README.md` 改写为 fixture 的公开用途与限制，去掉私人现场证据索引。其余 fixture 使用合成文章、门店和资源；测试中的 `secret`、`password` 等值是拒绝/脱敏测试数据。

## 提交前检查

`.gitignore` 只能阻止未跟踪文件被误加，无法删除已经提交的秘密。提交前仍需审查文件清单和差异，检查密钥、会话、个人路径、真实文章、账号/门店标识以及图片元数据。需要分享真实诊断时，先另行脱敏，再明确确定分享范围。

源码检查、离线测试和依赖审计分别报告；不将历史平台验收或本机安装结果外推为公开版本的新验证结果。

## 手动更新 GitHub

在这个经过脱敏整理的发布仓库中操作。先将需要公开的源码和合成测试同步到这里，逐项审查差异，保留本文记录的源码脱敏处理。源工程的私人历史、业务数据和打包目录仅在本地使用。

本次开发快照使用 `codex/judongche-candidate-20261203` 分支。后续每次快照可从当前版本创建一个新的 `codex/` 分支，并在下面的推送命令中填入对应名称。

```powershell
git status --short
git diff
git add -p
git diff --cached --check
git diff --cached
git commit -m "Update draft assistant development snapshot"
git push -u origin codex/judongche-candidate-20261203
git rev-parse HEAD
git ls-remote origin refs/heads/codex/judongche-candidate-20261203
```

新增文件需要用 `git add -- 文件路径` 显式暂存。推送前执行项目要求的检查，检查失败时保留结果并先处理问题。最后两条命令的提交编号应相同。远端领先时先获取并审查远端变更，完成整合后再推送。

## 本次开发快照的验证

2026 年 12 月 3 日在脱敏发布目录验证了本次同步的代码。

- 格式、lint 和 TypeScript 类型检查通过。
- 单元测试 1305 项通过，集成测试 414 项通过、3 项私人备份测试跳过，契约测试 216 项通过。
- 15 个迁移的顺序检查通过，Windows x64 打包通过。
- 本次涉及的五个适配器页面测试文件共 215 项通过、5 项失败。失败均位于 `judongche-body-image-lifecycle-fixture.spec.ts`，包含 3 项确认按钮异常注入断言和 2 项预览超时耗时断言。对应测试组为 `T2b reconciles confirm exception`、`R1 preserves original confirm error after failed readback`，以及 `T4 timeout at preview-visible` 和 `T4 timeout at preview-loaded`。
- `npm run check` 在架构边界检查处失败。等待配置的两个 JSON 导入位于 `config/`，现有边界检查将它们判为越界。对应文件为 `src/desktop/main/upload-wait-settings.ts` 和 `src/infrastructure/platforms/judongche/upload-waits.ts`。
- `npm audit` 报告 1 项严重、3 项高危和 13 项中危。严重项涉及 `cross-spawn`，高危项涉及 `http-proxy-middleware`、`tar` 和 `ws`。
- 真实平台最近一次人工测试在封面阶段暂停，保存尚未执行，平台验收待完成。
- 本轮未执行完整页面 fixture、renderer、原生桌面和 ZIP 验收测试。

该分支保存当前开发进展，合并到 `main` 前仍需完成失败检查和平台验收。
