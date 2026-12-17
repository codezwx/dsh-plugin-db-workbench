# 数据库工作台 · DeepSeek Harness 插件

在 DeepSeek Harness（DSH）中提供**只读查询**数据库工作台：按工作区注册 SQLite、PostgreSQL 和 MySQL 数据源，按需逐层浏览真实数据库对象，使用带语法高亮与数据库上下文补全的 SQL 编辑器运行单条只读查询，并在有界结果网格中分页、复制或导出。

- GitHub：<https://github.com/codez-yydd/dsh-plugin-db-workbench>
- npm：<https://www.npmjs.com/package/dsh-plugin-db-workbench>
- 已发布基线：`0.1.0`（tag `v0.1.0`，MIT）。本仓库当前为**尚未发布的 `0.2.0-dev.1` 本地预览**，只做本地打包和隔离验证，不推送、不发布。
- 只读是产品硬边界，不是可切换开关。请始终为数据库使用最小权限只读账号。

## 包与兼容性

| 项 | 值 |
| --- | --- |
| 包名 / 插件 ID | `dsh-plugin-db-workbench` / `db-workbench` |
| 当前本地版本 / 许可 | `0.2.0-dev.1` / MIT |
| DSH | `^0.3.0-rc.3`（已在 `0.3.0-rc.3` 隔离 `web` profile 验证） |
| Node | `>=24.10.0`；SQLite 使用内置 `node:sqlite`，无需原生编译 |
| PostgreSQL 客户端 | `pg@8.23.1` + `pg-cursor@2.22.1` |
| MySQL 客户端 | `mysql2@3.27.0` |
| 浏览器编辑器 | CodeMirror 6 + Lezer SQL，离线打包进 `client.js` |

DSH 桌面/CLI 的 Electron 内置 Node 满足要求。普通 PATH 中的 Node 20 可执行语法检查、Node 20 静态检查和纯函数测试，但不能加载 `node:sqlite` 运行完整后端测试。

## 安装与本地打包

### 已发布基线（npm）

```powershell
dsh plugin --profile <实际 profile> add dsh-plugin-db-workbench
```

这条命令安装 npm 上**已发布的 `0.1.0`**，不包含本 README 所述的右侧栏、服务器级数据源、延迟目录和 CodeMirror 编辑器新功能。

### 当前本地预览包（不发布）

```powershell
npm run build:client
npm pack
# 产物：dsh-plugin-db-workbench-0.2.0-dev.1.tgz
```

安装到独立测试 profile，不要覆盖生产 profile：

```powershell
$env:DSH_HOME = 'D:\temp\db-workbench-dsh-home'
$env:DSH_PROFILE = 'web'
$env:DSH_PROFILE_DIR = "$env:DSH_HOME\profiles\web"
# 使用你的 DSH 安装的 lib/bin.js；本机隔离验证使用 DSH Electron 可执行文件并设 ELECTRON_RUN_AS_NODE=1。
dsh plugin --profile web add D:\path\to\dsh-plugin-db-workbench-0.2.0-dev.1.tgz
dsh --profile web --host 127.0.0.1 --port 51731 --no-open
```

> 若从本仓库启动隔离进程，请同时显式设置 `DSH_HOME`、`DSH_PROFILE` 和 `DSH_PROFILE_DIR`。宿主进程可能已继承桌面 profile 的 `DSH_PROFILE_DIR`；仅改 `DSH_HOME` 而留下该变量会把测试连接写入真实 profile。Host 保存位置优先级：`DSH_PROFILE_DIR/plugin-data/dsh-plugin-db-workbench/connections.json`，其次 `DSH_HOME/profiles/<DSH_PROFILE|web>/plugin-data/...`，最后 `~/.dsh/plugin-data/...`。

可从本地 tarball 安装；首次安装时数据库驱动依赖（`pg`、`pg-cursor`、`mysql2`）仍可能需要 npm 网络或已有缓存。浏览器编辑器运行时无需 CDN，只读取包内预构建 `client.js` 和随包分发的 `THIRD_PARTY_NOTICES.md`。

## 原生入口与共享状态

插件只注册正式的 DSH 扩展点，不猜测 DOM，也不在旧「新会话」按钮旁注入快捷按钮。

