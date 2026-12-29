# 手机备用服务

入口使用 Tailscale 设备的 HTTPS 域名和配置端口（默认 8734）。服务通过本机 Super Productivity REST API 只读查询计时数据。桌面应用和 REST API 需要保持可用。手机分类设置单独保存在服务端，不写回桌面应用或插件。

每次请求都用 `tailscale whois` 核对连接对端的用户和节点所有者，拒绝带标签的节点。校验失败返回 `403`。网页、健康检查、快照和配置写入均受此限制。所有响应使用 `Cache-Control: no-store`。任务标题、项目名、任务关系和逐日用时仍是个人数据，请勿公开转发快照。服务不经过 HTTP 代理，也不跟随上游重定向。REST 令牌、备注、附件、其他项目设置和内部异常详情不会发给浏览器。

## HTTP 接口

- `GET /`、`/index.html`、`/app.js`、`/style.css` 提供手机网页。
- `GET /health` 返回 `{"ok":true}`，仅表示服务可响应且身份校验通过。
- `GET /api/snapshot` 返回下表中的 JSON 对象。支持 gzip 的客户端可接收压缩的大型 JSON 响应。
- `POST /api/config` 以 `application/json` 提交一个或多个分类字段，成功返回 `{"ok":true,"config":{…}}`。保留未提交的原值。请求体最多 16 KiB，每个值最多 512 个字符，可以是空字符串。未知字段或非法值返回 `400`，类型不符的请求返回 `415`，保存失败返回 `500`。配置文件通过权限为 `0600` 的同目录临时文件原子替换，下一次请求即可看到修改。

| 快照字段 | 含义 |
| --- | --- |
| `todayStr` | 来自上游状态的 `YYYY-MM-DD` 日期 |
| `currentTaskId`、`currentTask` | 计时任务 ID 和精简任务，无计时任务时为 `null`。状态与列表暂不同步时可能只返回 ID、标题，或只有 `currentTaskId`，同时提供提示 |
| `tasks` | 任务数组，每项只保留 `id`、`title`、`parentId`、`subTaskIds`、`timeSpentOnDay`、`projectId`。用时保留各日毫秒数或只含 `s`、`e` 的区间数组 |
| `projects` | 项目数组，每项只保留 `id`、`title`、`theme.primary`。缺少可用颜色时由前端选择默认色 |
| `config` | 仅有 `learningProject`、`choreProject`、`lifeProject`、`entertainmentProject`、`sleepProject` 五个字符串 |
| `snapshotAt`、`serverTime` | Unix 毫秒时间戳，分别表示活跃任务采集时间和生成本次响应的时间。命中缓存时保留原 `snapshotAt` |
| `warnings` | 字符串数组，正常为 `[]`。应在统计旁显示降级提示 |

## 读取与异常处理

服务读取 `/status`、`/tasks?source=active&includeDone=true`、`/projects`，并单独读取 `/tasks?source=archived&includeDone=true`。按任务 ID 合并，同一任务优先保留活跃版本。保留父子关系及全部日期，交给前端逐日核对子任务和父任务差额。各接口独立查询，切换计时或归档时可能短暂不同步。

- 同一进程只允许一次快照加载，成功和失败结果均复用 2 秒。归档缓存 10 秒，活跃任务消失时提前重读归档。分类设置每次请求单独读取，文件缺失使用默认值，文件损坏则额外提示。
- 归档读取失败时，优先复用不足 5 分钟的归档并提示。没有可用归档时，只返回活跃任务并提示可能少算。活跃列表也为空且没有可用归档时返回 `502`。
- 核心接口失败、错误信封、数据结构不符或日期无效时返回 `502` 和 `error` 字符串。完整且有效的空列表可以正常返回。发生错误时客户端应保留上次成功时间并显示错误，避免将失败计作零用时。
- 上游单次套接字操作超时 2 秒，每份响应限 32 MiB，并检查分块读取耗时。等待共享快照最多 9 秒，超时返回 `504`，不会为同一加载重复启动线程。身份查询另限 4 秒，客户端连接读写超时 10 秒。

## 离线测试

在仓库根目录运行 `python3 -B -m unittest discover -s tests -p 'test_server.py' -v`。测试使用合成响应和临时配置，覆盖所有者校验、接口契约、归档去重与降级、并发加载、超时、配置保存及传输压缩。测试不启动 HTTPS 服务，也不连接真实 REST API 或 Tailscale。
