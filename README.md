# 数据库工作台 · DeepSeek Harness 插件

在 DeepSeek Harness（DSH）侧栏中提供一个**只读**数据库工作台：浏览已注册工作区的 SQLite、PostgreSQL 和 MySQL 数据源，展开表/视图及列，运行单条只读 SQL，并以有界结果网格查看、分页、复制或导出查询结果（验证使用合成数据）。首版已在 DSH `0.3.0-rc.3` 的隔离 `web` profile 中实际安装和操作验证。

- GitHub 开源仓库：<https://github.com/codez-yydd/dsh-plugin-db-workbench>
- npm 包：<https://www.npmjs.com/package/dsh-plugin-db-workbench>
- 首版版本：`0.1.0`（tag `v0.1.0`），MIT 许可

> 只读是产品边界，不是“数据库管理员”替代品。请为网络数据库使用数据库自身的最小权限只读账号。首版不执行写入、DDL、多语句、存储过程或管理命令。

## 包与兼容性

| 项 | 值 |
| --- | --- |
| 包名 / 插件行 ID | `dsh-plugin-db-workbench` / `db-workbench` |
| 版本 / 许可 | `0.1.0` / MIT |
| DSH | `^0.3.0-rc.3`（实际验证 `0.3.0-rc.3`） |
| Node | `>=24.10.0`；SQLite 使用内置 `node:sqlite`，不编译原生模块 |
| PostgreSQL 客户端 | `pg@8.23.1` + `pg-cursor@2.22.1`（纯 JS） |
| MySQL 客户端 | `mysql2@3.27.0`（纯 JS） |
| 仓库 / npm | [codez-yydd/dsh-plugin-db-workbench](https://github.com/codez-yydd/dsh-plugin-db-workbench) / [dsh-plugin-db-workbench](https://www.npmjs.com/package/dsh-plugin-db-workbench) |

DSH 桌面/CLI 的 Electron 内置 Node（本次为 Electron `44.11.5` 的 run-as-node，Node `24.22.3`）满足此要求。普通 PATH 中的 Node 20 只能运行静态/前端语法检查，不能运行真实 SQLite 测试。PNPM 若由 Node 20 执行，安装本包时可能仅给出 `engines.node` 警告；实际数据库驱动由 DSH Host 的 Node 24 进程启动。

## 安装

### 从 npm 安装（推荐）

在已安装 DSH 的环境中，通过 DSH 插件命令把官方 npm 包安装到你的**实际 profile**（将 `<实际 profile>` 替换为 `web`、桌面 profile 名等实际值，不要把占位符原样输入）：

```powershell
dsh plugin --profile <实际 profile> add dsh-plugin-db-workbench
```

也可以在 DSH 的插件管理界面从 npm/本地目录/本地 tarball 安装。首次打开 DSH Web 时可能需要先点预览说明的「继续」，再按 `Escape` 关闭登录/API Key 引导；使用本地只读工作台不需要配置模型密钥。

### 从本地 tarball 或源码安装

在项目根目录生成 tarball：

```powershell
npm pack
# 产物：dsh-plugin-db-workbench-0.1.0.tgz
```

推荐先安装到独立测试 profile。下面只是示例目录，**不要把它对准真实工作区或手工修改生产 profile**：

```powershell
$env:DSH_HOME = 'D:\temp\db-workbench-dsh-home'
# 启动本地 DSH CLI 的方式取决于你的安装；本仓库验证时使用 DSH 安装目录下的 lib/bin.js
# 和 DSH Electron 可执行文件（ELECTRON_RUN_AS_NODE=1）。
dsh plugin --profile <实际 profile> add D:\path\to\dsh-plugin-db-workbench-0.1.0.tgz
dsh --profile web --host 127.0.0.1 --port 51731 --no-open
```

不要把本目录直接复制到 `DSH_HOME` 内。Tarball 用于离线/可复现安装或审阅；上面的 npm 安装命令使用官方 registry 发布的同一版本源码。

### Host 数据写在哪里

Host 只持久化非秘密连接元数据到 `connections.json`：

- 若 DSH 注入 `DSH_PROFILE_DIR`：`<DSH_PROFILE_DIR>/plugin-data/dsh-plugin-db-workbench/connections.json`。
- 否则若设置了官方 CLI 隔离变量 `DSH_HOME`：`<DSH_HOME>/profiles/<DSH_PROFILE 或 web>/plugin-data/dsh-plugin-db-workbench/connections.json`。
- 两者都未设置时回退到 `~/.dsh/plugin-data/dsh-plugin-db-workbench/connections.json`。

真实页面写入测试在启动时显式把 `DSH_HOME`、`DSH_PROFILE`、`DSH_PROFILE_DIR` 指到项目内忽略目录 `.tmp/dsh-home/profiles/web`，确认写入的是 `.tmp/dsh-home/profiles/web/plugin-data/dsh-plugin-db-workbench/connections.json`，不写入用户生产 `.dsh`。密码从不进入此文件。

## 使用

### 两个正式原生入口

插件只注册正式 DSH 客户端槽位，不注入 DOM、不伪造会话标签：

1. `sidebar.session.action`：**新会话行右侧的快捷按钮「数据库」**。它是 HOC，保留 DSH 原有的 `children`（新会话按钮），宽侧栏在行内并排，窄侧栏仅保留图标。
2. `sidebar.panellist`：**侧栏导航中的「数据库工作台」**。

两者都调用 `ctx.layout.selectPanel('db-workbench')`，指向同一个 `main` 面板（`key: 'db-workbench'`）。切到「插件」等其他面板再回来，连接选择、SQL 草稿和稳定结果仍在内存中；取消/离开时正在进行的请求会恢复上一个稳定状态，不会留下永久加载态。

### 典型流程

1. 打开工作台，选择顶部「工作区」；同一 DSH 工作区的不同会话共享连接元数据，不同工作区互相隔离。
2. 点「+ 新增数据源」，选择 SQLite / PostgreSQL / MySQL，填写显示名称与连接字段。可先「测试连接」，成功后再保存。已有 SQLite 连接的编辑对话框中不能改变数据库类型。
3. 保存后连接出现在左侧「数据源」。展开连接根节点查看结构：schema → 表/视图 → 列（名称、类型；SQLite 主键/可空信息用于列提示）。结构读取失败或取消可重试。
4. 点击表或视图名打开分页表数据。每页默认 50 行，支持上一页/下一页；下一页按**实际交付的行数**推进 offset，不只按请求 limit。无 `ORDER BY` 时行顺序由数据库决定，不保证稳定排序。
5. 在「只读 SQL 编辑器」输入 SQL。每个连接有独立草稿；没有选区时 `Ctrl/Cmd+Enter` 或「运行」执行全部草稿；有选区时按钮变为「运行选中」，快捷键只执行所选文本。选区存在时仍可点「运行全部」显式执行整段（多语句会被拒绝）。
6. 结果面板显示 SQL 或表数据、行列/NULL 计数、耗时和分页状态；失败时显示匹配的错误类别与说明。可「复制」TSV 到剪贴板或「导出 CSV」下载当前页已交付结果。
7. 数据源行尾可编辑名称/目标或删除连接。删除只移除 Host 保存的元数据与本次运行密码，不修改数据库文件。

## 连接与安全语义

### SQLite

- `sqlitePath` 只能是工作区内的相对路径：拒绝绝对路径、盘符、UNC、`.`/`..`、连续空段、反斜杠/斜杠混用导致的逃逸，并再次用真实路径确认仍包含于注册工作区。文件必须已存在。
- 每次操作用独立短生命周期子进程打开 `DatabaseSync(file, { readOnly: true, allowExtension: false, ... })`，先 `PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;`，再安装 SQLite authorizer。
- 用户查询、测试连接和表数据只允许 SELECT / 只读 CTE / 白名单函数与 `main` 内读取；写入、DDL、ATTACH、PRAGMA、虚拟表探测、`load_extension`、`readfile`/`writefile` 等被拒绝。只对无列读取（`COUNT(*)` 产生的 `second === '' && third === null`）放行，普通列读取要求 `main`。目录结构读取使用专用 catalog 模式，仅额外允许受控的 `table_xinfo` 元数据；用户 SQL/表数据不继承该权限。
- 不加载扩展、不创建临时表/触发器、不改库。真实测试对写入/DDL/ATTACH/PRAGMA/多语句/危险函数拒绝前后比较文件 SHA-256 与字节一致。

### PostgreSQL

- 每次操作独立 `pg.Client` 连接；密码通过异步密码回调显式提供，避免 `pg` 在空密码时读取 `PGPASSWORD`/`pgpass`。子进程环境过滤 `PG*`、`MYSQL*`、`NODE_OPTIONS`、`NODE_PATH`。
- 每连接执行只读事务（`BEGIN TRANSACTION READ ONLY`）、本地 `statement_timeout`/`lock_timeout`/`idle_in_transaction_session_timeout`，核对 `SHOW transaction_read_only = on`；读取用限量游标，finally 回滚并结束连接。
- TLS 模式首版只有 `verify-full`（默认，`rejectUnauthorized: true`、最低 TLS 1.2、校验主机名与证书链）和 `disable`。不提供不校验证书的 `require` 模式。证书信任遵循 **Node TLS 信任配置**（由 Node 的 `rejectUnauthorized` 与信任 CA 配置决定，不等同于“必然使用系统信任库”）；UI 不提供自定义 CA/客户端证书或额外信任开关。

### MySQL

- 每次操作独立 `mysql2` 回调连接，显式 `multipleStatements: false`；先 `SET SESSION TRANSACTION READ ONLY`，再 `START TRANSACTION READ ONLY` 并核对 `@@transaction_read_only = 1`；设置会话 `max_execution_time`，读取达到上限即销毁连接停止继续取数。
- TLS 首版只有默认 `verify-full`（身份校验、`rejectUnauthorized: true`，证书信任遵循 Node TLS 信任配置）和 `disable`。**关闭 TLS 时凭据与结果明文传输**；MySQL 8 的 `caching_sha2_password` 在关闭 TLS 时不会自动向未受信服务器索取 RSA 公钥。遇到该认证/TLS 限制时，应优先启用更安全的 `verify-full` 并为服务器配置受信的 Node TLS 证书链，不要关闭证书校验或降低认证安全。UI 在关闭 TLS 时也会提示该限制。
- 目录只列出非系统 schema/表/视图/列；表数据使用标识符引号与参数化 LIMIT/OFFSET。

### 密码与存储

- 元数据按工作区保存在单个原子写文件（临时文件 + `fsync` + `rename`）：工作区 ID、连接 ID、种类、名称、主机/端口/库/用户、SQLite 相对路径、TLS 模式与时间戳，上限每工作区 100 条、整个存储 500 条。写入与读取共用 500 条上限；满额写入在覆盖现有文件前返回 `CONNECTION_LIMIT`，不会写出重启后拒读的文件。
- 密码只存在 Host 进程内存的私有 `Map`（键含工作区 ID 与连接 ID），API 只返回 `hasPassword` 布尔值，不返回明文/掩码；不写入日志、不进入 URL、argv 或子进程环境。凭据只通过私有 JSON IPC 传给本次操作的独立 worker 的 `operation.secrets`；驱动目标对象不含密码。
- 保存时若同一连接的主机、端口、数据库、用户名或 TLS 目标身份改变，旧密码不会复用，除非同时显式提交新密码；测试草稿目标身份改变也不沿用旧密码。可勾选「清除本次运行中保存的密码」。Host 重启/`dispose` 后所有内存密码消失，需要重新输入。
- 编辑对话框仅在目标身份与已存记录完全相同且 `hasPassword` 为真时提示留空可沿用密码；否则显示需输入新密码/清除旧密码的说明。
- `connections.json` 版本严格校验：损坏、非支持格式、超限或非白名单字段会导致明确 `STORAGE_*` 拒绝，不加载半份记录。

## 只读 SQL 与结果边界

### 语句门

- 仅接受单条语句。通过字面量/注释感知的方言词法保守过滤拒绝多语句、写入/DDL/ATTACH/PRAGMA/事务等非只读首关键字；PostgreSQL 处理单引号、双引号标识符、嵌套块注释与 dollar-quote 字符串，MySQL 处理引号/反引号/行注释并拒绝 `/*!` 可执行注释、`INTO` 子句及危险函数，SQLite 另有 authorizer 双层防御。
- **这是保守的只读门，不是完整 SQL 语法/语义分析器**：可能拒绝部分合法但命中的查询（例如某些含 `INTO` 字样的 MySQL 查询或不在允许清单的 SQLite 函数），也可能需要数据库自身只读事务/权限澄清边界。不要依赖它替代数据库最小权限账号或审计。
- 错误分类包括 `SQL_NOT_READ_ONLY`、`SQL_MULTIPLE_STATEMENTS`、`SQL_FORBIDDEN_FUNCTION`、`SQL_FORBIDDEN_CLAUSE`、`SQL_FORBIDDEN_COMMENT`、`READ_ONLY_DENIED`、`DB_SYNTAX_ERROR`、`DB_AUTH_FAILED`、`DB_TLS_ERROR`、`DB_OBJECT_NOT_FOUND`、`QUERY_TIMEOUT` 等；对浏览器不回传堆栈、内部路径、驱动原始诊断或秘密，错误文本经裁剪并对秘密值脱敏。

### 超时与隔离进程

- 每次数据库操作（含测试连接、目录、表数据、查询）由 Host 启动一个独立 Node 子进程；SQLite 复用同一机制。超时对整个操作预算生效：查询/表数据 10 秒、目录 10 秒、测试连接 6 秒。触发超时或浏览器取消时向子进程发送 `SIGKILL`，等其退出后才结束请求；Host 还跟踪并等待所有在途 promise 与写队列，防止服务销毁后的孤儿任务。
- 选择子进程而不是 `worker_threads.Worker.terminate()`：实测同步 `node:sqlite` 递归查询在原生步骤返回前不会响应 Worker terminate，无法保证硬超时；独立短生命周期进程由操作系统终止，随后全新查询可继续。回归测试用无终止递归 CTE 验证硬超时和恢复。
- 驱动内服务器端预算比 Host 外层预算少 1 秒左右（PG statement timeout、MySQL `max_execution_time`），以便由数据库先停止长查询，再由外层保证最坏情况。运行中取消/卸载还会中止 HTTP 请求并杀死当前 worker。

### 结果预算

- 单次查询最多请求 `maxRows` 行（API 1–1000，UI 默认 500；默认表数据 `limit` 1–200、UI 50，`offset` 0–10,000,000）；SQL 文本上限为服务校验 100,000 字符且只读门校验 100,000 UTF-8 字节，HTTP 请求 256 KiB，响应硬上限 5 MiB，worker IPC 消息硬上限 5 MiB。
- 单结果最多 512 列，超出返回 `RESULT_TOO_WIDE`；单元格最多 32,768 字符（过长显示省略号并计入截断数）；整体结果预算 4 MiB。第一行必要时自动缩减单元格长度以至少容纳首行；后续行若超出总字节预算则停止，并设置 `byteTruncated`/`rowTruncated`/`truncated`/`truncatedCells`/`estimatedBytes` 等标记。
- 网格最多渲染约 30,000 个单元格，超出时只显示前部并给出提示；数据/导出仍以该次响应已交付的行为准，不偷偷把截断行当作完整结果。表数据 `hasMore` 在存在 look-ahead 原始行或因字节预算丢弃行时都为 true；下一页 offset 仍按实际 `rowCount` 推进，避免跳过未显示行。
- `NULL` 在网格中显示为 `NULL` 徽标，空字符串显示 `""`，数字右对齐；真实 `bigint` 在安全整数范围内转为 number，超出安全范围以十进制字符串保留，避免精度丢失；二进制以十六进制预览+字节数呈现。`json` 等对象值按受限文本截断。

### 复制与导出公式注入防护

- 数据库来源的字符串（含列标题、文本单元格）若首字符为 `=`、`+`、`-`、`@`、制表符或回车，CSV 与 TSV 都会前置一个单引号 `'`，避免 Excel/LibreOffice 等把数据库内容当公式执行；真正的数值类型（`typeof value === 'number'`）不前缀、不引号，保持数值语义。
- CSV：UTF-8 BOM、RFC 4180 的逗号/双引号/换行引用（先公式防护再引用），CRLF 行结束；`NULL` 为空字段。TSV：复制到剪贴板，制表符、CR/LF 替换为空格避免跨行/跨列；`NULL` 为空字段。Windows 剪贴板可能把 TSV 换行规范为 CRLF。
- 导出 CSV 文件名为 `dbw-<连接名>-<table|query>-<序号>.csv` 的清洗形式，仅当前已交付结果，不发起额外查询。复制/导出不增加写入或权限。

## 首版限制与延期能力

- 只做只读：不提供 INSERT/UPDATE/DELETE/DDL、事务控制、存储过程调用、多语句批处理、执行计划 UI、查询历史持久化或保存密码/密钥链。
- SQL 编辑是纯文本编辑，不提供完整补全/诊断器；表结构读取为保守上限（目录条目/列过多可能标记截断），不显示索引、触发器、约束编辑器或分区细节。
- 缓存是模块级内存 LRU（每个页面实例最多 3 个结果面板、6 份目录），不是持久化；刷新页面后 SQL 草稿和当前结果不恢复，工作区选择和 Host 连接元数据保留。浏览器仅保存上次工作区 ID 到 `localStorage`（键 `dbWorkbench.workspaceId`）。
- 网络数据库驱动采用纯 JS；支持 PostgreSQL/MySQL 常用标量类型的安全 JSON 表示，首版不承诺所有厂商类型、几何/大对象流式传输或服务器游标分页；查询最多 500 行界面交付，表数据逐页读取。
- TLS 只支持默认严格验证或显式关闭；无自定义 CA、双向 TLS、SSH 隧道、代理/特殊 socket 连接串；主机只接受 IP 字面量或严格主机名。SQLite 只读相对工作区文件，不支持 URI 参数、加密 SQLite 扩展或内存库。
- 不使用 DOM 注入或 `dangerouslySetInnerHTML`；全部渲染经 React 文本/属性转义，CSS 只用 DSH 稳定主题变量与派生色，无硬编码颜色。暗色主题、极窄手机宽度和屏幕阅读器未做完整人工验收。

## 测试与验证记录

### 仓库内自动测试

无测试框架依赖，使用 Node 内置 `node:test`。运行环境分别验证：

```powershell
# 仅静态/语法/前端纯函数，Node 20 可跑
npm run check
npm run test:node20

# 完整测试必须由 DSH Electron Node >=24.10 运行（run-as-node）
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test
```

- `test/node20-static.test.mjs`：跨平台枚举语法检查；manifest/版本/引擎/导出；在无 `node:sqlite` 的 Node 20 VM 中加载预构建 `client.js`，核对注册三个槽位、HOC 保留 `children`、字典一致性与公式防护纯函数。
- `test/client.test.js`：用最小 React mock 验证 `inject`、三个注册项及选项、快捷 HOC 渲染与 `selectPanel('db-workbench')` 同一目标、中英字典全部 key/占位符一致、无危险 HTML、无硬编码色值且仅引用允许的 DSH/局部 CSS 变量；CSV/TSV 公式防护、NULL/数字/引号/换行/制表符、网格渲染上限辅助函数。
- `test/unit.test.js`：公开元数据/图标/locale/数据目录解析（含 `DSH_HOME` 回退）；API 严格字段白名单/请求大小/错误码/非 2xx 泛化/无 CORS；连接输入主机、端口、路径、TLS 模式校验；各方言只读 SQL 门与危险函数/注释；结果大整数、NULL、截断与预算；500 条存储读写上限与失败不覆盖；工作区隔离、密码目标作用域/清除/不落盘/不回显/不跨目标复用、在途操作清理与 `dispose`。
- `test/sqlite.test.js`：真实 `node:sqlite` 合成 fixture 的 test/save/list、表/视图/列目录、分页表数据、重复列、NULL、大整数、允许的 CTE/窗口/JSON 函数；写入/DDL/ATTACH/PRAGMA/多语句/危险函数全部拒绝且文件哈希与字节不变；路径逃逸、跨工作区不存在、真实 API 路由、坏存储拒绝、重启后无密码但元数据保留；350ms 无终止递归 CTE 硬超时终止 worker 并随后成功查询。Windows 下测试环境不允许创建文件符号链接时该子断言会明确诊断；真实 Windows junction containment 已由独立复核验证。
- 默认自动测试不启动网络数据库服务；PG/MySQL 驱动核心路径（真实连接、目录、表数据分页、只读查询与拒绝）由独立复核分别在本机隔离临时 MySQL 8.0.46 实例与 **PGlite PostgreSQL wire 兼容服务**中验证。**PGlite wire 实测不等同于原生 PostgreSQL 服务器实测**；本次没有使用原生 PostgreSQL 服务器或真实 TLS 证书端点做端到端验证，相应 TLS 握手仅按驱动配置审查，使用方仍应在目标部署环境验证。真实 Windows junction containment 由独立复核验证；本机普通测试触发符号链接权限诊断时不影响该结论。

最近一次本机结果：`npm run check`（16 个源码文件）通过；`test:node20` 在 Node `20.19.4` 通过；完整套件在 DSH Electron Node `24.22.3` 下通过（17 项，含真实 SQLite 和超时）。

### 隔离 DSH 真实页面验收

在项目内忽略目录 `.tmp` 建立隔离 `DSH_HOME`、`web` profile、合成 SQLite 工作区 A/B 与合成 MySQL/PostgreSQL 测试数据，不接触真实业务库、其他仓库或生产 profile。使用最终 tarball 经 `dsh plugin --profile web add` 安装，真实 Chrome 无头浏览器（1440×900，另做 720×900 窄屏检查）结果为：

- 两个原生入口均打开同一 `.dbw-root`；快捷入口底边 `104` 高于工作区标题顶边 `274`。新会话行原有 `children` 保留。
- 新增 SQLite 数据源：测试连接显示 `连接成功 · SQLite 3.54.1 · … · 已确认只读会话`，保存后写入 `.tmp/dsh-home/profiles/web/plugin-data/dsh-plugin-db-workbench/connections.json`；结构树显示 `main`、表、视图与展开列；重新打开/重启 Host 后可继续读取。
- `events` 表分页实际为 `50 → 50 → 20` 行并回到上一页；默认第一页 `NULL 7`。查询重复列、`NULL`、大整数 `9007199254740993` 字符串和数字列右对齐，结果正确。
- 选区 `Ctrl+Enter` 只执行第一段；带分号的完整两段运行由 Host 拒绝为 `SQL_MULTIPLE_STATEMENTS`；`DELETE FROM items` 被首版只读门拒绝并在 UI 显示。
- 「复制」TSV 和「导出 CSV」下载（文件名 `dbw-Synthetic-SQLite-query-0.csv`）均验证前缀单引号公式防护、真实数字不前缀、NULL/引号/逗号行为符合上述语义。CSV 还验证 UTF-8 BOM、CRLF 和引号转义。
- 切到「插件」再经侧栏原生入口或快捷入口返回，SQL 草稿与结果保留；工作区 B 显示空数据源，切回 A 恢复连接/草稿/结果；编辑显示名称写回隔离存储。
- 拦截真实 `query` 请求延迟 2.6 秒，查询加载中切走再返回：无永久 loading、无错误、运行按钮恢复可用，随后新查询成功显示 `42`。
- 720×900 视口下 `.dbw-root` 与文档宽均为 720、`scrollWidth === clientWidth`，无横向溢出；截图中编辑后结果被清空是预期的元数据失效行为，草稿保留。
- 匿名无 token 的 `POST /api/dbWorkbench` 被 DSH 宿主鉴权拒绝（HTTP 401）；未添加任何 CORS 头。独立复核另行确认双原生入口和匿名 401。

截图为隔离合成数据，不包含真实业务内容；证据文件位于项目忽略目录 `.tmp`（不提交、不随 tarball 发布）。

### 验证范围与已知限制

- 已实测：真实 SQLite（`node:sqlite` 3.54.1）、隔离 MySQL 8.0.46、PGlite PostgreSQL wire 兼容服务、真实 Windows junction containment、DSH 双原生入口、匿名 401、最终 tarball 的真实页面 SQLite 流程与延迟取消恢复。PGlite wire 测试不代表原生 PostgreSQL 存储引擎、真实运维环境或全部服务器版本。
- 未完整验收：真实 PostgreSQL 原生服务器（如 PostgreSQL 8/15 等版本）、真实 TLS 证书端点握手、暗色主题、极窄手机宽度（如 390px）和屏幕阅读器人工验收。TLS 路径目前依据驱动配置、单元测试和代码审查判断，不应视为真实 TLS 端点实测。
- 默认自动测试不启动交易型网络数据库压力/并发；首版不覆盖写入、DDL、事务管理、原生编译依赖、所有厂商扩展类型、SSH 隧道或自定义 CA/双向 TLS。
- 发布后的源码、问题和版本说明以 GitHub 仓库与 npm 页面为准；本地 `.tmp` 验证证据不随 npm 包或 Git 提交分发。
