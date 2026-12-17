# 数据库工作台 · DeepSeek Harness 插件

在 DeepSeek Harness（DSH）中提供数据库工作台：按工作区注册 SQLite、PostgreSQL 和 MySQL 数据源，按引擎懒加载真实的表、视图、物化视图、存储过程与函数，使用带语法高亮与上下文补全的 SQL 编辑器执行 **单条自动提交的读写 SQL**，并显示返回行、受影响行数或数据库错误。

- GitHub：<https://github.com/codez-yydd/dsh-plugin-db-workbench>
- npm：<https://www.npmjs.com/package/dsh-plugin-db-workbench>
- 已发布公开基线：`0.1.0`（tag `v0.1.0`，MIT）。本仓库当前是**待审查、尚未发布的 `0.2.0-dev.2` 本地预览**，只做本地打包、隔离验收与审查交付，不推送、不发布、不移动 tag、不安装到用户桌面 profile。
- `0.2.0-dev.2` 已移除只读产品限制；仍使用最小权限数据库账号，所有写操作由用户显式在编辑器或生成的 SQL 中执行。

## 包与兼容性

| 项 | 值 |
| --- | --- |
| 包名 / 插件 ID | `dsh-plugin-db-workbench` / `db-workbench` |
| 当前预览 / 许可 | `0.2.0-dev.2` / MIT |
| DSH | `^0.3.0-rc.3` |
| Node | `>=24.10.0`；SQLite 使用内置 `node:sqlite` |
| PostgreSQL 驱动 | `pg@8.23.1`、`pg-cursor@2.22.1` |
| MySQL 驱动 | `mysql2@3.27.0` |
| 浏览器编辑器 | CodeMirror 6 + Lezer SQL，离线打包进 `client.js` |

普通 PATH 中的 Node 20 可执行语法检查与纯静态检查；完整后端和真实 SQLite 需要 Node 24（如 DSH Electron 的 `ELECTRON_RUN_AS_NODE=1`）。

## 安装与本地打包

公开 npm 上的已发布版本仍是 `0.1.0`，不包含以下新能力：

```powershell
dsh plugin --profile <实际 profile> add dsh-plugin-db-workbench
```

预览包（本地打包，不发布）：

```powershell
npm run build:client
npm pack
# 当前产物：dsh-plugin-db-workbench-0.2.0-dev.2.tgz
```

安装到**独立测试 profile**，不要覆盖生产/桌面 profile：

```powershell
$env:DSH_HOME = 'D:\temp\db-workbench-dsh-home'
$env:DSH_PROFILE = 'web'
$env:DSH_PROFILE_DIR = "$env:DSH_HOME\profiles\web"
# dsh 为你的 DSH 安装入口；本机隔离验收使用 DSH Electron 可执行文件 + ELECTRON_RUN_AS_NODE=1。
dsh plugin --profile web add D:\path\to\dsh-plugin-db-workbench-0.2.0-dev.2.tgz
dsh --profile web --host 127.0.0.1 --port 51731 --no-open
```

> 启动隔离 DSH 时必须同时显式覆盖 `DSH_HOME`、`DSH_PROFILE` 和 `DSH_PROFILE_DIR`。宿主进程可能继承桌面 profile 的 `DSH_PROFILE_DIR`；仅改 `DSH_HOME` 而保留继承值会把连接元数据写到桌面 profile。Host 保存位置优先级：`DSH_PROFILE_DIR/plugin-data/dsh-plugin-db-workbench/connections.json`，其次 `DSH_HOME/profiles/<DSH_PROFILE|web>/plugin-data/...`，最后 `~/.dsh/plugin-data/...`。

可从本地 tarball 安装；首次安装数据库驱动依赖仍可能需要 npm 网络或已有缓存。浏览器编辑器运行时无需 CDN，只读取包内预构建 `client.js` 和随包分发的 `THIRD_PARTY_NOTICES.md`。

## 原生入口与共享状态