1. **左侧导航 + 主面板**：`sidebar.panellist` 的「数据库工作台」（order 21）打开 `main` 的 keyed `db-workbench` 面板，可独立于右侧栏使用。
2. **官方右侧边栏**：通过 `sidebarRightTabs` 注册 `dsh-plugin-db-workbench/rightbar`（kind `db-workbench`，`priority: 'extension'`，`multiple: false`）及 guide 卡片（order 40），并通过正式槽位 `sidebar.right.pane.tab` 渲染主体。先打开 DSH 原生右侧边栏，在「开始」引导页点击「数据库工作台 / 在当前会话右侧只读查看数据库结构并运行 SQL」卡片即可；替换的是右栏引导页，中央会话保持不变。

右侧栏是**按会话**的原生表面，没有会话上下文时不要假设存在独立入口；左侧导航与主面板仍可用。`sidebarRightTabs` 通过 Cordis 4.2 的 `ctx.inject(['sidebarRightTabs'], ...)` 延迟接入；缺少右侧服务的自定义壳不会因此失去左侧入口。`package.json` 的 `dsh.client.inject` 声明了官方 `@deepseek-ai/dsh-client-ui-sidebar-right` 模块依赖。

左右同屏时两个 pane 观察同一份连接选择、活动数据库/schema、SQL 草稿、加载/错误状态与结果。请求由共享模块级管理器按资源键拥有（非每个 React 组件各一套），取消按实例引用计数：任何 pane 卸载时只有在最后一个 pane 离开才中止在途请求；另一个 pane 继续显示结果或取消后的稳定状态。切换工作区会中止旧请求并清掉旧工作区的元数据缓存；草稿/结果留在内存中，切回时按新连接重新按需加载结构。

## 典型使用

1. 选择工作区。连接元数据按工作区隔离；不同工作区不能复用连接 ID 或密码。
2. 「新增数据源」并选择引擎。SQLite 填相对工作区路径；PostgreSQL / MySQL 填服务器级连接信息。可先「测试连接」，成功后再保存。
3. 展开连接根节点：
   - **SQLite**：一次性读取 `main` schema 的表/视图/列（旧版行为，返回 `truncated` 标记）。
   - **MySQL**：连接根 → 可见数据库（搜索 + 每页 40 个分页）→ 展开/选择数据库加载表与视图 → 展开表加载列。
   - **PostgreSQL**：连接根 → 可见数据库 → 展开/选择数据库加载可见 schema → 选择/展开 schema 加载表与视图 → 展开表加载列。
   每层只发所需的只读元数据请求；加载失败显示映射后的权限/不可用错误并可重试；任一上限触发时显示「已截断」提示，不静默漏数据。
4. 点击数据库名称设活动数据库；PostgreSQL 再点击 schema 名称设活动 schema。点击表/视图在结果面板打开分页表数据，并同步该表所属上下文。子页大小默认 50 行，下一页按实际返回行数推进 offset。
5. 在只读 SQL 编辑器中输入查询，按 `Ctrl/Cmd+Enter` 运行；有选区时快捷键和「运行选中」只执行选区，「运行全部」执行整个草稿。编辑器顶部同时显示连接摘要与明确的数据库/schema 上下文。运行中禁用运行操作，但草稿仍可编辑；清空只清该连接草稿。
6. 结果面板显示行数、列数、NULL 数、耗时与分页；可复制 TSV 或导出当前已交付页为 CSV。错误只显示裁剪/脱敏后的安全消息。

### SQL 编辑器与补全

- `src/editor.js` 使用 CodeMirror 6 + `@codemirror/lang-sql`，`npm run build:client` 用 esbuild 离线编入 `client.js`；主题只用 DSH 变量与 `color-mix` 派生色，按 SQLite / PostgreSQL / MySQL 方言高亮关键字、类型、字符串、数字、注释等。
- 原生候选弹窗：`Ctrl/⌘+Space` 显式触发，键入及点号后自动触发；`↑/↓` 选择，`Enter` 或 `Tab` 确认，`Escape` 关闭。`interactionDelay: 0` 使快速确认也生效。
- 补全源自**当前工作区、已注册连接、当前活动库/schema 的真实缓存或按需读取的元数据**，不硬编码业务表，也不跨库猜测：
  - 无前缀表达式可提示方言关键字/类型/函数，以及当前语句引用表的唯一列和 `alias.column`；
  - `FROM`/`JOIN` 后可提示当前活动库（MySQL）或当前 schema（PG）的表/视图；
  - MySQL `db.` → 该库表/视图，`db.table.` → 该表列；`table.` / `alias.` 使用当前语句完整文本中的显式别名或默认别名，支持别名声明位于光标之后或下一行；无 `FROM` 的 `table.` 只在明确活动库内查真实表；
  - PostgreSQL `schema.` → 该 schema 表/视图，`schema.table.` → 该表列；单段限定名按别名/当前 schema 真实表/可见 schema 解析，不把数据库名当作跨库限定符；
  - SQLite `main.` → 当前表/视图，`main.table.` 或表别名 → 列；
  - 支持反引号、双引号、方括号和 `_` 开头的标识符；必要时补全插入会为该方言安全加引号（MySQL 反引号，PG/SQLite 双引号）。
