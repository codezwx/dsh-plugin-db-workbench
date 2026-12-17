# 数据库工作台 · DeepSeek Harness 插件

在 DeepSeek Harness（DSH）中提供数据库工作台：按工作区注册 SQLite、PostgreSQL 和 MySQL 数据源，按引擎懒加载真实对象，安全浏览受控的表数据，用统一数据提取器复制/导出，并在隔离任务中执行整库原生导出、导入和 SQL 文件。

`0.2.0-dev.3` 是 `0.2.0` 系列的公开预览版，通过 npm 的 `next` 标签安装。稳定版 `latest` 为 `0.1.0`。上一版预览 `0.2.0-dev.2` 已解除只读产品限制，本版保留最小权限账号、单条自动提交读写 SQL 的能力，并新增以下四组能力。

## 包与兼容性

| 项 | 值 |
| --- | --- |
| 包名 / 插件 ID | `dsh-plugin-db-workbench` / `db-workbench` |
| 当前预览 / 许可 | `0.2.0-dev.3` / MIT |
| DSH | `^0.3.0-rc.3` |
| Node | `>=24.10.0`；SQLite 使用内置 `node:sqlite`，只在隔离 worker 中加载 |
| PostgreSQL 驱动 | `pg@8.23.1`、`pg-cursor@2.22.1` |
| MySQL 驱动 | `mysql2@3.27.0` |
| 浏览器编辑器 | CodeMirror 6 + Lezer SQL，离线打包进 `client.js` |

普通 PATH 的 Node 20 可做语法与纯静态检查；完整后端、真实 SQLite 和原生传输需要 Node 24（例如 DSH Electron 的 `ELECTRON_RUN_AS_NODE=1`）。

## 安装与本地打包

在 DSH 插件管理中安装 `dsh-plugin-db-workbench@next`。也可以下载指定版本的包，再在插件管理中安装本地 `.tgz`：

```powershell
npm pack dsh-plugin-db-workbench@0.2.0-dev.3
```

从源码打包：

```powershell
npm run build:client
npm pack
# 当前预览产物：dsh-plugin-db-workbench-0.2.0-dev.3.tgz
```

启动独立测试 profile 时，显式设置 `DSH_HOME`、`DSH_PROFILE` 和 `DSH_PROFILE_DIR`（以及测试进程的 `ELECTRON_RUN_AS_NODE=1`）。仅设置 `DSH_HOME` 可能继承桌面 `DSH_PROFILE_DIR`。Host 连接元数据保存在 profile 的 `plugin-data/dsh-plugin-db-workbench/connections.json`，密码只在 Host 进程内存中。

## 入口、连接与信任边界

- 左侧 `sidebar.panellist` 在 `main` 注册「数据库工作台」；官方右栏 `sidebarRightTabs` 的同一面板通过正式槽位 `sidebar.right.pane.tab` 展示。左右 pane 共享连接、状态与取消引用计数，不依赖独立会话上下文。
- MySQL 支持服务器级连接（可无默认库）、可见数据库列表、无库模式；PostgreSQL 每连接有可编辑的引导数据库和可见数据库/schema；SQLite 只打开工作区内已存在普通文件，拒绝越界、盘符、UNC、`..`、符号链接逃逸和扩展加载。
- 密码仅经 Host 私有内存与隔离 worker 的 IPC 传给驱动或原生工具子进程环境；不出现在连接 JSON、浏览器快照、argv、任务日志或错误消息中。网络连接默认严格 TLS（`verify-full` / MySQL `VERIFY_IDENTITY`），仅显式 `disable` 降级。
- 控制台仍是**单条、自动提交的显式读写 SQL**（事务控制语句、多语句、危险的 SQLite `ATTACH`/`VACUUM INTO` 等仍受限）；读写保护由数据库账号权限决定。写入成功仅在真实成功响应后显示，失败/取消/超时不自动重试且不把旧结果伪装成新写入成功。

## 1. 真正可折叠的对象分组

- 库/schema 下按 DSH 自有样式文件夹显示「表 / 视图 / 例程」及真实数量；MySQL、PostgreSQL、SQLite 均分组，但 SQLite 不会伪造存储过程/函数。例程组覆盖存储过程与函数。
- **默认全部收起**；点击文件夹或键盘聚焦后 Enter/Space 展开/收起，带 `aria-expanded`、可见焦点与缩进子项。折叠时不创建子节点，避免大库一次渲染上千对象。
- 展开状态以「连接 + 数据库 + schema + 组」独立保存；刷新元数据、打开数据、切换选中对象或另一侧 pane 操作不会把分组重置为展开。
- 仍保留点击对象加载列、懒展开真实列、表/视图/例程的定义查看、右键菜单、选中路径恢复及已有草稿目标隔离。刷新作用域只失效对应缓存并保留组状态。
- 已在隔离真实 DSH 右栏验证至少 227 表 / 6 视图 / 30 例程的大库：首次渲染不产生子项、Enter 和点击单组展开、展开后原字段加载正常。