1. **左侧导航 + 主面板**：`sidebar.panellist` 的「数据库工作台」（order 21）打开 `main` 的 keyed `db-workbench` 面板，可独立于右侧栏使用。
2. **官方右侧边栏**：通过 `sidebarRightTabs` 注册 `dsh-plugin-db-workbench/rightbar`（kind `db-workbench`、`priority: 'extension'`、`multiple: false`）和 order 40 的 guide 卡片，再通过正式槽位 `sidebar.right.pane.tab` 渲染主体。打开 DSH 原生右侧边栏，在「开始」引导页点击「数据库工作台」卡片即可；替换的是右栏引导页，中央会话保持不变。旧 `sidebar.session.action` HOC 与新会话旁快捷按钮已移除，不会复活。

右侧栏是按会话提供的原生表面，没有会话上下文时不要假设有独立入口；左侧与主面板仍可用。`sidebarRightTabs` 通过 `ctx.inject(['sidebarRightTabs'], ...)` 延迟接入，缺少右侧服务的自定义壳仍保留左侧入口。

左右 pane 共享连接、活动对象、控制台列表、草稿、结果与错误；取消按引用计数，只有最后一个 pane 卸载才中止在途请求。按连接/库/schema/对象身份分键的元数据缓存和请求状态不共用错键。

## 连接与上下文

- **MySQL**：服务器级连接；「初始数据库（可选）」留空时不保存 `database` 键。根节点先列有权限的可见数据库（过滤系统库，最多 5000 + `truncated`）。未选活动库时查询为真正无库模式：不发送默认库，可执行 `SELECT VERSION()`、`SHOW`、全限定 `db.table` 或 `CREATE DATABASE`（若账号有权限）；未限定表由服务器报 `DB_NO_DATABASE_SELECTED`。改初始库不会清同身份密码；凭据作用域仍是 `[kind, host, port, username, sslMode]`。
- **PostgreSQL**：一个连接对应服务器地址和可编辑的引导数据库，默认 `postgres`。可见数据库来自 `pg_database` + `has_database_privilege`（最多 5000 + `truncated`），可见 schema 来自 `pg_namespace` 权限过滤（最多 500 + `truncated`）。每个查询短连接，安全加双引号执行 session-scoped `SET search_path TO "<schema>"` 后执行单条语句，因此未限定对象命中用户选中的 schema。不模拟跨库查询。
- **SQLite**：只能打开所选工作区内的已存在相对路径普通文件，拒绝绝对路径、盘符、UNC、`..`、空段和越界链接/真实路径。读写版保留工作区文件边界，继续禁用扩展加载、`ATTACH`/`DETACH`、`VACUUM INTO`。
- 密码只在 Host 进程私有内存并经隔离 worker 私有操作传递，不写入 `connections.json`、日志、URL、argv 或子进程环境；API 只返回 `hasPassword`。重启 Host 需重新输入。Host 写入仍使用严格白名单、上限和原子落盘。

## 分组对象树与刷新

- **SQLite**：读取 `main` 的真实表/视图与列，不伪造存储过程、函数或 schema。目录元数据使用受控 `table_xinfo`。
- **MySQL**：库 → `表 (n)` / `视图 (n)` / `存储过程与函数 (n)`。对象来自当前库的 `information_schema.tables`（表/视图上限 2000 + `truncated`）；例程来自 `information_schema.routines`，区分 `FUNCTION` / `PROCEDURE`。表与视图共享同一套身份键和加载路径，但视图有独立图标/分组与 DDL 菜单。
- **PostgreSQL**：库 → schema → 表/视图/物化视图/外部表/例程分组。表、分区表、普通视图、物化视图 (`m`)、外部表 (`f`) 与例程分开映射；函数与存储过程来自 `pg_proc`，每个重载是独立条目，以 OID 作为 `identity`，显示 `name(pg_get_function_identity_arguments(oid))` 真实签名与返回类型/语言，权限过滤后最多显式截断。
- 列元数据按需读取，最多 512 列 + `truncated`；大表/多库不会在打开时整库扫描或预取全部列。数据库列表客户端每页 40、搜索、上一页/下一页与总数摘要。
- 对象行的展开箭头/点击数据/右键「打开结构」都会走同一套按 `[连接, 数据库, schema, 表]` 缓存的列加载。**左键点击表或视图首次即启动实际 columns 请求**，同时去重；不再存在“把已展开但无缓存当 loading、只有重试才发请求”的卡住路径。错误显示明确错误与重试；迟到旧请求带 token 校验，不能覆盖新选对象/连接/schema 的 loading/结果。
- 右键刷新分层失效：数据源刷新清该连接目录并重新加载；库刷新清数据库下 schema/对象/列缓存并重读当前展开项；schema 刷新清该 schema 对象和列并重读展开项；表/视图刷新只清该对象列并重新请求。其他作用域缓存不被误用。
- 视图/例程默认不伪装成表：表/物化视图可打开数据；例程留空组外不显示 SQLite 假例程。表/视图/例程定义由独立 `definition` API 获取，失败映射权限/不存在错误。

