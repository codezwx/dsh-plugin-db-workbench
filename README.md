# 数据库工作台 · DeepSeek Harness 插件

在 DeepSeek Harness（DSH）中提供数据库工作台：按工作区注册 SQLite、PostgreSQL 和 MySQL 数据源，按引擎懒加载真实对象，安全浏览并事务性编辑表数据，可选在 Windows 本机由 DPAPI 加密记住数据库密码，用统一数据提取器复制/导出，并在隔离任务中执行整库原生导出、导入和 SQL 文件。

当前预览为 `0.2.0-dev.5`，npm 预览通道为 `dsh-plugin-db-workbench@next`，本地包文件名为 `dsh-plugin-db-workbench-0.2.0-dev.5.tgz`。本版保留最小权限账号、单条自动提交读写 SQL、分组/受控查询/统一提取器/整库原生传输、第 3 节的表格编辑核心，并新增第 6 节的 Windows DPAPI 本机记住密码（含连接菜单中文修正）。

## 包与兼容性

| 项 | 值 |
| --- | --- |
| 包名 / 插件 ID | `dsh-plugin-db-workbench` / `db-workbench` |
| 当前预览 / 许可 | `0.2.0-dev.5` / MIT |
| DSH | `^0.3.0-rc.3` |
| Node | `>=24.10.0`；SQLite 使用内置 `node:sqlite`，只在隔离 worker 中加载 |
| PostgreSQL 驱动 | `pg@8.23.1`、`pg-cursor@2.22.1` |
| MySQL 驱动 | `mysql2@3.27.0` |
| 浏览器编辑器 | CodeMirror 6 + Lezer SQL，离线打包进 `client.js` |

普通 PATH 的 Node 20 可做语法与纯静态检查；完整后端、真实 SQLite 和原生传输需要 Node 24（例如 DSH Electron 的 `ELECTRON_RUN_AS_NODE=1`）。

## 安装与本地打包

当前预览 `0.2.0-dev.5` 对应 npm 预览通道 `dsh-plugin-db-workbench@next`，本地包文件名为 `dsh-plugin-db-workbench-0.2.0-dev.5.tgz`。可在 DSH 插件管理中通过预览通道安装，或安装本地 `.tgz`；也可先获取对应 npm 包再安装：

```powershell
npm pack dsh-plugin-db-workbench@next
# 本地包文件名：dsh-plugin-db-workbench-0.2.0-dev.5.tgz
```

从源码打包：

```powershell
npm run build:client
npm pack
# 本地包文件名：dsh-plugin-db-workbench-0.2.0-dev.5.tgz
```

启动独立测试 profile 时，显式设置 `DSH_HOME`、`DSH_PROFILE` 和 `DSH_PROFILE_DIR`（以及测试进程的 `ELECTRON_RUN_AS_NODE=1`）。仅设置 `DSH_HOME` 可能继承桌面 `DSH_PROFILE_DIR`。Host 连接元数据保存在 profile 的 `plugin-data/dsh-plugin-db-workbench/connections.json`；密码默认只在 Host 进程内存中，显式勾选并在受支持平台保存时才有绑定当前 profile 的 DPAPI 密文（见第 6 节）。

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

## 3. 表格编辑、暂存与统一提交（dev.4 核心）

