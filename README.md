# wanna 1.0 — 给编码 agent 的意图检查器

**已决定的不再问，缺证据的不猜，出了事能接管。**

Agent 把测试跑绿了，但你敢合并吗？比如数据库迁移和 HTTP 服务各自的测试都过了，真实入口却没等迁移完成就接了流量。测试并没有说谎：它们从没验证过整条启动链。或者项目明明有规范，Agent 改到了旧约束，却没人提醒它回去看。

wanna 是一个给审计 Agent 和维护者用的只读 CLI。它把**本轮改了什么、碰到哪些已登记的约束、哪份证据需要重验**列出来。它不跑你的测试，不替你猜意图，也不要求每个函数补一句 `why`。

例如，业务只要求“失败时两秒内给反馈，重试次数自定”。下次从重试三次改成五次，不必再问人；若证据只测了单次请求，就该重验总等待时间。前提是项目登记了这条约束和对应检查，或者 Agent 提供了当前改动涉及的选择。wanna 不会自行从代码里的数字猜出这条规则。

想理解它为什么这么设计，或需要给审计 Agent 一份交接手册，见 [设计导读](DESIGN.md)。

## 安装和使用

需要 Node.js 22+，运行时不依赖第三方 npm 包。从项目目录构建本地包：

```sh
npm ci --ignore-scripts
npm test
npm pack
npm install --global ./wanna-intent-1.0.0.tgz
```

```sh
wanna scan --root /path/to/project --json
wanna check --base HEAD --json
wanna explain W300-<id> --json
```

可选 `--root` 默认为当前目录；`explain` 必须与产生诊断时使用同样的快照、回执和保护参数。零配置即可扫描文件（Git 仓库及其子目录使用 Git 文件枚举，非 Git 目录使用有界遍历）。默认随包离线使用 Tree-sitter 发现 TypeScript（含 TSX）、Python 和 C# 的命名声明；`--files-only` 恢复纯文件扫描。JSON 的 `subjects` 提供符号名和 1 起始位置，`symbolDiscovery.limits` 单独列出不支持的已知语言、语法恢复和可检测的动态绑定。`W110` 仅表示已发现对象缺少已登记归属，不代表无用途；`W100` 也不表示已穷尽全部动态行为。符号 ID 不取决于行号，但路径、限定名或参数文本变化可能需重新绑定。分支等无法稳定区分的块内声明不授予绑定身份。未分类文件在 JSON 中标记 `file_only`，不额外刷警告。随包运行时或语法损坏属于安装错误，默认退出 2；没有符号级声明时可显式用 `--files-only` 继续，有符号级声明时应修复安装或提供兼容快照。文件引用格式是 `@file.p` + 相对 POSIX 路径的 UTF‑8 十六进制；改名需重新绑定。源码默认不加注释，已有符号适配器可通过 `--snapshot` 传入图。外部快照中的调用和归属边都必须来自策略 `trustedEdgeOrigins` 认可的来源。调用只说明使用关系，不授予意图归属。

在项目根 `.wanna/` 记录 `.war` 声明及 `policy.json`。先确认一个控制实际行为的根，再按需要补充；不会因为全仓有沉积债务而阻断。声明元素是 `decision`（动机、约束、授权）、`warrant`（明确前提和假设的论据）、`evidence`（取证定义，不代表测试通过）。本仓 `.wanna/core.war` 既是例子也是自举门禁输入。

协议 JSON Schema 随包分发。`--snapshot`、`--change` 接受根目录内相对路径；`--receipts` 接受 JSON Lines。签名信封每行 `{"payload":"<原始 Receipt JSON 字符串>","signature":"<标准 base64 Ed25519 签名>"}`，签名覆盖 payload 的 UTF-8 原始字节。策略以 `receiptKeys` 固定公钥；CI 也可使用 `--receipt-key provider=SPKI-DER-BASE64` 注入自己生成的临时公钥，只能用于已批准且未固定密钥的提供方。**不要把候选贡献者提供的命令行或钥匙用于保护门禁。** 无签名或签名错误不会产生有效证据。受信 fail 还需匹配范围、输入、并提供可复核反例描述；测试运行失败本身不能算反例。

| 状态 | 含义 |
|---|---|
| 0 | 检查成功完成且无门禁阻断；不表示所有主张都已获支持 |
| 1 | 检查完成，策略阻断 |
| 2 | 输入、受保护基线或检查器错误，不应放行 |

诊断常见码：W100 分析有限；W110 归属债；W200 当前选择缺意图；W210 冲突；W300 缺证或失效；W400 可信反例。`--json` 返回同一组输入下稳定的 ID、事实和依据路径。候选提示不应被当作人类授权或事实证明。

## 变更后该重验什么

