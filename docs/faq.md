# 常见问题

请先确认正在使用[只读模式](../README-L1.md)还是[发布模式](../README.md#设置发布模式)。

## 会不会封号？

使用平台时需遵守各站的规则。只读样板已关闭小红书自动采集。发布模式下，国内四家只填写，最后一步由你确认。见[各平台使用说明](../README.md#各平台的坑实战总结)。

## Windows 上能用吗？

可以。请准备 Node.js 22.5 或更新版本和 Chrome，按[安装说明](../README.md#安装)操作。另见 [Windows 兼容性说明](windows-compat.md)。

## 要一直开着电脑吗？

要。守护进程和专用 Chrome 都跑在你自己那台机器上，关机就不发、也不采数据。macOS 或 Windows 都行，长期开着即可。人不在家时用隧道在手机上看大屏，但跑的还是那台电脑。见 [README 开头](../README.md)和「远程访问」一节。

## 不会写代码能用吗？

可以从[只读版设置指南](../README-L1.md)开始，也可以先运行 `node src/demo.mjs` 体验演示看板。

## 视频号为什么老掉线？

视频号的登录态本来就短，`config.json` 的 `keepAlive` 会给这类平台定时刷一下保活。还是掉了就在网页「系统 → 平台」里点「去登录」，只打开这一家的后台，在跑麦田的那台机器上用专用 Chrome 扫码。见 [README](../README.md) 的「配置要点（config.json）」和「平台管理」。

## 体检为什么要等很久？

`doctor` 要把每个平台的登录态和上传页都过一遍，平台越多越久。只查几家就加 `--only`：

```bash
node src/hub.mjs doctor --only douyin,channels
```

加 `--quiet` 就不发飞书通知。见 [README](../README.md) 的「命令」一节。

## 抖音提示「检测到高危插件」，页面暂停了？

专用 Chrome 里装了别的插件。篡改猴（Tampermonkey）、抓包 / 拦截请求这类插件会被抖音判成高危，整个页面暂停。专用 Chrome 里只留「麦田发布助手」，其他插件到 `chrome://extensions` 里删掉或停用，再刷新抖音后台。日常插件装在你平时用的 Chrome 里就行，两边互不影响。

## 同一 Wi-Fi 的手机打不开大屏？

网页默认只监听本机（`127.0.0.1`）。要给局域网用，把 `config.json` 的 `web.host` 改成 `0.0.0.0` 后重启守护进程。人不在家时走隧道，并打开 Cloudflare Access 或飞书验证码；飞书里的链接不再带口令。见 README「远程访问」。

## 发布前查重失败会怎样？

X、YouTube、Instagram、Threads、知识站的线上查重如果出错，这一家会停在「待你点发布」，说明里写着原因，**不会**当成没发过继续上传。看清楚线上没有重复之后，再 `node src/hub.mjs run <工程目录> --force`。国内四家没有这道线上查重，仍然是填完等你自己点发布。

## 还有问题？

请在[本仓库](https://github.com/khiimori1012/maitian-analytics/issues)提交问题，先删去截图和日志中的个人信息。