- 别名/限定名解析覆盖 `--`、`#`、块注释、字符串与分号语句边界。补全不是完整 SQL 语义分析器：复杂子查询、CTE、逗号连接列表或同名歧义不强行猜测，无法唯一解析时宁可不返回错误候选。
- 补全触发的未缓存对象/列按需请求并写回缓存；失败在树或编辑器下方以可访问的提示显示。切换工作区/连接/活动库/schema 或 CodeMirror 中止上下文后，迟到的成功或错误响应都被丢弃，不会把旧库候选插入或把旧错误显示给新库。

## 服务器级连接与元数据

### MySQL

- 一个注册连接对应一个服务器地址（kind/host/port/username/TLS），`database` 是**可选的「初始数据库」**。留空时保存记录不包含 `database` 键，不会发送空串或假默认库；`0.1.0` 已保存的 `database` 值继续兼容，并作为初始活动库。
- 测试连接/列出可见库使用只读会话；`databases` 操作始终用无默认库的连接执行 `SHOW DATABASES` 并过滤系统库，即使旧记录的初始库已删除或权限变窄，也仍能发现该账号可见的实例数据库。
- SQL 控制台在未选择活动库时处于**真正无库模式**：不发送 `database`，因此 `SELECT VERSION()`、`SHOW DATABASES`、`SELECT * FROM db.table` 等全限定只读查询可直接运行；未限定表由 MySQL 返回原生错误并映射为 `DB_NO_DATABASE_SELECTED`。不需要为能跑 SQL 而随便选库。
- 选中活动库后，`tableData` 与 `query` 将该库作为连接目标；MySQL 语法仍允许在 SQL 里显式写其他有权限的 `db.table`。表数据/查询兼容旧调用：未传 `database` 时表数据使用 `schema` 作为数据库名，显式 `database` 与 `schema` 不一致会被拒绝。
- 元数据只查所选库：`information_schema.tables` 按 `TABLE_SCHEMA=?` 取表/视图（上限 2000 + `truncated`），`information_schema.columns` 按库/表参数取列（上限 512）；可见数据库上限 5000，超限显式 `truncated`。不扫描整实例列。
- 每次操作使用独立只读连接、`SET SESSION TRANSACTION READ ONLY`、`START TRANSACTION READ ONLY`、`@@transaction_read_only=1` 校验及会话 `max_execution_time`；`multipleStatements: false`。MySQL 内部 `1044/1142/1143/1227` 权限、认证、TLS、无库/库不存在等错误映射为稳定 UI 错误码。
- `SHOW` / `DESCRIBE` 只读语句由方言门控允许；写入、DDL、多语句等拒绝。

### PostgreSQL

- 一个注册连接对应一个服务器地址与一个可编辑的**引导数据库**，默认 `postgres`（不假设所有服务器都有 `postgres`，可改成实际可连接的维护库）。旧记录的 `database` 保留为引导库。
- 引导库只用于连接并列出有 `CONNECT` 权限、允许连接且非模板的数据库（`pg_database` + `has_database_privilege`，按名排序，上限 5000 + `truncated`）。选择活动库后后续 schema/对象/列/表数据/查询都在该库的新 worker 连接中执行。
- **单数据库语义**：不模拟跨库查询。`schemas` 查当前库中有 `USAGE` 的可见 schema（过滤系统 schema，上限 500 + `truncated`）；`objects` 按选定 schema 查可读表/视图等 relation（上限 2000 + `truncated`）；`columns` 按库/schema/表取列（上限 512 + `truncated`）。每层参数化、不整库扫描。
- SQL 上下文明确显示 `database.schema`。PostgreSQL 查询 API 除了活动 `database` 还接受所选 `schema`；只读事务内先对经过校验的标识符安全加双引号执行 `SET LOCAL search_path TO "<schema>"`，再执行 SQL，所以补全出的未限定 `SELECT * FROM records` 与用户选择 schema 一致，不会误读同库 `public` 同名表。不拼接未引用的输入。
- 每次独立 `pg.Client`；密码异步回调显式提供，避免 `pg` 读取 `PGPASSWORD`/`pgpass`；只读 `BEGIN TRANSACTION READ ONLY`、local `statement_timeout`/`lock_timeout`/`idle_in_transaction_session_timeout`，核对 `transaction_read_only`，游标限量，finally 回滚关闭。

