# wanna

**AI 改完代码后，帮你看清：这次碰了哪些约定，哪些检查值得重跑。**

测试全绿，你却不敢合并。因为你不知道 Agent 改掉的是随手写的默认值，还是三个月前定下的产品承诺。出了故障，你更想知道的是：这份补丁修了根因，还是只让报错消失？

wanna 是给编码 Agent 和维护者用的只读命令行工具。它比较改动前后的状态，并根据项目已经登记的约定和验证关系，指出**哪些证据不能继续用**。不登记也能看变化；有登记才谈得上「这条保证需要重验」。它不执行项目测试，也不靠读源码猜你的本意。

## 一个例子：三次重试能改成五次吗？

单看代码，`3` 可能是硬规定，也可能只是一开始随便选的。Agent 应先查规范和历史，确实没有答案、而且会改变行为，才问人。假设你答：「**两秒内给出反馈，次数你定。**」

以后只要仍在授权范围内，改次数不必再问；但两秒的承诺还在。若那份测试只测了单次请求，就不能用来证明加上退避和界面反馈之后仍在两秒内。**这时该补的是证据，不是再问一遍需求。** wanna 不会自行识别数字代表重试；要检查这项授权，得由 Agent 提供变更中的选择，要检查两秒预算，则要登记主张及对应验证。

## 先试一下，不改你的项目

需要 Node.js 22 或更新版本。下载或克隆本仓库，在 wanna 的源码目录运行：

```sh
npm ci --ignore-scripts &&
npm pack &&
npm install --global ./wanna-intent-1.0.0.tgz
```

在目标项目目录执行 `wanna scan --json` 就能看到文件、可识别的符号和扫描盲区。想看一轮修改带来的差异，用下面这个临时例子（POSIX shell）：

```sh
(
  set -eu
  scratch=$(mktemp -d)
  trap 'rm -rf -- "$scratch"' EXIT
  mkdir "$scratch/project"
  printf '%s\n' 'function example() { return 1; }' > "$scratch/project/demo.ts"
  wanna scan --root "$scratch/project" --inventory > "$scratch/baseline.json"
  printf '%s\n' 'function example() { return 2; }' > "$scratch/project/demo.ts"
  wanna check --root "$scratch/project" --compare "$scratch/baseline.json" --summary
)
```

<details>
<summary>Windows PowerShell 版</summary>

```powershell
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('wanna-demo-' + [guid]::NewGuid())
$created = New-Item -ItemType Directory -Path $scratch -ErrorAction Stop
$demoFailed = $false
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
} catch {
    $demoFailed = $true
    throw
} finally {
    try {
        Remove-Item -LiteralPath $created.FullName -Recurse -Force -ErrorAction Stop
    } catch {
        if (-not $demoFailed) { throw }
        Write-Warning "清理临时目录失败（$($created.FullName)）：$($_.Exception.Message)" -WarningAction Continue
    }
}
```

</details>

摘要的 `changedPaths` 会列出 `demo.ts`。没登记验证，所以 `openChecks` 为空——**这不是“已验收”，是“没有可以对应的检查”**。实际使用时，开工前把 `--inventory` 输出保存到仓外，收尾再把文件路径传给 `--compare`。`--inventory` 打印的是 JSON，不是路径，也不替你写文件。

## 看完摘要，下一步做什么？

| 要看什么 | 在哪里 | 怎么做 |
|---|---|---|
| 代码或配置改到了哪里？ | `changedPaths`，最多 50 条；`changedPathCount` 是可定位的路径总数 | 从路径和 diff 查起，不把路径变化直接当作行为变化。 |
| 有什么可直接对照的事实？ | `observations`，例如受支持的 Unity 文本回调从 `Confirm` 改到 `Preview` | 核对接线；`not_observed` 只是这次没看到，不证明已删除。 |
| 哪条验证要补？ | `openChecks`（`W300`） | 重跑已登记且受影响的检查，或补当前版本和范围的证据。 |
| 有没有需要裁决或修复的问题？ | `findings`（`W200`、`W210`、`W400`） | 缺决定或有冲突时先查来源；有可信反例时查失败制品和复现条件。 |

`partial` 表示覆盖有限，`unavailable` 表示没有可用的比较依据。零变化只描述观察到的范围。退出码 `0` 是没触发阻断，不是证明一切正确；`1` 是策略阻断；`2` 是输入、基线或执行错误。**收尾审计不替代完整报告或真实运行。**

## 怎么接进现有项目？

1. **先只读试用。** 任意项目都能从文件级开始；离线 Tree-sitter 可以发现 TypeScript / TSX、Python 和 C# 的部分命名声明。缺归属（`W110`）是账，不是死代码；扫描看不清（`W100`）是盲区，不是通过。
2. **只登记一个常改的行为。** 比如支付提交、存档加载、角色跳跃。规范已经有就引用它，不复制第二份正文。`.wanna/` 与代码一起评审，业务源码默认不加注释；不要用 `main()` 的调用关系替全仓认领意图。
3. **把验证接到现有测试流程。** 写下 `evidence` 只是登记取证方式。可信运行器提交绑定当前输入的签名回执，才是验证结果。局部单测、真实入口冒烟和指定设备上的试玩各回答不同问题，不互相顶替。

Unity 默认扫描还可以识别唯一的近层项目，观察部分文本 Prefab 和场景的序列化回调；这不证明回调在运行时真的接对。需要跨文件语义时，可由外部适配器生成 [Snapshot](schemas/snapshot.schema.json) 再导入；wanna 没有内置 SCIP 或 Roslyn 导入器。大仓对照仍可能要重扫。

日常也可以用 `wanna check --base HEAD --summary` 看基于 Git 的影响，或用 `wanna explain <诊断 ID>` 查看依据（把 ID 换成实际值，使用原输入）。更多选项见 `wanna --help`，诊断、受保护 CI 和自举见[设计导读](DESIGN.md)。

## 许可证

[MITNC-1.0](LICENSE)。随包组件见[第三方许可](THIRD-PARTY-NOTICES.md)。