```powershell
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('wanna-demo-' + [guid]::NewGuid())
$created = New-Item -ItemType Directory -Path $scratch -ErrorAction Stop
try {
    $demo = Join-Path $created.FullName 'project'
    New-Item -ItemType Directory -Path $demo -ErrorAction Stop | Out-Null
    $source = Join-Path $demo 'demo.ts'
    $baseline = Join-Path $created.FullName 'baseline.json'

    'function example() { return 1; }' | Set-Content -LiteralPath $source -Encoding utf8 -ErrorAction Stop
    $inventory = wanna scan --root $demo --inventory
    if ($LASTEXITCODE -ne 0) { throw "wanna scan failed (exit $LASTEXITCODE)" }
    $inventory | Set-Content -LiteralPath $baseline -Encoding utf8 -ErrorAction Stop
    'function example() { return 2; }' | Set-Content -LiteralPath $source -Encoding utf8 -ErrorAction Stop
    wanna check --root $demo --compare $baseline --summary
    if ($LASTEXITCODE -ne 0) { throw "wanna check failed (exit $LASTEXITCODE)" }
} finally {
    # Remove only the temporary directory created above, including the baseline outside the demo project.
    Remove-Item -LiteralPath $created.FullName -Recurse -Force -ErrorAction Stop
}
```

在相同项目根下运行。`--inventory` 导出精简 JSON；建议像上例一样用显式绝对路径存到仓外，免得基线本身成为扫描对象。仓外例外只用于由操作方指定的 `--compare`，不授予策略、声明或回执读取权限。摘要 `status=partial` 表示至少一侧覆盖有限；`unavailable` 表示缺乏有效比较输入，变化数为 `null`。零变化只针对实际观察到的范围。`changedPaths` 最多展示 50 条，`changedPathCount` 是全部可定位路径数。`--summary` 输出事实对照 (`observations`)、本次受影响的缺证主张 (`openChecks`，仅 W300) 和其他相关发现 (`findings`，W200/W210/W400)，不列全仓归属债。W200 由已提交的变更选择触发，不是从 diff 猜出来。不传 `--summary` 可以保留完整报告。`check --base <ref> --summary` 和 `--change` 也支持已登记义务的影响摘要，但只有传入旧观察清单才有静态事实的前后对照。

回调变化是静态观察；`not_observed` 表示本次未观察到，不等于证明删除。已登记的检查来自证据对象与提供方输入的依赖；未登记时 `checks` 为空。摘要不执行测试。匹配当前输入的可信回执会关闭相应缺口。比较文件不是受保护基线，也不能给结论补证；严格 CI 仍使用受信输入和既有 `check` 门禁。

## Unity 零配置扫描

`wanna scan --root <工作目录> --json` 可识别当前 Unity 项目或两层内唯一项目；多候选或探测超界时要求明确选择根。该模式只盘点 `Assets` 下的 C#、Prefab、场景、程序集定义及少量项目清单，不读取 Unity 缓存或把贴图逐项计为意图债。`unity.events` 给出支持的文本序列化持久回调（方法名、目标类型、行号与摘要），这些是静态观察，不是调用解析、意图归属或 Play Mode 证据。二进制、不可读或不完整内容会保留覆盖提示。这个默认范围供盘点，不会替换受保护 `check` 的完整输入；可为大型项目的 `check` 提供受信外部快照。

## 自举与可信 CI

```sh
npm run selfcheck
```

自举运行真实回归测试，根据项目快照创建签名回执，再用自身 CLI 检查 `.wanna` 的核心约束。来源、提供方、论据和严格缺证门禁都由 `.wanna/policy.json` 定义。本地自举是维护者的质量检查，**不是敌对候选的信任边界**。

部署到独立 Git 仓库时，将本目录作为仓库根。先保护首次审查通过的 `.wanna/`、workflow、测试和构建工具，并将可信检查设为必需。可用 `--baseline-dir /trusted/checkout` 或 `--base <由宿主确定的提交> --protected-base` 读取基线。保护模式拒绝候选策略和声明语义变化；修改约束需独立审核并更新基线。wanna 不执行声明指定的命令、不访问网络、不上传项目。任何直接读入的 Snapshot 都是宿主提供的数据：可信 CI 必须自己从候选工作区采集，不应相信候选方预制的快照或变更结论。

仓库默认 CI 只做 Windows / Linux 回归、自检及打包，不会启用受保护的外部候选门禁。基线构建、测试和签发须由可信宿主控制；不要在带密钥或写权限的宿主进程直接运行候选程序。

## 许可证

项目采用 [MIT](LICENSE)。随包 Tree-sitter 组件见 [第三方许可](THIRD-PARTY-NOTICES.md)。