- **本地暂存，不提前发 DML**：双击或 F2 编辑普通单元格，Enter 确认本地草稿，Escape 取消当前输入；工具条提供新增行、删除选中行、撤销选中（单元格/矩形选区撤销改动，行选择取消整行改动；待删除行先恢复并保留此前单元格修改）、全部撤销与统一提交。网格聚焦时 `Ctrl+Enter` 提交整批，输入框内 `Ctrl+Enter` 先确认当前输入再提交；不会拦截 SQL 编辑器快捷键。普通浏览/复制/导出仍只读取数据库已提交结果，新增草稿行不参与提取。
- **三种显式值**：文本输入 Enter 写入字面量（包括空字符串）；`NULL`、`'' 空串`、`DEFAULT` 按钮明确分开。新增行可见列直接在网格中编辑；仅当存在被隐藏的非生成列时才显示默认收起的紧凑「隐藏可填列」区域。新增行留空/`DEFAULT` 会从 INSERT 列清单省略，由数据库求值并提供 NOT NULL/约束等反馈。MySQL/PostgreSQL 既有单元格支持 `SET col = DEFAULT`；SQLite 的 UPDATE 不支持 `SET col = DEFAULT`，按钮禁用并说明（INSERT 仍支持 DEFAULT）。
- **草稿身份与保留**：状态按「工作区 + 连接 + 数据库 + schema + 表」隔离，并只在当前页面内存中共享于左右 pane，不写磁盘；切换工作区、表、筛选、排序、页码可恢复。行标记以完整真实主键的精确值绑定，而非行号；同一单元格重复修改合并，回到首次捕获的原值则移出草稿；新增后删除抵消；已有草稿后的刷新不会覆写首次并发基线。草稿存在时刷新/关闭会触发浏览器离开提示；结果区与工具栏明确提示仅内存保存。
- **列与行类型**：仅真实基础表可编辑。视图、物化视图、外部表只读；MySQL 仅事务引擎（当前要求 InnoDB）开放编辑，PostgreSQL/SQLite 使用本机事务；变更前按真实目录重新校验表/列/生成列/声明主键。生成列不可编辑或赋值。既有普通**主键列本版显式只读**（定位使用原始复合主键；修改其他列、删除和新增仍可用）；无声明主键的表只允许新增/查看，更新与删除禁用，不会把 UNIQUE 索引或可变行号冒充主键。
- **精确值与安全定位**：WireValue 为 `null` / `default` / `text` / `number`（精确十进制字符串）/ `boolean` 标签联合，前端不使用 JS Number 舍入 bigint/decimal；MySQL 使用预编译 `execute` 参数绑定，PostgreSQL/SQLite 使用原生占位参数；标识符来自真实目录并按方言引用，不接收或拼接前端 SQL。隐藏主键需先在列管理中完整显示；BLOB 预览、截断文本、JSON 预览及 PostgreSQL `Date` 毫秒 ISO 序列化（可能丢失微秒）均标记为不可无损编辑/保护值，不能作为键、冲突基线或编辑原始值。
- **单事务整批提交**：`mutateTable` 结构化 API 在一个专用连接上先 `BEGIN`/`BEGIN IMMEDIATE`，按请求顺序执行（前端将删除排在更新前、新增最后，以支持同一事务删除旧行后再新增复用其唯一值/PK），全部成功才 `COMMIT`；任意约束/类型错误回滚整批且保留草稿。每次更新/删除在事务内按完整、非 NULL、声明的真实主键 `SELECT … FOR UPDATE`（SQLite 使用 `BEGIN IMMEDIATE` 串行化写事务），严格比较主键与受保护原始列，绝不以排序规则相等、行号或任意 WHERE 更新/删除。更新仅保护被修改列的首次原始值；删除要求全部非生成列都有可验证的无损原始快照，否则禁用；MySQL 同时关闭静默警告提交（非严格模式截断也回滚）。
- **冲突与结果未知**：其他连接改动受保护列、删除原行或主键变化会成为 `EDIT_CONFLICT` 并整批回滚，不覆盖并发修改；约束失败为 `EDIT_CONSTRAINT` 且明确 `rolledBack:true`。提交请求一旦发出但断线、worker/进程失败或超时，统一报告 `EDIT_OUTCOME_UNKNOWN`，锁定该表编辑/撤销并要求先刷新及用独立连接核对数据库，再由用户显式确认后才可继续；绝不假报回滚/成功或自动重试。
- **提交后的刷新**：成功响应后清空对应草稿并显示提交计数；同一表提交期间冻结筛选、排序、分页、列设置、编辑与连接重配/删除，避免目标漂移或二次提交。提交成功会按原筛选/排序/列投影重新读取当前页；若删除导致原最后一页为空则回退一页显示。随后刷新失败只显示「事务已提交但刷新失败」，不会反说事务失败，也不允许重复提交已清除草稿。
- 编辑能力由 `tableData` 结果附带的 `edit` 能力元数据（真实表类型、事务引擎、主键列序、完整列/生成列信息）声明；`mutateTable` 请求只含绑定目标、结构化操作与上述 WireValue。该能力不改变 SQL 控制台原有的显式单条自动提交语义。