## 2. 表数据网格的受控查询

- 工具栏直接编辑 **WHERE** 与 **ORDER BY**，Enter 或「应用」提交；「清空条件」重置条件与排序。数据库先过滤/排序，然后对结果做**全局分页**（每页默认 50 行，`LIMIT/OFFSET`，保留条件并显示实际范围）。
- 支持表头点击单列排序（升/降/取消）与 Shift+点击追加多列，或手填多列 ORDER BY；列头显示当前排序方向。
- 选中单元格后可「按所选值筛选」：普通值通过安全方言表达式比较，NULL 生成 `IS NULL`；选中值若属截断/BLOB/JSON 预览等有损显示则拒绝生成精确条件。
- **列管理**：可搜索列名，勾选/取消显示列、全选/取消过滤项、恢复默认全部显示。列面板打开时切换复选框不会再被刷新关闭；网格默认显示所有真实列（包括生成列）。
- 每张表保存独立视图态：WHERE、ORDER BY、隐藏列、生成列显隐和列搜索。再次打开表恢复；改变 WHERE/ORDER/显隐列立即回到第 1 页。请求 token 与结果身份防旧响应覆盖；切换对象、翻页、重跑 SQL、刷新列后重置网格选区，复制不会沿用上一条结果的范围。
- 服务端只通过受控 `SELECT` 执行此路径，生成 `SELECT <投影>\nFROM <限定表> [\nWHERE (...)] [\nORDER BY ...] LIMIT ? OFFSET ?`；结果返回 `executedSql`，UI 可展开查看。投影只包含当前可见列，隐藏列不会出现在返回结果、复制或导出中；生成列由真实目录元数据标记，仅影响 SQL 写类提取，不静默从网格消失。
- **WHERE/ORDER 是 SQL 表达式片段**，不是任意 SQL 语句：拒绝顶层 SELECT/WHERE/FROM（SQL 标准 `IS [NOT] DISTINCT FROM` 状态除外）、子句注入、分号、未闭合引号/注释/括号、占位符、MySQL 可执行注释等；片段与自动生成的 `LIMIT/OFFSET` 之间始终用换行隔离，防止尾行注释吞掉分页。MySQL 片段的歧义反斜杠转义被拒绝，以不受 `NO_BACKSLASH_ESCAPES` 影响；右键值筛选则生成模式无关的 MySQL UTF-8 十六进制表达式或标准引号字面量。
- 结果保留列顺序和重复列名（稳定身份为列位置），不自动去重或覆盖。

## 3. 统一数据提取器

工具栏唯一「数据提取器」驱动**复制**和**导出文件**；旧结果栏重复的「复制 / 导出 CSV」已移除，避免选了格式仍复制到整页 TSV/CSV。表格网格聚焦且存在选区时 `Ctrl/Cmd+C` 才走同一提取器，不拦截 WHERE、ORDER、编辑器或普通文本复制。

### 范围与格式

- 范围：当前单元格、矩形选区（拖动或 Shift+点击）、整行（点击行号）、当前页全部交付行；面板始终显示**实际行/列范围**。复制/导出只使用同一格式选择，网格可视裁剪 `limitGridRows` 不影响提取的当前页数据；仍受 DSH 结果传输上限约束。
- 表头开关对分隔符/Markdown 生效；JSON/SQL 自带结构化列信息。格式：CSV、TSV、竖线、分号、JSON、Markdown、SQL INSERT、SQL UPDATE、SQL WHERE 子句。
- CSV/TSV/分号对电子表格公式前缀作防护；真实数值/安全大整数不加文本前缀。字段含分隔符、引号或换行时按双引号规则转义并保留原换行；NULL 为未加引号空字段，空字符串显式写作 `""`，两者可区分。
- JSON 统一输出 `{"columns":[...],"rows":[[...],...]}`：列名数组保留重复列，行是位置数组，不因对象键覆盖丢列；超安全范围 bigint 使用十进制字符串保精度。非 SQL 格式导出的是 DSH 交付的单元格数据；若包含截断文本、BLOB 预览或可能截断的 JSON 文本会提示并非无损备份。
- Markdown 转义竖线、反斜杠并把换行写成 `<br>`。