## 编辑器、补全与多控制台

- CodeMirror 6 + Lezer SQL 按方言高亮关键字、类型、字符串、数字、注释等；主题只使用 DSH 变量与颜色混合。
- 候选匹配为 DataGrip 式排序：大小写无关；精确匹配 > 前缀匹配 > 按顺序的子序列匹配。子序列对下划线/连字符/点/空白分段、驼峰/缩写边界和连续输入赋更高分，所以 `sysu` 能在 `sys_user` 上命中，`SYSU`、`su`、`sysUser` 同样有效，`sync_user` 等普通乱序/较弱命中排在真实前缀/分段命中之后。元数据候选相对关键字有优先权重，真实 `FROM`/点号上下文仍以当前范围表/列为主。
- **过滤/缓存关键点**：源的 `options` 是已经过完整排序的；每个选项 `filter:false`，且不返回 `validFor`，所以 CodeMirror 不会再用内置前缀过滤二次压掉 `sys_user`，也不会拿前一个输入的缓存候选集合当作后续输入有效结果；逐键输入会重新计算。前端在全量已返回对象/列上排序后才交给 CodeMirror，不在排序前 `slice`；后端自身仍有明确的元数据上限和 `truncated`。
- 补全读取**当前完整语句**（含光标后的 `FROM`/`JOIN`/别名）和精确限定符，支持 `db.`、`schema.`、`schema.table.`、`table.`、`alias.` 的懒加载，不跨库猜测同名表。支持反引号/双引号/方括号和 `_`/`$` 等标识符；接受补全按方言安全引用并只替换前缀部分。`↑/↓` 选择、`Enter`/`Tab` 确认、`Escape` 关闭、`Ctrl/⌘+Space` 显式触发；`interactionDelay: 0` 避免快速确认被默认交互间隔吞掉。
- 新开控制台/空缓存时，`FROM ...`、`db.`、`schema.`、`alias.` 和列补全仍通过 provider 的 ensure API 请求当前上下文元数据；失败显示可访问错误并回退关键字。切换工作区/连接/库/schema 或补全请求 aborted 后迟到错误/候选不显示给新上下文。
- **多个查询控制台**：每个连接可保留多个命名的内存页签（含打开的 `.sql` 文件名），编辑器上方可点击切换；每页独立草稿，并锁定其数据源和数据库/schema。右键数据源/库/schema/对象的新建控制台会绑定该目标；切换页签恢复该页目标，执行时使用该页锁定上下文而不是别页或另一库的同名表。现有草稿控制台不会因为左键点表/视图看数据而被静默改目标：只有显式选择数据库/schema、新建绑定控制台或切换页签才改变执行目标。
- **SQL 文件入口**：右键数据源/库/schema/例程可「打开 SQL 文件…」，通过浏览器本地文件选择读入文字并新建控制台，标题为文件名；绑定右键对象所属目标并在执行区提示「文件名 · 连接 · 目标」，避免多库下误写。导出当前页签通过浏览器下载 `.sql` 文件。当前不假装原地回写或云端文件系统；未选择到有效目标时不会后台自动执行任何文件 SQL。

## 右键操作与实际保留范围

