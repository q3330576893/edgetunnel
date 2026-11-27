# edgetunnel 本轮验收记录

记录日期：2026-11-28，Asia/Shanghai。整体目标仍未完成；当前确认了上游功能整合、本地 UI 回归、线上公开入口及静态资源内容。

## 上游版本与本地定制

GitHub 官方当前 `main` 为 [`b5bcc06467438f99467e9a8b16e6cd3fbfeed4d1`](https://github.com/cmliu/edgetunnel/commit/b5bcc06467438f99467e9a8b16e6cd3fbfeed4d1)，提交时间 2026-11-26T17:00:23Z。与 `8723364cf95584f6621f3085c032a17ba4d758d1` 相比，净变更仅涉及文档与同步 workflow；Worker Git blob 均为 `011747fb8f3da2d37c2017f28bc45c78442e9ab2`。

本地两份 Worker 入口字节一致，版本为 `2026-11-24 19:46:56`。新增 `/api/v1/session`、`/api/v1/ws`、`/?bridge=` 分发代码与完整飞机代理处理器均与官方当前 Worker 一致。本地 Pages 地址、缓存/ETag/错误回退、节点池 API 及配置缓存定制继续保留。没有覆盖整个 Worker，也没有引入上游自动 hard reset/推送 workflow。

可复现核验见 [上游核验脚本](../verify_upstream.cjs) 与 [上游核验报告](upstream-verification.json)。脚本会联网读取官方元数据，把验证后的 Worker 保存到被忽略的 `.upstream-cache`，并写入报告。标记存在性检查只是结构证据，实际缓存行为由回归测试验证。

## 本地回归

| 检查 | 本轮结果 |
| --- | --- |
| 管理页重建 | 成功；源码与构建报告哈希一致 |
| 构建回归 | 15/15 通过 |
| Worker Pages 缓存回归 | 14/14 通过 |
| Worker 路由 VM 集成 | 8/8 通过，即 4 个场景分别运行两个入口 |
| workerd 合成运行时 | 两个入口各 4 组通过，连接关闭及 dispose 均完成 |
| 生产验收工具回归 | 4/4 通过，含登录结果区分与响应脱敏 |
| 浏览器回归 | 4 组 source/built、8 组失败重试、12 组材质检查通过 |
| JavaScript 语法 | 两份 Worker 入口通过 |

当前源码 SHA-256 为 `d95cbb0441058247f55b698eead61d5c04187817de9869af3635f684f5bae4be`；生成 HTML 为 `cfc9436e61ef0279df38e0cd28650e03bc2dd25330ce72603a645435cd6163fb`。详见 [构建报告](admin-build.json) 与 [浏览器报告](admin-browser.json)。

布局覆盖 1400、390、320 像素宽度及深浅主题、正常/低性能材质；测试为本地合成数据，第三方网络被隔离。导航、交互、资源懒加载、失败重试及无横向溢出检查通过。当前截图在 `shots/ui-refactor-20261128`。独立只读复核确认当前源码、构建和浏览器报告匹配，并检查了桌面及 320 像素截图。

真实 workerd 扩展验证见[修正后的运行时报告](worker-routes-workerd-fixed.json)：两个入口各 4 组检查通过，均覆盖登录页、bridge、二进制 session 握手、WebSocket 101、close 1000/readyState 3、重放 409、撤销 204 及撤销后的 409；预期 outbound 数量均为 1，两个运行时的 `dispose()` 均完成，没有宿主异常。Worker 文件没有改动。

[初次失败报告](worker-routes-workerd.json)原样保留。通过无 KV、无外联的最小 Worker 对照确认：Miniflare 的 `dispatchFetch` 在 WebSocket Upgrade 收到非 101 响应时留下客户端 socket，导致清理时 `ECONNRESET`；普通 HTTP 与成功的 101/关闭均可正常清理。修正仅让预期 409 的测试请求使用显式 HTTP Upgrade 客户端，排空响应并关闭请求，仍发往同一 workerd 实例并保留原有断言；成功 101 继续使用原客户端。未捕获异常仍正常传播，没有吞错或强制成功退出。

可复现工具为[运行时测试脚本](../test_worker_runtime.cjs)。本次环境为 Node `v24.21.0`、Miniflare `5.20261123.1-beta`、workerd `1.20261123.1`，compatibility date `2025-11-04`。测试只使用合成绑定和本地 outbound fixture，未验证生产 KV、真实代理载荷转发或端到端流式传输。

## 当前生产证据

2026-11-27T21:03:19Z（2026-11-28 05:03:19，Asia/Shanghai）的 [公共静态验收](production-acceptance-20261127T210319Z.json) 通过：

- 生产 `/admin` 为 302 且跳转 `/login`；`/login` 为 200。
- Pages `/admin/` HTML 的 SHA-256 与本地当前构建完全一致。
- 全部 5 个静态资源的 SHA-256、SHA-384 SRI、MIME、CORS、immutable 缓存和 nosniff 检查通过。

这证明当前 UI 构建已在线上。旧 1101 故障报告属于历史证据；这轮没有重新发布或回滚 Worker/Pages，没有改动生产设置、节点池或 KV 内容。

2026-11-28 05:37:42（上海）使用当前项目 UUID 向固定生产 `/version` 做了一次只读查询，HTTP 200 JSON 返回 `Version: 20261110232646`，即 `2026-11-10 23:26:46`；本地预期为 `20261124194656`。因此[版本核对报告](worker-version-20261128.json)如实保留 `passed:false` / `VERSION_DIFFERS_FROM_LOCAL`。线上 Worker 仍是旧版本，升级部署尚待完成。版本值证明接口报告的版本差异，不等于已经取得完整部署源码或绑定配置。可复现工具见[只读版本核对](../verify_worker_version.cjs)，报告不保存 UUID。

一次使用现有本地管理员配置的正常登录提交返回 HTML 登录页，未获得会话 Cookie；后续管理页、节点只读状态和诊断版本检查没有执行。标准 Wrangler `whoami` 显示未登录，进程无 `CLOUDFLARE_API_TOKEN`。不从历史会话恢复凭据。验收工具现分别报告请求的认证覆盖、实际登录结果及静态覆盖，不保存密码、Cookie 或远端响应片段。

## 源码交付

本轮源码按 Git 显式白名单整理，排除本地 Wrangler 配置、私有发布快照、依赖缓存与凭据。交付前检查已知项目配置敏感值、私钥及 GitHub token 格式；归档附逐文件 SHA-256 清单，并要求全部内容与同一本地 Git 提交一致。实际提交标识、ZIP 路径及归档哈希记录在工作区交接中。

## 剩余工作

1. 获得有效本机 Cloudflare 登录后，核对生产 Worker 版本、路由、绑定与当前本地文件；仅在存在实际差异时发布，并保留已有变量、KV 和 Cron。
2. 使用有效管理员登录复核生产管理页、只读节点状态和 Worker 版本。当前静态检查通过不等于登录后的业务验收通过。
3. 配置用户自己的可写 Git remote，再按原始请求推送源码。当前分支为 `main`，未配置 remote；本轮未向远端推送。
