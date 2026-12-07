# 节礼

节礼是一个在电脑上运行的节日送礼调研工具。输入节日、送礼对象和预算上限，例如「圣诞节 / 朋友 / 200 元」，即可生成带小红书原文引用的礼物类目与具体商品建议。电脑浏览器和鸿蒙应用共用同一个任务队列与报告库。

电脑端通过已登录的 Chrome 搜索小红书图文笔记。服务取样后，把送礼场景和用于分析的笔记、评论样本发送给智谱 API，并将任务、采集记录和报告存入本机 SQLite。报告里的金额是笔记样本中的价格线索，购买前请核对当前售价和库存。

## 电脑端快速开始

以下命令适用于 Windows PowerShell，并在项目根目录运行。其他系统使用 `npm` 替代 `npm.cmd`。

1. 安装 Node.js 24 或更高版本。若只想预览工作台和检查服务，可直接运行 `npm.cmd start`，然后访问 [电脑端工作台](http://127.0.0.1:3210/) 或 [健康检查](http://127.0.0.1:3210/api/health)。
2. 完整调研还需要 Git、Python 3.11 或更高版本、[uv](https://docs.astral.sh/uv/getting-started/installation/) 和 Chrome。首次安装时，下载指定版本的[小红书采集工具](https://github.com/chang-zy/xiaohongshu-skill/releases/tag/v0.1.1-8404b73)并安装其 Python 依赖。已有兼容安装时可沿用原目录。

   ```powershell
   git clone --branch v0.1.1-8404b73 https://github.com/chang-zy/xiaohongshu-skill.git .data/xiaohongshu-skill
   uv --directory .data/xiaohongshu-skill sync
   ```

3. 在 Chrome 打开 `chrome://extensions/`，开启开发者模式，通过「加载已解压的扩展程序」选中采集工具目录中的 `extension`。启用 XHS Bridge，打开小红书首页并登录，保持该 Chrome 会话运行。
4. 首次使用时复制配置模板，在 `.env` 填写 `ZHIPU_API_KEY` 和 `XHS_SKILL_DIR`。如果第 1 步已启动服务，先按 `Ctrl+C` 停止，再启动服务以载入配置。

   ```powershell
   Copy-Item .env.example .env
   ```

   保存配置后运行以下命令。

   ```powershell
   npm.cmd start
   ```

5. 在 [电脑端工作台](http://127.0.0.1:3210/) 填写节日、送礼对象和预算上限，再点「开始调研」。节日和对象各限 40 字，预算为 1 至 100,000 元的整数。可随时从「任务记录」返回查看进度，完成后可打开报告和原文链接，失败后可核对提示并重新运行。

如需单独检查 Chrome 登录和 XHS Bridge，请在工作台队列空闲时运行采集探针。它最多读取三篇笔记，输出原文链接、正文长度和已读评论数量，运行时只需要采集工具配置。

```powershell
npm.cmd run probe:xhs -- 圣诞节 朋友 200
```

## 配置说明

| 变量 | 用途 |
| --- | --- |
| `ZHIPU_API_KEY` | 完整调研所需的智谱 API 密钥，仅填写在电脑的 `.env` |
| `ZHIPU_MODEL` | 默认模型为 `glm-5.3-flash` |
| `XHS_SKILL_DIR` | 小红书采集工具仓库根目录的绝对路径，例如 `D:/projects/festival-gift-pick/.data/xiaohongshu-skill` |
| `XHS_UV` | `uv` 未加入 PATH 时填写其可执行文件的绝对路径 |
| `GIFT_HOST` | 默认 `127.0.0.1`，手机连接时填写电脑的局域网 IPv4 地址 |
| `GIFT_PORT` | 默认 `3210` |
| `GIFT_ACCESS_TOKEN` | 局域网模式必填，至少 24 个字母、数字、下划线或连字符 |
| `GIFT_DB` | 可选的 SQLite 文件路径，默认 `.data/research.sqlite`，相对路径从启动目录解析 |

## 样本和报告

- 第一轮用最多四组场景词搜索，每组最多取 25 条结果，按笔记 ID 去重后抽取最多八篇，筛出最多五个备选类目。第二轮按类目分别搜索，跳过首轮已读笔记，每类最多尝试八篇，读满六篇即可。报告保留最多三个类目，优先保留能核实两个具体商品款型（SKU）的类目。
- 每篇保存原文链接、发布时间、采集时间、文字正文和最多 30 条首批加载的可读评论。报告列出两轮搜索范围、阅读数量和采集问题。
- 第二轮根据原文中的品牌或店铺名和具体型号、系列或商品专名识别 SKU，按节日适配、需求证据、预算匹配和差异化评分。每类保留最多两个有原文依据的 SKU。单篇支持时标注证据不足，缺少原文金额时标注待核价。互动量用于抽样。
- 任务逐条执行。服务重启后，意外中断的任务显示为失败，已排队的任务继续。重试会创建关联的新任务，智谱阶段失败后重试时会复用已完成的采集和分析结果。

## 鸿蒙接入

1. 用 DevEco Studio 打开 `harmony/`。当前工程的应用版本为 `0.6.0`，目标 SDK 为 `26.0.1`，兼容 SDK 配置为 API 12。按设备配置本地调试签名，构建并安装 `entry` 模块。
2. 让电脑和手机连接同一个可信局域网，将电脑 `.env` 里的 `GIFT_HOST` 设置为电脑的局域网 IPv4 地址。用下面的命令生成随机令牌，填入 `GIFT_ACCESS_TOKEN`，然后重启服务。

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
   ```

3. 在鸿蒙应用输入电脑服务地址，例如 `http://192.168.1.20:3210`，以及同一个访问令牌。应用会记住电脑地址，令牌保留在当前应用会话。若 Windows 防火墙弹窗出现，为自己的专用网络允许访问。

当前鸿蒙应用负责提交任务、查询进度和查阅报告，完整调研期间请保持电脑服务和 Chrome 运行。

## 任务 API

接口返回 JSON。失败响应形如 `{"error":{"code":"XHS_LOGIN","message":"请在电脑 Chrome 登录小红书后重试。"}}`。任务状态为 `queued`、`running`、`completed`、`failed`，通过 `stage` 和 `message` 查看当前步骤。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 检查服务与 API 版本 |
| POST | `/api/jobs` | 提交 `{"festival":"圣诞节","recipient":"朋友","budget":200}`，返回 202 和任务 ID |
| GET | `/api/jobs` | 查看最近 50 条任务 |
| GET | `/api/jobs/{id}` | 查看进度及失败原因 |
| GET | `/api/jobs/{id}/report` | 查看报告，报告未生成时返回 409 |
| GET | `/api/jobs/{id}/sample` | 查看已保存的采集记录 |
| POST | `/api/jobs/{id}/retry` | 重新运行失败任务，同一失败任务重复提交会返回同一个重试任务 |

启用访问令牌后，API 请求需携带 `Authorization: Bearer <token>`。电脑 Web 工作台会提示输入令牌。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `web/` | 电脑端工作台，由 Node 服务提供静态资源 |
| `server/index.mjs`、`server/http.mjs` | 服务入口和任务 API |
| `server/jobs.mjs` | SQLite 持久化、队列和重试 |
| `server/research.mjs`、`server/collect.mjs` | 两轮调研、搜索和样本归集 |
| `server/xhs.mjs`、`server/analyze.mjs` | 小红书采集适配器、智谱调用和引用校验 |
| `harmony/` | 鸿蒙 ArkTS 客户端工程 |
| `scripts/probe-xhs.mjs`、`test/` | 采集探针和自动化测试 |

## 检查

```powershell
npm.cmd test
```

自动化测试使用模拟的小红书和智谱响应，覆盖圣诞节、春节和教师节场景，以及两轮筛选、引用检查、HTTP 任务队列、失败重试与重启恢复。采集探针可用于单独检查实际登录和 Chrome 连接。