## 4. 统一数据提取器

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

## 5. 整库原生导出、导入与运行 SQL 文件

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

## 6. 本机记住数据库密码（dev.5）

- **入口与默认**：MySQL/PostgreSQL 连接对话框提供「在本机记住密码（Windows DPAPI 加密保存）」。Windows 且系统 PowerShell 5.1 可用时，新建数据源默认勾选，可自行关闭；只有点击「保存」才落盘，「测试连接」绝不保存密文或更改记住偏好。SQLite 没有密码/记住选项。其他平台不提供明文或弱加密回退，勾选框禁用并明确显示仅保留本次 Host 会话密码。
- **状态与操作**：已记住的数据源重开/重启后列表只读信封元数据即可显示「已在本机记住密码」，首次真正使用（查询、目录、表格提交、连接测试、原生工具）时才按需 DPAPI 解密并缓存。编辑时密码框始终为空：留空保持、输入新值覆盖轮换；取消勾选「在本机记住密码」只撤销持久化并保留当前 Host 会话密码直至重启；勾选「清除密码」在点击保存后同时清除本次会话、本机密文与记住偏好。原无持久记录的会话内密码在编辑时可勾选记住并直接保存当前内存值，也可重新输入；仅在本次 Host 内存中的旧语义保持。更改显示名或默认/引导数据库不清除密码；更改主机、端口、类型、用户名或 TLS 模式绝不继承旧密码或旧密文，旧密文在同一次写入中移除并清空会话，需重输（保持勾选则新密码随后按偏好加密）。
- **原子持久化与旧格式兼容**：`connections.json` 仍是 `version:1` 和原有连接元数据数组（记录字段不增加秘密）；可选顶层 `encryptedCredentials` 按连接 ID 保存版本化信封，与连接记录、记住偏好、目标修改、清除或删除在同一次原子替换写入中提交。旧版只读 `connections`、忽略未知顶层键，仍能打开列表；没有该键的旧文件原样工作。信封仅含版本、方案、workspace/connection 标识、绑定指纹与 DPAPI 密文 Base64，不含密码或密码 Base64。
- **Windows DPAPI**：`ProtectedData.Protect/Unprotect` 使用 `CurrentUser` 作用域，附加 entropy 由「固定域 + 规范化 profile 插件数据目录 + workspace + connection id + 类型/主机/端口/用户名/TLS 模式」派生；信封指纹同时绑定这些信息。更换 profile、工作区、连接或目标身份/密文篡改/损坏均无法解密。Host 从可信绝对 `SystemRoot` 拼出系统 `powershell.exe`（默认 `C:\Windows`），不经 PATH 查找；固定脚本、`NoLogo/NoProfile/NonInteractive`、`windowsHide`，合成数据只走私有 stdin/stdout 管道，stdout 有界、stderr 不保留，不把密码/请求 Base64 放入命令参数、环境、文件、日志或 HTTP 响应。无新增 npm 原生依赖、无自生成密钥、无明文回退。已核对 DSH 的 `ctx.credentials`：本地 provider 目前把记录明文写入 profile YAML 且 OS keychain provider 尚未实现，因此不用于数据库密码。
- **API 与 DTO**：`save`/`test` 的 `credentials` 可带可选布尔 `remember`；省略时编辑已有连接保持原记住偏好，新连接默认否。`clearPassword:true` 优先清除全部；密码留空不覆盖现有密码，非空才轮换。返回网络连接 DTO 仅增加布尔 `rememberCredential`、`remembered`、`credentialUnreadable` 与能力字符串 `credentialStorage`（`windows-dpapi`/`unavailable`）；列表顶层同样只多能力字符串。密文、明文、绑定材料与解密错误原文均不穿过 Host 路由，错误统一为安全的 `CREDENTIAL_STORAGE_UNAVAILABLE` / `CREDENTIAL_STORAGE_ERROR` / `CREDENTIAL_UNREADABLE`（UI 有中英说明）。
- **隔离与恢复**：单条损坏/格式错误/无法解密的信封只影响该连接的记住状态，不使整个列表或其他连接失败；可重新输入密码覆盖、取消记住或清除密码恢复。缓存与并发解密按信封签名/当前代际绑定，晚到的旧解密结果不会回填覆盖同时发生的覆盖保存、清除、删除或卸载清理。默认/异常连接失败仍脱敏；PostgreSQL 缺失空密码时的精准 SCRAM SASL 客户端错误映射为 `DB_AUTH_FAILED`，不泄露原消息或密码。
- **已知边界**：DPAPI 保护可防止静置文件直接泄露，但同一 Windows 用户上下文中的恶意代码仍可能调用解密；它不替代磁盘加密或最小权限数据库账号。此能力只记住密码，不保存其他认证方式；Windows 原生 `mysql.exe`/`psql.exe` 从环境接收含中文密码的兼容差异由厂商 CLI 决定，不改变 Node 驱动连接、测试与整库导出导入的凭据解析。

