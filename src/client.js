/* global window, document, fetch, AbortController, Blob, URL, navigator, setTimeout, clearTimeout, requestAnimationFrame */
import { createSqlEditor } from './editor.js'
// DSH loads this prebuilt browser entry from the package's ./client export.
window.__ModuleLoader__.load({
  id: 'dsh-plugin-db-workbench',
  factory(hostRequire) {
    const React = hostRequire('react')
    const { createElement: h, Fragment, useEffect, useId, useRef, useState, useSyncExternalStore } = React
    const NS = 'dbWorkbench'
    const PANEL_ID = 'db-workbench'
    const RIGHTBAR_ID = 'dsh-plugin-db-workbench/rightbar'
    const RIGHTBAR_KIND = 'db-workbench'
    const API_PATH = 'api/dbWorkbench'
    const WORKSPACE_KEY = 'dbWorkbench.workspaceId'
    const DEFAULT_PAGE_SIZE = 50
    const QUERY_ROW_LIMIT = 500
    const MAX_GRID_CELLS = 30_000

    const zh = {
      panel: '数据库工作台',
      rightbarDescription: '在当前会话右侧只读查看数据库结构并运行 SQL',
      title: '数据库工作台',
      readOnly: '只读查询',
      workspace: '工作区',
      workspacePlaceholder: '选择工作区…',
      noWorkspaces: '尚无已注册的 DSH 工作区',
      noWorkspacesHint: '请先在 DSH 中添加工作区，再打开数据库工作台。',
      refresh: '刷新',
      refreshing: '刷新中…',
      sources: '数据源',
      addConnection: '新增数据源',
      editConnection: '编辑数据源',
      deleteConnection: '删除数据源',
      connectionsLoading: '正在读取数据源…',
      connectionsFailed: '无法读取数据源列表。',
      retry: '重试',
      noConnections: '还没有数据源',
      noConnectionsHint: '添加一个只读 SQLite、PostgreSQL 或 MySQL 连接。密码只保留在本次 DSH Host 内存。',
      addFirstConnection: '新增数据源',
      treeLabel: '数据库对象树',
      selectConnection: '选择数据源 {name}',
      expand: '展开',
      collapse: '收起',
      expandNode: '展开 {name}',
      collapseNode: '收起 {name}',
      expandColumns: '展开 {name} 的列',
      collapseColumns: '收起 {name} 的列',
      openTable: '查看 {name} 的数据',
      catalogLoading: '正在读取结构…',
      catalogFailed: '无法读取结构。',
      objectTable: '表',
      objectView: '视图',
      'kind.sqlite': 'SQLite',
      'kind.postgres': 'PostgreSQL',
      'kind.mysql': 'MySQL',
      treeSummary: '{schemas} 个结构 · {tables} 个对象',
      treeTruncated: '对象超过单次读取上限，仅显示已返回部分。',
      columnsCount: '{count} 列',
      primaryKey: '主键',
      nullable: '可空',
      required: '非空',
      noObjects: '没有可见的表或视图',
      databasesLoading: '正在读取可见数据库…',
      databasesFailed: '无法读取可见数据库。',
      databasesEmpty: '该账号没有可见数据库。',
      searchDatabases: '搜索数据库…',
      databaseListLabel: '可见数据库',
      databasePrevPage: '上一页数据库',
      databaseNextPage: '下一页数据库',
      databasePageSummary: '第 {page} / {pages} 页 · {filtered} / {total} 个数据库',
      databaseNoMatches: '没有匹配的数据库。',
      selectDatabase: '选择数据库 {name}',
      databaseActive: '当前',
      schemasLoading: '正在读取可见 schema…',
      schemasFailed: '无法读取 schema。',
      schemasEmpty: '此数据库没有可见 schema。',
      selectSchema: '选择 schema {name}',
      schemaActive: '当前 schema',
      objectsLoading: '正在读取表与视图…',
      objectsFailed: '无法读取表与视图。',
      objectsEmpty: '此范围没有可见的表或视图。',
      objectsCount: '{count} 个对象',
      columnsLoading: '正在读取列…',
      columnsFailed: '无法读取列。',
      columnsEmpty: '没有可见的列。',
      sqlContext: 'SQL 上下文',
      sqlContextNoDatabase: '未选择数据库 · 无库模式（仅可执行限定的只读查询）',
      sqlContextNoSchema: '未选择 schema',
      editorCompletionHint: '补全：Ctrl/⌘+Space · ↑↓ 选择 · Enter/Tab 确认 · Esc 关闭',
      editorTitle: 'SQL 编辑器',
      shortcut: 'Ctrl/⌘+Enter',
      run: '运行',
      runSelection: '运行选中',
      runAll: '运行全部',
      running: '运行中…',
      clear: '清空',
      editorLabel: '只读 SQL 编辑器',
      editorPlaceholder: '在此编写只读 SQL，例如 SELECT * FROM 表 LIMIT 50;',
      editorDisabledPlaceholder: '先新增并选择一个数据源，即可编写并运行只读 SQL。',
      editorHint: '仅支持单条只读查询；有选区时只运行选区。',
      completionError: '补全元数据读取失败：{message}',
      resultTitleQuery: '查询结果',
      resultTitleTable: '表数据',
      resultLoadingQuery: '正在执行只读查询…',
      resultLoadingTable: '正在读取表数据…',
      resultStatsRows: '{count} 行',
      resultStatsColumns: '{count} 列',
      resultStatsNulls: 'NULL {count}',
      resultStatsMs: '{ms} ms',
      resultStatsMsSlow: '{ms} ms（含连接）',
      resultEmptyTitle: '选择一个表，或运行只读 SQL',
      resultEmptyHint: '点击左侧表或视图查看分页数据；在上方编辑 SQL 后按 Ctrl/⌘+Enter 运行。',
      resultNoRows: '查询成功，但没有返回行。',
      resultEmptyTable: '这个表或视图当前没有行。',
      gridLabel: '查询结果网格',
      rowNumber: '行号',
      nullValue: 'NULL',
      emptyString: '空字符串',
      copy: '复制',
      copied: '已复制',
      copyFailed: '复制失败，请检查剪贴板权限。',
      exportCsv: '导出 CSV',
      csvFailed: '无法导出 CSV。',
      pagerPrev: '上一页',
      pagerNext: '下一页',
      pagerRange: '第 {from}–{to} 行',
      pagerRangeEmpty: '第 {offset} 行起 · 0 行',
      truncatedRows: '结果超出单次上限，仅显示前 {count} 行。',
      truncatedBytes: '结果较大，已按传输字节预算截断。',
      truncatedCells: '{count} 个单元格内容过长，仅显示截断后的内容。',
      gridRenderCapped: '为保持界面流畅，网格只渲染了前 {shown} 行（共 {total} 行）；复制与 CSV 仍包含全部已返回行。',
      resultErrorTitle: '执行失败',
      tableErrorTitle: '读取表数据失败',
      tableRetry: '重试读取',
      executedSql: '已执行 SQL',
      dialogNewTitle: '新增数据源',
      dialogEditTitle: '编辑数据源',
      dialogClose: '关闭',
      fieldKind: '数据库类型',
      fieldName: '显示名称',
      fieldSqlitePath: 'SQLite 文件（相对于工作区）',
      fieldHost: '主机',
      fieldPort: '端口',
      fieldInitialDatabase: '初始数据库（可选）',
      fieldGuideDatabase: '引导数据库',
      fieldUsername: '用户名',
      fieldPassword: '密码',
      fieldSslMode: 'TLS 模式',
      fieldClearPassword: '清除本次运行中保存的密码',
      passwordStoredPlaceholder: '已在本次 Host 内存中保存；留空保持不变',
      passwordNewPlaceholder: '输入密码（仅保存在本次 Host 内存）',
      sqlitePathPlaceholder: '例如 data/fixture.db',
      hostPlaceholder: '例如 127.0.0.1 或 ::1',
      initialDatabasePlaceholder: '留空：连接服务器后再选择活动数据库',
      guideDatabasePlaceholder: 'postgres',
      initialDatabaseHint: '只需一条服务器级连接。初始数据库可留空；保存后仍可浏览有权限的数据库，并在列表中选择活动数据库。',
      guideDatabaseHint: '默认 postgres，仅用于连接并列出有 CONNECT 权限的数据库；也可填写其他可连接的维护库。',
      usernamePlaceholder: '数据库用户名',
      sslVerify: '验证证书与主机名（verify-full）',
      sslDisable: '关闭 TLS（disable）',
      sqlitePathHint: '只接受所选 DSH 工作区内的相对路径；拒绝绝对路径、.. 和越界符号链接。',
      securityNote: '密码只发送给本机 DSH Host，不写入插件配置、不写日志、不回显；DSH 重启后需重新输入。请使用只读/最低权限数据库账号。',
      sslVerifyHint: '默认严格校验服务器证书和主机名；自签名证书不会被接受。',
      sslDisableHint: '将关闭 TLS 加密，仅用于明确信任的本机或测试网络。',
      mysqlSha2Hint: '关闭 TLS 时，MySQL 8 的 caching_sha2_password 不会向未受信服务器索取 RSA 公钥；请启用 verify-full 并配置受信的 Node TLS 证书链，不要关闭证书校验或降低认证安全。',
      credentialRebindHint: '主机、端口、用户名或 TLS 模式已改变：本次运行保存的旧密码不会用于新身份或新目标，请输入新密码（或保存时清除旧密码）。更改初始/引导数据库不会清除密码。',
      catalogIdle: '结构尚未读取。',
      readOnlyBoundaryNote: '只读边界：SQLite 只读打开并限制函数与 PRAGMA；PostgreSQL/MySQL 每次操作使用独立只读会话/事务并拒绝多语句与写操作。',
      testConnection: '测试连接',
      testing: '测试中…',
      testSuccess: '连接成功 · {version} · {ms} ms · 已确认只读会话',
      save: '保存',
      saveChanges: '保存更改',
      saving: '保存中…',
      cancel: '取消',
      portInvalid: '端口必须是 1 到 65535 的整数。',
      requiredFields: '请填写必填项。',
      deleteTitle: '删除数据源',
      deleteMessage: '删除「{name}」？将移除保存的连接元数据和本次运行中的密码，不会修改数据库文件。',
      delete: '删除',
      deleting: '删除中…',
      staleNotice: '连接已更新，旧的结构和结果已清除。',
      'errorFallback': '操作失败，请重试。',
      'error.NETWORK': '无法连接本机 DSH 服务，请重试。',
      'error.BAD_RESPONSE': '本机 DSH 服务返回了无法识别的响应。',
      'error.INTERNAL': '发生内部错误，请重试或查看 DSH 日志。',
      'error.WORKSPACE_NOT_FOUND': '此 DSH 工作区未注册，请重新选择。',
      'error.WORKSPACE_INVALID': '工作区路径无效。',
      'error.WORKSPACE_UNAVAILABLE': '已注册的工作区目录不可用。',
      'error.WORKSPACE_CHANGED': '工作区路径已改变，已拒绝访问。',
      'error.WORKSPACE_PATH_ESCAPE': '数据库文件解析到了所选工作区之外，已拒绝访问。',
      'error.SQLITE_FILE_NOT_FOUND': '所选工作区内找不到该 SQLite 文件。',
      'error.SQLITE_FILE_INVALID': 'SQLite 路径不是普通文件。',
      'error.CONNECTION_NOT_FOUND': '此工作区中找不到该数据源，可能已被删除。',
      'error.CONNECTION_KIND_IMMUTABLE': '已有数据源不能更改数据库类型。',
      'error.CONNECTION_LIMIT': '当前工作区的数据源数量已达上限（100）。',
      'error.STORAGE_ERROR': '无法读写插件数据目录，请检查本机磁盘与权限。',
      'error.STORAGE_INVALID': '已保存的连接配置已损坏，已拒绝加载。',
      'error.QUERY_TIMEOUT': '操作超时，隔离执行进程已被终止。请缩小查询范围后重试。',
      'error.OPERATION_ABORTED': '操作已取消。',
      'error.WORKBENCH_DISPOSED': '数据库工作台正在停止或重新加载。',
      'error.READ_ONLY_DENIED': '数据库的只读边界拒绝了这条语句。',
      'error.READ_ONLY_UNAVAILABLE': '无法确认数据库会话处于只读模式，已中止操作。',
      'error.DB_CONNECT_REFUSED': '数据库服务器拒绝了连接，请检查主机、端口与服务状态。',
      'error.DB_HOST_NOT_FOUND': '无法解析数据库主机名。',
      'error.DB_CONNECT_TIMEOUT': '连接数据库超时或连接中断。',
      'error.DB_TLS_ERROR': 'TLS 验证失败，请检查主机名、证书与 TLS 模式。',
      'error.DB_AUTH_FAILED': '数据库拒绝了用户名或密码。',
      'error.DB_DATABASE_NOT_FOUND': '找不到指定的数据库。',
      'error.DB_NO_DATABASE_SELECTED': 'MySQL 未选择默认数据库，且该查询引用了未限定的表；请选择活动数据库或使用 db.table 全限定名称。',
      'error.DB_PERMISSION_DENIED': '数据库账号没有执行此只读操作所需的权限。',
      'error.DB_OBJECT_NOT_FOUND': '找不到指定的表、视图或列。',
      'error.DB_SYNTAX_ERROR': '数据库报告了 SQL 语法错误。',
      'error.DB_ERROR': '数据库返回了错误。',
      'error.DB_CONNECTION_LOST': '数据库连接已断开。',
      'error.DATABASE_ERROR': '数据库操作失败。',
      'error.RESULT_TOO_LARGE': '结果超过传输字节预算。请减少列数或数据量后重试。',
      'error.RESULT_TOO_WIDE': '结果列数超过界面上限（512 列）。请减少查询列。',
      'error.SQL_EMPTY': 'SQL 不能为空。',
      'error.SQL_INVALID': 'SQL 文本无效。',
      'error.SQL_TOO_LARGE': 'SQL 文本超过长度上限（100,000 字节）。',
      'error.SQL_MULTIPLE_STATEMENTS': '一次只能执行一条 SQL 语句。',
      'error.SQL_NOT_READ_ONLY': '首版仅允许只读查询语句。',
      'error.SQL_FORBIDDEN_FUNCTION': '该 SQL 函数被只读安全策略禁止。',
      'error.SQL_FORBIDDEN_CLAUSE': '该 SQL 子句被只读安全策略禁止。',
      'error.SQL_FORBIDDEN_COMMENT': '不允许使用 MySQL 可执行注释。',
      'error.INVALID_IDENTIFIER': '表或结构名称无效。',
      'error.INVALID_OPERATION': '不支持的操作。',
      'error.REQUEST_TOO_LARGE': '请求内容过大。',
      'error.UNSUPPORTED_MEDIA_TYPE': '请求格式不受支持。',
      'error.WORKER_START_FAILED': '无法启动数据库隔离进程。',
      'error.WORKER_PROTOCOL_ERROR': '数据库隔离进程返回了无法识别的响应。',
      'error.VALIDATION': '请求字段无效。',
      'error.NOT_FOUND': '请求的资源不存在。',
    }

    const en = {
      panel: 'Database workbench',
      rightbarDescription: 'Inspect databases and run read-only SQL beside the current session',
      title: 'Database Workbench',
      readOnly: 'Read-only',
      workspace: 'Workspace',
      workspacePlaceholder: 'Choose a workspace…',
      noWorkspaces: 'No registered DSH workspace yet',
      noWorkspacesHint: 'Add a workspace in DSH first, then open Database Workbench.',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      sources: 'Data sources',
      addConnection: 'Add data source',
      editConnection: 'Edit data source',
      deleteConnection: 'Delete data source',
      connectionsLoading: 'Reading data sources…',
      connectionsFailed: 'Could not read the data source list.',
      retry: 'Retry',
      noConnections: 'No data sources yet',
      noConnectionsHint: 'Add a read-only SQLite, PostgreSQL or MySQL connection. Passwords stay in this DSH Host run only.',
      addFirstConnection: 'Add data source',
      treeLabel: 'Database object tree',
      selectConnection: 'Select data source {name}',
      expand: 'Expand',
      collapse: 'Collapse',
      expandNode: 'Expand {name}',
      collapseNode: 'Collapse {name}',
      expandColumns: 'Expand columns of {name}',
      collapseColumns: 'Collapse columns of {name}',
      openTable: 'View data in {name}',
      catalogLoading: 'Reading database structure…',
      catalogFailed: 'Could not read the structure.',
      objectTable: 'Table',
      objectView: 'View',
      'kind.sqlite': 'SQLite',
      'kind.postgres': 'PostgreSQL',
      'kind.mysql': 'MySQL',
      treeSummary: '{schemas} schemas · {tables} objects',
      treeTruncated: 'Objects exceed the per-read limit; only the returned part is shown.',
      columnsCount: '{count} columns',
      primaryKey: 'Primary key',
      nullable: 'Nullable',
      required: 'Not null',
      noObjects: 'No visible tables or views',
      databasesLoading: 'Reading visible databases…',
      databasesFailed: 'Could not read visible databases.',
      databasesEmpty: 'This account has no visible databases.',
      searchDatabases: 'Search databases…',
      databaseListLabel: 'Visible databases',
      databasePrevPage: 'Previous database page',
      databaseNextPage: 'Next database page',
      databasePageSummary: 'Page {page} / {pages} · {filtered} / {total} databases',
      databaseNoMatches: 'No matching databases.',
      selectDatabase: 'Select database {name}',
      databaseActive: 'Active',
      schemasLoading: 'Reading visible schemas…',
      schemasFailed: 'Could not read schemas.',
      schemasEmpty: 'This database has no visible schemas.',
      selectSchema: 'Select schema {name}',
      schemaActive: 'Active schema',
      objectsLoading: 'Reading tables and views…',
      objectsFailed: 'Could not read tables and views.',
      objectsEmpty: 'No visible tables or views in this scope.',
      objectsCount: '{count} objects',
      columnsLoading: 'Reading columns…',
      columnsFailed: 'Could not read columns.',
      columnsEmpty: 'No visible columns.',
      sqlContext: 'SQL context',
      sqlContextNoDatabase: 'No database selected · database-less mode (qualified read-only queries only)',
      sqlContextNoSchema: 'No schema selected',
      editorCompletionHint: 'Complete: Ctrl/⌘+Space · ↑↓ choose · Enter/Tab accept · Esc close',
      editorTitle: 'SQL editor',
      shortcut: 'Ctrl/⌘+Enter',
      run: 'Run',
      runSelection: 'Run selection',
      runAll: 'Run all',
      running: 'Running…',
      clear: 'Clear',
      editorLabel: 'Read-only SQL editor',
      editorPlaceholder: 'Write a read-only query, for example SELECT * FROM your_table LIMIT 50;',
      editorDisabledPlaceholder: 'Add and select a data source to write and run read-only SQL.',
      editorHint: 'One read-only query only; when text is selected, only the selection runs.',
      completionError: 'Could not load completion metadata: {message}',
      resultTitleQuery: 'Query result',
      resultTitleTable: 'Table data',
      resultLoadingQuery: 'Running read-only query…',
      resultLoadingTable: 'Reading table data…',
      resultStatsRows: '{count} rows',
      resultStatsColumns: '{count} cols',
      resultStatsNulls: 'NULL {count}',
      resultStatsMs: '{ms} ms',
      resultStatsMsSlow: '{ms} ms (incl. connect)',
      resultEmptyTitle: 'Choose a table or run read-only SQL',
      resultEmptyHint: 'Click a table or view on the left for paged data, or edit SQL above and press Ctrl/⌘+Enter to run it.',
      resultNoRows: 'The query succeeded but returned no rows.',
      resultEmptyTable: 'This table or view currently has no rows.',
      gridLabel: 'Query result grid',
      rowNumber: 'Row number',
      nullValue: 'NULL',
      emptyString: 'Empty string',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed. Check clipboard permission.',
      exportCsv: 'Export CSV',
      csvFailed: 'Could not export CSV.',
      pagerPrev: 'Previous',
      pagerNext: 'Next',
      pagerRange: 'Rows {from}–{to}',
      pagerRangeEmpty: 'From row {offset} · 0 rows',
      truncatedRows: 'Result exceeds the per-run limit; only the first {count} rows are shown.',
      truncatedBytes: 'The result was large and was truncated to the transfer byte budget.',
      truncatedCells: '{count} cells were too long and are shown clipped.',
      gridRenderCapped: 'To keep the UI responsive, the grid rendered only the first {shown} of {total} rows; Copy and CSV still include every returned row.',
      resultErrorTitle: 'Execution failed',
      tableErrorTitle: 'Could not read table data',
      tableRetry: 'Retry read',
      executedSql: 'Executed SQL',
      dialogNewTitle: 'Add data source',
      dialogEditTitle: 'Edit data source',
      dialogClose: 'Close',
      fieldKind: 'Database kind',
      fieldName: 'Display name',
      fieldSqlitePath: 'SQLite file (relative to workspace)',
      fieldHost: 'Host',
      fieldPort: 'Port',
      fieldInitialDatabase: 'Initial database (optional)',
      fieldGuideDatabase: 'Guide database',
      fieldUsername: 'Username',
      fieldPassword: 'Password',
      fieldSslMode: 'TLS mode',
      fieldClearPassword: 'Clear the password saved for this run',
      passwordStoredPlaceholder: 'Saved in this Host run; leave blank to keep it',
      passwordNewPlaceholder: 'Database password (kept in this Host run only)',
      sqlitePathPlaceholder: 'For example data/fixture.db',
      hostPlaceholder: 'For example 127.0.0.1 or ::1',
      initialDatabasePlaceholder: 'Leave empty: choose an active database after connecting',
      guideDatabasePlaceholder: 'postgres',
      initialDatabaseHint: 'One server-level connection is enough. The initial database is optional; after saving you can browse permitted databases and choose the active one from the list.',
      guideDatabaseHint: 'Defaults to postgres and is used only to connect and list databases with CONNECT permission; you can enter another reachable maintenance database.',
      usernamePlaceholder: 'Database username',
      sslVerify: 'Verify certificate and hostname (verify-full)',
      sslDisable: 'Disable TLS (disable)',
      sqlitePathHint: 'Only a relative path inside the selected DSH workspace is accepted; absolute paths, .. and escaping symlinks are refused.',
      securityNote: 'Passwords are sent only to the local DSH Host, never written to plugin config or logs and never echoed; re-enter after a DSH restart. Use a read-only, least-privilege database account.',
      sslVerifyHint: 'Strict server certificate and hostname verification by default; self-signed certificates are rejected.',
      sslDisableHint: 'Disables TLS encryption; use only on an explicitly trusted local or test network.',
      mysqlSha2Hint: 'With TLS disabled, MySQL 8 caching_sha2_password refuses to request a server RSA key; enable verify-full with a trusted Node TLS certificate chain instead of disabling certificate checks or weakening authentication.',
      credentialRebindHint: 'Host, port, username or TLS mode changed: the password saved for this run will not be sent to the new target or identity. Enter a new password (or clear the old one when saving). Changing the initial or guide database keeps the password.',
      catalogIdle: 'Structure not loaded.',
      readOnlyBoundaryNote: 'Read-only boundary: SQLite opens read-only with function/PRAGMA restrictions; PostgreSQL/MySQL use a dedicated read-only session or transaction per operation and reject multiple statements and writes.',
      testConnection: 'Test connection',
      testing: 'Testing…',
      testSuccess: 'Connected · {version} · {ms} ms · read-only session verified',
      save: 'Save',
      saveChanges: 'Save changes',
      saving: 'Saving…',
      cancel: 'Cancel',
      portInvalid: 'Port must be an integer from 1 to 65535.',
      requiredFields: 'Fill in the required fields.',
      deleteTitle: 'Delete data source',
      deleteMessage: 'Delete “{name}”? Saved connection metadata and this run’s password will be removed; database files are not changed.',
      delete: 'Delete',
      deleting: 'Deleting…',
      staleNotice: 'Connection updated; old structure and results were cleared.',
      'errorFallback': 'The operation failed. Try again.',
      'error.NETWORK': 'Could not reach the local DSH service. Try again.',
      'error.BAD_RESPONSE': 'The local DSH service returned an unrecognized response.',
      'error.INTERNAL': 'An internal error occurred. Try again or check the DSH log.',
      'error.WORKSPACE_NOT_FOUND': 'This DSH workspace is not registered. Choose another one.',
      'error.WORKSPACE_INVALID': 'The workspace path is invalid.',
      'error.WORKSPACE_UNAVAILABLE': 'The registered workspace directory is unavailable.',
      'error.WORKSPACE_CHANGED': 'The workspace path changed, so access was refused.',
      'error.WORKSPACE_PATH_ESCAPE': 'The database file resolves outside the selected workspace, so access was refused.',
      'error.SQLITE_FILE_NOT_FOUND': 'That SQLite file was not found inside the selected workspace.',
      'error.SQLITE_FILE_INVALID': 'The SQLite path is not a regular file.',
      'error.CONNECTION_NOT_FOUND': 'That data source is not in this workspace; it may have been deleted.',
      'error.CONNECTION_KIND_IMMUTABLE': 'An existing data source cannot change its database kind.',
      'error.CONNECTION_LIMIT': 'This workspace reached the limit of 100 data sources.',
      'error.STORAGE_ERROR': 'Could not access the plugin data directory. Check local disk and permissions.',
      'error.STORAGE_INVALID': 'The saved connection store is invalid and was not loaded.',
      'error.QUERY_TIMEOUT': 'The operation timed out and its isolated worker was terminated. Narrow the query and try again.',
      'error.OPERATION_ABORTED': 'The operation was cancelled.',
      'error.WORKBENCH_DISPOSED': 'Database Workbench is stopping or reloading.',
      'error.READ_ONLY_DENIED': 'The database read-only boundary refused this statement.',
      'error.READ_ONLY_UNAVAILABLE': 'A read-only database session could not be confirmed, so the operation was stopped.',
      'error.DB_CONNECT_REFUSED': 'The database server refused the connection. Check host, port and server status.',
      'error.DB_HOST_NOT_FOUND': 'The database host name could not be resolved.',
      'error.DB_CONNECT_TIMEOUT': 'The database connection timed out or was interrupted.',
      'error.DB_TLS_ERROR': 'TLS verification failed. Check the host name, certificate and TLS mode.',
      'error.DB_AUTH_FAILED': 'The database rejected the username or password.',
      'error.DB_DATABASE_NOT_FOUND': 'The requested database was not found.',
      'error.DB_NO_DATABASE_SELECTED': 'MySQL has no default database selected and the query references an unqualified table; select an active database or use a fully qualified db.table name.',
      'error.DB_PERMISSION_DENIED': 'The database account lacks permission for this read operation.',
      'error.DB_OBJECT_NOT_FOUND': 'The requested table, view or column was not found.',
      'error.DB_SYNTAX_ERROR': 'The database reported a SQL syntax error.',
      'error.DB_ERROR': 'The database returned an error.',
      'error.DB_CONNECTION_LOST': 'The database connection was lost.',
      'error.DATABASE_ERROR': 'The database operation failed.',
      'error.RESULT_TOO_LARGE': 'The result exceeded the transfer byte budget. Select fewer columns or fewer bytes and try again.',
      'error.RESULT_TOO_WIDE': 'The result has more than the supported 512 columns. Select fewer columns.',
      'error.SQL_EMPTY': 'SQL cannot be empty.',
      'error.SQL_INVALID': 'The SQL text is invalid.',
      'error.SQL_TOO_LARGE': 'The SQL text exceeds the 100,000-byte limit.',
      'error.SQL_MULTIPLE_STATEMENTS': 'Only one SQL statement can run at a time.',
      'error.SQL_NOT_READ_ONLY': 'This first version allows read-only query statements only.',
      'error.SQL_FORBIDDEN_FUNCTION': 'This SQL function is blocked by the read-only safety policy.',
      'error.SQL_FORBIDDEN_CLAUSE': 'This SQL clause is blocked by the read-only safety policy.',
      'error.SQL_FORBIDDEN_COMMENT': 'MySQL executable comments are not allowed.',
      'error.INVALID_IDENTIFIER': 'The table or schema name is invalid.',
      'error.INVALID_OPERATION': 'Unsupported operation.',
      'error.REQUEST_TOO_LARGE': 'The request body is too large.',
      'error.UNSUPPORTED_MEDIA_TYPE': 'Unsupported request media type.',
      'error.WORKER_START_FAILED': 'Could not start the isolated database worker.',
      'error.WORKER_PROTOCOL_ERROR': 'The isolated database worker returned an unrecognized response.',
      'error.VALIDATION': 'A request field is invalid.',
      'error.NOT_FOUND': 'The requested resource was not found.',
    }

    // ---- Shared, panel-lifetime UI state -----------------------------------
    // DSH may unmount the main panel when another native panel is selected.
    // Keeping non-secret drafts/results/selection here makes both entry points
    // return to the same workbench state. Nothing here is persisted to disk.

    function readStoredWorkspace() {
      try {
        const value = window.localStorage.getItem(WORKSPACE_KEY)
        return typeof value === 'string' && value.length > 0 && value.length <= 160 ? value : null
      } catch {
        return null
      }
    }

    function writeStoredWorkspace(value) {
      try {
        if (value) window.localStorage.setItem(WORKSPACE_KEY, value)
        else window.localStorage.removeItem(WORKSPACE_KEY)
      } catch {}
    }

    let snapshot = {
      workspaceId: readStoredWorkspace(),
      selectedByWorkspace: {},
      connectionsByWorkspace: {},
      catalogs: {},
      metadata: {},
      selectedDatabaseByConn: {},
      selectedSchemaByConn: {},
      sqlDrafts: {},
      bottomByConn: {},
      bottomOrder: [],
      catalogOrder: [],
      expandedKeys: new Set(),
    }
    const listeners = new Set()
    function getSnapshot() { return snapshot }
    function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }
    function patch(update) {
      const change = typeof update === 'function' ? update(snapshot) : update
      snapshot = { ...snapshot, ...change }
      for (const listener of [...listeners]) listener()
    }
    function useAppState() { return useSyncExternalStore(subscribe, getSnapshot, getSnapshot) }

    // ---- Safe API client and error formatting ------------------------------

    class UiError extends Error {
      constructor(code, message, status = 0, details = undefined) {
        super(message || code)
        this.name = 'UiError'
        this.code = code
        this.status = status
        this.details = details
      }
    }

    async function apiRequest(body, signal) {
      let response
      try {
        response = await fetch(new URL(API_PATH, document.baseURI), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        })
      } catch (error) {
        if (error && error.name === 'AbortError') throw error
        throw new UiError('NETWORK', null)
      }
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new UiError('BAD_RESPONSE', null, response.status)
      }
      if (!response.ok || !payload || payload.ok !== true) {
        const detail = payload && payload.error
        throw new UiError(
          (detail && detail.code) || 'HTTP_' + response.status,
          detail && detail.message,
          response.status,
          detail && detail.details,
        )
      }
      return payload.data
    }

    function isAbort(error) {
      return Boolean(error && (error.name === 'AbortError' || error.code === 'OPERATION_ABORTED'))
    }

    function errorInfo(error) {
      if (error instanceof UiError) return { code: error.code, message: error.message, status: error.status, details: error.details }
      return { code: 'UNKNOWN', message: error && error.message ? String(error.message) : '' }
    }

    function formatError(t, error, { detail = false } = {}) {
      if (!error) return t('errorFallback')
      const code = error.code || 'UNKNOWN'
      const key = 'error.' + code
      const translated = t(key)
      if (translated === key) return error.message || t('errorFallback')
      if (code === 'VALIDATION' && error.message) return error.message
      if (detail && (code === 'DB_ERROR' || code === 'DB_SYNTAX_ERROR') && error.message && !translated.includes(error.message)) {
        return translated + ' ' + error.message
      }
      return translated
    }

    // ---- Pure presentation helpers (also exported to tests) ----------------

    function cellText(value) {
      if (value === null || value === undefined) return 'NULL'
      if (typeof value === 'boolean') return value ? 'true' : 'false'
      return String(value)
    }

    function guardFormulaString(text) {
      // Spreadsheet formula-injection guard for database-sourced text. Real
      // numeric values (typeof number) never pass through this function.
      return /^[=+\-@\t\r]/.test(text) ? "'" + text : text
    }

    function csvField(value) {
      if (value === null || value === undefined) return ''
      let text = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value)
      if (typeof value === 'string' || typeof value === 'boolean') text = guardFormulaString(text)
      return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
    }

    function buildCsv(columns, rows) {
      const header = columns.map((column) => csvField(column.name)).join(',')
      const body = rows.map((row) => row.map(csvField).join(','))
      return '\uFEFF' + [header, ...body].join('\r\n') + '\r\n'
    }

    function tsvField(value) {
      if (value === null || value === undefined) return ''
      let text = String(value)
      if (typeof value === 'string' || typeof value === 'boolean') text = guardFormulaString(text)
      return text.replace(/\t|\r\n|\r|\n/g, ' ')
    }

    function buildTsv(columns, rows) {
      return [columns.map((column) => tsvField(column.name)).join('\t'), ...rows.map((row) => row.map(tsvField).join('\t'))].join('\n')
    }

    function countNulls(rows) {
      let count = 0
      for (const row of rows) for (const cell of row) if (cell === null) count++
      return count
    }

    function limitGridRows(result, maxCells = MAX_GRID_CELLS) {
      if (!result || !Array.isArray(result.rows) || !Array.isArray(result.columns)) return { rows: [], hidden: 0, cells: 0 }
      const shown = []
      let cells = 0
      for (const row of result.rows) {
        if (shown.length > 0 && cells + row.length > maxCells) break
        shown.push(row)
        cells += row.length
        if (cells >= maxCells) break
      }
      return { rows: shown, hidden: result.rows.length - shown.length, cells }
    }

    function safeFilenamePart(value) {
      return String(value || 'result').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'result'
    }

    function connectionSummary(connection) {
      if (!connection) return ''
      if (connection.kind === 'sqlite') return connection.sqlitePath
      return connection.username + '@' + connection.host + ':' + connection.port + (connection.database ? '/' + connection.database : '')
    }

    function catalogTableCount(catalog) {
      if (!catalog || !Array.isArray(catalog.schemas)) return 0
      return catalog.schemas.reduce((sum, schema) => sum + (Array.isArray(schema.tables) ? schema.tables.length : 0), 0)
    }

    function cellTitle(value) {
      if (value === null || value === undefined) return undefined
      const text = cellText(value)
      return text.length > 1200 ? text.slice(0, 1200) + '…' : text
    }

    // ---- Theme-token CSS ----------------------------------------------------

    const CSS = `
.dbw-root, .dbw-modal-backdrop {
  --dbw-bg: var(--dsw-alias-bg-base);
  --dbw-surface: var(--dsw-alias-bg-layer-1);
  --dbw-raised: var(--dsw-alias-bg-layer-2);
  --dbw-line: var(--dsw-alias-border-l1);
  --dbw-line2: var(--dsw-alias-border-l2);
  --dbw-text: var(--dsw-alias-label-primary);
  --dbw-muted: var(--dsw-alias-label-secondary);
  --dbw-brand: var(--dsw-alias-brand-primary);
  --dbw-error: var(--dsw-alias-state-error-primary);
  --dbw-success: var(--dsw-alias-state-success-primary);
  --dbw-warn: var(--dsw-alias-state-warn-primary);
  --dbw-syn-keyword: color-mix(in srgb, var(--dbw-brand) 82%, var(--dbw-text));
  --dbw-syn-type: color-mix(in srgb, var(--dbw-warn) 80%, var(--dbw-text));
  --dbw-syn-string: color-mix(in srgb, var(--dbw-success) 78%, var(--dbw-text));
  --dbw-syn-number: color-mix(in srgb, var(--dbw-brand) 55%, var(--dbw-warn) 45%);
  --dbw-syn-punctuation: var(--dbw-muted);
  --dbw-syn-column: color-mix(in srgb, var(--dbw-brand) 58%, var(--dbw-text));
}
.dbw-root {
  position: relative;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  background: var(--dbw-bg);
  color: var(--dbw-text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  text-align: left;
}
.dbw-root *, .dbw-modal *, .dbw-modal-backdrop * { box-sizing: border-box; }
.dbw-root button, .dbw-root input, .dbw-root select, .dbw-root textarea,
.dbw-modal button, .dbw-modal input, .dbw-modal select, .dbw-modal textarea { font-family: inherit; }
.dbw-root button:focus-visible, .dbw-root input:focus-visible, .dbw-root select:focus-visible, .dbw-root textarea:focus-visible,
.dbw-modal button:focus-visible, .dbw-modal input:focus-visible, .dbw-modal select:focus-visible, .dbw-modal textarea:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dbw-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.dbw-spin { display: inline-block; width: 12px; height: 12px; flex: none; border: 1.6px solid color-mix(in srgb, currentColor 25%, transparent); border-top-color: currentColor; border-radius: 50%; animation: dbw-spin 0.75s linear infinite; }
@keyframes dbw-spin { to { transform: rotate(360deg); } }
.dbw-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  height: 28px; padding: 0 9px; border: 1px solid var(--dbw-line2); border-radius: 6px;
  background: var(--dbw-surface); color: var(--dbw-text); font-size: 11px; font-weight: 500;
  line-height: 1; white-space: nowrap; cursor: pointer;
}
.dbw-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--dbw-brand) 10%, var(--dbw-surface)); }
.dbw-btn:disabled { opacity: 0.48; cursor: default; }
.dbw-btn-primary { background: var(--dbw-brand); border-color: var(--dbw-brand); color: var(--dbw-bg); font-weight: 650; }
.dbw-btn-primary:hover:not(:disabled) { background: color-mix(in srgb, var(--dbw-brand) 86%, var(--dbw-text)); border-color: var(--dbw-brand); }
.dbw-btn-danger { background: var(--dbw-error); border-color: var(--dbw-error); color: var(--dbw-bg); font-weight: 650; }
.dbw-btn-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dbw-error) 86%, var(--dbw-text)); }
.dbw-btn-ghost { border-color: transparent; background: transparent; color: var(--dbw-muted); }
.dbw-btn-ghost:hover:not(:disabled) { background: var(--dbw-raised); color: var(--dbw-text); }
.dbw-btn-sm { height: 25px; padding: 0 7px; font-size: 10.5px; }
.dbw-icon-btn {
  flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0;
  border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--dbw-muted); cursor: pointer;
}
.dbw-icon-btn:hover:not(:disabled) { background: var(--dbw-raised); color: var(--dbw-text); }
.dbw-icon-btn:disabled { opacity: 0.38; cursor: default; }
.dbw-icon-btn.dbw-danger-hover:hover:not(:disabled) { color: var(--dbw-error); background: color-mix(in srgb, var(--dbw-error) 10%, transparent); }

.dbw-topbar {
  flex: none; display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px;
  padding: calc(9px + var(--dsh-frame-top-clearance, 0px)) 14px 9px;
  border-bottom: 1px solid var(--dbw-line); background: var(--dbw-bg);
}
.dbw-brand { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
.dbw-brand-glyph { display: inline-flex; color: var(--dbw-brand); flex: none; }
.dbw-title { margin: 0; font-size: 13px; line-height: 1.3; font-weight: 650; letter-spacing: 0.01em; color: var(--dbw-text); white-space: nowrap; }
.dbw-topbar-spacer { flex: 1 1 auto; min-width: 0; }
.dbw-workspace-control { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 11px; color: var(--dbw-muted); }
.dbw-select {
  height: 28px; min-width: 112px; max-width: 220px; padding: 0 24px 0 8px;
  border: 1px solid var(--dbw-line2); border-radius: 6px; background: var(--dbw-surface); color: var(--dbw-text);
  font-size: 11px; line-height: 1.2;
}
.dbw-workspace-control .dbw-select { max-width: 230px; }
.dbw-readonly-badge {
  display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px; border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--dbw-brand) 28%, transparent);
  background: color-mix(in srgb, var(--dbw-brand) 10%, transparent);
  color: var(--dbw-brand); font-size: 10px; font-weight: 650; white-space: nowrap;
}

.dbw-body { flex: 1 1 0; min-height: 0; display: grid; grid-template-columns: minmax(214px, 258px) minmax(0, 1fr); overflow: hidden; }
.dbw-left { min-width: 0; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--dbw-line); background: color-mix(in srgb, var(--dbw-surface) 62%, var(--dbw-bg)); }
.dbw-left-head { flex: none; display: flex; align-items: center; gap: 1px; padding: 7px 7px 4px 11px; }
.dbw-left-title { flex: 1; min-width: 0; margin: 0; font-size: 10.5px; font-weight: 650; letter-spacing: 0.05em; color: var(--dbw-muted); }
.dbw-tree-scroll { flex: 1 1 0; min-height: 0; overflow: auto; padding: 2px 5px 10px 6px; scrollbar-gutter: stable; }
.dbw-tree { min-width: 0; }
.dbw-tree-row { display: flex; align-items: center; min-width: 0; height: 27px; padding-right: 5px; border-radius: 5px; color: var(--dbw-text); }
.dbw-tree-row:hover { background: color-mix(in srgb, var(--dbw-brand) 7%, transparent); }
.dbw-tree-row.dbw-tree-active { background: color-mix(in srgb, var(--dbw-brand) 14%, transparent); }
.dbw-tree-row.dbw-tree-root { height: 29px; }
.dbw-tree-toggle { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 24px; padding: 0; margin: 0; border: 0; border-radius: 4px; background: transparent; color: var(--dbw-muted); cursor: pointer; }
.dbw-tree-toggle:hover { background: color-mix(in srgb, var(--dbw-text) 8%, transparent); color: var(--dbw-text); }
.dbw-tree-toggle-spacer { flex: none; width: 20px; height: 24px; }
.dbw-tree-chevron { transition: transform 0.12s ease; }
.dbw-tree-chevron.dbw-open { transform: rotate(90deg); }
.dbw-tree-main {
  flex: 1 1 auto; min-width: 0; height: 25px; padding: 0 2px; margin: 0; display: flex; align-items: center; gap: 5px;
  border: 0; border-radius: 4px; background: transparent; color: inherit; font-size: 11.5px; text-align: left; cursor: pointer;
}
.dbw-tree-root .dbw-tree-main { font-weight: 600; }
.dbw-tree-icon { flex: none; display: inline-flex; color: var(--dbw-muted); }
.dbw-tree-root .dbw-tree-icon.dbw-db-icon { color: var(--dbw-brand); }
.dbw-tree-label { min-width: 0; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbw-kind-pill { flex: none; padding: 1px 4px; border: 1px solid var(--dbw-line); border-radius: 4px; color: var(--dbw-muted); font-size: 8.5px; font-weight: 600; line-height: 1.35; white-space: nowrap; }
.dbw-tree-count { flex: none; color: var(--dbw-muted); font-size: 9.5px; white-space: nowrap; }
.dbw-tree-column { display: flex; align-items: center; gap: 4px; min-width: 0; height: 23px; padding-right: 6px; color: var(--dbw-muted); font-size: 10.5px; }
.dbw-tree-column .dbw-tree-icon { color: var(--dbw-muted); }
.dbw-col-name { color: var(--dbw-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.dbw-col-type { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dbw-muted); font-size: 9.5px; min-width: 0; flex: 0 1 auto; }
.dbw-col-key { flex: none; color: var(--dbw-warn); display: inline-flex; }
.dbw-tree-status { display: flex; align-items: center; gap: 5px; min-height: 24px; padding: 2px 6px 3px 27px; color: var(--dbw-muted); font-size: 10.5px; }
.dbw-tree-status.dbw-error-text { color: var(--dbw-error); }
.dbw-tree-error { margin: 1px 4px 4px 24px; padding: 6px 7px; border: 1px solid color-mix(in srgb, var(--dbw-error) 30%, transparent); border-radius: 6px; background: color-mix(in srgb, var(--dbw-error) 7%, transparent); color: var(--dbw-error); font-size: 10.5px; overflow-wrap: anywhere; }
.dbw-tree-error .dbw-btn { margin-top: 5px; height: 23px; }
.dbw-left-empty { padding: 12px 13px 6px; color: var(--dbw-muted); font-size: 11px; }
.dbw-left-empty strong { display: block; color: var(--dbw-text); font-size: 12px; font-weight: 600; margin-bottom: 4px; }
.dbw-left-empty p { margin: 0 0 9px; line-height: 1.55; }
.dbw-left-foot { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 5px; padding: 6px 11px; border-top: 1px solid var(--dbw-line); color: var(--dbw-muted); font-size: 9.5px; }
.dbw-left-foot.dbw-foot-warn { color: var(--dbw-warn); }
.dbw-db-browser { display: flex; flex-direction: column; gap: 3px; padding: 3px 4px 4px 4px; min-width: 0; }
.dbw-db-search { width: 100%; height: 26px; min-width: 0; padding: 0 7px; border: 1px solid var(--dbw-line2); border-radius: 6px; background: var(--dbw-bg); color: var(--dbw-text); font-size: 10.5px; }
.dbw-db-search::placeholder { color: var(--dbw-muted); }
.dbw-db-pager { display: flex; align-items: center; gap: 3px; min-width: 0; }
.dbw-db-page-btn { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 21px; height: 21px; padding: 0; border: 1px solid var(--dbw-line); border-radius: 5px; background: transparent; color: var(--dbw-muted); cursor: pointer; }
.dbw-db-page-btn:hover:not(:disabled) { background: var(--dbw-raised); color: var(--dbw-text); }
.dbw-db-page-btn:disabled { opacity: 0.34; cursor: default; }
.dbw-db-page-summary { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; color: var(--dbw-muted); font-size: 9.5px; font-variant-numeric: tabular-nums; }
.dbw-chevron-left { transform: rotate(180deg); }
.dbw-active-pill { flex: none; margin-left: auto; padding: 1px 4px; border-radius: 4px; background: color-mix(in srgb, var(--dbw-brand) 13%, transparent); color: var(--dbw-brand); font-size: 8.5px; font-weight: 650; white-space: nowrap; }
.dbw-tree-db .dbw-tree-main { font-weight: 500; }

.dbw-right { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--dbw-bg); }
.dbw-editor-pane { flex: none; display: flex; flex-direction: column; gap: 6px; padding: 8px 12px 10px; border-bottom: 1px solid var(--dbw-line); background: var(--dbw-surface); }
.dbw-editor-head { display: flex; align-items: center; flex-wrap: wrap; gap: 5px 7px; min-width: 0; }
.dbw-pane-title { display: inline-flex; align-items: center; gap: 5px; margin: 0; color: var(--dbw-text); font-size: 11px; font-weight: 650; white-space: nowrap; }
.dbw-editor-context { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dbw-muted); font-size: 10.5px; }
.dbw-editor-context-wrap { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; min-width: 0; flex: 1 1 100px; }
.dbw-editor-context-wrap .dbw-editor-context { flex: 0 1 auto; max-width: 100%; }
.dbw-editor-sql-context { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; padding: 1px 6px; border: 1px solid var(--dbw-line); border-radius: 5px; background: var(--dbw-raised); color: var(--dbw-text); font-size: 10px; font-weight: 550; }
.dbw-editor-sql-context > svg { flex: none; color: var(--dbw-brand); }
.dbw-editor-sql-context > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbw-editor-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-left: auto; }
.dbw-shortcut { display: inline-flex; align-items: center; height: 21px; padding: 0 5px; border: 1px solid var(--dbw-line); border-radius: 4px; background: var(--dbw-bg); color: var(--dbw-muted); font-size: 9.5px; white-space: nowrap; }
.dbw-editor-shell { border: 1px solid var(--dbw-line2); border-radius: 8px; overflow: hidden; background: var(--dbw-bg); }
.dbw-editor-shell:focus-within { border-color: color-mix(in srgb, var(--dbw-brand) 65%, var(--dbw-line2)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dbw-brand) 14%, transparent); }
.dbw-editor-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 3px 9px; color: var(--dbw-muted); font-size: 9.5px; }
.dbw-editor-foot .dbw-hint { min-width: 0; overflow-wrap: anywhere; }
.dbw-editor-cm { background: var(--dbw-surface); }
.dbw-editor-host { height: clamp(120px, 22vh, 205px); min-height: 104px; max-height: 45vh; overflow: hidden; }
.dbw-editor-host .cm-editor { height: 100%; resize: none; }
.dbw-editor-placeholder { min-height: 104px; padding: 10px 12px; color: var(--dbw-muted); font-size: 11px; line-height: 1.55; }
.dbw-editor-cm-hint { opacity: 0.86; }
.dbw-editor-completion-error { display: flex; align-items: flex-start; gap: 5px; padding: 5px 7px; border: 1px solid color-mix(in srgb, var(--dbw-error) 30%, transparent); border-radius: 6px; background: color-mix(in srgb, var(--dbw-error) 7%, transparent); color: var(--dbw-error); font-size: 10px; overflow-wrap: anywhere; }
.dbw-editor-completion-error > svg { flex: none; margin-top: 1px; }

.dbw-result-pane { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; background: var(--dbw-bg); }
.dbw-result-head { flex: none; display: flex; align-items: center; flex-wrap: wrap; gap: 5px 8px; min-height: 36px; padding: 6px 12px; border-bottom: 1px solid var(--dbw-line); }
.dbw-result-title-wrap { display: flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; }
.dbw-result-sub { min-width: 0; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dbw-muted); font-size: 10.5px; }
.dbw-result-stats { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 8px; min-width: 0; color: var(--dbw-muted); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.dbw-result-stat { white-space: nowrap; }
.dbw-result-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin-left: auto; }
.dbw-pager { display: inline-flex; align-items: center; gap: 2px; }
.dbw-pager-info { padding: 0 3px; color: var(--dbw-muted); font-size: 10px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.dbw-badge-warn { display: inline-flex; align-items: center; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--dbw-warn) 13%, transparent); color: var(--dbw-warn); font-size: 9.5px; font-weight: 600; white-space: nowrap; }
.dbw-badge-ok { display: inline-flex; align-items: center; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--dbw-success) 13%, transparent); color: var(--dbw-success); font-size: 9.5px; font-weight: 600; white-space: nowrap; }
.dbw-copy-status { color: var(--dbw-success); font-size: 10px; white-space: nowrap; }
.dbw-copy-status.dbw-copy-error { color: var(--dbw-error); }
.dbw-result-notes { flex: none; display: flex; flex-direction: column; gap: 2px; padding: 5px 12px; border-bottom: 1px solid color-mix(in srgb, var(--dbw-warn) 25%, var(--dbw-line)); background: color-mix(in srgb, var(--dbw-warn) 8%, transparent); color: var(--dbw-text); font-size: 10.5px; }
.dbw-note-warn { color: var(--dbw-warn); }
.dbw-result-body { flex: 1 1 0; min-height: 0; overflow: auto; position: relative; scrollbar-gutter: stable; }
.dbw-empty-result { min-height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 28px 20px 36px; text-align: center; color: var(--dbw-muted); }
.dbw-empty-art { color: var(--dbw-brand); opacity: 0.66; margin-bottom: 1px; }
.dbw-empty-result strong { color: var(--dbw-text); font-size: 12.5px; font-weight: 650; }
.dbw-empty-result p { max-width: 390px; margin: 0; font-size: 11px; line-height: 1.6; }
.dbw-loading-result { min-height: 100%; display: flex; align-items: center; justify-content: center; gap: 8px; padding: 28px; color: var(--dbw-muted); font-size: 11.5px; }
.dbw-error-box { margin: 12px; padding: 10px 11px; border: 1px solid color-mix(in srgb, var(--dbw-error) 35%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--dbw-error) 8%, transparent); color: var(--dbw-error); font-size: 11.5px; overflow-wrap: anywhere; }
.dbw-error-box-head { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font-weight: 650; }
.dbw-error-code { display: inline-flex; margin-left: 4px; padding: 1px 5px; border: 1px solid color-mix(in srgb, var(--dbw-error) 32%, transparent); border-radius: 4px; font-size: 9.5px; font-weight: 500; opacity: 0.86; }
.dbw-error-detail { color: var(--dbw-text); line-height: 1.55; white-space: pre-wrap; }
.dbw-error-box .dbw-btn { margin-top: 8px; }

.dbw-grid-wrap { width: max-content; min-width: 100%; }
.dbw-grid { border-collapse: separate; border-spacing: 0; border: 0; width: auto; min-width: 100%; table-layout: auto; color: var(--dbw-text); font-size: 11px; line-height: 1.45; }
.dbw-grid th, .dbw-grid td { box-sizing: border-box; padding: 5px 9px; border: 0; border-right: 1px solid var(--dbw-line); border-bottom: 1px solid var(--dbw-line); text-align: left; vertical-align: top; }
.dbw-grid th { position: sticky; top: 0; z-index: 2; background: var(--dbw-raised); color: var(--dbw-text); font-size: 10.5px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 320px; }
.dbw-grid tbody tr:hover td { background: color-mix(in srgb, var(--dbw-brand) 6%, var(--dbw-bg)); }
.dbw-grid td { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: pre; background: var(--dbw-bg); font-variant-numeric: tabular-nums; }
.dbw-grid td.dbw-cell-number { text-align: right; }
.dbw-grid td.dbw-cell-boolean { color: var(--dbw-brand); }
.dbw-grid td.dbw-cell-null { color: var(--dbw-muted); }
.dbw-grid th.dbw-rownum, .dbw-grid td.dbw-rownum { position: sticky; left: 0; width: 42px; min-width: 42px; max-width: 42px; padding: 5px 7px; text-align: right; color: var(--dbw-muted); background: var(--dbw-surface); font-size: 9.5px; font-weight: 500; user-select: none; font-variant-numeric: tabular-nums; }
.dbw-grid th.dbw-rownum { z-index: 3; background: var(--dbw-raised); }
.dbw-grid tbody tr:hover td.dbw-rownum { background: color-mix(in srgb, var(--dbw-brand) 6%, var(--dbw-surface)); }
.dbw-null-pill { display: inline-block; padding: 0 4px; border-radius: 3px; background: color-mix(in srgb, var(--dbw-muted) 15%, transparent); color: var(--dbw-muted); font-family: ui-monospace, Consolas, monospace; font-size: 9px; font-style: italic; letter-spacing: 0.03em; line-height: 1.5; }
.dbw-empty-cell { color: var(--dbw-muted); font-family: ui-monospace, Consolas, monospace; font-size: 10px; opacity: 0.8; }
.dbw-grid-foot { padding: 8px 12px 11px; border-top: 1px solid var(--dbw-line); color: var(--dbw-muted); font-size: 10px; }

.dbw-modal-backdrop { position: fixed; inset: 0; z-index: 2500; display: flex; align-items: center; justify-content: center; padding: 18px; background: color-mix(in srgb, var(--dsw-alias-bg-base) 64%, transparent); }
.dbw-modal {
  width: min(520px, 100%); max-height: min(760px, calc(100vh - 36px)); overflow: auto; box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  box-shadow: 0 18px 50px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent);
  font-family: inherit; font-size: 12px; line-height: 1.45; text-align: left;
}
.dbw-modal.dbw-modal-small { width: min(410px, 100%); }
.dbw-modal-head { display: flex; align-items: flex-start; gap: 9px; padding: 15px 16px 10px; }
.dbw-modal-head-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color: var(--dsw-alias-brand-primary); }
.dbw-modal-title { flex: 1; min-width: 0; margin: 1px 0 0; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.35; font-weight: 650; }
.dbw-modal-head .dbw-icon-btn { margin: -4px -4px 0 0; width: 27px; height: 27px; color: var(--dsw-alias-label-secondary); }
.dbw-modal-body { padding: 0 16px 4px 55px; }
.dbw-modal.dbw-modal-small .dbw-modal-body { padding-left: 16px; }
.dbw-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 9px 11px; }
.dbw-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dbw-field-full { grid-column: 1 / -1; }
.dbw-label { color: var(--dsw-alias-label-secondary); font-size: 10.5px; font-weight: 600; }
.dbw-input, .dbw-modal select.dbw-input {
  width: 100%; height: 31px; min-width: 0; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 11.5px; line-height: 1.3;
}
.dbw-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.78; }
.dbw-input:disabled { opacity: 0.6; background: var(--dsw-alias-bg-layer-2); }
.dbw-hint { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 1.5; overflow-wrap: anywhere; }
.dbw-hint.dbw-hint-warn { color: var(--dsw-alias-state-warn-primary); }
.dbw-checkbox-row { display: flex; align-items: flex-start; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 10.5px; line-height: 1.4; }
.dbw-checkbox-row input { flex: none; margin: 2px 0 0; accent-color: var(--dsw-alias-brand-primary); }
.dbw-modal-message { margin: 0 0 8px; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.dbw-modal-status { display: flex; align-items: flex-start; gap: 6px; margin-top: 10px; padding: 7px 9px; border-radius: 7px; font-size: 10.5px; line-height: 1.5; overflow-wrap: anywhere; }
.dbw-modal-status.dbw-status-ok { border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 9%, transparent); color: var(--dsw-alias-state-success-primary); }
.dbw-modal-status.dbw-status-error { border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); }
.dbw-modal-note { margin-top: 11px; padding-top: 9px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 1.55; overflow-wrap: anywhere; }
.dbw-modal-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 7px; padding: 12px 16px 15px; }
.dbw-modal-foot-right { display: flex; align-items: center; gap: 6px; margin-left: auto; }
.dbw-modal .dbw-btn { height: 30px; padding: 0 11px; font-size: 11px; }
.dbw-modal .dbw-btn-ghost { color: var(--dsw-alias-label-secondary); }
.dbw-modal .dbw-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.dbw-modal .dbw-btn-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); }
.dbw-modal .dbw-btn-danger { background: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-bg-base); }
.dbw-modal-icon-danger { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); color: var(--dsw-alias-state-error-primary); }
.dbw-modal-icon-success { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); color: var(--dsw-alias-state-success-primary); }

@media (max-width: 900px) {
  .dbw-body { grid-template-columns: minmax(190px, 218px) minmax(0, 1fr); }
  .dbw-result-sub { max-width: 150px; }
  .dbw-topbar { gap: 5px 7px; padding-left: 10px; padding-right: 10px; }
  .dbw-editor-pane { padding-left: 10px; padding-right: 10px; }
  .dbw-result-head { padding-left: 10px; padding-right: 10px; }
}
@media (max-width: 760px) {
  .dbw-root { height: auto; min-height: 100%; overflow: visible; }
  .dbw-body { display: flex; flex-direction: column; flex: 1 0 auto; overflow: visible; }
  .dbw-left { flex: none; max-height: 236px; border-right: 0; border-bottom: 1px solid var(--dbw-line); }
  .dbw-tree-scroll { min-height: 72px; }
  .dbw-right { min-height: 500px; flex: 1 0 auto; }
  .dbw-result-pane { min-height: 290px; }
  .dbw-result-body { max-height: 56vh; }
  .dbw-workspace-control { flex: 1 1 auto; }
  .dbw-workspace-control .dbw-select { flex: 1 1 120px; max-width: none; min-width: 0; }
  .dbw-topbar-spacer { display: none; }
  .dbw-topbar .dbw-readonly-badge { order: 3; }
  .dbw-topbar > .dbw-btn { order: 4; margin-left: auto; }
}
@media (max-width: 480px) {
  .dbw-root { font-size: 11.5px; }
  .dbw-topbar { padding: calc(7px + var(--dsh-frame-top-clearance, 0px)) 8px 7px; gap: 5px 6px; }
  .dbw-title { font-size: 12px; }
  .dbw-brand { flex: 1 1 auto; }
  .dbw-topbar .dbw-readonly-badge { order: 2; margin-left: auto; }
  .dbw-workspace-control { order: 3; flex: 1 1 100%; }
  .dbw-topbar > .dbw-btn { order: 4; }
  .dbw-editor-pane { padding: 7px 8px 8px; }
  .dbw-editor-actions { margin-left: 0; width: 100%; }
  .dbw-editor-actions .dbw-shortcut { display: none; }
  .dbw-editor-actions .dbw-btn-primary { margin-left: auto; }
  .dbw-shortcut { display: none; }
  .dbw-result-head { padding: 6px 8px; }
  .dbw-result-actions { margin-left: 0; width: 100%; }
  .dbw-result-actions .dbw-pager { margin-right: auto; }
  .dbw-modal-backdrop { padding: 8px; align-items: flex-start; }
  .dbw-modal { margin-top: 9px; max-height: calc(100vh - 18px); border-radius: 10px; }
  .dbw-modal-head { padding: 13px 12px 9px; }
  .dbw-modal-body { padding: 0 12px 4px; }
  .dbw-form-grid { grid-template-columns: minmax(0, 1fr); }
  .dbw-modal-foot { padding: 11px 12px 13px; }
}
@media (prefers-reduced-motion: reduce) {
  .dbw-spin { animation: none; }
  .dbw-tree-chevron { transition: none; }
}
`

    // ---- Original line icons (currentColor only) ----------------------------

    function WorkbenchGlyph({ size = 18 }) {
      return h('svg', {
        viewBox: '0 0 36 36', width: size, height: size, fill: 'none', 'aria-hidden': 'true', focusable: 'false',
      },
      h('ellipse', { cx: 14.5, cy: 7.2, rx: 9.3, ry: 3.8, fill: 'currentColor', opacity: 0.7 }),
      h('path', {
        d: 'M5.2 7.2v19.2c0 2.1 4.16 3.8 9.3 3.8s9.3-1.7 9.3-3.8V7.2c0 2.1-4.16 3.8-9.3 3.8S5.2 9.3 5.2 7.2z',
        fill: 'currentColor',
      }),
      h('path', { d: 'M23.3 19.2l5.2 4.9-5.2 4.9', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round', opacity: 0.58 }),
      h('path', { d: 'M27.4 28.8h4.6', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round', opacity: 0.58 }))
    }

    function Icon({ name, size = 15, className = undefined }) {
      let body
      switch (name) {
        case 'database':
          body = h(Fragment, null,
            h('ellipse', { cx: 12, cy: 5.5, rx: 7.5, ry: 3 }),
            h('path', { d: 'M4.5 5.5v13c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-13' }),
            h('path', { d: 'M4.5 10.5c0 1.56 3.36 2.85 7.5 2.85s7.5-1.29 7.5-2.85' }),
            h('path', { d: 'M4.5 15.5c0 1.56 3.36 2.85 7.5 2.85s7.5-1.29 7.5-2.85' }))
          break
        case 'plus':
          body = h(Fragment, null, h('path', { d: 'M12 5v14' }), h('path', { d: 'M5 12h14' }))
          break
        case 'edit':
          body = h(Fragment, null,
            h('path', { d: 'M4 20l4.2-1L19 8.2a2 2 0 0 0-2.8-2.8L5.4 16.2 4 20z' }),
            h('path', { d: 'M14.5 7.3l2.8 2.8' }))
          break
        case 'trash':
          body = h(Fragment, null,
            h('path', { d: 'M4 7h16' }), h('path', { d: 'M9 7V4h6v3' }),
            h('path', { d: 'M6.5 7l.8 13h9.4l.8-13' }), h('path', { d: 'M10 11v5.5' }), h('path', { d: 'M14 11v5.5' }))
          break
        case 'refresh':
          body = h(Fragment, null,
            h('path', { d: 'M20 7v5h-5' }), h('path', { d: 'M4 17v-5h5' }),
            h('path', { d: 'M6.3 8.2A7.5 7.5 0 0 1 19.4 10' }), h('path', { d: 'M17.7 15.8A7.5 7.5 0 0 1 4.6 14' }))
          break
        case 'chevron':
          body = h('path', { d: 'M9 6l6 6-6 6' })
          break
        case 'table':
          body = h(Fragment, null,
            h('rect', { x: 3, y: 4.5, width: 18, height: 15, rx: 2 }),
            h('path', { d: 'M3 9.5h18' }), h('path', { d: 'M3 14.5h18' }), h('path', { d: 'M9.5 4.5v15' }))
          break
        case 'view':
          body = h(Fragment, null,
            h('path', { d: 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z' }),
            h('circle', { cx: 12, cy: 12, r: 2.6 }))
          break
        case 'column':
          body = h(Fragment, null,
            h('rect', { x: 4, y: 4, width: 16, height: 16, rx: 2.5 }),
            h('path', { d: 'M4 10h16' }), h('path', { d: 'M10 10v10' }))
          break
        case 'key':
          body = h(Fragment, null,
            h('circle', { cx: 8, cy: 12, r: 3.5 }), h('path', { d: 'M11.5 12h9' }),
            h('path', { d: 'M17 12v3.5' }), h('path', { d: 'M20 12v2.5' }))
          break
        case 'layers':
          body = h(Fragment, null,
            h('path', { d: 'M12 3l9 5-9 5-9-5 9-5z' }), h('path', { d: 'M3 12l9 5 9-5' }), h('path', { d: 'M3 16l9 5 9-5' }))
          break
        case 'x':
          body = h(Fragment, null, h('path', { d: 'M6 6l12 12' }), h('path', { d: 'M18 6L6 18' }))
          break
        case 'play':
          body = h('path', { d: 'M8 5l11 7-11 7V5z' })
          break
        case 'copy':
          body = h(Fragment, null,
            h('rect', { x: 8, y: 8, width: 11, height: 12, rx: 2 }),
            h('path', { d: 'M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2' }))
          break
        case 'download':
          body = h(Fragment, null,
            h('path', { d: 'M12 4v11' }), h('path', { d: 'M7.5 11l4.5 4.5 4.5-4.5' }),
            h('path', { d: 'M5 19.5h14' }))
          break
        case 'alert':
          body = h(Fragment, null,
            h('path', { d: 'M12 3.5L22 20H2L12 3.5z' }), h('path', { d: 'M12 9v5' }), h('path', { d: 'M12 17h.01' }))
          break
        case 'check':
          body = h(Fragment, null, h('circle', { cx: 12, cy: 12, r: 8.5 }), h('path', { d: 'M8 12.2l2.7 2.7L16 9.4' }))
          break
        case 'lock':
          body = h(Fragment, null,
            h('rect', { x: 5, y: 10, width: 14, height: 10, rx: 2 }),
            h('path', { d: 'M8 10V7a4 4 0 0 1 8 0v3' }), h('path', { d: 'M12 14v2.5' }))
          break
        case 'code':
          body = h(Fragment, null, h('path', { d: 'M8 7l-5 5 5 5' }), h('path', { d: 'M16 7l5 5-5 5' }), h('path', { d: 'M13.5 4.5l-3 15' }))
          break
        case 'result':
          body = h(Fragment, null, h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }), h('path', { d: 'M3 9h18' }), h('path', { d: 'M3 14h18' }))
          break
        default:
          body = h('circle', { cx: 12, cy: 12, r: 7 })
      }
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false', className,
      }, body)
    }

    // ---- Accessible modal shell ----------------------------------------------

    function Modal({ t, title, icon = 'database', tone = '', small = false, onClose, busy = false, initialFocus = null, children }) {
      const titleId = useId()
      const nodeRef = useRef(null)
      const busyRef = useRef(busy)
      const closeRef = useRef(onClose)
      busyRef.current = busy
      closeRef.current = onClose
      useEffect(() => {
        const prior = document.activeElement
        const node = nodeRef.current
        const focusTarget = initialFocus?.current || node?.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled])') || node
        try { focusTarget?.focus?.({ preventScroll: true }) } catch {}
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            if (!busyRef.current) {
              event.preventDefault()
              event.stopPropagation()
              closeRef.current?.()
            }
            return
          }
          if (event.key !== 'Tab' || !node) return
          const focusable = [...node.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]')]
            .filter((element) => element.offsetParent !== null)
          if (focusable.length === 0) {
            event.preventDefault()
            node.focus?.()
            return
          }
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          if (event.shiftKey && (document.activeElement === first || !node.contains(document.activeElement))) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && (document.activeElement === last || !node.contains(document.activeElement))) {
            event.preventDefault()
            first.focus()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          try { prior?.focus?.({ preventScroll: true }) } catch {}
        }
      }, [initialFocus])
      return h('div', {
        className: 'dbw-modal-backdrop', role: 'presentation',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget && !busyRef.current) closeRef.current?.()
        },
      }, h('div', {
        className: 'dbw-modal' + (small ? ' dbw-modal-small' : ''),
        role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabIndex: -1, ref: nodeRef,
      },
      h('div', { className: 'dbw-modal-head' },
        h('span', { className: 'dbw-modal-head-icon' + (tone ? ' dbw-modal-icon-' + tone : '') }, h(Icon, { name: icon, size: 16 })),
        h('h2', { className: 'dbw-modal-title', id: titleId }, title),
        h('button', {
          type: 'button', className: 'dbw-icon-btn', 'aria-label': t('dialogClose'), title: t('dialogClose'),
          disabled: busy, onClick: () => closeRef.current?.(),
        }, h(Icon, { name: 'x', size: 16 }))),
      children))
    }

    // ---- Add/edit connection dialog ------------------------------------------

    function draftFromConnection(connection) {
      if (!connection) {
        return { kind: 'sqlite', name: '', sqlitePath: '', host: '', port: '', database: '', username: '', sslMode: 'verify-full' }
      }
      return {
        kind: connection.kind,
        name: connection.name || '',
        sqlitePath: connection.sqlitePath || '',
        host: connection.host || '',
        port: connection.port === undefined ? '' : String(connection.port),
        database: connection.database || '',
        username: connection.username || '',
        sslMode: connection.sslMode || 'verify-full',
      }
    }

    function ConnectionDialog({ t, mode, connection, workspaceId, onClose, onSaved }) {
      const editing = mode === 'edit' && Boolean(connection)
      const formId = useId()
      const nameRef = useRef(null)
      const [form, setForm] = useState(() => draftFromConnection(editing ? connection : null))
      const [password, setPassword] = useState('')
      const [clearPassword, setClearPassword] = useState(false)
      const [pending, setPending] = useState(null)
      const [status, setStatus] = useState(null)
      const busy = pending !== null
      const prefix = 'dbw-field-' + formId.replace(/[^A-Za-z0-9_-]/g, '')
      const fieldId = (name) => prefix + '-' + name

      function update(field, value) {
        setStatus(null)
        setForm((previous) => {
          if (field === 'kind') {
            let port = previous.port
            let database = previous.database
            if (previous.kind !== value) {
              const oldDefault = previous.kind === 'postgres' ? '5432' : previous.kind === 'mysql' ? '3306' : ''
              if (port === '' || port === oldDefault) port = ''
              if (previous.kind === 'postgres' && database === 'postgres') database = ''
              if (value === 'postgres' && database.trim() === '') database = 'postgres'
            }
            return { ...previous, kind: value, port, database, sslMode: 'verify-full' }
          }
          return { ...previous, [field]: value }
        })
        if (field === 'kind') {
          setPassword('')
          setClearPassword(false)
        }
      }

      function buildPayload() {
        const name = form.name.trim()
        if (form.kind === 'sqlite') {
          const sqlitePath = form.sqlitePath.trim()
          if (!name || !sqlitePath) throw { localMessage: t('requiredFields') }
          return { connection: { kind: 'sqlite', name, sqlitePath } }
        }
        const host = form.host.trim()
        const database = form.database.trim()
        const username = form.username.trim()
        if (!name || !host || !username) throw { localMessage: t('requiredFields') }
        const portText = form.port.trim()
        let port
        if (portText !== '') {
          if (!/^\d+$/.test(portText)) throw { localMessage: t('portInvalid') }
          port = Number(portText)
          if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw { localMessage: t('portInvalid') }
        }
        const connectionPayload = {
          kind: form.kind,
          name,
          host,
          ...(port === undefined ? {} : { port }),
          ...(form.kind === 'postgres'
            ? { database: database || 'postgres' }
            : database !== '' ? { database } : {}),
          username,
          sslMode: form.sslMode,
        }
        let credentials
        if (password !== '') credentials = { password }
        else if (editing && clearPassword) credentials = { clearPassword: true }
        return { connection: connectionPayload, ...(credentials ? { credentials } : {}) }
      }

      async function execute(kind) {
        if (busy) return
        setStatus(null)
        let payload
        try {
          payload = buildPayload()
        } catch (error) {
          setStatus({ ok: false, text: error.localMessage || t('errorFallback') })
          return
        }
        setPending(kind)
        try {
          const body = {
            action: kind,
            workspaceId,
            ...(editing ? { id: connection.id } : {}),
            connection: payload.connection,
            ...(payload.credentials ? { credentials: payload.credentials } : {}),
          }
          const data = await apiRequest(body)
          if (kind === 'test') {
            setStatus({
              ok: true,
              text: t('testSuccess', {
                version: data?.serverVersion || '',
                ms: data?.durationMs ?? data?.latencyMs ?? 0,
              }),
            })
          } else {
            onSaved(data)
          }
        } catch (error) {
          setStatus({ ok: false, text: formatError(t, errorInfo(error), { detail: true }) })
        } finally {
          setPending(null)
        }
      }

      const targetPort = form.kind === 'postgres' ? 5432 : 3306
      const sameCredentialScope = (() => {
        if (!editing || connection.kind === 'sqlite' || form.kind !== connection.kind) return false
        const portText = form.port.trim()
        const port = portText === '' ? (form.kind === 'postgres' ? 5432 : 3306) : (/^\d+$/.test(portText) ? Number(portText) : NaN)
        return connection.host === form.host.trim().toLowerCase()
          && connection.port === port
          && connection.username === form.username.trim()
          && connection.sslMode === form.sslMode
      })()
      const storedPassword = editing && connection.kind !== 'sqlite' && Boolean(connection.hasPassword) && sameCredentialScope
      const rebindWarning = editing && connection.kind !== 'sqlite' && Boolean(connection.hasPassword) && !sameCredentialScope
      const rows = []
      rows.push(h('label', { key: 'name', className: 'dbw-field', htmlFor: fieldId('name') },
        h('span', { className: 'dbw-label' }, t('fieldName')),
        h('input', {
          ref: nameRef, id: fieldId('name'), className: 'dbw-input', type: 'text', maxLength: 80,
          'aria-label': t('fieldName'),
          value: form.name, placeholder: t('fieldName'), disabled: busy, autoComplete: 'off', required: true,
          onChange: (event) => update('name', event.target.value),
        })))
      rows.push(h('label', { key: 'kind', className: 'dbw-field', htmlFor: fieldId('kind') },
        h('span', { className: 'dbw-label' }, t('fieldKind')),
        h('select', {
          id: fieldId('kind'), className: 'dbw-input', value: form.kind, disabled: busy || editing,
          'aria-label': t('fieldKind'),
          onChange: (event) => update('kind', event.target.value),
        }, ['sqlite', 'postgres', 'mysql'].map((kind) => h('option', { key: kind, value: kind }, t('kind.' + kind))))))
      if (form.kind === 'sqlite') {
        rows.push(h('label', { key: 'sqlitePath', className: 'dbw-field dbw-field-full', htmlFor: fieldId('sqlitePath') },
          h('span', { className: 'dbw-label' }, t('fieldSqlitePath')),
          h('input', {
            id: fieldId('sqlitePath'), className: 'dbw-input', type: 'text', maxLength: 1024, spellCheck: false,
            'aria-label': t('fieldSqlitePath'),
            value: form.sqlitePath, placeholder: t('sqlitePathPlaceholder'), disabled: busy, autoComplete: 'off', required: true,
            onChange: (event) => update('sqlitePath', event.target.value),
          })))
      } else {
        rows.push(h('label', { key: 'host', className: 'dbw-field', htmlFor: fieldId('host') },
          h('span', { className: 'dbw-label' }, t('fieldHost')),
          h('input', {
            id: fieldId('host'), className: 'dbw-input', type: 'text', maxLength: 253, spellCheck: false,
            'aria-label': t('fieldHost'),
            value: form.host, placeholder: t('hostPlaceholder'), disabled: busy, autoComplete: 'off', required: true,
            onChange: (event) => update('host', event.target.value),
          })))
        rows.push(h('label', { key: 'port', className: 'dbw-field', htmlFor: fieldId('port') },
          h('span', { className: 'dbw-label' }, t('fieldPort')),
          h('input', {
            id: fieldId('port'), className: 'dbw-input', type: 'text', inputMode: 'numeric', maxLength: 5,
            'aria-label': t('fieldPort'),
            value: form.port, placeholder: String(targetPort), disabled: busy, autoComplete: 'off',
            onChange: (event) => update('port', event.target.value),
          })))
        rows.push(h('label', { key: 'database', className: 'dbw-field dbw-field-full', htmlFor: fieldId('database') },
          h('span', { className: 'dbw-label' }, t(form.kind === 'postgres' ? 'fieldGuideDatabase' : 'fieldInitialDatabase')),
          h('input', {
            id: fieldId('database'), className: 'dbw-input', type: 'text', maxLength: 128, spellCheck: false,
            'aria-label': t(form.kind === 'postgres' ? 'fieldGuideDatabase' : 'fieldInitialDatabase'),
            value: form.database,
            placeholder: t(form.kind === 'postgres' ? 'guideDatabasePlaceholder' : 'initialDatabasePlaceholder'),
            disabled: busy, autoComplete: 'off', required: false,
            onChange: (event) => update('database', event.target.value),
          }),
          h('span', { className: 'dbw-hint' }, t(form.kind === 'postgres' ? 'guideDatabaseHint' : 'initialDatabaseHint'))))
        rows.push(h('label', { key: 'username', className: 'dbw-field', htmlFor: fieldId('username') },
          h('span', { className: 'dbw-label' }, t('fieldUsername')),
          h('input', {
            id: fieldId('username'), className: 'dbw-input', type: 'text', maxLength: 128, spellCheck: false,
            'aria-label': t('fieldUsername'),
            value: form.username, placeholder: t('usernamePlaceholder'), disabled: busy, autoComplete: 'off', required: true,
            onChange: (event) => update('username', event.target.value),
          })))
        rows.push(h('label', { key: 'sslMode', className: 'dbw-field dbw-field-full', htmlFor: fieldId('sslMode') },
          h('span', { className: 'dbw-label' }, t('fieldSslMode')),
          h('select', {
            id: fieldId('sslMode'), className: 'dbw-input', value: form.sslMode, disabled: busy,
            'aria-label': t('fieldSslMode'),
            onChange: (event) => update('sslMode', event.target.value),
          },
          h('option', { value: 'verify-full' }, t('sslVerify')),
          h('option', { value: 'disable' }, t('sslDisable'))),
          h('span', { className: 'dbw-hint' + (form.sslMode === 'disable' ? ' dbw-hint-warn' : '') },
            t(form.sslMode === 'disable' ? 'sslDisableHint' : 'sslVerifyHint'))))
        rows.push(h('div', { key: 'password', className: 'dbw-field dbw-field-full' },
          h('label', { className: 'dbw-label', htmlFor: fieldId('password') }, t('fieldPassword')),
          h('input', {
            id: fieldId('password'), className: 'dbw-input', type: 'password', maxLength: 2048,
            'aria-label': t('fieldPassword'),
            value: password, disabled: busy, autoComplete: 'new-password',
            placeholder: storedPassword ? t('passwordStoredPlaceholder') : t('passwordNewPlaceholder'),
            onChange: (event) => {
              setStatus(null)
              setPassword(event.target.value)
            },
          }),
          storedPassword ? h('label', { className: 'dbw-checkbox-row' },
            h('input', {
              type: 'checkbox', checked: clearPassword && password === '', disabled: busy || password !== '',
              onChange: (event) => { setStatus(null); setClearPassword(event.target.checked) },
            }),
            h('span', null, t('fieldClearPassword'))) : null,
          rebindWarning ? h('span', { className: 'dbw-hint dbw-hint-warn' }, t('credentialRebindHint')) : null))
        if (form.kind === 'mysql' && form.sslMode === 'disable') {
          rows.push(h('p', { key: 'sha2', className: 'dbw-hint dbw-hint-warn dbw-field-full' }, t('mysqlSha2Hint')))
        }
      }

      return h(Modal, {
        t, title: t(editing ? 'dialogEditTitle' : 'dialogNewTitle'), icon: 'database',
        onClose, busy, initialFocus: nameRef,
      }, h('form', {
        noValidate: true,
        onSubmit: (event) => { event.preventDefault(); execute('save') },
      },
      h('div', { className: 'dbw-modal-body' },
        h('div', { className: 'dbw-form-grid' }, rows),
        status ? h('div', {
          className: 'dbw-modal-status ' + (status.ok ? 'dbw-status-ok' : 'dbw-status-error'),
          role: status.ok ? 'status' : 'alert', 'aria-live': 'polite',
        }, h(Icon, { name: status.ok ? 'check' : 'alert', size: 14 }), h('span', null, status.text)) : null,
        h('div', { className: 'dbw-modal-note' },
          form.kind === 'sqlite' ? t('sqlitePathHint') : t('securityNote'),
          h('br'), t('readOnlyBoundaryNote'))),
      h('div', { className: 'dbw-modal-foot' },
        h('button', {
          type: 'button', className: 'dbw-btn dbw-btn-ghost', disabled: busy,
          onClick: () => execute('test'),
        }, pending === 'test' ? h('span', { className: 'dbw-spin' }) : h(Icon, { name: 'check', size: 13 }),
        t(pending === 'test' ? 'testing' : 'testConnection')),
        h('div', { className: 'dbw-modal-foot-right' },
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-ghost', disabled: busy, onClick: onClose }, t('cancel')),
          h('button', {
            type: 'submit', className: 'dbw-btn dbw-btn-primary', disabled: busy,
          }, pending === 'save' ? h('span', { className: 'dbw-spin' }) : null,
          t(pending === 'save' ? 'saving' : editing ? 'saveChanges' : 'save'))))))
    }

    function DeleteDialog({ t, connection, workspaceId, onClose, onDeleted }) {
      const [pending, setPending] = useState(false)
      const [error, setError] = useState(null)
      const cancelRef = useRef(null)
      async function confirm() {
        if (pending) return
        setPending(true)
        setError(null)
        try {
          await apiRequest({ action: 'delete', workspaceId, id: connection.id })
          onDeleted(connection.id)
        } catch (failure) {
          setError(errorInfo(failure))
          setPending(false)
        }
      }
      return h(Modal, {
        t, title: t('deleteTitle'), icon: 'trash', tone: 'danger', small: true,
        onClose, busy: pending, initialFocus: cancelRef,
      },
      h('div', { className: 'dbw-modal-body' },
        h('p', { className: 'dbw-modal-message' }, t('deleteMessage', { name: connection.name })),
        error ? h('div', { className: 'dbw-error-box', role: 'alert', style: { margin: '8px 0 0' } },
          h(Icon, { name: 'alert', size: 14 }), ' ', formatError(t, error)) : null),
      h('div', { className: 'dbw-modal-foot' },
        h('span', null),
        h('div', { className: 'dbw-modal-foot-right' },
          h('button', { type: 'button', ref: cancelRef, className: 'dbw-btn dbw-btn-ghost', disabled: pending, onClick: onClose }, t('cancel')),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-danger', disabled: pending, onClick: confirm },
            pending ? h('span', { className: 'dbw-spin' }) : h(Icon, { name: 'trash', size: 13 }),
            t(pending ? 'deleting' : 'delete')))))
    }

    // ---- Result grid and pane ------------------------------------------------

    function ResultGrid({ t, result }) {
      const grid = limitGridRows(result)
      const notes = []
      if (result.source === 'query' && result.rowTruncated) notes.push(t('truncatedRows', { count: result.rowCount }))
      if (result.byteTruncated) notes.push(t('truncatedBytes'))
      if (result.truncatedCells > 0) notes.push(t('truncatedCells', { count: result.truncatedCells }))
      if (grid.hidden > 0) notes.push(t('gridRenderCapped', { shown: grid.rows.length, total: result.rows.length }))
      const hasColumns = result.columns.length > 0
      const header = hasColumns ? h('thead', null, h('tr', null,
        h('th', { className: 'dbw-rownum', scope: 'col', title: t('rowNumber') }, '#'),
        result.columns.map((column, index) => h('th', {
          key: index + ':' + column.name, scope: 'col', title: column.name,
        }, column.name)))) : null
      const bodyRows = grid.rows.map((row, rowIndex) => h('tr', { key: rowIndex },
        h('td', { className: 'dbw-rownum' }, String(result.offset !== undefined ? result.offset + rowIndex + 1 : rowIndex + 1)),
        row.map((value, columnIndex) => {
          if (value === null || value === undefined) {
            return h('td', { key: columnIndex, className: 'dbw-cell-null', title: t('nullValue') },
              h('span', { className: 'dbw-null-pill' }, t('nullValue')))
          }
          if (value === '') {
            return h('td', { key: columnIndex, title: t('emptyString') },
              h('span', { className: 'dbw-empty-cell', 'aria-label': t('emptyString') }, '""'))
          }
          const className = typeof value === 'number' ? 'dbw-cell-number' : typeof value === 'boolean' ? 'dbw-cell-boolean' : undefined
          return h('td', { key: columnIndex, className, title: cellTitle(value) }, cellText(value))
        })))
      const emptyText = result.source === 'table' ? t('resultEmptyTable') : t('resultNoRows')
      const content = hasColumns
        ? h(Fragment, null,
          h('div', { className: 'dbw-grid-wrap' },
            h('table', { className: 'dbw-grid', 'aria-label': t('gridLabel') }, header, grid.rows.length > 0 ? h('tbody', null, bodyRows) : null)),
          grid.rows.length === 0 ? h('div', { className: 'dbw-grid-foot' }, emptyText) : null)
        : h('div', { className: 'dbw-empty-result' },
          h('span', { className: 'dbw-empty-art' }, h(WorkbenchGlyph, { size: 44 })),
          h('strong', null, emptyText))
      return h(Fragment, null,
        notes.length > 0 ? h('div', { className: 'dbw-result-notes', role: 'status' }, notes.map((note, index) => h('div', { key: index, className: 'dbw-note-warn' }, note))) : null,
        h('div', { className: 'dbw-result-body', 'aria-busy': 'false' }, content))
    }

    function ResultPane({ t, bottom, connection, copyState, onRetryTable, onPrevPage, onNextPage, onCopy, onExport }) {
      const status = bottom?.status || null
      const source = bottom?.source || 'query'
      const result = bottom?.result || null
      const title = source === 'table' ? t('resultTitleTable') : t('resultTitleQuery')
      let subtitle = ''
      if (source === 'table' && bottom?.meta) subtitle = bottom.meta.schema + '.' + bottom.meta.table
      if (source === 'query' && bottom?.sqlExecuted) {
        const collapsed = String(bottom.sqlExecuted).replace(/\s+/g, ' ').trim()
        subtitle = collapsed.length > 150 ? collapsed.slice(0, 150) + '…' : collapsed
      }
      const stats = []
      if (status === 'success' && result) {
        stats.push(h('span', { key: 'rows', className: 'dbw-result-stat' }, t('resultStatsRows', { count: result.rowCount })))
        stats.push(h('span', { key: 'cols', className: 'dbw-result-stat' }, t('resultStatsColumns', { count: result.columns.length })))
        stats.push(h('span', { key: 'nulls', className: 'dbw-result-stat' }, t('resultStatsNulls', { count: countNulls(result.rows) })))
        stats.push(h('span', { key: 'ms', className: 'dbw-result-stat' }, t('resultStatsMsSlow', { ms: result.durationMs })))
      }
      const actions = []
      if (status === 'success' && source === 'table' && result && bottom.page) {
        const offset = Number.isInteger(result.offset) ? result.offset : bottom.page.offset
        const rowCount = result.rowCount
        const range = rowCount > 0
          ? t('pagerRange', { from: offset + 1, to: offset + rowCount })
          : t('pagerRangeEmpty', { offset: offset + 1 })
        actions.push(h('div', { key: 'pager', className: 'dbw-pager' },
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', disabled: offset <= 0 || status === 'loading',
            onClick: onPrevPage,
          }, t('pagerPrev')),
          h('span', { className: 'dbw-pager-info' }, range),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', disabled: !result.hasMore || result.rowCount <= 0 || status === 'loading',
            onClick: onNextPage,
          }, t('pagerNext'))))
      }
      if (status === 'success' && result && result.columns.length > 0) {
        actions.push(h('button', {
          key: 'copy', type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: onCopy,
          title: t('copy'),
        }, h(Icon, { name: 'copy', size: 13 }), t('copy')))
        actions.push(h('button', {
          key: 'csv', type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: onExport,
          title: t('exportCsv'),
        }, h(Icon, { name: 'download', size: 13 }), t('exportCsv')))
      }
      if (copyState) {
        actions.push(h('span', {
          key: 'copy-state', className: 'dbw-copy-status' + (copyState.ok ? '' : ' dbw-copy-error'), role: 'status', 'aria-live': 'polite',
        }, copyState.text))
      }
      let body
      if (!bottom) {
        body = h('div', { className: 'dbw-empty-result' },
          h('span', { className: 'dbw-empty-art' }, h(WorkbenchGlyph, { size: 46 })),
          h('strong', null, t('resultEmptyTitle')),
          h('p', null, t('resultEmptyHint')))
      } else if (status === 'loading') {
        body = h('div', { className: 'dbw-loading-result', role: 'status' }, h('span', { className: 'dbw-spin' }),
          t(source === 'table' ? 'resultLoadingTable' : 'resultLoadingQuery'))
      } else if (status === 'error') {
        body = h('div', { className: 'dbw-error-box', role: 'alert' },
          h('div', { className: 'dbw-error-box-head' }, h(Icon, { name: 'alert', size: 15 }),
            h('span', null, t(source === 'table' ? 'tableErrorTitle' : 'resultErrorTitle')),
            bottom.error?.code ? h('span', { className: 'dbw-error-code' }, bottom.error.code) : null),
          h('div', { className: 'dbw-error-detail' }, formatError(t, bottom.error, { detail: true })),
          source === 'table' && bottom.meta && bottom.page
            ? h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', onClick: onRetryTable }, t('tableRetry'))
            : null)
      } else if (status === 'success' && result) {
        body = h(ResultGrid, { t, result })
      } else {
        body = h('div', { className: 'dbw-empty-result' },
          h('span', { className: 'dbw-empty-art' }, h(WorkbenchGlyph, { size: 46 })),
          h('strong', null, t('resultEmptyTitle')),
          h('p', null, t('resultEmptyHint')))
      }
      return h('section', { className: 'dbw-result-pane', 'aria-label': title },
        h('div', { className: 'dbw-result-head' },
          h('div', { className: 'dbw-result-title-wrap' },
            h(Icon, { name: source === 'table' ? 'table' : 'result', size: 14 }),
            h('h2', { className: 'dbw-pane-title' }, title),
            subtitle ? h('span', { className: 'dbw-result-sub', title: subtitle }, subtitle) : null),
          stats.length > 0 ? h('div', { className: 'dbw-result-stats' }, stats) : null,
          actions.length > 0 ? h('div', { className: 'dbw-result-actions' }, actions) : null),
        body)
    }

    // ---- Shared request ownership and lazy metadata (left + right panes) -----
    // Requests are owned per connection/resource, not per mounted pane. Both
    // the left main panel and the right sidebar tab can be mounted at once and
    // observe the same drafts/results. Aborting is reference-counted: only the
    // final pane leaving tears down in-flight work.
    const sharedControllers = new Map()
    const sharedSeqs = new Map()
    const sharedInflight = new Map()
    const sharedLifecycle = { epoch: 0, mountedPanes: 0 }
    const MAX_BOTTOM_CACHE = 3
    const MAX_CATALOG_CACHE = 6

    function stripTransientShared(value) {
      if (!value) return null
      const { _stable, ...clean } = value
      return clean
    }
    function isLatestShared(token) {
      return token.epoch === sharedLifecycle.epoch && sharedSeqs.get(token.key) === token.seq
    }
    function setBottomShared(connId, value) {
      patch((current) => {
        const bottoms = { ...current.bottomByConn }
        let order = (current.bottomOrder || []).filter((id) => id !== connId)
        if (value) { bottoms[connId] = value; order.push(connId) } else delete bottoms[connId]
        while (order.length > MAX_BOTTOM_CACHE) delete bottoms[order.shift()]
        return { bottomByConn: bottoms, bottomOrder: order }
      })
    }
    function setCatalogShared(connId, value) {
      patch((current) => {
        const catalogs = { ...current.catalogs }
        let order = (current.catalogOrder || []).filter((id) => id !== connId)
        const evicted = []
        if (value) { catalogs[connId] = value; order.push(connId) } else delete catalogs[connId]
        while (order.length > MAX_CATALOG_CACHE) {
          const id = order.shift()
          delete catalogs[id]
          evicted.push(id)
        }
        let expandedKeys = current.expandedKeys
        if (evicted.length > 0) expandedKeys = new Set([...current.expandedKeys].filter((key) => !evicted.some((id) => String(key).startsWith(id + '\u0000'))))
        return { catalogs, catalogOrder: order, expandedKeys }
      })
    }
    function setMetadataShared(cacheKey, value) {
      patch((current) => {
        const metadata = { ...current.metadata }
        if (value) metadata[cacheKey] = value
        else delete metadata[cacheKey]
        return { metadata }
      })
    }
    function restoreCanceledShared(key) {
      if (key.startsWith('list:')) {
        const wsId = key.slice(5)
        const current = getSnapshot().connectionsByWorkspace[wsId]
        if (!current || current.status !== 'loading') return
        const restored = current._stable
          ? stripTransientShared(current._stable)
          : { status: 'idle', items: Array.isArray(current.items) ? current.items : [], error: null }
        patch((latest) => ({ connectionsByWorkspace: { ...latest.connectionsByWorkspace, [wsId]: restored } }))
        return
      }
      if (key.startsWith('catalog:')) {
        const connId = key.slice(8)
        const current = getSnapshot().catalogs[connId]
        if (!current || current.status !== 'loading') return
        if (current._stable) setCatalogShared(connId, stripTransientShared(current._stable))
        else setCatalogShared(connId, { status: 'idle', data: null, error: null, initialized: false })
        return
      }
      if (key.startsWith('bottom:')) {
        const connId = key.slice(7)
        const current = getSnapshot().bottomByConn[connId]
        if (!current || current.status !== 'loading') return
        if (current._stable) setBottomShared(connId, stripTransientShared(current._stable))
        else setBottomShared(connId, null)
        return
      }
      if (key.startsWith('meta:')) {
        const cacheKey = key.slice(5)
        const current = getSnapshot().metadata[cacheKey]
        if (!current || current.status !== 'loading') return
        if (current._stable) setMetadataShared(cacheKey, stripTransientShared(current._stable))
        else setMetadataShared(cacheKey, null)
      }
    }
    function cancelRequestShared(key) {
      const previous = sharedControllers.get(key)
      if (!previous) return false
      try { previous.abort() } catch {}
      sharedControllers.delete(key)
      sharedSeqs.set(key, (sharedSeqs.get(key) || 0) + 1)
      restoreCanceledShared(key)
      return true
    }
    function beginRequestShared(key) {
      cancelRequestShared(key)
      const controller = new AbortController()
      sharedControllers.set(key, controller)
      const seq = (sharedSeqs.get(key) || 0) + 1
      sharedSeqs.set(key, seq)
      return { key, controller, seq, epoch: sharedLifecycle.epoch }
    }
    function finishRequestShared(token) {
      if (sharedControllers.get(token.key) === token.controller) sharedControllers.delete(token.key)
    }
    function abortAllRequestsShared() {
      const keys = [...sharedControllers.keys()]
      for (const controller of sharedControllers.values()) { try { controller.abort() } catch {} }
      sharedControllers.clear()
      sharedSeqs.clear()
      sharedLifecycle.epoch += 1
      for (const key of keys) restoreCanceledShared(key)
    }

    const META_DATABASES = 'databases:'
    const META_SCHEMAS = 'schemas:'
    const META_OBJECTS = 'objects:'
    const META_COLUMNS = 'columns:'
    function databasesKey(connId) { return META_DATABASES + connId }
    function schemasKey(connId, database) { return META_SCHEMAS + connId + '\u0000' + database }
    function objectsKey(connId, database, schema) { return META_OBJECTS + connId + '\u0000' + database + '\u0000' + schema }
    function columnsKey(connId, database, schema, table) { return META_COLUMNS + connId + '\u0000' + database + '\u0000' + schema + '\u0000' + table }
    function isConnectionMetaKey(cacheKey, connId) {
      return cacheKey === databasesKey(connId)
        || cacheKey.startsWith(META_SCHEMAS + connId + '\u0000')
        || cacheKey.startsWith(META_OBJECTS + connId + '\u0000')
        || cacheKey.startsWith(META_COLUMNS + connId + '\u0000')
    }

    async function loadCatalogShared(wsId, connId, { force = false } = {}) {
      const existing = getSnapshot().catalogs[connId]
      if (!force && existing && (existing.status === 'ready' || existing.status === 'loading')) {
        if (existing.status === 'loading') {
          const pending = sharedInflight.get('catalog:' + connId)
          if (pending) return pending.promise
        }
        return existing
      }
      const stable = existing && existing.status === 'loading' ? stripTransientShared(existing._stable) : stripTransientShared(existing)
      const token = beginRequestShared('catalog:' + connId)
      setCatalogShared(connId, {
        status: 'loading', error: null, data: stable?.data ?? null, initialized: Boolean(stable?.initialized), _stable: stable,
      })
      const key = token.key
      const promise = (async () => {
        try {
          const data = await apiRequest({ action: 'catalog', workspaceId: wsId, connectionId: connId }, token.controller.signal)
          if (!isLatestShared(token)) return null
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return null
          if (!(latest.connectionsByWorkspace[wsId]?.items || []).some((entry) => entry.id === connId)) return null
          const wasInitialized = Boolean(stable?.initialized)
          const entry = { status: 'ready', data, error: null, initialized: true }
          setCatalogShared(connId, entry)
          if (!wasInitialized) {
            const expanded = new Set(getSnapshot().expandedKeys)
            expanded.add(connId + '\u0000root')
            for (const schema of Array.isArray(data?.schemas) ? data.schemas : []) {
              expanded.add(connId + '\u0000schema\u0000' + schema.name)
            }
            patch({ expandedKeys: expanded })
          }
          return entry
        } catch (error) {
          if (isAbort(error) || !isLatestShared(token)) return null
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return null
          if (!(latest.connectionsByWorkspace[wsId]?.items || []).some((entry) => entry.id === connId)) return null
          const failed = { status: 'error', data: stable?.data ?? null, initialized: Boolean(stable?.initialized), error: errorInfo(error) }
          setCatalogShared(connId, failed)
          throw error
        } finally {
          finishRequestShared(token)
          if (sharedInflight.get(key)?.token === token) sharedInflight.delete(key)
        }
      })()
      sharedInflight.set(key, { token, promise })
      return promise
    }

    function metadataItems(cacheKey, data) {
      if (cacheKey.startsWith(META_DATABASES)) return Array.isArray(data?.databases) ? data.databases.filter((name) => typeof name === 'string') : []
      if (cacheKey.startsWith(META_SCHEMAS)) return (Array.isArray(data?.schemas) ? data.schemas : []).map((item) => typeof item === 'string' ? { name: item } : item).filter((item) => item && typeof item.name === 'string')
      if (cacheKey.startsWith(META_OBJECTS)) return (Array.isArray(data?.tables) ? data.tables : []).map((item) => ({ name: item.name, type: item.type === 'view' ? 'view' : 'table' })).filter((item) => typeof item.name === 'string')
      if (cacheKey.startsWith(META_COLUMNS)) return (Array.isArray(data?.columns) ? data.columns : []).filter((item) => item && typeof item.name === 'string')
      return []
    }

    async function loadMetadataShared(cacheKey, requestBody, { force = false } = {}) {
      const existing = getSnapshot().metadata[cacheKey]
      const reqKey = 'meta:' + cacheKey
      if (!force && existing && (existing.status === 'ready' || existing.status === 'loading')) {
        if (existing.status === 'loading') {
          const pending = sharedInflight.get(reqKey)
          if (pending) return pending.promise
        }
        return existing
      }
      const stable = existing && existing.status === 'loading' ? stripTransientShared(existing._stable) : stripTransientShared(existing)
      const token = beginRequestShared(reqKey)
      setMetadataShared(cacheKey, stable
        ? { ...stable, status: 'loading', error: null, _stable: stable }
        : { status: 'loading', items: [], error: null, truncated: false, _stable: null })
      const promise = (async () => {
        try {
          const data = await apiRequest(requestBody, token.controller.signal)
          if (!isLatestShared(token)) return null
          const latest = getSnapshot()
          if (latest.workspaceId !== requestBody.workspaceId) return null
          if (!(latest.connectionsByWorkspace[requestBody.workspaceId]?.items || []).some((entry) => entry.id === requestBody.connectionId)) return null
          const entry = {
            status: 'ready', items: metadataItems(cacheKey, data), truncated: Boolean(data?.truncated),
            serverVersion: data?.serverVersion || null, durationMs: data?.durationMs ?? null, error: null,
          }
          setMetadataShared(cacheKey, entry)
          return entry
        } catch (error) {
          if (isAbort(error) || !isLatestShared(token)) return null
          const latest = getSnapshot()
          if (latest.workspaceId !== requestBody.workspaceId) return null
          if (!(latest.connectionsByWorkspace[requestBody.workspaceId]?.items || []).some((entry) => entry.id === requestBody.connectionId)) return null
          const failed = {
            status: 'error', items: Array.isArray(stable?.items) ? stable.items : [], truncated: Boolean(stable?.truncated),
            serverVersion: stable?.serverVersion || null, error: errorInfo(error),
          }
          setMetadataShared(cacheKey, failed)
          throw error
        } finally {
          finishRequestShared(token)
          if (sharedInflight.get(reqKey)?.token === token) sharedInflight.delete(reqKey)
        }
      })()
      sharedInflight.set(reqKey, { token, promise })
      return promise
    }

    function ensureDatabasesShared(wsId, connId, { force = false } = {}) {
      return loadMetadataShared(databasesKey(connId), { action: 'databases', workspaceId: wsId, connectionId: connId }, { force })
    }
    function ensureSchemasShared(wsId, connId, database, { force = false } = {}) {
      return loadMetadataShared(schemasKey(connId, database), { action: 'schemas', workspaceId: wsId, connectionId: connId, database }, { force })
    }
    function ensureObjectsShared(wsId, connId, database, schema, { force = false } = {}) {
      return loadMetadataShared(objectsKey(connId, database, schema), { action: 'objects', workspaceId: wsId, connectionId: connId, database, schema }, { force })
    }
    function ensureColumnsShared(wsId, connId, database, schema, table, { force = false } = {}) {
      return loadMetadataShared(columnsKey(connId, database, schema, table), { action: 'columns', workspaceId: wsId, connectionId: connId, database, schema, table }, { force })
    }

    async function ensureConnectionScaffoldShared(wsId, connection, { force = false } = {}) {
      if (!connection || getSnapshot().workspaceId !== wsId) return
      const connId = connection.id
      if (connection.kind === 'sqlite') {
        await loadCatalogShared(wsId, connId, { force }).catch(() => null)
        return
      }
      const dbEntry = await ensureDatabasesShared(wsId, connId, { force }).catch(() => null)
      if (getSnapshot().workspaceId !== wsId) return
      const latest = getSnapshot()
      if (!(latest.connectionsByWorkspace[wsId]?.items || []).some((entry) => entry.id === connId)) return
      let activeDb = latest.selectedDatabaseByConn[connId]
      if (activeDb === undefined && connection.database) {
        activeDb = connection.database
        patch((current) => ({ selectedDatabaseByConn: { ...current.selectedDatabaseByConn, [connId]: activeDb } }))
      }
      // An initial database that disappeared or lost permission must not hide
      // the instance. The completed visible list is authoritative.
      if (activeDb && dbEntry?.status === 'ready' && !dbEntry.truncated && !dbEntry.items.includes(activeDb)) {
        patch((current) => {
          const selectedDatabaseByConn = { ...current.selectedDatabaseByConn }
          const selectedSchemaByConn = { ...current.selectedSchemaByConn }
          delete selectedDatabaseByConn[connId]
          delete selectedSchemaByConn[connId]
          return { selectedDatabaseByConn, selectedSchemaByConn }
        })
        return
      }
      if (!activeDb) return
      if (connection.kind === 'mysql') {
        await ensureObjectsShared(wsId, connId, activeDb, activeDb, { force }).catch(() => null)
        return
      }
      if (connection.kind === 'postgres') {
        const schemas = await ensureSchemasShared(wsId, connId, activeDb, { force }).catch(() => null)
        if (getSnapshot().workspaceId !== wsId) return
        let schema = getSnapshot().selectedSchemaByConn[connId]
        if (schemas?.status === 'ready') {
          const names = schemas.items.map((item) => item.name)
          if (!schema || !names.includes(schema)) schema = names.includes('public') ? 'public' : (names[0] || schema || 'public')
        } else if (!schema) schema = 'public'
        if (schema !== getSnapshot().selectedSchemaByConn[connId]) {
          patch((current) => ({ selectedSchemaByConn: { ...current.selectedSchemaByConn, [connId]: schema } }))
        }
        if (schema) await ensureObjectsShared(wsId, connId, activeDb, schema, { force }).catch(() => null)
      }
    }

    async function loadConnectionsShared(wsId, { force = false, preferConnectionId = null, refreshCatalog = false } = {}) {
      const existing = getSnapshot().connectionsByWorkspace[wsId]
      if (!force && existing && (existing.status === 'ready' || existing.status === 'loading')) {
        if (existing.status === 'loading') {
          const pending = sharedInflight.get('list:' + wsId)
          if (pending) return pending.promise
        }
        return existing
      }
      const stable = existing && existing.status === 'loading' ? stripTransientShared(existing._stable) : stripTransientShared(existing)
      const token = beginRequestShared('list:' + wsId)
      const oldItems = stable?.items || existing?.items || []
      patch((current) => ({
        connectionsByWorkspace: {
          ...current.connectionsByWorkspace,
          [wsId]: { status: 'loading', items: oldItems, error: null, _stable: stable },
        },
      }))
      const key = token.key
      const promise = (async () => {
        try {
          const data = await apiRequest({ action: 'list', workspaceId: wsId }, token.controller.signal)
          if (!isLatestShared(token)) return null
          const items = Array.isArray(data?.connections) ? data.connections : []
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return null
          const remembered = preferConnectionId ?? (latest.selectedByWorkspace[wsId] || null)
          const valid = remembered && items.some((entry) => entry.id === remembered) ? remembered : (items[0]?.id || null)
          const entry = { status: 'ready', items, error: null }
          patch((current) => ({
            connectionsByWorkspace: { ...current.connectionsByWorkspace, [wsId]: entry },
            selectedByWorkspace: { ...current.selectedByWorkspace, [wsId]: valid },
          }))
          if (valid) {
            const connection = items.find((item) => item.id === valid)
            if (connection) await ensureConnectionScaffoldShared(wsId, connection, { force: refreshCatalog }).catch(() => null)
          }
          return entry
        } catch (error) {
          if (isAbort(error) || !isLatestShared(token)) return null
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return null
          patch((current) => ({
            connectionsByWorkspace: {
              ...current.connectionsByWorkspace,
              [wsId]: { status: 'error', items: current.connectionsByWorkspace[wsId]?.items || oldItems, error: errorInfo(error) },
            },
          }))
          throw error
        } finally {
          finishRequestShared(token)
          if (sharedInflight.get(key)?.token === token) sharedInflight.delete(key)
        }
      })()
      sharedInflight.set(key, { token, promise })
      return promise
    }

    function invalidateConnectionShared(connId, { dropDraft = false } = {}) {
      const current = getSnapshot()
      for (const key of [...sharedControllers.keys()]) {
        if (key === 'catalog:' + connId || key === 'bottom:' + connId || key.startsWith('meta:') && isConnectionMetaKey(key.slice(5), connId)) {
          cancelRequestShared(key)
        }
      }
      const latest = getSnapshot()
      const catalogs = { ...latest.catalogs }
      delete catalogs[connId]
      const bottoms = { ...latest.bottomByConn }
      delete bottoms[connId]
      const sqlDrafts = { ...latest.sqlDrafts }
      if (dropDraft) delete sqlDrafts[connId]
      const selectedDatabaseByConn = { ...latest.selectedDatabaseByConn }
      const selectedSchemaByConn = { ...latest.selectedSchemaByConn }
      delete selectedDatabaseByConn[connId]
      delete selectedSchemaByConn[connId]
      const metadata = {}
      for (const [cacheKey, value] of Object.entries(latest.metadata)) {
        if (!isConnectionMetaKey(cacheKey, connId)) metadata[cacheKey] = value
      }
      const expandedKeys = new Set([...latest.expandedKeys].filter((key) => !String(key).startsWith(connId + '\u0000')))
      patch({
        catalogs,
        catalogOrder: (latest.catalogOrder || []).filter((id) => id !== connId),
        bottomByConn: bottoms,
        bottomOrder: (latest.bottomOrder || []).filter((id) => id !== connId),
        sqlDrafts,
        metadata,
        selectedDatabaseByConn,
        selectedSchemaByConn,
        expandedKeys,
      })
      return current
    }

    function clearWorkspaceMetadataShared(wsId) {
      const current = getSnapshot()
      const items = current.connectionsByWorkspace[wsId]?.items || []
      if (items.length === 0) return
      const ids = new Set(items.map((item) => item.id))
      const metadata = {}
      for (const [cacheKey, value] of Object.entries(current.metadata)) {
        const connId = cacheKey.slice(cacheKey.indexOf(':') + 1).split('\u0000')[0]
        if (!ids.has(connId)) metadata[cacheKey] = value
      }
      const catalogs = { ...current.catalogs }
      for (const id of ids) delete catalogs[id]
      const expandedKeys = new Set([...current.expandedKeys].filter((key) => !ids.has(String(key).split('\u0000')[0])))
      patch({ metadata, catalogs, catalogOrder: (current.catalogOrder || []).filter((id) => !ids.has(id)), expandedKeys })
    }

    function enterWorkspaceShared(nextId) {
      const previous = getSnapshot().workspaceId
      if (previous === nextId) return
      abortAllRequestsShared()
      if (previous) clearWorkspaceMetadataShared(previous)
      writeStoredWorkspace(nextId)
      patch({ workspaceId: nextId || null })
      const latest = getSnapshot()
      const wsId = latest.workspaceId
      if (!wsId) return
      const known = latest.connectionsByWorkspace[wsId]
      if (!known) {
        void loadConnectionsShared(wsId).catch(() => {})
        return
      }
      if (known.status === 'idle') void loadConnectionsShared(wsId).catch(() => {})
      if (known.status === 'ready') {
        const selected = latest.selectedByWorkspace[wsId]
        const connection = known.items.find((item) => item.id === selected)
        if (connection) void ensureConnectionScaffoldShared(wsId, connection).catch(() => {})
      }
    }

    function activateConnectionShared(connId, wsId) {
      const latest = getSnapshot()
      const old = latest.selectedByWorkspace[wsId] || null
      if (old === connId) return
      if (old) cancelRequestShared('bottom:' + old)
      patch((current) => ({ selectedByWorkspace: { ...current.selectedByWorkspace, [wsId]: connId } }))
      const connection = (getSnapshot().connectionsByWorkspace[wsId]?.items || []).find((item) => item.id === connId)
      if (connection) void ensureConnectionScaffoldShared(wsId, connection).catch(() => {})
    }

    function makeCompletionProvider(wsId, connId, onReport, onClear) {
      const getContext = () => {
        const latest = getSnapshot()
        if (latest.workspaceId !== wsId) return null
        if ((latest.selectedByWorkspace[wsId] || null) !== connId) return null
        const connection = (latest.connectionsByWorkspace[wsId]?.items || []).find((entry) => entry.id === connId)
        if (!connection) return null
        const kind = connection.kind
        const database = kind === 'sqlite' ? 'main' : (latest.selectedDatabaseByConn[connId] || null)
        const schema = kind === 'sqlite' ? 'main' : kind === 'postgres' ? (latest.selectedSchemaByConn[connId] || 'public') : database
        return {
          signature: [wsId, connId, kind, database || '', schema || ''].join('\u0000'),
          workspaceId: wsId, connectionId: connId, kind, database, schema,
        }
      }
      const rows = async (entry) => {
        if (!entry) return []
        if (entry.status === 'error') throw { code: entry.error?.code || 'DATABASE_ERROR', message: entry.error?.message || '' }
        return Array.isArray(entry.items) ? entry.items : []
      }
      const sqliteTables = async () => {
        const catalog = getSnapshot().catalogs[connId]
        const entry = !catalog || catalog.status === 'idle' || catalog.status === 'error'
          ? await loadCatalogShared(wsId, connId)
          : catalog.status === 'loading'
            ? await (sharedInflight.get('catalog:' + connId)?.promise || catalog)
            : catalog
        if (!entry) return []
        if (entry.status === 'error') throw { code: entry.error?.code || 'DATABASE_ERROR', message: entry.error?.message || '' }
        return entry.data || null
      }
      return {
        getContext,
        reportError(error) { onReport?.(formatError(tForCompletionFallback, errorInfo(error))) },
        clearError() { onClear?.() },
        async listDatabases() {
          return rows(await ensureDatabasesShared(wsId, connId))
        },
        async listSchemas(database) {
          return rows(await ensureSchemasShared(wsId, connId, database))
        },
        async listObjects(database, schema) {
          const context = getContext()
          if (context?.kind === 'sqlite') {
            const data = await sqliteTables()
            const found = Array.isArray(data?.schemas) ? data.schemas.find((item) => item.name === 'main') : null
            return Array.isArray(found?.tables) ? found.tables.map((table) => ({ name: table.name, type: table.type === 'view' ? 'view' : 'table' })) : []
          }
          return rows(await ensureObjectsShared(wsId, connId, database, schema))
        },
        async listColumns(database, schema, table) {
          const context = getContext()
          if (context?.kind === 'sqlite') {
            const data = await sqliteTables()
            const found = Array.isArray(data?.schemas) ? data.schemas.find((item) => item.name === 'main') : null
            const foundTable = Array.isArray(found?.tables) ? found.tables.find((item) => item.name === table) : null
            return Array.isArray(foundTable?.columns) ? foundTable.columns : []
          }
          return rows(await ensureColumnsShared(wsId, connId, database, schema, table))
        },
      }
    }
    // Error formatting only needs a translator; diagnostics show t() fallback
    // labels from the built-in Chinese dictionary in the rare completion error.
    const tForCompletionFallback = (key, params) => {
      const template = zh[key] ?? en[key] ?? key
      return params ? template.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(params, name) ? String(params[name]) : match) : template
    }

    const DATABASE_PAGE_SIZE = 40

    function SourceTreeV2(props) {
      const {
        t, connections, connectionStatus, connectionsError, selectedId, catalogs, metadata,
        selectedDatabaseByConn, selectedSchemaByConn, expandedKeys, activeTable,
        onRetryConnections, onAdd, onToggleRoot, onToggleKey, onRetryCatalog, onRetryMeta,
        onSelectDatabase, onSelectSchema, onOpenTable,
      } = props
      const [dbSearch, setDbSearch] = useState('')
      const [dbPages, setDbPages] = useState({})
      useEffect(() => { setDbSearch(''); setDbPages({}) }, [selectedId])
      const nodes = []
      const loadingConnections = connectionStatus === 'loading' || connectionStatus === 'idle'
      if (loadingConnections && connections.length === 0) {
        nodes.push(h('div', { key: 'connections-loading', className: 'dbw-tree-status', role: 'status' },
          h('span', { className: 'dbw-spin' }), t('connectionsLoading')))
      }
      if (connectionStatus === 'loading' && connections.length > 0) {
        nodes.push(h('div', { key: 'connections-refreshing', className: 'dbw-tree-status', role: 'status' },
          h('span', { className: 'dbw-spin' }), t('refreshing')))
      }
      if (connectionStatus === 'error') {
        nodes.push(h('div', { key: 'connections-error', className: 'dbw-tree-error', role: 'alert' },
          h('div', null, h('strong', null, t('connectionsFailed'))),
          connectionsError ? h('div', { style: { marginTop: '2px' } }, formatError(t, connectionsError)) : null,
          h('div', null, h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', onClick: onRetryConnections }, t('retry')))))
      }
      if (connectionStatus === 'ready' && connections.length === 0) {
        nodes.push(h('div', { key: 'connections-empty', className: 'dbw-left-empty' },
          h('strong', null, t('noConnections')),
          h('p', null, t('noConnectionsHint')),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-primary dbw-btn-sm', onClick: onAdd },
            h(Icon, { name: 'plus', size: 13 }), t('addFirstConnection'))))
      }

      const renderColumnNodes = (keyPrefix, columns, paddingLeft) => {
        if (!Array.isArray(columns) || columns.length === 0) {
          return [h('div', { key: 'cols-empty-' + keyPrefix, className: 'dbw-tree-status', style: { paddingLeft: String(paddingLeft + 39) + 'px' } }, t('columnsCount', { count: 0 }))]
        }
        return columns.map((column) => h('div', {
          key: 'column-' + keyPrefix + '\u0000' + column.name, className: 'dbw-tree-column',
          style: { paddingLeft: String(paddingLeft + 40) + 'px' },
          title: column.name + ' · ' + (column.type || '?') + ' · ' + (column.primaryKey ? t('primaryKey') + ' · ' : '') + (column.nullable ? t('nullable') : t('required')),
        },
        h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: 'column', size: 12 })),
        h('span', { className: 'dbw-col-name' }, column.name),
        column.type ? h('span', { className: 'dbw-col-type' }, column.type) : null,
        column.primaryKey ? h('span', { className: 'dbw-col-key', title: t('primaryKey') }, h(Icon, { name: 'key', size: 12 })) : null))
      }

      const renderMetaState = (entry, { loadingKey, failedKey, emptyKey, emptyText, retry, allowEmpty }) => {
        if (!entry || entry.status === 'idle') {
          return [h('div', { key: loadingKey + '-idle', className: 'dbw-tree-status' },
            h('span', { className: 'dbw-spin' }), t(loadingKey),
            h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: retry }, t('retry')))]
        }
        if (entry.status === 'loading') {
          return [h('div', { key: loadingKey, className: 'dbw-tree-status', role: 'status' },
            h('span', { className: 'dbw-spin' }), t(loadingKey))]
        }
        if (entry.status === 'error') {
          return [h('div', { key: failedKey, className: 'dbw-tree-error', role: 'alert' },
            h('div', null, h('strong', null, t(failedKey))),
            entry.error ? h('div', { style: { marginTop: '2px' } }, formatError(t, entry.error)) : null,
            h('div', null, h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', onClick: retry }, t('retry'))))]
        }
        const states = []
        if (entry.truncated) {
          states.push(h('div', { key: loadingKey + '-truncated', className: 'dbw-tree-status dbw-note-warn', role: 'status' },
            h(Icon, { name: 'alert', size: 12 }), t('treeTruncated')))
        }
        if (allowEmpty && entry.items.length === 0) {
          states.push(h('div', { key: emptyKey, className: 'dbw-tree-status' }, t(emptyText)))
        }
        return states
      }

      for (const connection of connections) {
        const rootKey = connection.id + '\u0000root'
        const rootExpanded = expandedKeys.has(rootKey)
        const network = connection.kind !== 'sqlite'
        const catalog = catalogs[connection.id]
        const dbEntry = metadata[databasesKey(connection.id)]
        const tableCount = !network && catalog?.data ? catalogTableCount(catalog.data) : 0
        const active = selectedId === connection.id
        nodes.push(h('div', {
          key: 'root-row-' + connection.id, className: 'dbw-tree-row dbw-tree-root' + (active ? ' dbw-tree-active' : ''),
          style: { paddingLeft: '5px' },
        },
        h('button', {
          type: 'button', className: 'dbw-tree-toggle', 'aria-label': rootExpanded ? t('collapseNode', { name: connection.name }) : t('expandNode', { name: connection.name }),
          'aria-expanded': rootExpanded, title: rootExpanded ? t('collapse') : t('expand'),
          onClick: () => onToggleRoot(connection),
        }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (rootExpanded ? ' dbw-open' : '') })),
        h('button', {
          type: 'button', className: 'dbw-tree-main', 'aria-label': t('selectConnection', { name: connection.name }),
          title: connection.name + ' · ' + connectionSummary(connection), onClick: () => onToggleRoot(connection),
        },
        h('span', { className: 'dbw-tree-icon dbw-db-icon' }, h(Icon, { name: 'database', size: 15 })),
        h('span', { className: 'dbw-tree-label' }, connection.name),
        !network && catalog?.data && catalog.status === 'ready' ? h('span', { className: 'dbw-tree-count' }, String(tableCount)) : null,
        network && dbEntry?.status === 'ready' ? h('span', { className: 'dbw-tree-count', title: t('databaseListLabel') }, String(dbEntry.items.length) + (dbEntry.truncated ? '+' : '')) : null,
        h('span', { className: 'dbw-kind-pill' }, t('kind.' + connection.kind)))))

        if (!rootExpanded) continue

        if (!network) {
          if (!catalog || catalog.status === 'idle') {
            nodes.push(h('div', { key: 'root-idle-' + connection.id, className: 'dbw-tree-status', role: 'status' },
              h('span', null, t('catalogIdle')),
              h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => onRetryCatalog(connection) }, t('retry'))))
            continue
          }
          if (catalog.status === 'loading') {
            nodes.push(h('div', { key: 'root-loading-' + connection.id, className: 'dbw-tree-status', role: 'status' },
              h('span', { className: 'dbw-spin' }), t('catalogLoading')))
          }
          if (catalog.status === 'error') {
            nodes.push(h('div', { key: 'root-error-' + connection.id, className: 'dbw-tree-error', role: 'alert' },
              h('div', null, h('strong', null, t('catalogFailed'))),
              h('div', { style: { marginTop: '2px' } }, formatError(t, catalog.error)),
              h('div', null, h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', onClick: () => onRetryCatalog(connection) }, t('retry')))))
          }
          if (!catalog.data) continue
          const schemas = Array.isArray(catalog.data.schemas) ? catalog.data.schemas : []
          if (catalog.data.truncated) {
            nodes.push(h('div', { key: 'root-truncated-' + connection.id, className: 'dbw-tree-status dbw-note-warn', role: 'status' },
              h(Icon, { name: 'alert', size: 12 }), t('treeTruncated')))
          }
          if ((schemas.length === 0 || tableCount === 0) && catalog.status !== 'loading') {
            nodes.push(h('div', { key: 'root-empty-' + connection.id, className: 'dbw-tree-status' }, t('noObjects')))
          }
          for (const schema of schemas) {
            if (!Array.isArray(schema.tables) || schema.tables.length === 0) continue
            const schemaKey = connection.id + '\u0000schema\u0000' + schema.name
            const schemaExpanded = expandedKeys.has(schemaKey)
            nodes.push(h('div', { key: 'schema-row-' + connection.id + '-' + schema.name, className: 'dbw-tree-row', style: { paddingLeft: '18px' } },
              h('button', {
                type: 'button', className: 'dbw-tree-toggle',
                'aria-label': schemaExpanded ? t('collapseNode', { name: schema.name }) : t('expandNode', { name: schema.name }),
                'aria-expanded': schemaExpanded, title: schemaExpanded ? t('collapse') : t('expand'),
                onClick: () => onToggleKey(schemaKey),
              }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (schemaExpanded ? ' dbw-open' : '') })),
              h('button', {
                type: 'button', className: 'dbw-tree-main', 'aria-label': t('selectConnection', { name: schema.name }),
                title: schema.name, onClick: () => onToggleKey(schemaKey),
              }, h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: 'layers', size: 14 })),
              h('span', { className: 'dbw-tree-label' }, schema.name),
              h('span', { className: 'dbw-tree-count' }, String(schema.tables.length)))))
            if (!schemaExpanded) continue
            for (const table of schema.tables) {
              const tableKey = connection.id + '\u0000table\u0000' + schema.name + '\u0000' + table.name
              const columnsExpanded = expandedKeys.has(tableKey)
              const tableActive = Boolean(activeTable && activeTable.connId === connection.id && activeTable.schema === schema.name && activeTable.table === table.name)
              nodes.push(h('div', {
                key: 'table-row-' + tableKey, className: 'dbw-tree-row' + (tableActive ? ' dbw-tree-active' : ''), style: { paddingLeft: '31px' },
              },
              h('button', {
                type: 'button', className: 'dbw-tree-toggle',
                'aria-label': columnsExpanded ? t('collapseColumns', { name: table.name }) : t('expandColumns', { name: table.name }),
                'aria-expanded': columnsExpanded, title: columnsExpanded ? t('collapse') : t('expand'),
                onClick: () => onToggleKey(tableKey),
              }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (columnsExpanded ? ' dbw-open' : '') })),
              h('button', {
                type: 'button', className: 'dbw-tree-main', 'aria-label': t('openTable', { name: table.name }),
                title: t('openTable', { name: table.name }), onClick: () => onOpenTable(connection, schema.name, table),
              },
              h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: table.type === 'view' ? 'view' : 'table', size: 13 })),
              h('span', { className: 'dbw-tree-label' }, table.name))))
              if (columnsExpanded) nodes.push(...renderColumnNodes(tableKey, table.columns, 31))
            }
          }
          continue
        }

        if (!dbEntry || dbEntry.status === 'idle') {
          nodes.push(h('div', { key: 'root-db-idle-' + connection.id, className: 'dbw-tree-status', role: 'status' },
            h('span', { className: 'dbw-spin' }), t('databasesLoading'),
            h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => onRetryMeta(connection, 'databases') }, t('retry'))))
          continue
        }
        if (dbEntry.status === 'loading') {
          nodes.push(h('div', { key: 'root-db-loading-' + connection.id, className: 'dbw-tree-status', role: 'status' },
            h('span', { className: 'dbw-spin' }), t('databasesLoading')))
          continue
        }
        if (dbEntry.status === 'error') {
          nodes.push(h('div', { key: 'root-db-error-' + connection.id, className: 'dbw-tree-error', role: 'alert' },
            h('div', null, h('strong', null, t('databasesFailed'))),
            dbEntry.error ? h('div', { style: { marginTop: '2px' } }, formatError(t, dbEntry.error)) : null,
            h('div', null, h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', onClick: () => onRetryMeta(connection, 'databases') }, t('retry')))))
          continue
        }
        const allDatabases = Array.isArray(dbEntry.items) ? dbEntry.items : []
        if (dbEntry.truncated) {
          nodes.push(h('div', { key: 'root-db-truncated-' + connection.id, className: 'dbw-tree-status dbw-note-warn', role: 'status' },
            h(Icon, { name: 'alert', size: 12 }), t('treeTruncated')))
        }
        if (allDatabases.length === 0) {
          nodes.push(h('div', { key: 'root-db-empty-' + connection.id, className: 'dbw-tree-status' }, t('databasesEmpty')))
          continue
        }
        const query = dbSearch.trim().toLowerCase()
        const filtered = query ? allDatabases.filter((name) => name.toLowerCase().includes(query)) : allDatabases
        const pages = Math.max(1, Math.ceil(filtered.length / DATABASE_PAGE_SIZE))
        const page = Math.max(0, Math.min(dbPages[connection.id] || 0, pages - 1))
        nodes.push(h('div', { key: 'db-browser-' + connection.id, className: 'dbw-db-browser' },
          h('input', {
            type: 'search', className: 'dbw-db-search', value: dbSearch,
            placeholder: t('searchDatabases'), 'aria-label': t('databaseListLabel'),
            'data-dbw-db-search': connection.id, spellCheck: false, autoComplete: 'off',
            onChange: (event) => {
              setDbSearch(event.target.value)
              setDbPages((previous) => ({ ...previous, [connection.id]: 0 }))
            },
          }),
          h('div', { className: 'dbw-db-pager', role: 'group', 'aria-label': t('databaseListLabel') },
            h('button', {
              type: 'button', className: 'dbw-db-page-btn', 'aria-label': t('databasePrevPage'), title: t('databasePrevPage'),
              disabled: page <= 0,
              onClick: () => setDbPages((previous) => ({ ...previous, [connection.id]: Math.max(0, page - 1) })),
            }, h(Icon, { name: 'chevron', size: 11, className: 'dbw-chevron-left' })),
            h('span', { className: 'dbw-db-page-summary', 'data-dbw-db-summary': connection.id, role: 'status' },
              t('databasePageSummary', { page: page + 1, pages, filtered: filtered.length, total: allDatabases.length })),
            h('button', {
              type: 'button', className: 'dbw-db-page-btn', 'aria-label': t('databaseNextPage'), title: t('databaseNextPage'),
              disabled: page >= pages - 1,
              onClick: () => setDbPages((previous) => ({ ...previous, [connection.id]: Math.min(pages - 1, page + 1) })),
            }, h(Icon, { name: 'chevron', size: 11 })))))
        if (filtered.length === 0) {
          nodes.push(h('div', { key: 'db-no-match-' + connection.id, className: 'dbw-tree-status', style: { paddingLeft: '23px' } }, t('databaseNoMatches')))
          continue
        }
        const pageItems = filtered.slice(page * DATABASE_PAGE_SIZE, (page + 1) * DATABASE_PAGE_SIZE)
        for (const dbName of pageItems) {
          const dbKey = connection.id + '\u0000db\u0000' + dbName
          const dbExpanded = expandedKeys.has(dbKey)
          const dbActive = selectedId === connection.id && selectedDatabaseByConn[connection.id] === dbName
          nodes.push(h('div', {
            key: 'db-row-' + connection.id + '\u0000' + dbName,
            className: 'dbw-tree-row dbw-tree-db' + (dbActive ? ' dbw-tree-active' : ''), style: { paddingLeft: '20px' },
          },
          h('button', {
            type: 'button', className: 'dbw-tree-toggle',
            'aria-label': dbExpanded ? t('collapseNode', { name: dbName }) : t('expandNode', { name: dbName }),
            'aria-expanded': dbExpanded, title: dbExpanded ? t('collapse') : t('expand'),
            onClick: () => onToggleKey(dbKey, connection, 'database', dbName),
          }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (dbExpanded ? ' dbw-open' : '') })),
          h('button', {
            type: 'button', className: 'dbw-tree-main', 'aria-label': t('selectDatabase', { name: dbName }),
            title: dbName, onClick: () => onSelectDatabase(connection, dbName),
          },
          h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: 'database', size: 13 })),
          h('span', { className: 'dbw-tree-label' }, dbName),
          dbActive ? h('span', { className: 'dbw-active-pill' }, t('databaseActive')) : null)))
          if (!dbExpanded) continue
          if (connection.kind === 'mysql') {
            const objEntry = metadata[objectsKey(connection.id, dbName, dbName)]
            const states = renderMetaState(objEntry, {
              loadingKey: 'objectsLoading', failedKey: 'objectsFailed', emptyKey: 'db-obj-empty-' + connection.id + dbName, emptyText: 'objectsEmpty',
              retry: () => onRetryMeta(connection, 'objects', dbName, dbName), allowEmpty: true,
            })
            nodes.push(...states.map((node, index) => {
              if (!node) return null
              const keyed = Object.assign({}, node, { key: (node.key || 'meta') + '-' + index, props: { ...node.props, style: { ...(node.props.style || {}), paddingLeft: '38px' } } })
              return keyed
            }))
            if (objEntry?.status !== 'ready') continue
            for (const table of objEntry.items) {
              const tableKey = connection.id + '\u0000dbtable\u0000' + dbName + '\u0000' + dbName + '\u0000' + table.name
              const columnsExpanded = expandedKeys.has(tableKey)
              const tableActive = Boolean(activeTable && activeTable.connId === connection.id && activeTable.database === dbName && activeTable.schema === dbName && activeTable.table === table.name)
              nodes.push(h('div', {
                key: 'dbtable-row-' + connection.id + '\u0000' + dbName + '\u0000' + table.name,
                className: 'dbw-tree-row' + (tableActive ? ' dbw-tree-active' : ''), style: { paddingLeft: '32px' },
              },
              h('button', {
                type: 'button', className: 'dbw-tree-toggle',
                'aria-label': columnsExpanded ? t('collapseColumns', { name: table.name }) : t('expandColumns', { name: table.name }),
                'aria-expanded': columnsExpanded, title: columnsExpanded ? t('collapse') : t('expand'),
                onClick: () => onToggleKey(tableKey, connection, 'table', { database: dbName, schema: dbName, table: table.name }),
              }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (columnsExpanded ? ' dbw-open' : '') })),
              h('button', {
                type: 'button', className: 'dbw-tree-main', 'aria-label': t('openTable', { name: table.name }), title: t('openTable', { name: table.name }),
                onClick: () => onOpenTable(connection, dbName, dbName, table),
              },
              h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: table.type === 'view' ? 'view' : 'table', size: 13 })),
              h('span', { className: 'dbw-tree-label' }, table.name))))
              if (!columnsExpanded) continue
              const colEntry = metadata[columnsKey(connection.id, dbName, dbName, table.name)]
              const colStates = renderMetaState(colEntry, {
                loadingKey: 'columnsLoading', failedKey: 'columnsFailed', emptyKey: 'db-col-empty-' + tableKey, emptyText: 'columnsEmpty',
                retry: () => onRetryMeta(connection, 'columns', dbName, dbName, table.name), allowEmpty: true,
              })
              nodes.push(...colStates.map((node, index) => node ? Object.assign({}, node, { key: (node.key || 'meta') + '-' + index, props: { ...node.props, style: { ...(node.props.style || {}), paddingLeft: '70px' } } }) : null))
              if (colEntry?.status === 'ready') nodes.push(...renderColumnNodes(tableKey, colEntry.items, 32))
            }
            continue
          }
          if (connection.kind === 'postgres') {
            const schemaEntry = metadata[schemasKey(connection.id, dbName)]
            const states = renderMetaState(schemaEntry, {
              loadingKey: 'schemasLoading', failedKey: 'schemasFailed', emptyKey: 'db-schema-empty-' + connection.id + dbName, emptyText: 'schemasEmpty',
              retry: () => onRetryMeta(connection, 'schemas', dbName), allowEmpty: true,
            })
            nodes.push(...states.map((node, index) => node ? Object.assign({}, node, { key: (node.key || 'meta') + '-' + index, props: { ...node.props, style: { ...(node.props.style || {}), paddingLeft: '38px' } } }) : null))
            if (schemaEntry?.status !== 'ready') continue
            for (const schema of schemaEntry.items) {
              const schemaName = schema.name
              const schemaKey = connection.id + '\u0000dbschema\u0000' + dbName + '\u0000' + schemaName
              const schemaExpanded = expandedKeys.has(schemaKey)
              const schemaActive = selectedId === connection.id && selectedDatabaseByConn[connection.id] === dbName && selectedSchemaByConn[connection.id] === schemaName
              nodes.push(h('div', {
                key: 'dbschema-row-' + connection.id + '\u0000' + dbName + '\u0000' + schemaName,
                className: 'dbw-tree-row' + (schemaActive ? ' dbw-tree-active' : ''), style: { paddingLeft: '32px' },
              },
              h('button', {
                type: 'button', className: 'dbw-tree-toggle',
                'aria-label': schemaExpanded ? t('collapseNode', { name: schemaName }) : t('expandNode', { name: schemaName }),
                'aria-expanded': schemaExpanded, title: schemaExpanded ? t('collapse') : t('expand'),
                onClick: () => onToggleKey(schemaKey, connection, 'schema', { database: dbName, schema: schemaName }),
              }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (schemaExpanded ? ' dbw-open' : '') })),
              h('button', {
                type: 'button', className: 'dbw-tree-main', 'aria-label': t('selectSchema', { name: schemaName }), title: schemaName,
                onClick: () => onSelectSchema(connection, dbName, schemaName),
              },
              h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: 'layers', size: 13 })),
              h('span', { className: 'dbw-tree-label' }, schemaName),
              schemaActive ? h('span', { className: 'dbw-active-pill' }, t('schemaActive')) : null)))
              if (!schemaExpanded) continue
              const objEntry = metadata[objectsKey(connection.id, dbName, schemaName)]
              const objStates = renderMetaState(objEntry, {
                loadingKey: 'objectsLoading', failedKey: 'objectsFailed', emptyKey: 'db-obj-empty-' + connection.id + dbName + schemaName, emptyText: 'objectsEmpty',
                retry: () => onRetryMeta(connection, 'objects', dbName, schemaName), allowEmpty: true,
              })
              nodes.push(...objStates.map((node, index) => node ? Object.assign({}, node, { key: (node.key || 'meta') + '-' + index, props: { ...node.props, style: { ...(node.props.style || {}), paddingLeft: '54px' } } }) : null))
              if (objEntry?.status !== 'ready') continue
              for (const table of objEntry.items) {
                const tableKey = connection.id + '\u0000dbtable\u0000' + dbName + '\u0000' + schemaName + '\u0000' + table.name
                const columnsExpanded = expandedKeys.has(tableKey)
                const tableActive = Boolean(activeTable && activeTable.connId === connection.id && activeTable.database === dbName && activeTable.schema === schemaName && activeTable.table === table.name)
                nodes.push(h('div', {
                  key: 'dbtable-row-' + connection.id + '\u0000' + dbName + '\u0000' + schemaName + '\u0000' + table.name,
                  className: 'dbw-tree-row' + (tableActive ? ' dbw-tree-active' : ''), style: { paddingLeft: '45px' },
                },
                h('button', {
                  type: 'button', className: 'dbw-tree-toggle',
                  'aria-label': columnsExpanded ? t('collapseColumns', { name: table.name }) : t('expandColumns', { name: table.name }),
                  'aria-expanded': columnsExpanded, title: columnsExpanded ? t('collapse') : t('expand'),
                  onClick: () => onToggleKey(tableKey, connection, 'table', { database: dbName, schema: schemaName, table: table.name }),
                }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (columnsExpanded ? ' dbw-open' : '') })),
                h('button', {
                  type: 'button', className: 'dbw-tree-main', 'aria-label': t('openTable', { name: table.name }), title: t('openTable', { name: table.name }),
                  onClick: () => onOpenTable(connection, dbName, schemaName, table),
                },
                h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: table.type === 'view' ? 'view' : 'table', size: 13 })),
                h('span', { className: 'dbw-tree-label' }, table.name))))
                if (!columnsExpanded) continue
                const colEntry = metadata[columnsKey(connection.id, dbName, schemaName, table.name)]
                const colStates = renderMetaState(colEntry, {
                  loadingKey: 'columnsLoading', failedKey: 'columnsFailed', emptyKey: 'db-col-empty-' + tableKey, emptyText: 'columnsEmpty',
                  retry: () => onRetryMeta(connection, 'columns', dbName, schemaName, table.name), allowEmpty: true,
                })
                nodes.push(...colStates.map((node, index) => node ? Object.assign({}, node, { key: (node.key || 'meta') + '-' + index, props: { ...node.props, style: { ...(node.props.style || {}), paddingLeft: '84px' } } }) : null))
                if (colEntry?.status === 'ready') nodes.push(...renderColumnNodes(tableKey, colEntry.items, 45))
              }
            }
          }
        }
      }
      return h('div', { className: 'dbw-tree-scroll', role: 'navigation', 'aria-label': t('treeLabel') }, h('div', { className: 'dbw-tree' }, nodes))
    }

    function MainPageV2(props) {
      const t = props.t || tForCompletionFallback
      const state = useAppState()
      const workspaceItems = props.useWorkspaces((value) => value.items) || []
      const workspaceIdsKey = workspaceItems.map((workspace) => String(workspace.workspaceId)).join('\u0001')
      const [dialog, setDialog] = useState(null)
      const [deleteTarget, setDeleteTarget] = useState(null)
      const [selection, setSelection] = useState({ connId: null, start: 0, end: 0 })
      const [copyState, setCopyState] = useState(null)
      const [refreshing, setRefreshing] = useState(false)
      const [completionError, setCompletionError] = useState(null)
      const editorRef = useRef(null)
      const editorHostRef = useRef(null)

      const workspaceId = state.workspaceId
      const selectedId = workspaceId ? state.selectedByWorkspace[workspaceId] || null : null
      const connectionState = workspaceId
        ? state.connectionsByWorkspace[workspaceId] || { status: 'idle', items: [], error: null }
        : { status: 'idle', items: [], error: null }
      const connections = Array.isArray(connectionState.items) ? connectionState.items : []
      const activeConnection = connections.find((connection) => connection.id === selectedId) || null
      const activeBottom = activeConnection ? state.bottomByConn[selectedId] || null : null
      const activeTable = activeBottom?.source === 'table' && activeBottom?.meta ? { connId: selectedId, ...activeBottom.meta } : null
      const activeCatalog = selectedId ? state.catalogs[selectedId] || null : null
      const draft = activeConnection ? state.sqlDrafts[selectedId] || '' : ''
      const running = activeBottom?.status === 'loading'
      const hasSelection = Boolean(
        activeConnection && selection.connId === selectedId && selection.end > selection.start
        && selection.start >= 0 && selection.end <= draft.length && draft.slice(selection.start, selection.end).length > 0,
      )
      const runnable = Boolean(activeConnection && !running && draft.trim().length > 0)
      const editorKey = activeConnection && workspaceId ? workspaceId + '\u0000' + activeConnection.id : null
      const activeDatabase = activeConnection
        ? activeConnection.kind === 'sqlite' ? 'main' : state.selectedDatabaseByConn[selectedId] || null
        : null
      const activeSchema = activeConnection
        ? activeConnection.kind === 'sqlite' ? 'main' : activeConnection.kind === 'postgres' ? state.selectedSchemaByConn[selectedId] || 'public' : activeDatabase
        : null
      const contextDisplay = !activeConnection
        ? ''
        : activeConnection.kind === 'sqlite'
          ? 'main.main'
          : !activeDatabase
            ? t('sqlContextNoDatabase')
            : activeConnection.kind === 'postgres'
              ? activeDatabase + '.' + (activeSchema || t('sqlContextNoSchema'))
              : activeDatabase

      const selectedContextKey = [workspaceId || '', selectedId || '', activeConnection?.kind || '', activeDatabase || '', activeSchema || ''].join('\u0001')
      useEffect(() => { setCompletionError(null) }, [selectedContextKey])

      useEffect(() => {
        const current = getSnapshot().workspaceId
        if (!Array.isArray(workspaceItems) || workspaceItems.length === 0) {
          if (current !== null) {
            abortAllRequestsShared()
            writeStoredWorkspace(null)
            patch({ workspaceId: null })
          }
          return
        }
        if (!current || !workspaceItems.some((workspace) => String(workspace.workspaceId) === current)) {
          enterWorkspace(String(workspaceItems[0].workspaceId))
          return
        }
        const known = getSnapshot().connectionsByWorkspace[current]
        if (!known || known.status === 'idle') void loadConnectionsShared(current).catch(() => {})
        if (known && known.status === 'ready') {
          const latest = getSnapshot()
          const selected = latest.selectedByWorkspace[current] || null
          const connection = known.items.find((entry) => entry.id === selected)
          if (connection) {
            if (connection.kind === 'sqlite') {
              const catalog = latest.catalogs[connection.id]
              if (!catalog || catalog.status === 'idle') void loadCatalogShared(current, connection.id).catch(() => {})
            } else {
              const databases = latest.metadata[databasesKey(connection.id)]
              if (!databases || databases.status === 'idle') void ensureConnectionScaffoldShared(current, connection).catch(() => {})
            }
          }
        }
      }, [workspaceIdsKey])

      useEffect(() => {
        sharedLifecycle.mountedPanes += 1
        return () => {
          sharedLifecycle.mountedPanes = Math.max(0, sharedLifecycle.mountedPanes - 1)
          if (sharedLifecycle.mountedPanes === 0) abortAllRequestsShared()
        }
      }, [])

      useEffect(() => {
        if (!copyState) return undefined
        const timer = setTimeout(() => setCopyState(null), 2800)
        return () => clearTimeout(timer)
      }, [copyState])

      useEffect(() => {
        if (!editorKey || !activeConnection || !editorHostRef.current) {
          if (editorRef.current) { editorRef.current.destroy(); editorRef.current = null }
          return undefined
        }
        const connId = activeConnection.id
        const wsId = workspaceId
        const provider = makeCompletionProvider(wsId, connId, (message) => setCompletionError(message), () => setCompletionError(null))
        const editor = createSqlEditor({
          parent: editorHostRef.current,
          kind: activeConnection.kind,
          value: getSnapshot().sqlDrafts[connId] || '',
          disabled: false,
          label: t('editorLabel'),
          placeholder: t('editorPlaceholder'),
          provider,
          onChange(value) {
            const latest = getSnapshot()
            if (latest.workspaceId !== wsId || latest.selectedByWorkspace[wsId] !== connId) return
            setCopyState(null)
            patch((current) => ({ sqlDrafts: { ...current.sqlDrafts, [connId]: value } }))
          },
          onSelection(start, end) {
            setSelection({ connId, start, end })
          },
          onRun() { runEditorCurrent(true) },
        })
        editorRef.current = editor
        return () => {
          if (editorRef.current === editor) editorRef.current = null
          editor.destroy()
        }
      }, [editorKey])

      useEffect(() => {
        const editor = editorRef.current
        if (editor && editor.getValue() !== draft) editor.setValue(draft)
      }, [draft, editorKey])

      function enterWorkspace(id) {
        if (!id) return
        setCopyState(null)
        setCompletionError(null)
        enterWorkspaceShared(id)
      }

      async function loadTable(connId, wsId, database, schemaName, tableName, tableType, offset, limit, trail) {
        if (getSnapshot().workspaceId !== wsId) return
        const connection = (getSnapshot().connectionsByWorkspace[wsId]?.items || []).find((entry) => entry.id === connId)
        if (!connection) return
        const previous = getSnapshot().bottomByConn[connId]
        const stable = previous && previous.status === 'loading' ? stripTransientShared(previous._stable) : stripTransientShared(previous)
        const token = beginRequestShared('bottom:' + connId)
        setCopyState(null)
        const meta = { database: connection.kind === 'sqlite' ? null : (database || null), schema: schemaName, table: tableName, tableType }
        const page = { offset, limit, trail: Array.isArray(trail) ? trail : [] }
        setBottomShared(connId, { source: 'table', status: 'loading', result: null, error: null, meta, page, _stable: stable })
        try {
          const body = { action: 'tableData', workspaceId: wsId, connectionId: connId, schema: schemaName, table: tableName, limit, offset }
          if (connection.kind !== 'sqlite' && database) body.database = database
          const data = await apiRequest(body, token.controller.signal)
          if (!isLatestShared(token)) return
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return
          setBottomShared(connId, { source: 'table', status: 'success', result: data, error: null, meta, page })
        } catch (error) {
          if (isAbort(error) || !isLatestShared(token)) return
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return
          setBottomShared(connId, { source: 'table', status: 'error', result: null, error: errorInfo(error), meta, page })
        } finally {
          finishRequestShared(token)
        }
      }

      async function runQuery(wsId, connId, sql, database, schema) {
        if (getSnapshot().workspaceId !== wsId) return
        const connection = (getSnapshot().connectionsByWorkspace[wsId]?.items || []).find((entry) => entry.id === connId)
        if (!connection) return
        const previous = getSnapshot().bottomByConn[connId]
        const stable = previous && previous.status === 'loading' ? stripTransientShared(previous._stable) : stripTransientShared(previous)
        const token = beginRequestShared('bottom:' + connId)
        setCopyState(null)
        const meta = {
          database: connection.kind === 'sqlite' ? null : (database || null),
          schema: connection.kind === 'postgres' ? (schema || 'public') : null,
        }
        setBottomShared(connId, { source: 'query', status: 'loading', sqlExecuted: sql, meta, result: null, error: null, _stable: stable })
        try {
          const body = { action: 'query', workspaceId: wsId, connectionId: connId, sql, maxRows: QUERY_ROW_LIMIT }
          if (connection.kind !== 'sqlite' && database) body.database = database
          if (connection.kind === 'postgres') body.schema = schema || 'public'
          const data = await apiRequest(body, token.controller.signal)
          if (!isLatestShared(token)) return
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return
          setBottomShared(connId, { source: 'query', status: 'success', sqlExecuted: sql, meta, result: data, error: null })
        } catch (error) {
          if (isAbort(error) || !isLatestShared(token)) return
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return
          setBottomShared(connId, { source: 'query', status: 'error', sqlExecuted: sql, meta, result: null, error: errorInfo(error) })
        } finally {
          finishRequestShared(token)
        }
      }

      function runEditorCurrent(preferSelection) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        if (!wsId || !connId) return
        const connection = (latest.connectionsByWorkspace[wsId]?.items || []).find((entry) => entry.id === connId)
        if (!connection) return
        const currentDraft = latest.sqlDrafts[connId] || ''
        let text = currentDraft
        if (preferSelection) {
          const selectionNow = editorRef.current?.getSelection()
          if (selectionNow && selectionNow.end > selectionNow.start) text = currentDraft.slice(selectionNow.start, selectionNow.end)
        }
        if (!text.trim()) return
        if (latest.bottomByConn[connId]?.status === 'loading') return
        const database = connection.kind === 'sqlite' ? null : latest.selectedDatabaseByConn[connId] || null
        const schema = connection.kind === 'postgres' ? latest.selectedSchemaByConn[connId] || 'public' : null
        void runQuery(wsId, connId, text, database, schema)
      }

      function retryTable() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        if (!wsId || !connId || !bottom?.meta || !bottom?.page) return
        void loadTable(connId, wsId, bottom.meta.database || null, bottom.meta.schema, bottom.meta.table, bottom.meta.tableType, bottom.page.offset, bottom.page.limit, bottom.page.trail || [])
      }

      function moveTablePage(direction) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        const result = bottom?.result
        if (!wsId || !connId || bottom?.source !== 'table' || bottom?.status !== 'success' || !bottom.meta || !bottom.page || !result) return
        const offset = bottom.page.offset
        const limit = bottom.page.limit
        const trail = Array.isArray(bottom.page.trail) ? bottom.page.trail : []
        let nextOffset
        let nextTrail
        if (direction > 0) {
          if (!result.hasMore || result.rowCount <= 0) return
          nextOffset = offset + result.rowCount
          nextTrail = [...trail, offset]
        } else {
          if (offset <= 0) return
          if (trail.length > 0) { nextTrail = trail.slice(0, -1); nextOffset = trail[trail.length - 1] }
          else { nextTrail = []; nextOffset = Math.max(0, offset - limit) }
        }
        void loadTable(connId, wsId, bottom.meta.database || null, bottom.meta.schema, bottom.meta.table, bottom.meta.tableType, nextOffset, limit, nextTrail)
      }

      function activeResultForCopy() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        if (!connId) return null
        const bottom = latest.bottomByConn[connId]
        if (!bottom || bottom.status !== 'success' || !bottom.result) return null
        return { bottom, connId }
      }

      async function copyResult() {
        const current = activeResultForCopy()
        if (!current) return
        const { bottom } = current
        if (bottom.result.columns.length === 0) return
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('clipboard unavailable')
          await navigator.clipboard.writeText(buildTsv(bottom.result.columns, bottom.result.rows))
          setCopyState({ ok: true, text: t('copied') })
        } catch {
          setCopyState({ ok: false, text: t('copyFailed') })
        }
      }

      function exportResult() {
        const current = activeResultForCopy()
        if (!current) return
        const { bottom, connId } = current
        if (bottom.result.columns.length === 0) return
        try {
          const csv = buildCsv(bottom.result.columns, bottom.result.rows)
          const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          const conn = connections.find((entry) => entry.id === connId)
          const part = bottom.source === 'table' && bottom.meta ? bottom.meta.table : 'query'
          anchor.href = url
          anchor.download = 'dbw-' + safeFilenamePart(conn?.name || 'result') + '-' + safeFilenamePart(part) + '-' + (bottom.page?.offset || 0) + '.csv'
          anchor.rel = 'noopener'
          anchor.style.display = 'none'
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
          setTimeout(() => { try { URL.revokeObjectURL(url) } catch {} }, 1500)
        } catch {
          setCopyState({ ok: false, text: t('csvFailed') })
        }
      }

      function handleSaved(saved) {
        const wsId = getSnapshot().workspaceId
        setDialog(null)
        if (!wsId || !saved?.id) return
        const previousSelected = getSnapshot().selectedByWorkspace[wsId] || null
        if (previousSelected && previousSelected !== saved.id) cancelRequestShared('bottom:' + previousSelected)
        invalidateConnectionShared(saved.id)
        patch((current) => {
          const workspaceConnections = current.connectionsByWorkspace[wsId] || { status: 'idle', items: [], error: null }
          const items = workspaceConnections.items.some((entry) => entry.id === saved.id)
            ? workspaceConnections.items.map((entry) => entry.id === saved.id ? saved : entry)
            : [...workspaceConnections.items, saved]
          return {
            connectionsByWorkspace: {
              ...current.connectionsByWorkspace,
              [wsId]: { ...workspaceConnections, status: 'ready', items, error: null },
            },
            selectedByWorkspace: { ...current.selectedByWorkspace, [wsId]: saved.id },
          }
        })
        setCompletionError(null)
        void loadConnectionsShared(wsId, { force: true, preferConnectionId: saved.id, refreshCatalog: true }).catch(() => {})
      }

      async function handleDeleted(connId) {
        const wsId = getSnapshot().workspaceId
        setDeleteTarget(null)
        invalidateConnectionShared(connId, { dropDraft: true })
        if (!wsId) return
        if (getSnapshot().selectedByWorkspace[wsId] === connId) {
          patch((current) => ({ selectedByWorkspace: { ...current.selectedByWorkspace, [wsId]: null } }))
        }
        await loadConnectionsShared(wsId, { force: true, preferConnectionId: null }).catch(() => {})
      }

      async function handleRefresh() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId || refreshing) return
        setRefreshing(true)
        try {
          await loadConnectionsShared(wsId, { force: true, preferConnectionId: latest.selectedByWorkspace[wsId] || null, refreshCatalog: true })
        } catch {} finally {
          setRefreshing(false)
        }
      }

      function clearDraft() {
        if (!activeConnection) return
        setCopyState(null)
        setSelection({ connId: selectedId, start: 0, end: 0 })
        patch((current) => ({ sqlDrafts: { ...current.sqlDrafts, [selectedId]: '' } }))
      }

      function toggleRoot(connection) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId) return
        activateConnectionShared(connection.id, wsId)
        const current = getSnapshot()
        const key = connection.id + '\u0000root'
        const willExpand = !current.expandedKeys.has(key)
        const expanded = new Set(current.expandedKeys)
        if (willExpand) expanded.add(key)
        else expanded.delete(key)
        patch({ expandedKeys: expanded })
        if (willExpand) {
          if (connection.kind === 'sqlite') {
            const catalog = getSnapshot().catalogs[connection.id]
            if (!catalog || catalog.status === 'idle' || catalog.status === 'error') {
              void loadCatalogShared(wsId, connection.id, { force: Boolean(catalog && catalog.status === 'error') }).catch(() => {})
            }
          } else {
            const dbEntry = getSnapshot().metadata[databasesKey(connection.id)]
            void ensureConnectionScaffoldShared(wsId, connection, { force: Boolean(dbEntry && dbEntry.status === 'error') }).catch(() => {})
          }
        }
      }

      function toggleKey(key, connection, type, detail) {
        const current = getSnapshot()
        const expanded = new Set(current.expandedKeys)
        const willExpand = !expanded.has(key)
        if (willExpand) expanded.add(key)
        else expanded.delete(key)
        patch({ expandedKeys: expanded })
        if (!willExpand || !connection) return
        const wsId = getSnapshot().workspaceId
        if (!wsId) return
        if (type === 'database') {
          if (connection.kind === 'mysql') void ensureObjectsShared(wsId, connection.id, detail, detail).catch(() => {})
          else if (connection.kind === 'postgres') void ensureSchemasShared(wsId, connection.id, detail).catch(() => {})
        } else if (type === 'schema') {
          void ensureObjectsShared(wsId, connection.id, detail.database, detail.schema).catch(() => {})
        } else if (type === 'table') {
          void ensureColumnsShared(wsId, connection.id, detail.database, detail.schema, detail.table).catch(() => {})
        }
      }

      function selectDatabase(connection, dbName) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId) return
        activateConnectionShared(connection.id, wsId)
        patch((current) => {
          const expanded = new Set(current.expandedKeys)
          expanded.add(connection.id + '\u0000root')
          expanded.add(connection.id + '\u0000db\u0000' + dbName)
          const selectedDatabaseByConn = { ...current.selectedDatabaseByConn, [connection.id]: dbName }
          const selectedSchemaByConn = { ...current.selectedSchemaByConn }
          if (connection.kind === 'postgres') {
            delete selectedSchemaByConn[connection.id]
          } else {
            selectedSchemaByConn[connection.id] = dbName
          }
          return { expandedKeys: expanded, selectedDatabaseByConn, selectedSchemaByConn }
        })
        setCopyState(null)
        void ensureConnectionScaffoldShared(wsId, connection).catch(() => {})
      }

      function selectSchema(connection, dbName, schemaName) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId) return
        activateConnectionShared(connection.id, wsId)
        patch((current) => {
          const expanded = new Set(current.expandedKeys)
          expanded.add(connection.id + '\u0000root')
          expanded.add(connection.id + '\u0000db\u0000' + dbName)
          expanded.add(connection.id + '\u0000dbschema\u0000' + dbName + '\u0000' + schemaName)
          return {
            expandedKeys: expanded,
            selectedDatabaseByConn: { ...current.selectedDatabaseByConn, [connection.id]: dbName },
            selectedSchemaByConn: { ...current.selectedSchemaByConn, [connection.id]: schemaName },
          }
        })
        setCopyState(null)
        void ensureObjectsShared(wsId, connection.id, dbName, schemaName).catch(() => {})
      }

      function openTable(connection, databaseOrSchema, schemaOrTable, maybeTable) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId) return
        const network = connection.kind !== 'sqlite'
        const database = network ? databaseOrSchema : null
        const schemaName = network ? schemaOrTable : databaseOrSchema
        const table = network ? maybeTable : schemaOrTable
        if (!table || !table.name) return
        activateConnectionShared(connection.id, wsId)
        patch((current) => {
          const expanded = new Set(current.expandedKeys)
          expanded.add(connection.id + '\u0000root')
          const selectedDatabaseByConn = { ...current.selectedDatabaseByConn }
          const selectedSchemaByConn = { ...current.selectedSchemaByConn }
          if (network) {
            expanded.add(connection.id + '\u0000db\u0000' + database)
            selectedDatabaseByConn[connection.id] = database
            if (connection.kind === 'postgres') {
              expanded.add(connection.id + '\u0000dbschema\u0000' + database + '\u0000' + schemaName)
              expanded.add(connection.id + '\u0000dbtable\u0000' + database + '\u0000' + schemaName + '\u0000' + table.name)
              selectedSchemaByConn[connection.id] = schemaName
            } else {
              expanded.add(connection.id + '\u0000dbtable\u0000' + database + '\u0000' + database + '\u0000' + table.name)
              selectedSchemaByConn[connection.id] = database
            }
          } else {
            expanded.add(connection.id + '\u0000schema\u0000' + schemaName)
            expanded.add(connection.id + '\u0000table\u0000' + schemaName + '\u0000' + table.name)
          }
          return { expandedKeys: expanded, selectedDatabaseByConn, selectedSchemaByConn }
        })
        setCopyState(null)
        if (!network && !getSnapshot().catalogs[connection.id]?.data) void loadCatalogShared(wsId, connection.id).catch(() => {})
        void loadTable(connection.id, wsId, database, schemaName, table.name, table.type, 0, DEFAULT_PAGE_SIZE, [])
      }

      function retryMeta(connection, type, ...args) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId) return
        const connId = connection.id
        if (type === 'databases') {
          void ensureDatabasesShared(wsId, connId, { force: true })
            .then(() => ensureConnectionScaffoldShared(wsId, connection))
            .catch(() => {})
        } else if (type === 'schemas') {
          void ensureSchemasShared(wsId, connId, args[0], { force: true })
            .then(() => ensureConnectionScaffoldShared(wsId, connection))
            .catch(() => {})
        } else if (type === 'objects') {
          void ensureObjectsShared(wsId, connId, args[0], args[1], { force: true }).catch(() => {})
        } else if (type === 'columns') {
          void ensureColumnsShared(wsId, connId, args[0], args[1], args[2], { force: true }).catch(() => {})
        }
      }

      const topbar = h('header', { className: 'dbw-topbar' },
        h('div', { className: 'dbw-brand' },
          h('span', { className: 'dbw-brand-glyph' }, h(WorkbenchGlyph, { size: 22 })),
          h('h1', { className: 'dbw-title' }, t('title'))),
        h('span', { className: 'dbw-topbar-spacer' }),
        workspaceItems.length > 0
          ? h('label', { className: 'dbw-workspace-control' },
            h('span', null, t('workspace')),
            h('select', {
              className: 'dbw-select', 'aria-label': t('workspace'), value: state.workspaceId || '',
              onChange: (event) => enterWorkspace(event.target.value),
            }, workspaceItems.map((workspace) => {
              const id = String(workspace.workspaceId)
              return h('option', { key: id, value: id }, String(workspace.title || id))
            })))
          : null,
        h('span', { className: 'dbw-readonly-badge', title: t('readOnlyBoundaryNote') },
          h(Icon, { name: 'lock', size: 11 }), t('readOnly')),
        workspaceItems.length > 0
          ? h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm', disabled: refreshing || !workspaceId, onClick: () => { void handleRefresh() },
          }, refreshing ? h('span', { className: 'dbw-spin' }) : h(Icon, { name: 'refresh', size: 13 }),
          t(refreshing ? 'refreshing' : 'refresh'))
          : null)

      if (workspaceItems.length === 0) {
        return h(Fragment, null,
          h('style', { 'data-dbw-style': 'main' }, CSS),
          h('div', { className: 'dbw-root' },
            topbar,
            h('div', { className: 'dbw-empty-result', style: { flex: '1 1 auto' } },
              h('span', { className: 'dbw-empty-art' }, h(WorkbenchGlyph, { size: 52 })),
              h('strong', null, t('noWorkspaces')),
              h('p', null, t('noWorkspacesHint')))))
      }

      const activeTableCount = activeCatalog?.data ? catalogTableCount(activeCatalog.data) : 0
      const leftFoot = activeConnection?.kind === 'sqlite' && activeCatalog?.data
        ? h('div', { className: 'dbw-left-foot' },
          h('span', null, t('treeSummary', { schemas: Array.isArray(activeCatalog.data.schemas) ? activeCatalog.data.schemas.length : 0, tables: activeTableCount })))
        : null

      const editorPane = h('section', { className: 'dbw-editor-pane', 'aria-label': t('editorTitle') },
        h('div', { className: 'dbw-editor-head' },
          h('h2', { className: 'dbw-pane-title' }, h(Icon, { name: 'code', size: 14 }), t('editorTitle')),
          h('div', { className: 'dbw-editor-context-wrap' },
            h('span', { className: 'dbw-editor-context', title: activeConnection ? connectionSummary(activeConnection) : undefined },
              activeConnection ? activeConnection.name + ' · ' + connectionSummary(activeConnection) : t('noConnections')),
            activeConnection ? h('span', {
              className: 'dbw-editor-sql-context', 'data-dbw-sql-context': 'true', title: t('sqlContext') + ': ' + contextDisplay,
            }, h(Icon, { name: 'layers', size: 11 }), h('span', null, contextDisplay)) : null),
          h('div', { className: 'dbw-editor-actions' },
            activeConnection ? h('span', { className: 'dbw-shortcut' }, t('shortcut')) : null,
            hasSelection && !running
              ? h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => runEditorCurrent(false) }, t('runAll'))
              : null,
            activeConnection && draft.length > 0
              ? h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: clearDraft }, t('clear'))
              : null,
            h('button', {
              type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary', disabled: !runnable,
              onClick: () => runEditorCurrent(true),
            }, running ? h('span', { className: 'dbw-spin' }) : h(Icon, { name: 'play', size: 12 }),
            t(running ? 'running' : hasSelection ? 'runSelection' : 'run')))),
        h('div', { className: 'dbw-editor-shell dbw-editor-cm' },
          activeConnection
            ? h('div', {
              key: 'cm-host-' + editorKey, ref: editorHostRef, className: 'dbw-editor-host',
              'data-dbw-editor-host': activeConnection.kind,
            })
            : h('div', { className: 'dbw-editor-placeholder' }, t('editorDisabledPlaceholder'))),
        h('div', { className: 'dbw-editor-foot' },
          h('span', { className: 'dbw-hint' }, t('editorHint')),
          activeConnection ? h('span', { className: 'dbw-hint dbw-editor-cm-hint' }, t('editorCompletionHint')) : null),
        completionError
          ? h('div', { className: 'dbw-editor-completion-error', role: 'alert' },
            h(Icon, { name: 'alert', size: 12 }), h('span', null, t('completionError', { message: completionError })))
          : null)

      const rightPane = h('div', { className: 'dbw-right' },
        editorPane,
        h(ResultPane, {
          t, bottom: activeConnection ? activeBottom : null, connection: activeConnection, copyState,
          onRetryTable: retryTable,
          onPrevPage: () => moveTablePage(-1),
          onNextPage: () => moveTablePage(1),
          onCopy: () => { void copyResult() },
          onExport: exportResult,
        }))

      const leftPane = h('aside', { className: 'dbw-left', 'aria-label': t('sources') },
        h('div', { className: 'dbw-left-head' },
          h('h2', { className: 'dbw-left-title' }, t('sources')),
          h('button', {
            type: 'button', className: 'dbw-icon-btn', title: t('addConnection'), 'aria-label': t('addConnection'),
            onClick: () => setDialog({ mode: 'new' }),
          }, h(Icon, { name: 'plus', size: 15 })),
          h('button', {
            type: 'button', className: 'dbw-icon-btn', title: t('editConnection'), 'aria-label': t('editConnection'),
            disabled: !activeConnection || refreshing,
            onClick: () => { if (activeConnection) setDialog({ mode: 'edit', connection: activeConnection }) },
          }, h(Icon, { name: 'edit', size: 14 })),
          h('button', {
            type: 'button', className: 'dbw-icon-btn dbw-danger-hover', title: t('deleteConnection'), 'aria-label': t('deleteConnection'),
            disabled: !activeConnection || refreshing,
            onClick: () => { if (activeConnection) setDeleteTarget(activeConnection) },
          }, h(Icon, { name: 'trash', size: 14 }))),
        h(SourceTreeV2, {
          t, connections, connectionStatus: connectionState.status,
          connectionsError: connectionState.error, selectedId, catalogs: state.catalogs, metadata: state.metadata,
          selectedDatabaseByConn: state.selectedDatabaseByConn, selectedSchemaByConn: state.selectedSchemaByConn,
          expandedKeys: state.expandedKeys, activeTable,
          onRetryConnections: () => { const id = getSnapshot().workspaceId; if (id) void loadConnectionsShared(id, { force: true }).catch(() => {}) },
          onAdd: () => setDialog({ mode: 'new' }),
          onToggleRoot: toggleRoot,
          onToggleKey: toggleKey,
          onRetryCatalog: (connection) => { const id = getSnapshot().workspaceId; if (id) void loadCatalogShared(id, connection.id, { force: true }).catch(() => {}) },
          onRetryMeta: retryMeta,
          onSelectDatabase: selectDatabase,
          onSelectSchema: selectSchema,
          onOpenTable: openTable,
        }),
        leftFoot)

      return h(Fragment, null,
        h('style', { 'data-dbw-style': 'main' }, CSS),
        h('div', { className: 'dbw-root' }, topbar, h('div', { className: 'dbw-body' }, leftPane, rightPane)),
        dialog
          ? h(ConnectionDialog, {
            key: dialog.mode === 'edit' ? 'edit-' + dialog.connection.id : 'new',
            t, mode: dialog.mode, connection: dialog.connection || null, workspaceId,
            onClose: () => setDialog(null), onSaved: handleSaved,
          })
          : null,
        deleteTarget
          ? h(DeleteDialog, {
            key: 'delete-' + deleteTarget.id, t, connection: deleteTarget, workspaceId,
            onClose: () => setDeleteTarget(null), onDeleted: (id) => { void handleDeleted(id) },
          })
          : null)
    }

    // ---- Native DSH slot entries --------------------------------------------

    function SidebarPanelIcon() {
      return h('span', {
        'aria-hidden': 'true',
        style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '18px', height: '18px' },
      }, h(WorkbenchGlyph, { size: 18 }))
    }

    return {
      // sidebarRightTabs is an optional extension surface. Keep the main
      // workbench independent so a custom shell without a right sidebar can
      // still load the left navigation and main panel.
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'db-workbench: dictionaries')
        const boundT = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : null
        const useT = (props) => props.t || boundT || ((key) => zh[key] ?? en[key] ?? key)
        const MainWithLocale = (props) => h(MainPageV2, Object.assign({}, props, { t: useT(props) }))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID, locale: NS,
        }, MainWithLocale))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 21, locale: NS,
          label: () => (boundT || ((key) => zh[key] ?? en[key] ?? key))('panel'),
        }, SidebarPanelIcon))
        // Official right-sidebar extension surface. `ctx.inject` creates a
        // scoped child plugin that starts only once the service exists; Cordis
        // 4.2 has no separate optional-inject syntax. The left/main entries
        // above remain active when no right sidebar is installed.
        const registerRightbar = (rightCtx) => {
          const rightTabs = rightCtx.sidebarRightTabs || (typeof rightCtx.get === 'function' ? rightCtx.get('sidebarRightTabs') : null)
          if (!rightTabs || typeof rightTabs.register !== 'function') return
          const translate = (key) => (boundT || ((name) => zh[name] ?? en[name] ?? name))(key)
          rightCtx.effect(() => rightTabs.register({
            id: RIGHTBAR_ID,
            kind: RIGHTBAR_KIND,
            title: () => translate('panel'),
            priority: 'extension',
            multiple: false,
            keepMounted: false,
            guide: [{
              id: 'db-workbench-guide',
              order: 40,
              title: () => translate('panel'),
              description: () => translate('rightbarDescription'),
              icon: WorkbenchGlyph,
            }],
          }), 'db-workbench: rightbar tab type')
          rightCtx.slots.inject('sidebar.right.pane.tab', () => rightCtx.slots.register({
            name: 'sidebar.right.pane.tab', key: RIGHTBAR_ID, locale: NS,
          }, MainWithLocale))
        }
        if (typeof ctx.inject === 'function') ctx.inject(['sidebarRightTabs'], registerRightbar)
        else if (ctx.sidebarRightTabs) registerRightbar(ctx)
      },
      meta: () => ({ stylesheets: {} }),
      __test: Object.freeze({
        buildCsv, buildTsv, csvField, tsvField, cellText, countNulls, limitGridRows, safeFilenamePart,
        connectionSummary, catalogTableCount, zh, en,
      }),
    }
  },
})
