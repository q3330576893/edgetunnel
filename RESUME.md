# edgetunnel 项目续接记录

更新时间：2026-11-28 10:46，Asia/Shanghai。**生产升级、完整验收、源码提交与交付归档均已完成**：目标域已迁移至 Pages 项目 `edgetunnel-site-v2`，升级版 Worker 已发布，公开+认证验收 [production-acceptance-20261128T024157Z.json](tools/reports/production-acceptance-20261128T024157Z.json) 13/13 全绿。本地 `main` HEAD 为 `eb331fce6a0558f40270d11cdf8d65d1614e5867`，工作树干净；仅剩推送到用户可写 Git remote（当前无 remote）。下文旧版本/旧断点是历史记录。

## 2026-11-28 生产完成状态

- 两份 Worker 入口字节一致，SHA-256 `de9f748e72e75d9a5270c1864f968d9553f967475bd08d7981e5bff931a8c7e2`，版本 `2026-11-24 19:46:56`。新增对 Pages 抓取 HTML 的邮箱混淆净化：`vless://…@` → `&#64;`，避免 Cloudflare Email Obfuscation 破坏示例订阅链接；浏览器显示/复制仍为 `@`。验收工具对远端 HTML 先归一化 `&#64;` 再与本地构建比较。
- 生产由 Pages Advanced Mode Worker 提供。旧项目 `edgetunnel-site` 被项目级封禁，因此新建 `edgetunnel-site-v2`，复制 6 个 env + KV + compatibility_date `2025-11-04`，部署后切换自定义域与 DNS，域名已 active。旧项目/部署保留作回滚。
- 最新验收 13/13 全绿：公开静态 9 项 + 认证 4 项（登录、admin HTML、节点状态、线上版本）。线上版本 20261124194656。邮箱混淆修复报告见 `tools/reports/email-protection-fix-20261128.json`。
- 源码已提交：本地 `main` HEAD `eb331fce6a0558f40270d11cdf8d65d1614e5867`，工作树干净。当前 ZIP `_releases/source-delivery/edgetunnel-source-20261128T024534Z.zip`（85 文件、13,379,615 字节、SHA-256 `85bc479cc35fa30e8a1b326c88bc0d46c55da5592d676aa9a9ba23f35415ee52`）与 Git bundle `_releases/source-delivery/edgetunnel-source-eb331fc.bundle`（SHA-256 `927ebe36b156e69df2ae0afb643a4f6f6f07c1af692c26090e87f27128942fe7`，`git bundle verify` 完整历史）均绑定该提交；旧归档保留作历史基线。Git 仍无 remote，取得用户可写仓库地址后推送该提交或导入 bundle，不猜测目标、不向官方仓库推送。凭据仅在内存/临时环境变量使用，未落盘。

## 历史续接断点（已被上文更新）

### 2026-11-28 早间记录