## 已验范围与明确未实现

- 本轮自动化覆盖：分组/树状态与前端纯函数、受控 WHERE/ORDER/投影生成与严格校验、三驱动 cellMeta/generated 元数据、SQLite 真实 worker 读写与表查询分页、native runner/worker 契约、提取器格式与 SQL 字面量/主键/生成列/有损拒绝。
- 隔离真实服务验收目标：MySQL 8.0.46 与 PostgreSQL 17.12 的原生工具路径；SQLite Node 24 的导出/导入/多 SQL；Host API → service → native worker → 浏览器 UI 全链路。独立测试只使用 `.tmp` 内隔离数据库/工作区与合成 fixture，不连接真实用户数据库。
- **不是 DataGrip 全量复刻**。本版只实现第 3 节的直接单元格编辑/暂存/统一提交核心；未实现：多单元格粘贴或填充、持久化草稿与重启恢复、列冻结/列宽重排持久化、用户自定义 extractor 脚本、列映射导入向导、ER 图、数据库对象/数据比较、诊断/执行计划可视化、触发器/索引/外键独立分组浏览、跨库查询。表数据提取的范围仅当前页已交付数据，不负责跨页聚合导出整个筛选结果。
- 表格编辑的明确边界：既有主键列只读（不支持直接改 PK 值，需删除后新增）；视图/物化/外部表、无声明主键表的更新/删除、MySQL 非事务引擎均禁用并给出原因。删除要求整行非生成列都有无损快照，任何 BLOB/截断/JSON 序列化预览或 PostgreSQL `Date`（毫秒 ISO 可能丢失微秒）都会禁用相关编辑或整行删除；SQLite 既有单元格不支持改为 `DEFAULT`。这些保守限制优先于功能覆盖，不用猜测、有损值或无条件语句补足。
- SQL 写类提取目前只识别**主键**，不会把普通唯一索引自动当作行标识；视图/任意查询结果只支持通用格式。SQL 生成不会自动执行；若需运行请审阅后自行复制到控制台并显式运行。
- 对象定义与模型仍非完整 DDL：PostgreSQL 表定义来自目录合成的 `CREATE TABLE`（不含完整索引/约束/权限脚本），视图包装为 `CREATE OR REPLACE VIEW`；MySQL 例程无参数签名不显示调用模板；SQLite 无例程。复杂子查询/CTE 补全、极端窄屏及所有厂商扩展类型未做穷尽验收；参数化 TLS 证书/企业 CA 配置不由本版代替系统/数据库客户端配置。

## 测试命令

```powershell
npm run check          # 语法检查（Node 20 可运行）
npm run test:node20    # Node 20 静态产物检查
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test test/unit.test.js test/sqlite.test.js test/table-editor.test.js test/credentials.test.js test/backend-v2.test.js test/backend-v3.test.js test/backend-v4.test.js test/backend-v5.test.js test/native-transfer.test.js test/client.test.js test/editor.test.js
```

真实 DSH 预览截图、临时数据库和测试 profile 保存在隔离目录中。测试数据和本机配置不随 npm 包分发。
