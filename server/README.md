# 手机端服务

服务读取本机 Super Productivity REST API，只把脱敏后的当天任务汇总提供给手机网页，不把 REST token 发送到浏览器。入口建议使用 Tailscale HTTPS：

`https://use1-5090.tailead047.ts.net:8734/`

服务自身通过 `tailscale whois` 只允许当前所有者连接。