右键菜单是自写 DSH 主题样式，支持键盘 `↑/↓/Home/End/Escape`，按实际对象生成，仅渲染已实现动作；没有占位菜单。打开时按实际渲染高度夹紧到可视区域，底部空间不足会向上翻转，超长菜单在自身滚动容器内滚动。

- **数据源**：新建查询控制台、打开 SQL 文件、导出当前控制台、复制连接摘要、刷新数据源、编辑/删除连接元数据；SQLite 数据源另有新建表/视图 SQL 模板。
- **库 / schema**：新建绑定目标控制台、打开目标绑定的 SQL 文件、设为活动库（MySQL 无库模式可用）或活动 schema、刷新对应范围、复制名称；schema 另有 `CREATE SCHEMA` 模板（PG）；MySQL 库与 PG schema 有新建表、新建视图 SQL 模板。
- **表/物化/外部表/视图**：新建控制台、打开数据、打开结构（展开并懒加载列）、查看 DDL/定义、复制 DDL、复制 SQL 方言安全引用后的限定名、生成 `SELECT ... LIMIT 100` 模板；普通表可生成 `ALTER TABLE ... ADD COLUMN` 与 `DROP TABLE` 模板；普通视图在 PG/MySQL 可生成 `CREATE OR REPLACE VIEW` 模板与 `DROP VIEW`；物化视图只生成正确的 `DROP MATERIALIZED VIEW`；**外部表 (`foreign_table`) 不渲染会误导的 ALTER/DROP 普通表模板**，仅保留数据/结构（可用时）/复制/查询等已实现项；定义项在后端不支持或权限不足时返回明确错误而非伪装成功。刷新列只重读该对象。
- **例程**：新建控制台、打开绑定目标 SQL 文件、查看 DDL/定义（PG `pg_get_functiondef` 按 OID，MySQL `SHOW CREATE PROCEDURE/FUNCTION`）、复制 DDL、复制限定名/签名、生成正确 `DROP FUNCTION/PROCEDURE`（PG 带准确的 identity 参数列表）；调用模板只在后端提供带括号的真实签名时渲染（PG 重载/参数数量准确），MySQL 当前例程元数据未取参数签名，因此**不渲染伪空参数 CALL/SELECT 模板**。MySQL 例程树标签仍可浏览定义与删除模板。
- **仅生成的修改/删除 SQL 不会自动执行**：它们写入与目标绑定的新控制台草稿，必须由用户审阅并显式 `Ctrl/⌘+Enter`/运行；不改写原对象、不隐式执行 DDL。所有对象真正执行写操作都发生在用户显式运行 SQL 后。
- **未实现、不声称的范围**：不做 DataGrip 等价；没有数据导入向导、批量导出多对象、结果/结构比较、ER 图、执行计划可视化诊断、触发器/索引/外键/序列独立分组浏览器、对象重命名向导、内联表数据编辑或保存确认弹窗。复制/导出仍仅当前已交付结果页 TSV/CSV；SSH 隧道/代理/自定义 CA 表单未加。高级项目未渲染，不作为占位。

## 读写执行语义、安全边界与已知限制

