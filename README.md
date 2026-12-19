# Super Productivity 柳比歇夫计时面板

这是一个可以安装到 **Super Productivity 桌面端和 Android/iOS 移动端** 的社区插件。电脑和手机使用同一个插件包，面板直接显示在 Super Productivity 内部，不需要日常打开浏览器。

本仓库同时保留一个手机网页备用入口，适合 Super Productivity 没有运行或插件暂时不可用时查看。

## 功能

- 专注学习、杂活、生活、娱乐、睡眠、待分类和未记录统计
- 任务明细和分类汇总
- 按 24 小时比例显示的竖向电池式时间读条，条高会适应标签可读性
- 按 Super Productivity 的 `timeSpentOnDay` 统计当天实际用时
- 专注任务切换、数据变化后刷新
- 分类设置通过 Super Productivity 插件数据同步到其他设备
- 不向外发送 Super Productivity 任务数据

## 安装插件

1. 从 GitHub Release 下载 `liubishchev-time-panel-v*.zip`。
2. 在电脑或手机的 Super Productivity 中打开 **设置 → 插件 → 社区**。
3. 选择 **从文件安装**，选择 zip 文件并确认安装。
4. 打开插件开关，在侧边栏进入“柳比歇夫计时”。

官方移动端文档明确支持 Android/iOS 的社区插件安装。上传的插件需要在每台设备分别安装，插件保存的配置可以由 Super Productivity 同步。

## 统计口径

- 已记录时长来自任务的 `timeSpentOnDay`。
- 未记录 = 今日已经过去的时间 − 已记录时长。
- 今日还剩 = 24 小时 − 今日已经过去的时间。
- 已归档但当天有有效用时的任务也会纳入统计。
- 未分类任务单独显示为“待分类”，不混入“未记录”。

## 目录

- `plugin/`：Super Productivity 插件源码
- `mobile/`：备用手机网页
- `server/`：备用网页的只读 HTTPS 服务

## 本机验收记录

已在 Super Productivity 20.3.2 的 user3 ThinLinc 隔离显示会话中安装并启用插件，验证了侧边栏按钮、右侧面板渲染、任务分类、4 秒短计时和 65 秒分钟级实时计时。v0.1.5 另外通过了插件脚本语法检查、手机网页脚本语法检查、24 小时比例计算检查和差异空白检查。条形图的短段文字在空间不足时隐藏，悬停提示仍保留完整时长。测试任务已停止并归档。