### SQL 生成的严格条件

- SQL INSERT/UPDATE/WHERE **仅适用于真实基础表数据**；视图、物化视图、外部表或任意查询结果禁用并说明原因。缺少真实列/生成列/主键目录元数据时禁用全部 SQL 写类提取。
- 列名按方言引用（MySQL 反引号、PostgreSQL/SQLite 双引号，内嵌引号加倍），表名按目标库/schema 限定。值区分 NULL 与空串、数字、布尔、bigint 原始十进制（不转浮点）、日期/文本引号；PostgreSQL 含 NUL 文本无法无损失表示时拒绝；SQLite 含 NUL 用 `CAST(X'…' AS TEXT)`；MySQL 含反斜杠/控制字符用 `CONVERT(X'…' USING utf8mb4)`，普通引号用标准双写单引号，不受 sql_mode 改变语义。
- `cellMeta` 对齐每个交付单元：BLOB(`a`)、截断文本(`t`)、JSON/对象文本(`j`)、不可打印占位(`x`) 等无法保证无损的值使 SQL INSERT/UPDATE 禁用并给出原因；WHERE 若键值有损也禁用。不会用网格 BLOB 预览、截断文本或猜测类型生成 SQL。
- **生成列**依据数据库目录元数据（MySQL `EXTRA`/`GENERATION_EXPRESSION`、PG `attgenerated`、SQLite `table_xinfo.hidden` 2/3）自动从 INSERT 列清单与 UPDATE SET 排除；若所选列全为生成列则禁用并说明。
- **SQL INSERT**：当前选区的可写列与所选各行的值构成多行 `INSERT`，绝不自动执行。
- **SQL UPDATE**：要求恰好一行，且存在可确认主键；至少选择一个非键普通列作为 SET。WHERE 使用完整主键（含复合键）的严格相等比较（可能为方言限定标识符）；不赋主键、不生成无条件 UPDATE。没有主键（即使可能有未建模的唯一索引）或主键列被隐藏/投影缺失时禁用；主键值缺失或为 NULL 时禁用——包括 SQLite 某些声明主键实际允许 NULL 的行表，绝不用 `IS NULL` 猜测定位。
- **SQL WHERE 子句**：对所选一行或多行输出完整主键合取；多行用 `OR` 连接每组括号化合取。同样要求完整、非 NULL、无损的主键值。
- 所有 SQL 格式只生成文本供审阅/复制/导出，不自动在控制台或数据库执行；主键、方言字面量与生成列规则有纯函数单测与真实隔离 SQLite/MySQL/PostgreSQL 验收覆盖。

## 4. 整库原生导出、导入与运行 SQL 文件

入口：右键 MySQL/PostgreSQL 的**数据库节点**，或 SQLite 数据源根节点，选择「导出整库…」「导入整库…」「运行 SQL 文件…」。每次任务对话框显示锁定的连接/库/目标、引擎与工具、文件路径、风险说明；缺工具会报错并在表单保留各工具绝对路径入口。任务在独立子进程 worker 中运行，不阻塞 DSH Host 事件循环。

| 引擎 | 整库导出 | 整库导入 | 运行 SQL 文件 |
| --- | --- | --- | --- |
| MySQL 8.0.46 | `mysqldump --no-defaults --protocol=TCP`：指定单库且**不加 `--databases`/`--all-databases`**，因此产物不含 `CREATE DATABASE`/`USE` 回写源；含 `--routines --events --triggers --hex-blob --single-transaction --no-tablespaces --set-gtid-purged=OFF`；写任务临时文件，成功后原子发布 | `mysql --no-defaults --protocol=TCP --batch --binary-mode --local-infile=0` 指向明确目标库；仅允许受控本地元命令（如 DELIMITER/charset），禁止 `source`/`system`/`\!` 等；SQL 内限定名仍由所配置账号权限决定，不默认删库 | 同一受限 `mysql` 批处理，执行整个脚本；失败/取消可能部分提交 |
| PostgreSQL 17.12 | `pg_dump --format=custom --no-owner --no-privileges --file=<临时>`；主机/端口/用户独立参数，数据库名用安全单引号转义的 libpq `--dbname=dbname='…'`，密码仅 `PGPASSWORD` | `pg_restore --exit-on-error --single-transaction --dbname=… <dump>`，先经 `psql` 预检目标**必须是已存在空库**，否则拒绝 | 经 `psql -X -v ON_ERROR_STOP=1` 受控输入；用随机 `\restrict`/`\unrestrict` 限制本地元命令，前缀/文件/后缀以流式异步生成器注入 |
| SQLite（Node `node:sqlite`，隔离 worker） | 在线备份到工作区新文件，成功后原子发布；保留隐式 ROWID 与一致快照 | 仅从工作区输入恢复到**不存在的新目标文件**，任何情况下不覆盖源库或已有目标；先验证输入完整性 | 受控多 SQL 脚本执行器，逐语句处理触发器/分号等语法边界并阻止 ATTACH/VACUUM INTO/扩展；在事务边界报告可能的部分执行 |

