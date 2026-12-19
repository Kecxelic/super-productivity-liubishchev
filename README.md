# Super Productivity 柳比歇夫计时面板

本仓库提供：

- Super Productivity 官方 iframe side panel 插件
- 手机响应式网页面板
- 专注学习、杂活、生活、娱乐、睡眠、待分类和未记录统计
- 24 小时竖向电池式时间读条
- 项目名称配置与实时刷新

## 目录

- `plugin/`：安装到 Super Productivity 的插件文件
- `mobile/`：手机网页
- `server/`：手机只读服务

## 插件安装

在 `plugin/` 目录打包以下文件为 zip：`manifest.json`、`plugin.js`、`index.html`、`icon.svg`。然后在 Super Productivity 的设置 → 插件 → 社区 → 从文件安装中选择 zip。

## 统计口径

已记录时长来自 Super Productivity 的 `timeSpentOnDay`。未记录为“今日已过去时长 - 已记录时长”，今日还剩为“24 小时 - 今日已过去时长”，二者不会重复计算。