### SQLite

- `sqlitePath` 只能是所选工作区内已存在的相对普通文件；拒绝绝对路径、盘符、UNC、`..`、空段和越界符号链接/真实路径。
- 每次操作独立短生命周期子进程以 `readOnly: true, allowExtension: false` 打开，`PRAGMA query_only=ON; trusted_schema=OFF` 后安装 authorizer；仅允许只读 SELECT/CTE、白名单函数和 `main` 读取；目录元数据用受控 `table_xinfo`，用户 SQL 不继承该权限。
- 仍为一个连接一个工作区文件，直接浏览 `main`；`catalog` 保持旧版完整树结构，条目/列超上限时带 `truncated`。

### TLS 与密码作用域

- TLS 仅 `verify-full`（默认）和 `disable`；不提供不校验证书的 `require`。`disable` 明文只用于明确信任的本机/隔离测试网络；MySQL `caching_sha2_password` 在无 TLS 时不会自动取未受信 RSA 公钥，测试等隔离 fixture 若使用旧认证插件只是该 fixture 的显式设置，不是产品安全建议。生产应启用 `verify-full` 并配置受信证书。
- 密码只存在 Host 进程私有内存，不写入 `connections.json`、日志、URL、argv 或子进程环境；仅在隔离 worker 的私有 `operation.secrets` 中传递，驱动 target 不含密码。API 只返回 `hasPassword` 布尔值；Host 重启需重新输入。
- **凭据作用域为 `[kind, host, port, username, sslMode]`，不包含 `database`**：只改初始库/引导库或切换活动库不会清空也不失去已保存的同身份密码；改主机、端口、用户名、TLS 或引擎才会清旧/要求重新绑定密码。UI 的 `sameCredentialScope` 同步此规则。
- `connections.json` 严格白名单与版本校验；原子临时文件 + `fsync` + `rename`。每工作区上限 100 条，读写共享全局上限 500 条；满额写入在覆盖旧文件前返回 `CONNECTION_LIMIT`，损坏存储返回 `STORAGE_*` 而非半加载。

## 只读边界、预算与安全

- **只读边界**：SQLite authorizer 双层防御；PostgreSQL/MySQL 只读会话/事务 + 独立保守词法门控拒绝多语句、写入、DDL、事务控制、危险函数及 MySQL 可执行注释。UI 徽标明确为「只读查询」。
- 词法门控不是完整 SQL 语义分析器，可能拒绝部分合法但命中禁词的只读查询；安全仍主要依赖数据库只读事务/权限和 SQLite authorizer。不要用管理员或可写账号替代最小权限。
- 每次数据库操作由 Host 启动独立 Node worker；查询/表数据/目录 10 秒、测试连接 6 秒级操作预算，超时或全部 pane 取消时发送 `SIGKILL` 并等待退出。worker 环境过滤 `PG*`、`MYSQL*`、`NODE_OPTIONS`、`NODE_PATH`。
- 请求体上限 256 KiB，响应硬上限 5 MiB，worker IPC 上限 5 MiB；SQL 文本最多 100,000 字节、单结果最多 512 列/32768 字符每格/约 4 MiB 字节预算；UI 查询默认最多 500 行、表数据每页默认 50 行（可调但受 API 上限约束）。超限有明确标志/提示，不把截断当完整结果。
- `NULL`、空串、布尔、数字、二进制预览、JSON 文本、超安全整数 `bigint` 均安全显示；导出/复制对字符串与布尔的首字符 `= + - @ Tab CR` 加前导单引号防电子表格公式注入，真实数字不加前缀。
- TSV 复制把制表符与 CR/LF 换行替换为空格避免跨列跨行；CSV 为 UTF-8 BOM + RFC 4180 引用 + CRLF + 公式防护。复制/导出只处理本次已交付结果，不发额外查询。
- 本插件不注入危险 HTML；自写 UI 只用 React 文本/属性与主题变量。CodeMirror/Lezer 为第三方 MIT 代码，不经 innerHTML 插入数据库内容。

## 构建、缓存与限制