上游核验报告生成于 2026-11-27T21:25:02Z（上海 05:25:02），全部检查通过。官方 `main` 为 [`b5bcc064`](https://github.com/cmliu/edgetunnel/commit/b5bcc06467438f99467e9a8b16e6cd3fbfeed4d1)，Worker 版本为 `2026-11-24 19:46:56`。本地代理分发和完整处理器与官方一致，Pages 地址、缓存、ETag、错误回退及节点池定制保留。两份 Worker 入口字节一致，SHA-256 为 `7588eaf0a898b69d5b901f3be017741ba176f7e4cd80dc3623cd978cf70c02a0`。详见[上游核验报告](tools/reports/upstream-verification.json)。

UI 已采用订阅、节点管理、连接设置、运行概览四个分区，桌面侧边导航、手机紧凑导航，并统一深浅主题与玻璃/低性能材质。当前源码 SHA-256 为 `d95cbb0441058247f55b698eead61d5c04187817de9869af3635f684f5bae4be`，构建 HTML 为 `cfc9436e61ef0279df38e0cd28650e03bc2dd25330ce72603a645435cd6163fb`。构建 15/15、缓存 14/14、Worker VM 路由 8/8、生产核验工具 4/4，以及浏览器 4 组 source/built、8 组重试、12 组材质检查全部通过。当前截图见[桌面浅色](shots/ui-refactor-20261128/1400-glass-light.png)、[手机浅色](shots/ui-refactor-20261128/390-glass-light.png)、[320px 深色](shots/ui-refactor-20261128/320-glass-dark.png)。

2026-11-28 05:03:19（上海）的[线上公共静态验收](tools/reports/production-acceptance-20261127T210319Z.json)通过：生产 `/admin` 302 到 `/login`，`/login` 200；Pages 管理页和全部 5 项当前资源与本地构建完全一致，SRI、MIME、CORS、immutable 和 nosniff 通过。旧 1101 记录不代表当前状态，本轮没有重复发布或回滚。

当前已确认生产 Worker 较旧：2026-11-28 05:37:42（上海）的[只读版本查询](tools/reports/worker-version-20261128.json)返回 `2026-11-10 23:26:46`，本地目标为 `2026-11-24 19:46:56`。仍需在有效 Cloudflare 登录后核对绑定/路由并发布，以及验收登录后的管理页、只读节点状态和 Git 源码推送。一次使用现有本地管理员配置的正常登录返回 HTML 登录页，未取得会话；不重复相同尝试。标准 Wrangler 最近明确为未登录，当前进程没有 Cloudflare token 或管理员密码环境变量。Git 分支为 `main`，未配置 remote；本地源码提交可用 `git log -1` 核对，最终归档清单绑定同一提交。等待有效 Cloudflare 本机登录、生产管理员会话及用户可写仓库地址后完成对应验收/推送，不从历史会话恢复凭据。

真实 workerd 扩展测试的两个入口各 4 组均通过，WebSocket 正常关闭，两个 `dispose()` 均完成，详见[最新运行时报告](tools/reports/worker-routes-workerd-fixed.json)。旧 `ECONNRESET` 已由最小复现定位为 Miniflare 非 101 Upgrade 响应的客户端 socket 生命周期问题；[初次失败记录](tools/reports/worker-routes-workerd.json)原样保留。测试仅为预期 409 的请求换用显式排空和关闭的 HTTP Upgrade 客户端，原有 101/重放/撤销断言保留，Worker 产品文件未改。可选[运行时工具](tools/test_worker_runtime.cjs)通过 `EDT_MINIFLARE_MODULE` 或本地模块路径使用 Miniflare；覆盖合成握手及清理，不覆盖生产 KV 或真实代理载荷转发。

继续时先读本节、[本轮验收记录](tools/reports/acceptance-20261128.md)及最新 JSON；不要重新做已经通过且内容未变的整套 UI 回归。仅在实际部署与本地存在差异时发布 Worker，并保留变量、KV、路由、Cron 与节点数据。现有 2026-11-28 09:00（Asia/Shanghai）唯一续接预约继续保留。持久目标仍为 active，待推送及生产验收完成后才标记完成。

## 历史故障断点（2026-11-27，已被当前公开探测更新）

**网站尚未恢复，项目验收未完成。** 12:09 定时唤醒于 12:11 完成公开复测，生产 `/admin` 和 `/login` 继续为 HTTP 500 / Cloudflare 1101，Pages 静态管理页仍为 200；标准 Wrangler 仍明确显示未登录。新证据见 [12:11 公开复测](tools/reports/public-health-20261127T041124Z.json)。本轮记为第 1 次连续无可推进事项，下一次 13:09 若仍只有相同登录依赖，应按用户规则删除唯一 wwww 续跑任务。

本会话完成了 15 项构建、14 项缓存检查和完整浏览器回归（4 组 source/built、8 组重试、12 组材质检查），全部通过。当前源码与发布 bundle 在真实 workerd 合成环境中也正常返回未认证 `/admin` 302、`/login` 200；独立只读源码复核未证明线上根因。没有按假设修改产品代码，没有发布、回滚、Git 提交或生产 KV 操作。

当前缺少真实异常栈及已登录的生产操作入口。标准 Wrangler 检查为未登录，已发起的一次网页登录等待授权码超时；没有从历史会话恢复凭据。下一步先由操作者完成本机 Wrangler 网页登录，或提供控制台中本次异常的 message/stack，再核对实际版本与路由、抓取自己的无 Cookie 诊断请求、最小修复并验证恢复。

完整证据、可复现脚本入口、历史回滚版本及后续顺序见 [1101 故障记录](tools/reports/incident-1101-20261127.md)。本次接续会话：`session-592c469c-d2fa-4e8e-bba2-546d179b3325`。唯一 wwww 定时任务继续保留，未新建会话或额外续跑链。

## 以下为历史工作记录

原会话：`session-fd573cc9-7c5c-4931-87c6-53e17cdd4afa`；前次续接：`session-e8fdd8bf-5d4e-4aa2-93b4-efe988b51fd4`；本次续接：`session-d3c0a8b1-2107-4126-8ce6-965ef08dc597`。

## 已恢复的目标

继续优化管理面板首次加载，在现有源码上拆出静态资源，减少传输和解析开销。保留界面、登录、订阅及节点管理行为，提供构建、验证及回滚依据。

前次续接完成了静态拆分和 ETag 修复，独立复核随后指出响应头覆盖、异常缓存回退、优选资源失败重试三项问题。修复代码已写入，但最终回归被会话轮数上限中断。本次完成这些回归，并修复浏览器实际暴露的 iframe 加载标记缺失问题；节点池和网络转发业务未作改动。

## 本轮完成

- 构建生成 5 个内容哈希静态文件：主样式、玻璃主题、主脚本，以及延迟加载的在线优选样式与脚本。旧哈希文件继续保留。
- 保留头部引导脚本、非脚本 DOM 和文本、行内事件及经典脚本全局函数名；主脚本使用 defer，优选资源在打开 srcdoc iframe 时才加载。
- 响应头构建只合并 `/assets/admin/*` 的缓存、CORS 和 nosniff 三个受管键，保留其他规则及自定义头；记录合并前文件的存在状态及备份哈希。
- Worker 使用完整 SHA-256 ETag，支持弱比较、标签列表、通配符、HEAD 和 304；错误响应使用 no-store。网络、响应体读取或摘要计算异常，以及上游 5xx，可回退到年龄不超过 15 分钟的已缓存页面；不刷新缓存时间、不返回 304，超过上限返回受控错误，404 不被旧页面遮盖。
- 优选 iframe 只有在主体存在且所需资源全部加载成功后才标记 loaded；失败或加载中关闭会清理状态，重新打开可重试，成功后再次打开复用现有实例。
- 本次浏览器复现并修复了加载标记问题：template 解析会剥除嵌套 html 标签，原先对标签的正则替换未写入尝试编号。现在显式包裹带编号的 html 元素，保留既有渲染模式，并校验本轮加载事件。
- 可编辑源码缺失时构建明确失败，不再把生成页面复制回源码。
- 两个 Worker 入口内容一致；页面缓存辅助函数之后的业务代码与原备份逐字节相同。

## 测量与验证

| 指标 | 拆分前备份 | 当前构建 |
| --- | ---: | ---: |
| HTML 原始字节 | 1,090,716 | 171,501 |
| HTML gzip 字节 | 245,388 | 37,505 |
| 首次 HTML + 必需 CSS/JS 原始字节 | 1,090,716 | 757,876 |
| 首次 HTML + 必需 CSS/JS gzip 合计字节 | 245,388 | 167,959 |

首次必需内容的 gzip 合计减少约 31.6%。这里使用本次同一 Python/gzip 环境测量两侧构建体积，不代表线上 RTT、测速或首屏时间；HTTP 头与第三方资源未计入。当前可编辑源码为 1,092,373 字节，包含上述加载状态修复，作为浏览器 source 对照；表格左侧仍是首次拆分前的不可变备份。不同 Python/zlib 环境的 gzip 结果可能与旧记录略有差别，应成对重测。

已通过：

- 15 项构建检查：DOM/样式保留、资源哈希与 SRI、延迟加载、头规则合并及幂等、备份存在/缺失、源码缺失保护及体积约束。
- 14 项缓存回归：ETag/304/HEAD、缓存上限、上游错误、网络/读取/摘要异常、旧页面年龄上限、恢复和双入口业务字节一致性。
- 桌面/手机共 4 次 source 与 built 页面运行、2 组浏览器对照：配置、订阅及节点状态回显、主题切换、全局函数、优选 iframe 成功状态、延迟资源及热缓存复用。
- 8 组浏览器异常恢复：桌面和手机各覆盖 CSS 503、JS 503、SRI 内容不匹配、加载中关闭；均确认关闭后状态清理、重新请求并成功、成功后复用。无未处理 JavaScript 异常，4 次页面运行横向溢出均为 0。
- 两个 Worker 的 Node 语法检查。已查看本次桌面与手机优化后截图。

最终收尾时重新运行 15 项构建测试、14 项缓存测试、两个 Worker 和浏览器测试脚本的语法检查，均通过；重新计算源码、生成 HTML 和响应头备份哈希，与对应记录一致。两次独立审查代理在最终报告落盘前中断，当前主会话已接手代码复核并写入[最终复核记录](tools/reports/static-review-20261126.md)；该记录不作为独立审查通过的证明。本次收尾没有重复运行完整浏览器套件，也没有追加产品代码修改。

浏览器报告生成于 2026-11-26 19:00:07（Asia/Shanghai），绑定当前构建 HTML SHA-256：`67fd59e6b3e39a0ad338ee8d940bf6b0d805b63218041a33e6c59601426c73c4`。源码 SHA-256：`52a15aba845c06cd940cbf14a5e15c75b6f488228dfe763f7b5fb87330a7c159`。

浏览器测试使用本地模拟 API，隔离外部字体、地图/CDN 与网络探测。fixture 设置 reducedMotion=reduce，比较前等待低性能模式完成初始化，避免把中间样式状态误作构建差异；未修改该产品逻辑或 CSS。真实第三方库可用性和线上登录流程仍待发布阶段验证。登录、订阅与节点管理的服务端业务代码通过字节对比确认未变化。

## 复现

在项目目录运行：

```powershell
npm ci --prefix tools/frontend --ignore-scripts --no-audit --no-fund
python tools/build_admin.py
python tools/test_admin_build.py
node --test tools/test_pages_cache.cjs
node tools/frontend/test-admin.cjs
node --check _worker.js
node --check _worker.v2.js
```

本轮使用 DSH 捆绑的 Python 和 Node。构建脚本内部通过 PATH 查找 node，需确认该命令可用。前端依赖已安装，本轮未重新安装。浏览器检查使用本机 Microsoft Edge；脚本中记录了可执行文件路径。fixture 只监听随机本地端口，结束时关闭浏览器及 HTTP 服务。

## 文件导航

- [构建脚本](tools/build_admin.py)
- [可编辑管理页面源码](ui-src/admin/index.html)
- [生成的管理页面](ui-deploy/admin/index.html)
- [构建体积和完整性清单](tools/reports/admin-build.json)
- [浏览器验证记录](tools/reports/admin-browser.json)
- [最终复核记录（当前主会话）](tools/reports/static-review-20261126.md)
- [缓存回归测试](tools/test_pages_cache.cjs)
- [构建回归测试](tools/test_admin_build.py)
- [浏览器回归脚本](tools/frontend/test-admin.cjs)
- [桌面优化后截图](shots/static-20261126/desktop-optimized.png)
- [手机优化后截图](shots/static-20261126/mobile-optimized.png)

## 回滚依据

原始管理页面和两个原始 Worker 保存在首次拆分前创建的备份目录，构建不会覆盖已有备份。测试校验原页面备份的固定 SHA-256、源码与备份的非脚本 DOM/样式一致性，以及 Worker 业务代码字节一致性。可编辑源码已包含加载状态修复，不再声称其全文与原备份逐字节相同。

如需回滚本轮本地改动，恢复以下对应文件；保留已生成的哈希资源，避免缓存的 HTML 引用失效：

```text
_backup_static_20261126/ui-deploy/admin/index.html -> ui-deploy/admin/index.html
_backup_static_20261126/_worker.js -> _worker.js
_backup_static_20261126/_worker.v2.js -> _worker.v2.js
```

响应头备份通过 `_backup_static_20261126/headers-before-merge.json` 记录是否存在及 SHA-256：existed=true 时从 `_backup_static_20261126/ui-deploy/_headers` 恢复，existed=false 时才按记录移除该次新增的头文件。当前记录为 existed=true，备份哈希核验通过。该备份只能证明响应头合并之前的状态；现存材料不足以追溯首次静态拆分之前的头文件状态。不要覆盖后来独立添加的规则。测试工具和可编辑源码可保留，不影响已恢复页面。

## 发布状态与下一步

本轮本地修复与回归已完成。没有调用 Cloudflare 发布接口，没有更新线上 Pages 或 Worker，也没有读写生产 KV；未核对当前线上版本。项目目录没有 `.git`，本轮未创建提交。

下一次继续时先阅读本记录、构建/浏览器 JSON 和最终复核记录。下一阶段为核对部署配置并进行线上验收：确认实际 Pages 项目、Worker 入口和环境绑定；先上传 Pages（含全部哈希资源与合并后的响应头），验证资源状态码、Content-Type、CORS、SRI 和缓存头，再发布缓存辅助函数修复。保留已有环境变量、管理员设置和 KV；使用登录、管理面板及只读节点状态做线上检查。