- **所有用户 SQL 显式运行、单语句、各自自动提交**。Host 的 SQL 预处理仅做语句形态与 SQLite 文件边界校验，不再按只读关键字/函数白名单拒绝 DML/DDL；允许 INSERT/UPDATE/DELETE/TRUNCATE、合法 DDL、CALL/SHOW/EXPLAIN、SQLite PRAGMA/事务外普通语句、例程调用等，实际对象授权由数据库服务器判定。每个 API 请求一条语句；显式顶层 `BEGIN/COMMIT/ROLLBACK/SAVEPOINT` 等事务控制当前不开放（`SQL_TRANSACTION_UNSUPPORTED`），多语句拒绝；但 MySQL `CREATE PROCEDURE/FUNCTION/TRIGGER/EVENT ... BEGIN ...; END`、PostgreSQL dollar-quoted 函数体和 SQLite `CREATE TRIGGER ... BEGIN ...; END` 的内部的分号是单条语句的一部分，必须保持可用。
- **MySQL**：每次独立短连接显式 `SET SESSION autocommit=1`（即使 server global autocommit=0 也真实持久化），移除 `SET TRANSACTION READ ONLY`/`START TRANSACTION READ ONLY`/只读会话检查；`multipleStatements:false`，完整例程体作为单条 query 发送。`ResultSetHeader` 只用于计数/`insertId`/命令，绝不塞进行格；`CALL` 多结果集持续 drain 到 END，保留有限行、汇总所有写入计数与结果集数量，尾部写入不会因 UI 行上限提前截断。保留会话 `max_execution_time` 与 TLS 严格模式。
- **PostgreSQL**：每次新 `pg.Client`，不开启只读事务/不用回滚伪造成功；单条 autocommit 允许 DML/DDL 如 `CREATE DATABASE`（发在事务外）。选中 schema 时先安全引用 `SET search_path` session-scoped；保留 `statement_timeout`/`lock_timeout`。`SELECT`/`INSERT ... RETURNING` 等使用可流式消费的扩展协议并**始终 drain 到命令完成**（即使返回行超过显示上限），仅保留有限行，完成后才报告成功；标准 Result 的 `command`/`rowCount` 用于受影响行。权限/constraint/语法错误按数据库错误映射，不误报成功。
- **SQLite**：以读写模式打开配置工作区文件，启用外键约束（`foreign_keys=ON`），不使用 `readOnly`/`query_only`；仍 `allowExtension:false`、authorizer/形态拦截 `ATTACH`/`DETACH`/`VACUUM INTO`，文件工具函数不可用。允许对配置库执行 DML/DDL/触发器/PRAGMA/VACUUM/REINDEX/ANALYZE；`RETURNING` 写入迭代到底再取实际 `changes`，错误（如外键违反、约束）不返回成功，写入不自动重试。预编译后的实际消耗 SQL 还检查尾部只允许空白/注释，避免静默忽略尾部额外语句。
- **取消/超时/失败**：写语句绝不自动重试；超时或取消由终止隔离 worker 实现。如果写已经发送，取消或超时可能已经提交，UI 明确提示「可能已提交，请刷新数据或查询确认最终状态」并保留/显示相应错误；不把旧结果当新写成功。有查询正在运行时，点表/视图仍展开列，但结果区暂不替换，避免静默 abort 同连接执行中的写；切数据库/schema 树操作也不会隐式取消同连接在途查询。连接切换保留原连接后台请求状态，不让点选动作自动取消已发出的写。显式「取消执行」只作用于当前查询 loading。
- **执行结果 UI 状态**：顶栏不再显示只读徽标/说明，只读相关文案和旧错误映射从字典移除。写成功只在真正成功响应后显示；无结果集时显示命令与受影响行（DML/合理计数），失败/取消/超时不显示成功。结果/导出仍受原行数、字节、列数安全上限约束。
- **预算**：多语句与事务控制之外仍保留请求体/响应体/IPC 字节上限、SQL 100,000 bytes、最多 512 列、单元格 32768 字符、约 4 MiB 字节预算；UI 查询默认最多 500 行、表数据每页 50 行。超限有明确标记。
- **TLS 不变**：PostgreSQL/MySQL 仍是 `verify-full`（默认严格校验证书/主机名）或显式 `disable`；未新增 `require`、未放宽证书校验。MySQL 无 TLS 时不自动取不受信 RSA 公钥，隔离 fixture 的 `mysql_native_password` 仅是该临时环境显式配置，不是生产安全建议。
- 结果值 `NULL`/空串/布尔/数字/JSON 文本/超危险整数表示、TSV/CSV 公式注入防护与安全导出保留；不注入数据库内容到 HTML。完整原始驱动类型/所有厂商扩展类型仍可能以安全文本/数字表示，不是无损二进制传输。

## 构建、缓存与限制

