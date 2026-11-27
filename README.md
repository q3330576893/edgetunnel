# edgetunnel 管理面板

本仓库保存当前 Worker、可编辑管理页、Pages 静态构建及本地回归工具。

上游功能基线已核对至官方 [`b5bcc064`](https://github.com/cmliu/edgetunnel/commit/b5bcc06467438f99467e9a8b16e6cd3fbfeed4d1)（2026-11-26T17:00:23Z）；Worker 版本仍为 `2026-11-24 19:46:56`，该基线后仅文档和同步 workflow 发生净变更。本地代理分发与完整处理器已对齐，同时保留 Pages 缓存、性能和节点池定制。当前进度与剩余条件见 [本轮验收记录](tools/reports/acceptance-20261128.md)。

## 界面

管理页采用响应式工作区：桌面侧边导航，订阅与节点管理作为主要区域，连接设置、运行概览分别分区。手机端使用紧凑导航与单列内容。深浅主题共用材质变量，模糊集中在外层面板，内部输入框保持清晰；低性能模式和降低透明度偏好使用实色面板。

## 构建与回归

需要 Python 3、Node.js、npm，以及本地 Microsoft Edge。构建脚本通过 PATH 查找 Node。

```powershell
npm ci --prefix tools/frontend --ignore-scripts --no-audit --no-fund
python tools/build_admin.py
python -B tools/test_admin_build.py
node --test tools/test_pages_cache.cjs
node --test tools/test_worker_routes.cjs
node --test tools/test_production_verifier.cjs
node tools/frontend/test-admin.cjs
node --check _worker.js
node --check _worker.v2.js
```

修改 `ui-src/admin/index.html` 后运行构建。生成目录是 `ui-deploy`；哈希资源携带 SHA-384 SRI，旧资源保留以支持缓存中的页面。

浏览器工具使用 `tools/frontend/fixtures/admin-config.json` 的合成数据和本地服务器，检查 source/built 等价、交互、懒加载、缓存、优选失败重试及正常/降级材质。它隔离第三方网络，覆盖 1400、390、320 像素宽度的深浅主题与正常/低性能材质。当前截图位于 `shots/ui-refactor-20261128`。

`node tools/verify_upstream.cjs` 读取官方 GitHub 元数据并保存上游 blob/报告，逐字节比较新增代理分发及处理器。`node tools/verify_production.cjs` 只验证固定项目公共入口及静态资源并写入报告；报告通过仅代表这些公开检查。附加 `--authenticated` 会尝试登录并检查只读业务接口；密码优先取 `EDT_ADMIN_PASSWORD`，其次取本地被 Git 忽略的 Wrangler 配置。脚本仅向固定生产域名发送登录数据，不保存凭据或远端响应内容。认证检查与公共静态检查的结果单独报告。

`node tools/test_worker_runtime.cjs` 是额外的本地真实 workerd 检查，需单独提供 Miniflare（本次验证版本 `5.20261123.1-beta`，workerd `1.20261123.1`）。可通过 `EDT_MINIFLARE_MODULE` 指向现有安装目录；未设置时从前端依赖目录或标准模块路径查找。它使用合成环境验证两个 Worker 的管理入口、bridge、二进制握手、WebSocket 101、重放/撤销与连接清理，写入 `tools/reports/worker-routes-workerd-fixed.json`，不读取生产配置或 KV。完整代理载荷转发和生产环境不在该工具的验证覆盖中。

`node tools/verify_worker_version.cjs` 使用当前本地项目配置中的 UUID 向固定生产 `/version` 发起一次只读查询，报告只保存数字版本与比较结果，不保存 UUID。版本不一致时退出 1，结果写入 `tools/reports/worker-version-20261128.json`。本轮已观察到线上 Worker `2026-11-10 23:26:46`，较当前本地版本旧；完成 Cloudflare 登录和绑定核对后仍需发布 Worker。

## 发布

Pages 项目为 `edt-glass-ui`，生产分支 `main`，上传内容限定为 `ui-deploy`。生产 Worker 为 `edgetunnel`。UI 更新仅上传 Pages；Worker、线上变量、KV 绑定、路由和 Cron 独立保留。凭据通过环境提供，不放入源代码。

必须先通过构建及浏览器检查，上传后验证页面内容哈希、资源 SRI、MIME、CORS 和缓存响应。完整私有快照存放在本地 `_releases`，不进入 Git 或 Pages。

## 回滚

生产回滚使用已记录的 Pages deployment；继续保留旧哈希资源。首次静态拆分前的页面和 Worker 基线位于 `_backup_static_20261126`，用于回归检查。响应头的原存在状态及哈希由 `headers-before-merge.json` 记录。

历史部署配置、生产数据、会话恢复文件及研究材料由 Git allowlist 排除。本仓库没有默认远程仓库配置。
