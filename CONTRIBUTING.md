# 参与麦田

谢谢你愿意一起把麦田做好。bug 修复和使用上的问题仍然欢迎，比如已有平台改版、安装体验、Windows 兼容和数据看板。

**不接受平台扩展类 PR。** 新平台由官方团队统一开发和维护。想接入新平台，请提 [issue](https://github.com/khiimori1012/maitian-analytics/issues)，不要开 PR。这类 PR 会直接关闭。

## 先了解麦田的三个部分

| 部分 | 在哪 | 负责什么 |
|---|---|---|
| 麦田 Skill | 本仓库 `skills/maitian-publish/` | 看片、按平台规则写文案，生成清单 `publish.json` 并校验 |
| 麦田本体 | 本仓库 `src/` | 调度、任务状态、防重、取链接、每天采数据、飞书通知、网页大屏 |
| 麦田发布助手 | [mdldm-maitian-publisher](https://github.com/CzzzzzzJ/mdldm-maitian-publisher)（Chrome 插件） | 在用户自己的浏览器里打开各平台上传页，填写并核对 |

## 提 PR 前

- 一个 PR 只做一件事。不要把多件互不依赖的改动放进同一个 PR。这类 PR 会直接关闭，请拆开再提。
- 不接受平台扩展类 PR。新平台由官方团队统一开发和维护；想接入新平台，提 issue，不要开 PR。已有平台的 bug 修复仍然欢迎。
- 大改动，或会改到账号、登录态、调度这些公共结构的，先开 issue 讨论方案，确认后再动手。
- 不要提交任何账号、Cookie、token、个人数据或截图里的隐私信息。
- 请按[离线测试说明](README.md#先跑离线测试)运行 `node --test tests/*.test.mjs`。涉及只读模式时请核对[只读版设置](README-L1.md)。
- 写清楚在什么系统、什么版本上验证过。