- 源码在 `src/client.js`、`src/editor.js`；`npm run build:client` 用 esbuild 生成仓库根 `client.js`（IIFE，`window.__ModuleLoader__.load`，React 通过宿主 `hostRequire('react')` 保持外部化，避免双 React）。`scripts/build-client.mjs` 读取 esbuild metafile 枚举真正编入浏览器产物的 14 个第三方包，收集各自 `package.json`/`LICENSE` 并生成 `THIRD_PARTY_NOTICES.md`，随 npm 包分发。`devDependencies` 与锁文件锁定版本；发布/运行时不需要 devDependencies 或构建脚本。
- 元数据/结果为模块级内存缓存，随本次页面会话；SQL 草稿按连接 ID 保存于内存；仅工作区 ID 持久化到 `localStorage`（`dbWorkbench.workspaceId`）。整页刷新后草稿/结果/缓存不恢复，连接元数据仍在（密码需重输）。
- 结果面板 LRU 最多 3 个连接底部结果、SQLite catalog LRU 6 个；懒加载元数据按连接/库/schema/表分键，切换工作区清除该工作区元数据，连接编辑/删除清相关缓存。编辑/清空只影响该连接。
- 已知限制：右侧栏由 DSH 会话上下文提供；跨库 PostgreSQL 查询不支持；MySQL 默认无库时未限定表需先选活动库或写 `db.table`；补全不解析任意复杂 SQL；未完整验证暗色主题、极窄/触屏与屏幕阅读器人工走查、真实 CA/TLS 证书端点；连接暂不支持 SSH 隧道/代理/自定义 CA 表单。数据库原生类型到 JSON 的映射保留安全表示，不保证所有厂商扩展类型语义。

## 测试与验证

```powershell
npm run check          # Node 20 可跑：host/client/lib/scripts/src 语法
npm run test:node20    # Node 20 静态：bundle 可加载、注入契约、字典/CSV/转义
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test   # DSH Electron Node 24：完整后端/客户端/编辑器测试
```

- `test/backend-v2.test.js`：MySQL 可选库省略、PG 引导库默认、v0.1 记录兼容、凭据作用域不含数据库、懒元数据服务/API 严格字段、SQL 门控、驱动行映射与上限、错误码。
- `test/unit.test.js` + `test/sqlite.test.js`：原有 API/结果预算/存储上限/密码隔离回归；真实 `node:sqlite` 只读授权、文件哈希不变及硬超时恢复。网络 `catalog` 现在明确拒绝为 `INVALID_OPERATION`。
- `test/client.test.js`：预构建产物可加载，左侧与原生右栏槽位注册/guide 定义，旧会话快捷 HOC 已移除，缺少右侧服务时左侧仍注册；中英文字典 key/占位符 parity 与新表单/补全提示文案；CSV/TSV 公式注入与通用结果助手。
- `test/editor.test.js`：完整语句别名（含 FROM 在光标后）、MySQL/PG/SQLite `db.`/schema/table/别名/无 FROM 回退点号、限定/引号/下划线标识符、精确替换 from、不跨库误选同表名、当前 scope 错误可见、scope 变化或 CodeMirror abort 后迟到错误不报告。
- 真实隔离验收使用独立临时 MySQL 8.0.46 datadir/随机回环端口，生成 235 个授权合成库与同库 `synth_000`/`synth_234` 同名表不同字段，不连接系统 `MySQL80` 服务；在真实 DSH 隔离 profile 安装 `0.2.0-dev.1` tarball，用实际 Chrome 操作：官方右侧 guide 卡片 → 右栏工作台、空初始库连接测试/保存、235 库搜索与 6 页分页、无库模式 `SELECT VERSION()`、选第 235 库、CodeMirror 高亮、`db.`/`table.`/别名后点号自动候选与 Enter/方向键/确认、实际查询返回对应字段。
- 独立复核还用真实隔离原生 PostgreSQL 17（引导库 `postgres`、多数据库、带引号/连字符 schema 与对象、权限过滤）验证可见数据库/schema、同名表隔离、`SET LOCAL search_path` 后无前缀查询命中所选 schema、未授权拒绝；所有证据均为合成数据，临时文件/服务不进入 npm 包或 Git 提交。

### 已知未完整验收

- 未对真实企业 PostgreSQL/MySQL 版本矩阵、所有厂商数据类型、TLS 真实证书端点或生产网络做完整验收；TLS 选项依据驱动配置与单元测试，仍应在目标部署自备只读账号和证书验证。
- 暗色主题、极窄移动宽度、屏幕阅读器人工体验未做完整人工走查；自动化验证以 Chromium 为主。
- 自动测试不连接任何外部数据库服务；真实数据库 fixture 仅按需本地/隔离启动并回收。
