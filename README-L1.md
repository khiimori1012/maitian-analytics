# 麦田只读数据复盘看板 0.1.0

用一台常开的电脑查看六个平台的内容表现。抖音支持读取账号历史，小红书保留手工登记和已有历史。其他平台可先登记作品链接或标题，再查看第 1、3、7 天的播放、互动和同期对比。数据保存在本机。

## 首次设置

在本项目目录运行以下命令。需要 Node.js 22.5 或更新版本。命令会生成专属随机口令，并以仅本人可读写的权限新建配置。如果已经有配置，命令会停止。

```sh
node --input-type=module -e "import fs from 'node:fs'; import {randomBytes} from 'node:crypto'; const c=JSON.parse(fs.readFileSync('config.maitian-l1.example.json')); c.web.key=randomBytes(24).toString('hex'); fs.writeFileSync('config.json',JSON.stringify(c,null,2)+'\n',{mode:0o600,flag:'wx'})"
chmod 600 config.json
```

打开新建的 `config.json`，找到 `web.key`。首次访问时，把 `http://127.0.0.1:8787/?key=your_local_key` 中的 `your_local_key` 换成刚生成的口令。请勿分享这条地址。之后用同一浏览器直接打开首页即可。样板只监听本机，飞书、远程访问和知识站默认关闭。

## 登录和采集

准备好连接平台后，从项目目录运行 `node src/hub.mjs login`，在专用浏览器中登录自己的抖音、视频号、公众号、YouTube 和 X 账号。如需读取 X 粉丝数，请将不带 @ 的用户名填入 `xHandle`。公众号只读后台发表记录和用户分析页，掉线后在系统页点「去登录」重新扫码。最近十组发表记录中若有重名，请补充文章链接。

在 YouTube 工作室右上角切换到要追踪的频道。从地址 `https://studio.youtube.com/channel/频道编号` 复制编号，填入配置的 `youtubeChannelId`，再启动看板。空值使用浏览器当前频道，填写后遇到频道不符会停止读取。用 `node src/hub.mjs doctor` 检查登录情况。

## 日常使用

- `node src/hub.mjs web` 只开网页。点「＋ 登记作品」可手填或带入最近草稿，再填写真正发布的平台、标题和链接。草稿候选只读取文字，未勾选的平台会记为本篇未发。档案页可以编辑或删除本机登记。
- `node src/hub.mjs daemon` 前台运行自动采集并打开网页服务。每日北京时间 09:00 后检查登录，10:00 后采流量与粉丝。新作品头三天每六小时采样，周一归档上周复盘。关掉这个进程就会停止定时采集。两种启动方式选一个。
- 在账号作品页可扫描抖音历史。「系统 → 采流量」采集登记作品。打开「复盘摘要」可切换近 7 / 14 / 30 天并一键复制中文摘要。历史变化需要足够的采样记录。
- 默认从与麦田并排存放的 `content-publisher/drafts` 和 `video-publisher/projects` 读取草稿标题。可在 `draftSources` 中填写相对麦田目录的路径、以 `~/` 开头的路径或绝对路径。找不到草稿时仍可手填。备份 `data/` 前先退出采集和网页进程。
- **排障提示**：若忘记 `web.key` 可直接查看本地 `config.json`（权限保持 `0600`）；若公众号或视频号掉线，在系统页点「去登录」于专用浏览器重新扫码即可；若 YouTube 报频道不一致，请检查右上角账号并核对 `config.json` 中的 `youtubeChannelId`。

```sh
node src/hub.mjs register --title '示例作品' --kind article --channels-title '视频号正文第一行' --wechat-title '公众号文章完整标题' --json
node src/hub.mjs metrics-accounts
node src/hub.mjs digest --days 7 --format markdown
node src/hub.mjs digest --days 7 --format json
```

`register` 返回作品编号。在网页编辑会带回原登记；命令行使用 `--id` 编辑时，请提供完整的平台选择。省略发布时间会保留原值。编辑保留历史采样；删除整条登记会一并删除这期历史。