- `npm run build:client` 用 esbuild 将 `src/client.js`、`src/editor.js` 编成根 `client.js`（React 仍外部化通过宿主 `hostRequire('react')`）；从 metafile 实际 bundled 第三方包生成 `THIRD_PARTY_NOTICES.md`（14 个包，随包分发）。`devDependencies` 锁精确版本，运行时不需 devDependencies/构建脚本。
- 草稿/结果/元数据/页签仅模块级内存，整页刷新后不恢复；连接元数据由 Host 保存，密码只在内存。`.sql` 文件读取/导出为浏览器本地文件，不把凭据或数据库内容写回插件配置。
- 已知限制：例程/对象定义权限不足会报可读错误；PG 表 DDL 是从系统目录合成的 `CREATE TABLE` 列定义（非 `pg_dump` 全量索引/约束/权限脚本），视图为 `CREATE OR REPLACE VIEW ... AS <pg_get_viewdef>` 包装，物化视图类似；MySQL 例程签名不显示参数列表，不提供调用模板；SQLite 不提供例程；未实现对象编辑向导/结构同步/诊断可视化等上述菜单范围外项目；复杂子查询/CTE 别名补全不强行猜测；暗色主题/极端窄屏/屏幕阅读器人工验收有限，TLS 真实证书端点与企业版本矩阵未完整验收。

## 测试与验证

```powershell
npm run check          # Node 20 可跑：src/lib/scripts/host 语法
npm run test:node20    # Node 20 静态：产物可加载、注入契约、字典/读写文案、CSV/TSV 与导出
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test test/unit.test.js test/sqlite.test.js test/backend-v2.test.js test/backend-v3.test.js test/client.test.js test/editor.test.js
```

- `test/unit.test.js`：元数据/包版本、存储、预算、SQL 单语句形态扫描与危险/路径边界、凭据与 worker 隔离。
- `test/sqlite.test.js`：真实 Node `node:sqlite` 读写、约束/外键拒绝、DDL/触发器/PRAGMA、`RETURNING`/内部的分号、尾部检测、文件仍限制在工作区且扩展加载禁用；保留旧只读文件哈希与超时隔离回归。
- `test/backend-v2.test.js` + `test/backend-v3.test.js`：连接作用域、懒元数据/权限/API 严格字段；三驱动的读写选项、无只读标志、自动提交/会话设置、对象/例程/组与定义 API；MySQL `CALL`/尾部写入、PG `RETURNING` 超行上限 drain、SQLite FK/写更改计数、错误不误报、不重试与取消提示契约。
- `test/editor.test.js`：完整语句别名/精确替换/限定符/stale 错误；新增 DataGrip 式大小写/分段/子序列排序、`sysu → sys_user`、573 列/603 表长列表前置匹配和空缓存懒读取回归。
- `test/client.test.js`：槽位/右栏 guide/无旧快捷入口；中英文字典 parity 与读写新文案、无只读徽标/旧错误；预构建产物可加载；SQL 组合式函数导出防护；表格/编辑器/树/菜单契约静态回归（含首次点击 columns 请求与 idle 不伪装 loading）。
- **真实隔离验收**：3 个真实引擎 Host 实例均通过，包括 MySQL 写会话 global `autocommit=0` 仍持久化、SQLite 外键拒写、PG 引号 schema/`CREATE DATABASE`/超行 `RETURNING` 等；本机临时 MySQL 8 fixture（独立 datadir、loopback `127.0.0.1:33087`）专门验证读写、对象分组/例程、多条控制台、SQL 文件、刷新、右键/菜单底边上翻与真实 DSH 中文 UI；独立 SQLite 工作区文件验证写入、外键与触发器。所有验收只写入 `.tmp` 隔离数据目录，不连接系统数据库服务，不使用桌面 profile。
- 独立审查的 PostgreSQL 17 fixture 报告覆盖 PG 权限过滤/带引号与连字符标识符/同名表跨 schema/重载例程/定义 API/真实写；本机没有额外宣称未运行的平台矩阵。

### 已知未完整验收

- 未对真实企业 PostgreSQL/MySQL 全版本矩阵、所有厂商扩展类型、真实 CA/TLS 生产端点做完整验收；TLS 选项依据驱动配置与隔离测试，生产应自备只读/最小权限账号和受信证书。
- 暗色主题、极窄触屏与完整无障碍人工走查、导入导出/ER/诊断等未声称的功能不在本轮范围。
