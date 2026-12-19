# Super Productivity 插件

把 `manifest.json`、`plugin.js`、`index.html` 和 `icon.svg` 打包为 zip，在 Super Productivity 的 **设置 → 插件 → 社区 → 从文件安装** 中安装。

插件使用官方 `PluginAPI` 读取任务的 `timeSpentOnDay`，不读取本地 REST API 令牌，也不向外发送数据。