- 工具发现顺序为显式路径/目录覆盖或已知绝对路径及 PATH；显式覆盖只接受对应工具的合法可执行文件名（如 `mysqldump`/`mysql`/`pg_dump`/`pg_restore`/`psql`，Windows 可 `.exe` 且大小写不敏感），不接受任意无关 exe。环境变量 `MYSQL_*`/`PG*`/`PSQL*` 不继承；MySQL 额外把 `MYSQL_TEST_LOGIN_FILE` 指向任务私有不存在文件并隔离 history，规避不支持 `--no-login-paths` 的 8.0.46；PG 设 `PGPASSWORD`、`PGDATABASE`、严格 `PGSSLMODE`，隔离 `.pgpass`/service。
- 子进程一律 `spawn(argv, {shell:false})`、无 shell 插值、密码不进 argv/日志；stdout/stderr 有界收集并脱敏（替换账号密码），错误与结果只返回脱敏摘要、退出码和有限日志。原生工具超时/取消会终止整个子进程树并清理任务临时目录；导出临时文件仅在成功后原子替换成品，失败不留下半成品。取消或失败时导入/脚本**可能已经部分执行/提交**，UI 明确警告且绝不自动重试。
- 文件路径仅允许当前选定工作区内的相对路径（不得绝对路径/盘符/UNC/`..`/越界链接）；Host 解析真实路径与授权边界。当前原生任务没有桌面任意文件选择器，也不接受工作区外绝对路径；常规「打开 SQL 文件」仍可把本地文件读进编辑器草稿，两者入口和语义不同。
- UI 状态区分运行中、成功、失败、已取消；成功显示实际工作区产物路径、退出码、耗时与有界日志，失败/取消显示原因与部分执行风险。所有输入先给摘要/风险后由用户点击「显式执行」；不因打开对话框而自动运行。

## 已验范围与明确未实现

- 本轮自动化覆盖：分组/树状态与前端纯函数、受控 WHERE/ORDER/投影生成与严格校验、三驱动 cellMeta/generated 元数据、SQLite 真实 worker 读写与表查询分页、native runner/worker 契约、提取器格式与 SQL 字面量/主键/生成列/有损拒绝。
- 隔离真实服务验收目标：MySQL 8.0.46 与 PostgreSQL 17.12 的原生工具路径；SQLite Node 24 的导出/导入/多 SQL；Host API → service → native worker → 浏览器 UI 全链路。独立测试只使用 `.tmp` 内隔离数据库/工作区与合成 fixture，不连接真实用户数据库。
- **不是 DataGrip 全量复刻**。未实现：直接网格单元格编辑/粘贴写入、冻结列与列宽重排持久化、用户自定义 extractor 脚本、列映射导入向导、ER 图、数据库对象/数据比较、诊断/执行计划可视化、触发器/索引/外键独立分组浏览、跨库查询。表数据提取的范围仅当前页已交付数据，不负责跨页聚合导出整个筛选结果。
- SQL 写类提取目前只识别**主键**，不会把普通唯一索引自动当作行标识；视图/任意查询结果只支持通用格式。SQL 生成不会自动执行；若需运行请审阅后自行复制到控制台并显式运行。
- 对象定义与模型仍非完整 DDL：PostgreSQL 表定义来自目录合成的 `CREATE TABLE`（不含完整索引/约束/权限脚本），视图包装为 `CREATE OR REPLACE VIEW`；MySQL 例程无参数签名不显示调用模板；SQLite 无例程。复杂子查询/CTE 补全、极端窄屏及所有厂商扩展类型未做穷尽验收；参数化 TLS 证书/企业 CA 配置不由本版代替系统/数据库客户端配置。

## 测试命令

```powershell
npm run check          # 语法检查（Node 20 可运行）
npm run test:node20    # Node 20 静态产物检查
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test test/unit.test.js test/sqlite.test.js test/backend-v2.test.js test/backend-v3.test.js test/backend-v4.test.js test/native-transfer.test.js test/client.test.js test/editor.test.js
```

真实 DSH 预览截图、临时数据库和测试 profile 保存在隔离目录中。测试数据和本机配置不随 npm 包分发。
