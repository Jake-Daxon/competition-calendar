# 云大竞赛日历

在 Windows 上解压项目后双击 **Start.cmd**。它会启动本地服务并在浏览器打开 `http://127.0.0.1:8765`。需要 Python 3.10 或更新版本（安装时可选择将 Python 加入 PATH），不需要额外安装 Python 包；启动程序也会尝试使用 Codex 附带的 Python。接手开发请看 [HANDOFF.md](HANDOFF.md)。

- **备赛月**是默认页：显示今天到下月同日，保留本周已过去的几天。日历下面是连续赛程，按日期列出参赛资格、组队和导师、材料及官方链接。点日历节点跳到赛程对应条目并高亮；「另 N 项」跳到当天完整赛程。
- **自然月**显示整月，可前后翻页。两种日历只显示报名、交件等最后期限。标记报名或晋级后，相应阶段有明确日期的期限才会出现。可从目录更新状态。
- **全部赛事**收录 111 项，按当前最近事项排序；晚一些的日期、估算窗口、过去记录和未确认日期分开。估算只按月份显示，带依据链接，不排进日期格，不触发截止提醒。有来源不等于已有新一轮报名通知。
- **日历首页**显示重点来源的检查缺口及待核对公告数。从「查看待核实」可打开官方来源。未录到未来的首阶段期限也可能是本届已经结束、下一届日期尚未录入。
- **公告与待核实**显示公告变动、日期更正和读取失败的来源。学校公告中尚未匹配目录的报名线索也保留在这里，核对后可手动记录日期。

## 手动更新

点击日历首页或「公告与待核实」里的 **现在查公告** 开始联网。页面会显示本轮读取成功、失败、新公告与改期的数量。浏览器打开时会定期读取本机日历，关闭页面后，本机服务在约两分半钟无访问时退出。手动发起的更新会先完成。需要使用时再次双击 **Start.cmd**。

检查结束后会弹出本次统计，列出新增公告、赛项、日期更正及失败原因。每次检查都保存在本机数据库，可通过「更新日志」回看并下载为 TXT。

## 来源和本地记录

初始日程来自 `data/schedule.json`，学校目录在 `data/catalog.json`。项目会检查可访问的校内公告列表和已知公开网页。多数新公告会进入待核对区，只有能匹配当届原文的明确规则才会自动修改日期。登录系统、群消息、扫描件和无法读取的附件需手动核对，网站改版也可能使自动发现漏报。可从目录或工具栏「记一个日期」，并保存原文链接；人工更正不会被自动更新覆盖。

传智杯赛道、三创赛报名横幅、软件测试大赛公告直接读取官网提供的数据。传智杯和三创赛的日期规则适用于已核实的届次，更换届次时会提示核对新页面。软件测试大赛的公告保留官方详情链接，供核对各赛项的报名期限。

报名状态、进度、手动日期和检查记录都存在本地 `data/local.sqlite3`。要备份，先关闭日历服务再复制该文件。服务只监听本机。

## 导出公开浏览版

在项目目录运行 `python export_web.py`，生成同级目录 `competition-calendar-public/index.html`。该单文件可直接双击浏览，也可上传到静态网站托管。导出会读取初始赛程和本机已确认的官方日期更新，个人报名进度和手动记录留在本地。要刷新公开数据，在本地日历完成「现在查公告」后再次导出，覆盖托管端同名文件。

## 本机检查后自动同步到手机网页

配置一次 OSS 后，点击「现在查公告」就会自动比较本机与 `calendar.daxon.xin` 的公开数据和前端版本。有变化时上传同一个 `index.html` 并核对线上版本。本机更新日志会记录发布结果。手机打开或刷新时会弹出新发的报名期限和改期，同一浏览器每个版本自动弹一次。收藏、筛选和个人添加的日期保存在各自的浏览器里。

在阿里云 RAM 为日历创建一个专用的 OpenAPI 用户，将下面的自定义策略授予该用户。它只处理首页文件和现有文件访问权限。

```json
{
  "Version": "1",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["oss:GetObjectAcl", "oss:PutObject", "oss:PutObjectAcl"],
    "Resource": ["acs:oss:*:*:daxon-calendar-hk/index.html"]
  }]
}
```

双击 `Configure-OSS.cmd`，在本机窗口输入该用户的 AccessKey，地域为 `cn-hongkong`，Endpoint 留空。凭证保存在 Windows 用户目录下的 `.ynu-calendar-oss`，位于项目之外。首次同步也会安装手机版弹窗，即使本轮公开赛程没有改期。此后内容相同会跳过上传。没有配置凭证时日历仍可在本机正常更新。

## 开通网页意见反馈

1. 在阿里云函数计算 3.0 的中国香港地域创建 Python 3.12 函数，入口为 `index.handler`。部署 `feedback_function/` 中的代码，安装其中的 `requirements.txt`（在函数运行环境执行 `pip install -r requirements.txt -t .`）。创建允许 GET 和 POST 的匿名 HTTP 触发器，保留公网 HTTPS 地址和最小实例数 0。
2. 给函数执行角色增加下列策略。函数会把反馈写入现有 Bucket 的专用前缀，每份反馈的对象级 ACL 都为私有。

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["oss:PutObject", "oss:PutObjectAcl", "oss:GetObject"],
      "Resource": ["acs:oss:*:*:daxon-calendar-hk/calendar-feedback/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["oss:ListObjects"],
      "Resource": ["acs:oss:*:*:daxon-calendar-hk"],
      "Condition": { "StringLike": { "oss:Prefix": ["calendar-feedback/*"] } }
    }
  ]
}
```

3. 在自己电脑的 PowerShell 中运行下面几行。填入函数的 `.fcapp.run` HTTPS 地址。最后一行会把随机生成的收件密钥复制到剪贴板，在阿里云函数的环境变量中把它粘贴到 `INBOX_TOKEN`。不要发到聊天或提交到项目。

```powershell
$feedbackUrl = Read-Host 'Function HTTPS URL'
$feedbackKey = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
@{url=$feedbackUrl; token=$feedbackKey} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $env:USERPROFILE '.ynu-calendar-feedback.json') -Encoding UTF8
Set-Clipboard -Value $feedbackKey
```

4. 在本机日历点「现在查公告」，核对网页显示「意见反馈」表单。用手机发送一条测试反馈，再点一次「现在查公告」。本次弹窗里的「新增意见反馈」会列出尚未同步过的留言。
