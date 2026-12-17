/* global window, document, fetch, AbortController, Blob, URL, navigator, setTimeout, clearTimeout, requestAnimationFrame */
import { createSqlEditor } from './editor.js'
import {
  WIRE_NULL, WIRE_DEFAULT, emptyTableEdit, isLosslessCellTag, wireFromInput, wireToEditorText,
  rowIdentity, captureRowOriginal, canEditExistingCell, applyLocalCellEdit, stageRowDelete,
  stageRowInsert, setInsertCell, removeInsertRow, undoCell, undoRow, clearTableEdit,
  markCommitUnknown, pendingSummary, toMutationOperations, totalPendingWorkspace,
} from './table-editor.js'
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
      rightbarDescription: '在当前会话右侧浏览数据库结构并执行 SQL',
      title: '数据库工作台',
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
      noConnectionsHint: '添加一个 SQLite、PostgreSQL 或 MySQL 连接。密码只保留在本次 DSH Host 内存。',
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
      objectMaterializedView: '物化视图',
      objectForeignTable: '外部表',
      objectFunction: '函数',
      objectProcedure: '存储过程',
      groupTables: '表',
      groupViews: '视图',
      groupRoutines: '例程',
      expandGroup: '展开分组 {label}',
      collapseGroup: '收起分组 {label}',
      'kind.sqlite': 'SQLite',
      'kind.postgres': 'PostgreSQL',
      'kind.mysql': 'MySQL',
      treeSummary: '{schemas} 个结构 · {tables} 个对象',
      treeTruncated: '对象超过单次读取上限，仅显示已返回部分。',
      columnsCount: '{count} 列',
      primaryKey: '主键',
      nullable: '可空',
      required: '非空',
      noObjects: '没有可见的表、视图或例程',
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
      objectsLoading: '正在读取对象与例程…',
      objectsFailed: '无法读取对象与例程。',
      objectsEmpty: '此范围没有可见的表、视图或例程。',
      objectsCount: '{count} 个对象',
      columnsLoading: '正在读取列…',
      columnsFailed: '无法读取列。',
      columnsEmpty: '没有可见的列。',
      sqlContext: 'SQL 上下文',
      sqlContextNoDatabase: '未选择数据库 · 无库模式（未限定对象由数据库报错）',
      sqlContextNoSchema: '未选择 schema',
      editorCompletionHint: '补全：Ctrl/⌘+Space · ↑↓ 选择 · Enter/Tab 确认 · Esc 关闭',
      editorTitle: 'SQL 编辑器',
      shortcut: 'Ctrl/⌘+Enter',
      run: '运行',
      runSelection: '运行选中',
      runAll: '运行全部',
      running: '运行中…',
      cancelExecution: '取消执行',
      clear: '清空',
      editorLabel: 'SQL 编辑器',
      editorPlaceholder: '在此编写 SQL，例如 SELECT * FROM 表 LIMIT 50;',
      editorDisabledPlaceholder: '先新增并选择一个数据源，即可编写并运行 SQL。',
      editorHint: '每次执行一条语句，写操作自动提交且不会自动重试；有选区时只运行选区。',
      completionError: '补全元数据读取失败：{message}',
      executionNote: '读写执行：每条 SQL 作为单条语句独立自动提交。写操作不会自动重试；取消或超时后可能已经提交，请刷新数据或查询确认最终状态。',
      cancelPossiblyCommitted: '已请求取消当前执行。若包含写入，数据库可能已经提交；请刷新数据或查询确认最终状态，不要盲目重试。',
      tableOpenDuringQuery: '当前连接有查询正在执行，列已展开；结果区暂不切换，以免中断已发出的 SQL。请等待完成或明确取消后查看结果。',
      resultTitleQuery: '查询结果',
      resultTitleTable: '表数据',
      resultLoadingQuery: '正在执行 SQL…',
      resultLoadingTable: '正在读取表数据…',
      resultStatsRows: '{count} 行',
      resultStatsColumns: '{count} 列',
      resultStatsNulls: 'NULL {count}',
      resultStatsMs: '{ms} ms',
      resultStatsMsSlow: '{ms} ms（含连接）',
      resultCommand: '命令 {command}',
      resultAffectedRows: '受影响 {count} 行',
      resultInsertId: '插入 ID {id}',
      resultResultSets: '共返回 {count} 个结果集；网格显示首个行集与汇总写入计数。',
      writeSuccessTitle: '{command} 执行成功',
      writeSuccessHint: '执行已完成。可刷新相关对象或运行 SELECT 验证结果。',
      resultEmptyTitle: '选择一个表，或运行 SQL',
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
      contextMenuLabel: '对象操作菜单',
      actionNewConsole: '新建查询控制台',
      actionOpenSqlFile: '打开 SQL 文件…',
      actionExportSqlFile: '导出当前控制台为 .sql',
      actionRefresh: '刷新',
      actionRefreshConnection: '刷新数据源',
      actionRefreshDatabase: '刷新数据库',
      actionRefreshSchema: '刷新 schema',
      actionRefreshTable: '刷新列',
      actionSetActiveDatabase: '设为活动数据库',
      actionSetActiveSchema: '设为活动 schema',
      actionOpenData: '打开数据',
      actionOpenStructure: '打开结构 / 列',
      actionViewDdl: '查看 DDL / 定义',
      actionCopyDdl: '复制 DDL',
      actionCopyQualifiedName: '复制限定名',
      actionCopyName: '复制名称',
      actionCopyConnection: '复制连接摘要',
      actionGenerateSelect: '生成 SELECT 查询',
      actionGenerateCreateTable: '新建表（SQL 模板）',
      actionGenerateCreateView: '新建视图（SQL 模板）',
      actionGenerateCreateSchema: '生成 CREATE SCHEMA 模板',
      actionGenerateAlterTable: '修改表（ALTER 模板）',
      actionGenerateDropTable: '删除表（生成 DROP SQL）',
      actionGenerateDropView: '删除视图（生成 DROP SQL）',
      actionGenerateDropRoutine: '删除例程（生成 DROP SQL）',
      actionGenerateModifyView: '修改视图（CREATE OR REPLACE 模板）',
      actionGenerateCallRoutine: '调用例程（SQL 模板）',
      consoleDefaultTitle: '查询 1',
      newConsoleTitle: '查询 {index}',
      consoleTabsLabel: '查询控制台',
      sqlFileReadError: '无法读取 SQL 文件：{message}',
      sqlFileExportFailed: '无法导出 SQL 文件。',
      sqlFileOpened: '已打开 {name} · 绑定目标 {target}',
      ddlDialogTitle: 'DDL / 定义 · {name}',
      ddlLoading: '正在读取定义…',
      ddlFailed: '无法读取定义。',
      ddlClose: '关闭',
      ddlCopy: '复制 DDL',
      ddlCopied: '已复制 DDL',
      ddlCopyFailed: '复制失败，请检查剪贴板权限。',
      routineSignatureLabel: '签名：{signature}',
      actionExportDatabase: '导出整库…',
      actionImportDatabase: '导入整库…',
      actionRunSqlScript: '运行 SQL 文件…',
      'transferOp.export': '导出整库',
      'transferOp.import': '导入整库',
      'transferOp.runSql': '运行 SQL 文件',
      transferTitle: '{operation} · {target}',
      transferTarget: '明确目标',
      transferWorkspaceHint: '任务文件与临时文件仅限当前所选 DSH 工作区内的相对路径；不会写到其他目录。',
      transferOutputPath: '输出文件（工作区相对路径）',
      transferInputPath: '输入文件（工作区相对路径）',
      transferTargetPath: '新 SQLite 文件（工作区相对路径，必须不存在）',
      transferToolsSection: '原生工具路径（可选，留空自动发现）',
      transferToolAuto: '自动发现 / PATH',
      transferMysqldumpLabel: 'mysqldump 可执行文件',
      transferMysqlLabel: 'mysql 可执行文件',
      transferPgDumpLabel: 'pg_dump 可执行文件',
      transferPgRestoreLabel: 'pg_restore 可执行文件',
      transferPsqlLabel: 'psql 可执行文件',
      transferRiskExport: '导出只读取源数据库；临时文件写完后原子替换成品。请确认输出路径在工作区内，且不要覆盖源数据库文件。',
      transferRiskImportMysql: '导入会按脚本对当前目标库执行真实写入；脚本可含限定名、DEFINER 等。失败或取消可能已部分执行；禁止 shell/source 等本地命令并关闭 local-infile，不会自动重试。',
      transferRiskImportPg: '仅恢复到当前明确的现有空库，使用自定义格式 dump 与 pg_restore --exit-on-error --single-transaction；失败或取消不会自动重试。',
      transferRiskImportSqlite: 'SQLite 整库导入只安全创建当前工作区内不存在的新目标文件，不覆盖源数据库；写入前验证源文件完整性。',
      transferRiskRunSql: '原生客户端会执行整个 SQL 文件；脚本中的限定名、USE/DELIMITER 等可改变作用语境，数据库账号权限决定可执行范围。失败或取消可能部分提交，不会自动重试。',
      transferRun: '显式执行',
      transferRunning: '正在执行原生任务…',
      transferCancelling: '正在取消…',
      transferCancel: '取消任务',
      transferClose: '关闭',
      transferSuccess: '{op}成功 · 退出码 {code} · {ms} ms',
      transferFailed: '{op}失败 · 退出码 {code} · {ms} ms',
      transferCancelled: '已请求取消。导入/脚本可能已部分执行，或临时文件由任务清理；不会自动重试。',
      transferPartial: '失败或取消时，导入或 SQL 脚本可能已经部分执行/提交；请检查目标数据库状态。',
      transferOutput: '实际产物',
      transferExitCode: '退出码',
      transferLog: '有界日志（已脱敏，不含密码）',
      transferNoLog: '（无输出）',
      transferLogTruncated: '日志已达到上限，后续输出未保留。',
      transferMissingInput: '请填写工作区内的文件相对路径。',
      'error.TRANSFER_TOOL_NOT_FOUND': '找不到所需原生工具。请在任务窗口填写可执行文件的绝对路径，或将其加入 PATH。',
      'error.TRANSFER_PATH_INVALID': '文件路径无效或越出当前工作区。',
      'error.TRANSFER_TARGET_NOT_EMPTY': '目标 PostgreSQL 数据库不是空库，已拒绝恢复。',
      'error.TRANSFER_TARGET_EXISTS': '目标文件已存在；SQLite 整库导入只创建新文件。',
      'error.TRANSFER_TOOL_FAILED': '原生工具返回非零退出码。',
      'error.TRANSFER_CANCELLED': '原生任务已取消。',
      tableViewLabel: '表数据筛选与列显示',
      tableWhere: 'WHERE',
      tableOrderBy: 'ORDER BY',
      wherePlaceholder: 'WHERE 表达式，例如 state = \'active\'',
      orderPlaceholder: 'ORDER BY，例如 id DESC, name ASC',
      applyTableQuery: '应用',
      resetTableQuery: '清空条件',
      columnManagerButton: '列 {visible}/{total}',
      columnManagerTitle: '显示列管理',
      columnSearchPlaceholder: '搜索列名…',
      columnSelectFiltered: '全选过滤项',
      columnClearFiltered: '取消过滤项',
      columnRestoreDefault: '恢复默认（显示全部）',
      columnNeedOne: '至少保留一列可见。',
      columnMetaLoading: '正在读取列信息…',
      columnMetaUnavailable: '列信息不可用，暂时无法调整显示列。',
      columnGeneratedDefault: '网格默认显示全部真实列；SQL INSERT/UPDATE 提取会自动跳过数据库生成列，不为它们赋值。',
      selectCellFilter: '按所选值筛选',
      selectedCell: '已选：{column}',
      selectedCellEmpty: '（空字符串）',
      selectedCellNull: 'NULL',
      selectedCellUnavailable: '该单元格经过预览或截断，不能用它生成精确筛选。',
      cellFilterApplied: '已按 {column} 筛选',
      selectRow: '选择第 {row} 行',
      tableScopeAll: '未设置 WHERE / ORDER BY · 全部 {count} 列',
      tableScopeFiltered: '已应用条件 · {count} 列',
      tableQueryScope: '筛选范围',
      tableExecutedSql: '实际执行的 SQL',
      sortColumnHint: '点击按 {name} 排序；Shift+点击追加多列',
      editToolbarLabel: '表格编辑暂存操作',
      editAddRow: '新增行',
      editAddRowTitle: '新增一行本地草稿；未提交前不会写入数据库',
      editDeleteRow: '删除选中行',
      editDeleteRowTitle: '将选中行标记为待删除；新增行则取消新增；提交前可撤销',
      editUndoSelected: '撤销选中',
      editUndoSelectedTitle: '按当前选区撤销单元格改动或取消整行标记（待删除行会先恢复并保留已暂存的修改）',
      editUndoAll: '全部撤销',
      editCountUpdates: '修改 {count}',
      editCountInserts: '新增 {count}',
      editCountDeletes: '删除 {count}',
      editCommit: '提交 {count} 项',
      editCommitting: '提交中…',
      editCommitTitle: '在单个数据库事务中提交全部草稿；失败整批回滚；也可在网格内按 Ctrl+Enter',
      editNothingToCommit: '没有待提交的本地改动。',
      editCommitSuccess: '事务已提交：更新 {updated}、新增 {inserted}、删除 {deleted} · {ms} ms',
      editCommitSuccessRefreshFailed: '事务已提交（更新 {updated}、新增 {inserted}、删除 {deleted}），但随后刷新表数据失败；请手动刷新核对，不要重复提交。',
      editOutcomeUnknown: '提交请求已发出但结果未知：连接中断、进程失败或超时都可能已经提交或仍可回滚。请先刷新并用独立连接核对数据库最终状态；不要盲目重复提交。',
      editUnknownLocked: '上次提交结果未知，已锁定编辑与撤销。请先刷新并用独立连接核对数据库，再点击“我已核对，继续编辑”。',
      editUnknownAcknowledge: '我已核对，继续编辑',
      editUnknownAcknowledged: '已解除结果未知锁定；草稿仍保留，请根据核对结果决定撤销或重新提交。',
      editConflictDetected: '提交已整批回滚：原行缺失、主键变化或受保护列已被其他连接修改（乐观冲突）。草稿已保留。',
      editConstraintRolledBack: '数据库约束或输入错误：整批事务已回滚，草稿已保留；请修改后重试。',
      editRestoreDeletedUndoHint: '已恢复待删除行；该行先前暂存的单元格修改仍保留。',
      editUndoApplied: '已撤销选区内的本地改动。',
      editUndoAllApplied: '已撤销全部未提交改动。',
      editInsertCancelled: '已取消新增行（新增与删除相互抵消）。',
      editSubmittingLocked: '该表正在提交事务，编辑、筛选、排序、分页与列设置暂时冻结。',
      editMemoryOnlyNotice: '编辑草稿仅保存在当前页面内存，不会写入磁盘；刷新/关闭页面会丢失（已提示）。按工作区+连接+库+schema+表隔离，切换工作区、表、页面、筛选或排序都会保留。',
      editConnectionBlockedDrafts: '该连接有 {count} 项未提交的表格改动。请先撤销或提交，再修改连接配置或删除连接。',
      editConnectionBlockedSubmitting: '该连接正在提交表格事务，暂时不能修改配置、删除或切换目标。',
      editViewReadOnly: '视图、物化视图或外部表为只读，只能查看和提取数据。',
      editNotBaseTable: '仅真实基础表支持表格编辑。',
      editNonTransactional: '该存储引擎不能保证事务回滚，已禁用编辑。',
      editMetadataUnavailable: '缺少完整列/主键/生成列元数据，已禁用编辑。',
      editTooWide: '表结构过宽或元数据被截断，不能安全定位行，已禁用编辑。',
      editNoPrimaryKey: '该表没有声明主键，只能新增和查看；更新与删除已禁用（不会用可变行号或猜测唯一键代替）。',
      editPrimaryKeyReadOnly: '主键列暂不支持直接编辑；可按原主键修改其他列、删除行或新增行。',
      editGeneratedColumn: '数据库生成列不可编辑或赋值；由数据库计算。',
      editLossyCell: '该单元格是预览、截断值或毫秒日期序列化，无法无损读取/回读，不能用于编辑、原键或冲突校验。',
      editHiddenPrimaryKey: '主键列在当前结果中隐藏；请先在列管理中显示完整主键后再编辑或删除。',
      editHiddenPrimaryKeyHint: '主键列 {columns} 未包含在当前投影中：更新与删除暂不可用。显示完整主键后才能安全定位并保护行。',
      editShowPrimaryKeys: '显示主键列',
      editNullPrimaryKey: '主键值为 NULL，无法安全定位唯一行。',
      editLossyPrimaryKey: '主键值是有损预览，不能作为安全行标识。',
      editInvalidPrimaryKey: '主键值无法无损表示为受支持的类型。',
      editInvalidBoolean: '布尔值请输入 true 或 false（可点 NULL / DEFAULT 按钮设置特殊值）。',
      editInvalidNumber: '该数值列只接受精确十进制数字；不支持指数、NaN 或 Infinity。',
      editDeleteHiddenColumns: '删除需要保护整行原值；请先显示全部非生成列，再标记删除。',
      editDeleteLossyCell: '该行包含有损/截断值或毫秒日期，无法保护完整原始行，不能安全删除。',
      editDeleteUnsupported: '当前对象或行不满足安全删除条件。',
      editInsertUnsupported: '当前对象不支持新增行。',
      editUpdateUnsupported: '当前对象不支持更新。',
      editUnsupported: '当前对象不支持表格编辑。',
      editUnknownColumn: '列元数据不存在。',
      editPendingDelete: '该行已标记待删除；可先撤销后再编辑。',
      editDefaultUpdateUnsupported: 'SQLite 的 UPDATE 不支持 SET col = DEFAULT；可手工输入值或选择 NULL/空串（INSERT 仍支持 DEFAULT）。',
      editCellInputLabel: '编辑列 {column} 的值',
      editCellEditorLabel: '单元格本地编辑',
      editingCell: '编辑 {column}（仅暂存，未发送数据库）',
      editCellKeysHint: 'Enter 确认本地编辑 · Esc 取消当前输入 · Ctrl+Enter 确认并提交整批',
      editConfirmLocal: '确认本地',
      editCancelLocal: '取消输入',
      editNullButton: 'NULL',
      editEmptyButton: "'' 空串",
      editDefault: 'DEFAULT',
      editDefaultTitle: '使用数据库默认值（INSERT 省略该列；MySQL/PostgreSQL UPDATE 使用 SET col = DEFAULT）',
      editInsertRowNumber: '新增行 {n}',
      editInsertRowPick: '选择新增行草稿 {n}',
      editInsertCellTitle: '列 {column}：双击/F2 编辑本地草稿',
      editCellModifiedTitle: '列 {column}：已本地修改（未提交）；双击/F2 可继续修改',
      editClickToEdit: '点击列名或值编辑本地草稿',
      editInsertDraftTitle: '新增行草稿 {n}',
      editInsertHiddenToggle: '新增行 {n} · 隐藏可填列 {count}（展开/收起）',
      editInsertDefaultHint: '网格内可直接双击/F2 编辑可见列；这里仅补充隐藏列。留空=DEFAULT，空字符串请用空串按钮。',
      extractorDraftRowNoData: '新增行草稿仅本地暂存，提交前不参与数据提取。',
      'error.EDIT_CONFLICT': '检测到并发修改或原行已变化；整批事务已回滚。',
      'error.EDIT_CONSTRAINT': '数据库约束或类型校验失败；整批事务已回滚。',
      'error.EDIT_OUTCOME_UNKNOWN': '事务提交结果未知，请核对数据库，不要盲目重复提交。',
      'error.EDIT_UNSUPPORTED': '该表不满足安全事务编辑条件。',
      'error.EDIT_PRIMARY_KEY_READONLY': '主键列不可直接更新。',
      extractorTitle: '数据提取器',
      extractorFormatLabel: '提取格式',
      extractorHeader: '包含表头',
      extractorCopy: '复制提取结果',
      extractorExport: '导出文件',
      extractorScopeLabel: '提取范围',
      extractorPageRange: '第 {from}–{to} 行 · 全部 {cols} 列（当前页）',
      extractorRowRange: '第 {row} 行 · 全部 {cols} 列',
      extractorCellRange: '第 {row} 行 · {column} 列',
      extractorRectRange: '第 {r1}–{r2} 行 · 第 {c1}–{c2} 列',
      extractorEmptyPage: '当前页无行 · {cols} 列',
      extractorCopied: '已复制 {format} 提取结果',
      extractorDownloaded: '已导出 {format}（{name}）',
      extractorFailed: '无法生成提取结果：{reason}',
      extractorJsonLossy: '包含预览或截断值；JSON 导出的是已交付展示值，不能当作无损备份。',
      extractEmpty: '没有可提取的数据。',
      extractLossy: '所选内容包含 BLOB、截断文本或无法无损表示的值，SQL 格式已禁用，避免生成错误语句。',
      extractNeedBaseTable: 'SQL 生成仅支持真实基础表数据；视图与任意查询结果请使用通用格式。',
      extractMissingKey: '缺少可确认的主键或唯一行标识，已禁用 SQL UPDATE/WHERE，绝不生成无条件 UPDATE。',
      extractKeyHidden: '主键列已被隐藏或未出现在当前结果中；请显示完整主键后再生成 SQL UPDATE/WHERE。',
      extractNeedOneRow: 'SQL UPDATE 需要恰好选择一行表数据；请选择单元格或行号。',
      extractNoSetColumns: '所选列只包含主键，没有可用于 SET 的非键列。',
      extractUnknownFormat: '不支持的提取格式。',
      extractNoColumnMeta: '缺少真实列与生成列结构元数据，已禁用 SQL 写类提取；CSV/JSON 等通用格式仍可用。',
      extractGeneratedColumn: '所选列全部为数据库生成列，没有可写入的普通列。',
      extractKeyNull: '主键值缺失或为 NULL，无法安全定位唯一行，已禁用 SQL UPDATE/WHERE。',
      'fmt.csv': 'CSV',
      'fmt.tsv': 'TSV',
      'fmt.pipe': '竖线分隔',
      'fmt.semicolon': '分号分隔',
      'fmt.json': 'JSON',
      'fmt.markdown': 'Markdown',
      'fmt.sqlInsert': 'SQL INSERT',
      'fmt.sqlUpdate': 'SQL UPDATE',
      'fmt.sqlWhere': 'SQL WHERE 子句',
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
      fieldRememberCredential: '在本机记住密码（Windows DPAPI 加密保存）',
      fieldClearPassword: '清除密码（同时清除本次会话与本机记住）',
      passwordStoredPlaceholder: '已在本次 Host 内存中保存；留空保持不变',
      passwordRememberedPlaceholder: '已在本机加密记住；留空保持不变',
      passwordNewPlaceholder: '输入密码（仅勾选记住时加密保存到本机）',
      credentialRememberedStatus: '已在本机记住密码：密文由当前 Windows 用户的 DPAPI 绑定此 profile、数据源和连接目标加密保存；重启 DSH 后会自动使用。',
      credentialMemoryStatus: '密码目前仅保存在本次 Host 内存中，DSH 重启后需重新输入。',
      credentialPendingStatus: '已开启「在本机记住密码」，但当前没有可用的已保存密码；请输入密码并保存，才会加密落盘。',
      credentialClearPending: '保存后将同时清除本次会话密码与本机记住的密码（包括无法解密的旧密文）。',
      credentialUnreadableStatus: '本机保存的凭据无法解密或已损坏（可能来自其他 profile/目标，或密文损坏）。列表与其他连接不受影响；请输入新密码覆盖保存，或清除并撤销本机记住。',
      credentialStorageUnavailable: '当前平台没有可用的系统凭据加密（仅 Windows DPAPI 受支持）；密码只保留在本次 Host 会话，不写入磁盘。',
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
      securityNote: '密码只发送给本机 DSH Host，不写日志、不回显。勾选「在本机记住密码」后，Windows 下由当前用户的 DPAPI 加密，再与连接元数据同一次原子写入当前 profile；明文不落盘，测试连接不会保存。未勾选或平台不支持时只保留在本次 Host 内存，DSH 重启后失效。请使用满足工作需要的最小权限数据库账号。',
      sslVerifyHint: '默认严格校验服务器证书和主机名；自签名证书不会被接受。',
      sslDisableHint: '将关闭 TLS 加密，仅用于明确信任的本机或测试网络。',
      mysqlSha2Hint: '关闭 TLS 时，MySQL 8 的 caching_sha2_password 不会向未受信服务器索取 RSA 公钥；请启用 verify-full 并配置受信的 Node TLS 证书链，不要关闭证书校验或降低认证安全。',
      credentialRebindHint: '主机、端口、类型、用户名或 TLS 模式已改变：旧密码（包括本机记住的密文）不会用于新身份或新目标，请输入新密码并保存；更改显示名称或初始/引导数据库不会清除密码。',
      'error.CREDENTIAL_STORAGE_UNAVAILABLE': '当前平台没有可用的安全凭据加密；密码只能保留在本次 Host 会话，未写入磁盘。',
      'error.CREDENTIAL_STORAGE_ERROR': '操作系统未能安全加密保存密码；连接与原有凭据均未更改。',
      'error.CREDENTIAL_UNREADABLE': '本机记住的凭据无法解密或已损坏；请输入新密码覆盖，或清除本机记住的密码。',
      catalogIdle: '结构尚未读取。',
      executionBoundaryNote: '读写与边界：允许对配置目标执行 DML/DDL；每次只执行一条语句并自动提交。SQLite 仍禁止 ATTACH/DETACH、VACUUM INTO 与扩展加载，不得越出工作区文件。SQL 权限由数据库服务器判定。',
      testConnection: '测试连接',
      testing: '测试中…',
      testSuccess: '连接成功 · {version} · {ms} ms',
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
      'error.QUERY_TIMEOUT': '操作超时，隔离执行进程已被终止。若语句包含写入，数据库可能已经提交；请刷新数据或查询确认后再决定是否重试。',
      'error.OPERATION_ABORTED': '操作已取消。若包含写入，最终状态请查询数据库确认。',
      'error.WORKBENCH_DISPOSED': '数据库工作台正在停止或重新加载。',
      'error.DB_CONNECT_REFUSED': '数据库服务器拒绝了连接，请检查主机、端口与服务状态。',
      'error.DB_HOST_NOT_FOUND': '无法解析数据库主机名。',
      'error.DB_CONNECT_TIMEOUT': '连接数据库超时或连接中断。',
      'error.DB_TLS_ERROR': 'TLS 验证失败，请检查主机名、证书与 TLS 模式。',
      'error.DB_AUTH_FAILED': '数据库拒绝了用户名或密码。',
      'error.DB_DATABASE_NOT_FOUND': '找不到指定的数据库。',
      'error.DB_NO_DATABASE_SELECTED': 'MySQL 未选择默认数据库，且该查询引用了未限定的表；请选择活动数据库或使用 db.table 全限定名称。',
      'error.DB_PERMISSION_DENIED': '数据库账号没有执行此操作所需的权限。',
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
      rightbarDescription: 'Browse database objects and run SQL beside the current session',
      title: 'Database Workbench',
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
      noConnectionsHint: 'Add a SQLite, PostgreSQL or MySQL connection. Passwords stay in this DSH Host run only.',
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
      objectMaterializedView: 'Materialized view',
      objectForeignTable: 'Foreign table',
      objectFunction: 'Function',
      objectProcedure: 'Procedure',
      groupTables: 'Tables',
      groupViews: 'Views',
      groupRoutines: 'Routines',
      expandGroup: 'Expand group {label}',
      collapseGroup: 'Collapse group {label}',
      'kind.sqlite': 'SQLite',
      'kind.postgres': 'PostgreSQL',
      'kind.mysql': 'MySQL',
      treeSummary: '{schemas} schemas · {tables} objects',
      treeTruncated: 'Objects exceed the per-read limit; only the returned part is shown.',
      columnsCount: '{count} columns',
      primaryKey: 'Primary key',
      nullable: 'Nullable',
      required: 'Not null',
      noObjects: 'No visible tables, views or routines',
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
      objectsLoading: 'Reading objects and routines…',
      objectsFailed: 'Could not read objects and routines.',
      objectsEmpty: 'No visible tables, views or routines in this scope.',
      objectsCount: '{count} objects',
      columnsLoading: 'Reading columns…',
      columnsFailed: 'Could not read columns.',
      columnsEmpty: 'No visible columns.',
      sqlContext: 'SQL context',
      sqlContextNoDatabase: 'No database selected · database-less mode (unqualified objects are reported by the server)',
      sqlContextNoSchema: 'No schema selected',
      editorCompletionHint: 'Complete: Ctrl/⌘+Space · ↑↓ choose · Enter/Tab accept · Esc close',
      editorTitle: 'SQL editor',
      shortcut: 'Ctrl/⌘+Enter',
      run: 'Run',
      runSelection: 'Run selection',
      runAll: 'Run all',
      running: 'Running…',
      cancelExecution: 'Cancel execution',
      clear: 'Clear',
      editorLabel: 'SQL editor',
      editorPlaceholder: 'Write SQL here, for example SELECT * FROM your_table LIMIT 50;',
      editorDisabledPlaceholder: 'Add and select a data source to write and run SQL.',
      editorHint: 'One statement per execution; writes autocommit and are never retried automatically. A selection runs only the selected text.',
      completionError: 'Could not load completion metadata: {message}',
      executionNote: 'Read/write execution: each SQL statement runs and autocommits on its own. Writes are never retried automatically; a cancelled or timed-out write may already be committed, so refresh or query to verify the final state.',
      cancelPossiblyCommitted: 'Cancellation was requested. If this included a write, it may already be committed; refresh or query to verify instead of retrying blindly.',
      tableOpenDuringQuery: 'A query is running on this connection. Columns were expanded and the result pane is left unchanged to avoid interrupting SQL already sent. Wait or explicitly cancel before opening table data.',
      resultTitleQuery: 'Query result',
      resultTitleTable: 'Table data',
      resultLoadingQuery: 'Running SQL…',
      resultLoadingTable: 'Reading table data…',
      resultStatsRows: '{count} rows',
      resultStatsColumns: '{count} cols',
      resultStatsNulls: 'NULL {count}',
      resultStatsMs: '{ms} ms',
      resultStatsMsSlow: '{ms} ms (incl. connect)',
      resultCommand: 'Command {command}',
      resultAffectedRows: '{count} rows affected',
      resultInsertId: 'Insert ID {id}',
      resultResultSets: '{count} result sets returned; the grid shows the first row set and aggregate write counts.',
      writeSuccessTitle: '{command} succeeded',
      writeSuccessHint: 'Execution completed. Refresh the relevant object or run a SELECT to verify.',
      resultEmptyTitle: 'Choose a table or run SQL',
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
      contextMenuLabel: 'Object actions menu',
      actionNewConsole: 'New query console',
      actionOpenSqlFile: 'Open SQL file…',
      actionExportSqlFile: 'Export current console as .sql',
      actionRefresh: 'Refresh',
      actionRefreshConnection: 'Refresh data source',
      actionRefreshDatabase: 'Refresh database',
      actionRefreshSchema: 'Refresh schema',
      actionRefreshTable: 'Refresh columns',
      actionSetActiveDatabase: 'Set active database',
      actionSetActiveSchema: 'Set active schema',
      actionOpenData: 'Open data',
      actionOpenStructure: 'Open structure / columns',
      actionViewDdl: 'View DDL / definition',
      actionCopyDdl: 'Copy DDL',
      actionCopyQualifiedName: 'Copy qualified name',
      actionCopyName: 'Copy name',
      actionCopyConnection: 'Copy connection summary',
      actionGenerateSelect: 'Generate SELECT',
      actionGenerateCreateTable: 'New table (SQL template)',
      actionGenerateCreateView: 'New view (SQL template)',
      actionGenerateCreateSchema: 'Generate CREATE SCHEMA template',
      actionGenerateAlterTable: 'Modify table (ALTER template)',
      actionGenerateDropTable: 'Drop table (generate SQL)',
      actionGenerateDropView: 'Drop view (generate SQL)',
      actionGenerateDropRoutine: 'Drop routine (generate SQL)',
      actionGenerateModifyView: 'Modify view (CREATE OR REPLACE template)',
      actionGenerateCallRoutine: 'Call routine (SQL template)',
      consoleDefaultTitle: 'Query 1',
      newConsoleTitle: 'Query {index}',
      consoleTabsLabel: 'Query consoles',
      sqlFileReadError: 'Could not read SQL file: {message}',
      sqlFileExportFailed: 'Could not export SQL file.',
      sqlFileOpened: 'Opened {name} · bound to {target}',
      ddlDialogTitle: 'DDL / definition · {name}',
      ddlLoading: 'Reading definition…',
      ddlFailed: 'Could not read definition.',
      ddlClose: 'Close',
      ddlCopy: 'Copy DDL',
      ddlCopied: 'DDL copied',
      ddlCopyFailed: 'Copy failed. Check clipboard permission.',
      routineSignatureLabel: 'Signature: {signature}',
      actionExportDatabase: 'Export database…',
      actionImportDatabase: 'Import database…',
      actionRunSqlScript: 'Run SQL file…',
      'transferOp.export': 'Export database',
      'transferOp.import': 'Import database',
      'transferOp.runSql': 'Run SQL file',
      transferTitle: '{operation} · {target}',
      transferTarget: 'Explicit target',
      transferWorkspaceHint: 'Job and temporary files are confined to workspace-relative paths inside the selected DSH workspace; nothing is written elsewhere.',
      transferOutputPath: 'Output file (workspace-relative path)',
      transferInputPath: 'Input file (workspace-relative path)',
      transferTargetPath: 'New SQLite file (workspace-relative, must not exist)',
      transferToolsSection: 'Native tool paths (optional; blank discovers automatically)',
      transferToolAuto: 'Auto-discover / PATH',
      transferMysqldumpLabel: 'mysqldump executable',
      transferMysqlLabel: 'mysql executable',
      transferPgDumpLabel: 'pg_dump executable',
      transferPgRestoreLabel: 'pg_restore executable',
      transferPsqlLabel: 'psql executable',
      transferRiskExport: 'Export only reads the source database; output is atomically moved into place after the temporary file completes. Keep the path inside the workspace and never overwrite the source database file.',
      transferRiskImportMysql: 'Import performs real writes according to the script, which may contain qualified names or DEFINERs. Failure or cancellation may leave partial effects; local shell/source commands and local-infile are disabled, and there is no automatic retry.',
      transferRiskImportPg: 'Restores only into the current explicit existing empty database using a custom-format dump and pg_restore --exit-on-error --single-transaction; no automatic retry on failure or cancellation.',
      transferRiskImportSqlite: 'SQLite whole-database import safely creates only a new nonexistent file inside this workspace and never overwrites the source database; source integrity is checked first.',
      transferRiskRunSql: 'The native client executes the entire SQL file. Qualified names, USE/DELIMITER and similar directives can change its effective context; database account privileges decide what runs. Failure or cancellation may leave partial commits; there is no automatic retry.',
      transferRun: 'Execute explicitly',
      transferRunning: 'Running native task…',
      transferCancelling: 'Cancelling…',
      transferCancel: 'Cancel task',
      transferClose: 'Close',
      transferSuccess: '{op} succeeded · exit code {code} · {ms} ms',
      transferFailed: '{op} failed · exit code {code} · {ms} ms',
      transferCancelled: 'Cancellation requested. A partial import/script may have been applied, or task temporary files cleaned up; no automatic retry.',
      transferPartial: 'A failed or cancelled import or SQL script may have partially executed or committed; inspect the target database.',
      transferOutput: 'Actual artifact',
      transferExitCode: 'Exit code',
      transferLog: 'Bounded, redacted log (no passwords)',
      transferNoLog: '(no output)',
      transferLogTruncated: 'The log reached its size limit; later output was not retained.',
      transferMissingInput: 'Enter a workspace-relative file path.',
      'error.TRANSFER_TOOL_NOT_FOUND': 'A required native tool could not be found. Enter its absolute executable path in the task dialog or add it to PATH.',
      'error.TRANSFER_PATH_INVALID': 'The file path is invalid or escapes the selected workspace.',
      'error.TRANSFER_TARGET_NOT_EMPTY': 'The target PostgreSQL database is not empty; restore was refused.',
      'error.TRANSFER_TARGET_EXISTS': 'The target file already exists; SQLite whole-database import only creates a new file.',
      'error.TRANSFER_TOOL_FAILED': 'The native tool returned a non-zero exit code.',
      'error.TRANSFER_CANCELLED': 'The native task was cancelled.',
      tableViewLabel: 'Table data filters and column visibility',
      tableWhere: 'WHERE',
      tableOrderBy: 'ORDER BY',
      wherePlaceholder: 'WHERE expression, e.g. state = \'active\'',
      orderPlaceholder: 'ORDER BY, e.g. id DESC, name ASC',
      applyTableQuery: 'Apply',
      resetTableQuery: 'Clear conditions',
      columnManagerButton: 'Columns {visible}/{total}',
      columnManagerTitle: 'Column visibility',
      columnSearchPlaceholder: 'Search column names…',
      columnSelectFiltered: 'Select filtered',
      columnClearFiltered: 'Clear filtered',
      columnRestoreDefault: 'Restore defaults (show all)',
      columnNeedOne: 'Keep at least one column visible.',
      columnMetaLoading: 'Reading column metadata…',
      columnMetaUnavailable: 'Column metadata is unavailable, so visibility cannot be edited yet.',
      columnGeneratedDefault: 'The grid shows all real columns by default; SQL INSERT/UPDATE extraction skips database-generated columns and never assigns them.',
      selectCellFilter: 'Filter by selected value',
      selectedCell: 'Selected: {column}',
      selectedCellEmpty: '(empty string)',
      selectedCellNull: 'NULL',
      selectedCellUnavailable: 'This cell is a preview or clipped value; it cannot be used for an exact filter.',
      cellFilterApplied: 'Filtered by {column}',
      selectRow: 'Select row {row}',
      tableScopeAll: 'No WHERE / ORDER BY · all {count} columns',
      tableScopeFiltered: 'Conditions applied · {count} columns',
      tableQueryScope: 'Filter scope',
      tableExecutedSql: 'Executed SQL',
      sortColumnHint: 'Click to sort by {name}; Shift+click to append a column',
      editToolbarLabel: 'Staged table editing actions',
      editAddRow: 'Add row',
      editAddRowTitle: 'Add a local draft row; nothing is written before commit',
      editDeleteRow: 'Delete selected row',
      editDeleteRowTitle: 'Mark the selected row for deletion, or cancel a drafted insert; undoable before commit',
      editUndoSelected: 'Undo selected',
      editUndoSelectedTitle: 'Undo selected cells or cancel a whole-row marker by selection type (a pending delete is restored first, keeping earlier staged edits)',
      editUndoAll: 'Undo all',
      editCountUpdates: 'Modified {count}',
      editCountInserts: 'Added {count}',
      editCountDeletes: 'Deleted {count}',
      editCommit: 'Commit {count}',
      editCommitting: 'Committing…',
      editCommitTitle: 'Commit all drafts in one database transaction; any failure rolls back the batch; Ctrl+Enter inside the grid also commits',
      editNothingToCommit: 'There are no pending local changes.',
      editCommitSuccess: 'Transaction committed: updated {updated}, inserted {inserted}, deleted {deleted} · {ms} ms',
      editCommitSuccessRefreshFailed: 'Transaction committed (updated {updated}, inserted {inserted}, deleted {deleted}), but refreshing table data failed afterward. Refresh and verify manually; do not submit again.',
      editOutcomeUnknown: 'The commit request was sent but the outcome is unknown: a disconnect, process failure or timeout may have committed it or may still roll it back. Refresh and verify with an independent connection first; do not blindly resubmit.',
      editUnknownLocked: 'The previous commit outcome is unknown, so editing and undo are locked. Refresh and verify the database independently, then choose “I verified it; continue editing”.',
      editUnknownAcknowledge: 'I verified it; continue editing',
      editUnknownAcknowledged: 'The unknown-outcome lock was cleared. Your draft is still here; decide whether to undo or resubmit based on your verification.',
      editConflictDetected: 'The whole batch was rolled back: the row is missing, its key changed, or a protected column was modified by another connection (optimistic conflict). Your draft is kept.',
      editConstraintRolledBack: 'Database constraint or input error: the entire transaction was rolled back and your draft is kept. Fix the data and retry.',
      editRestoreDeletedUndoHint: 'The pending-delete row was restored; earlier staged cell changes on that row are still kept.',
      editUndoApplied: 'Undid local changes in the selection.',
      editUndoAllApplied: 'All uncommitted changes were undone.',
      editInsertCancelled: 'Drafted insert cancelled (adding then deleting cancels out).',
      editSubmittingLocked: 'A transaction is being committed for this table; editing, filters, sorting, paging and column settings are frozen temporarily.',
      editMemoryOnlyNotice: 'Edit drafts live only in this page’s memory and are never written to disk; reloading/closing loses them (you are warned). Drafts are isolated by workspace+connection+database+schema+table; switching workspace, tables, pages, filters or sorting keeps them.',
      editConnectionBlockedDrafts: 'This connection has {count} uncommitted table changes. Undo or commit them before changing its configuration or deleting it.',
      editConnectionBlockedSubmitting: 'This connection is committing a table transaction; configuration changes, deletion and target changes are blocked for now.',
      editViewReadOnly: 'Views, materialized views and foreign tables are read-only: you can inspect and extract data only.',
      editNotBaseTable: 'Only real base tables support table editing.',
      editNonTransactional: 'This storage engine cannot guarantee transactional rollback, so editing is disabled.',
      editMetadataUnavailable: 'Complete column, primary-key or generated-column metadata is unavailable; editing is disabled.',
      editTooWide: 'The table is too wide or its metadata was truncated, so rows cannot be identified safely; editing is disabled.',
      editNoPrimaryKey: 'This table has no declared primary key, so only inserts and viewing are available. Update/delete are disabled; mutable row numbers or guessed unique keys are never used.',
      editPrimaryKeyReadOnly: 'Existing primary-key columns are not directly editable in this version. Edit other columns by original key, delete rows, or insert new rows.',
      editGeneratedColumn: 'Database-generated columns cannot be edited or assigned; the database computes them.',
      editLossyCell: 'This cell is a preview, clipped value, or millisecond Date serialization and cannot be read back losslessly for editing, key identity or conflict checks.',
      editHiddenPrimaryKey: 'A primary-key column is hidden from the current result. Show the complete primary key in column visibility before editing or deleting.',
      editHiddenPrimaryKeyHint: 'Primary-key column(s) {columns} are not in the current projection, so update/delete are unavailable. Show the complete primary key to identify and protect rows safely.',
      editShowPrimaryKeys: 'Show primary-key columns',
      editNullPrimaryKey: 'A primary-key value is NULL; the unique row cannot be identified safely.',
      editLossyPrimaryKey: 'A primary-key value is a lossy preview and cannot serve as a safe row identity.',
      editInvalidPrimaryKey: 'A primary-key value cannot be represented losslessly in a supported type.',
      editInvalidBoolean: 'Enter true or false for a boolean (use NULL / DEFAULT buttons for special values).',
      editInvalidNumber: 'This numeric column accepts exact decimal digits only; exponents, NaN and Infinity are not accepted in the editor.',
      editDeleteHiddenColumns: 'Deleting requires protecting the full original row. Show all non-generated columns before marking a row for deletion.',
      editDeleteLossyCell: 'This row contains a lossy/clipped value or millisecond Date, so the complete original row cannot be protected for a safe delete.',
      editDeleteUnsupported: 'This object or row cannot be deleted safely.',
      editInsertUnsupported: 'This object does not support inserting rows.',
      editUpdateUnsupported: 'This object does not support updates.',
      editUnsupported: 'This object does not support table editing.',
      editUnknownColumn: 'Column metadata is missing.',
      editPendingDelete: 'This row is marked for deletion. Undo that marker before editing it.',
      editDefaultUpdateUnsupported: 'SQLite UPDATE does not support SET col = DEFAULT. Type a literal or choose NULL / empty string instead (INSERT still supports DEFAULT).',
      editCellInputLabel: 'Edit value of column {column}',
      editCellEditorLabel: 'Local cell editor',
      editingCell: 'Editing {column} (local draft only; not sent to the database)',
      editCellKeysHint: 'Enter confirms locally · Esc cancels this input · Ctrl+Enter confirms and commits the batch',
      editConfirmLocal: 'Confirm locally',
      editCancelLocal: 'Cancel input',
      editNullButton: 'NULL',
      editEmptyButton: "'' empty",
      editDefault: 'DEFAULT',
      editDefaultTitle: 'Use the database default (INSERT omits the column; MySQL/PostgreSQL UPDATE uses SET col = DEFAULT)',
      editInsertRowNumber: 'New row {n}',
      editInsertRowPick: 'Select drafted new row {n}',
      editInsertCellTitle: 'Column {column}: double-click / F2 edits the local draft',
      editCellModifiedTitle: 'Column {column}: locally modified (not committed); double-click / F2 to edit again',
      editClickToEdit: 'Click the column name or value to edit the local draft',
      editInsertDraftTitle: 'New-row draft {n}',
      editInsertHiddenToggle: 'New row {n} · {count} hidden fillable columns (expand/collapse)',
      editInsertDefaultHint: 'Double-click/F2 edits visible columns directly in the grid; only hidden columns are filled here. Blank = DEFAULT; use the empty-string button for “”.',
      extractorDraftRowNoData: 'New-row drafts are local only and are not included in extraction before commit.',
      'error.EDIT_CONFLICT': 'A concurrent change or missing original row was detected; the whole transaction was rolled back.',
      'error.EDIT_CONSTRAINT': 'A database constraint or type check failed; the whole transaction was rolled back.',
      'error.EDIT_OUTCOME_UNKNOWN': 'The transaction outcome is unknown. Verify the database; do not blindly resubmit.',
      'error.EDIT_UNSUPPORTED': 'This table cannot be edited safely with a transaction.',
      'error.EDIT_PRIMARY_KEY_READONLY': 'Primary-key columns cannot be updated directly.',
      extractorTitle: 'Data extractor',
      extractorFormatLabel: 'Extractor format',
      extractorHeader: 'Include header',
      extractorCopy: 'Copy extracted data',
      extractorExport: 'Export file',
      extractorScopeLabel: 'Extraction range',
      extractorPageRange: 'Rows {from}–{to} · all {cols} columns (current page)',
      extractorRowRange: 'Row {row} · all {cols} columns',
      extractorCellRange: 'Row {row} · column {column}',
      extractorRectRange: 'Rows {r1}–{r2} · columns {c1}–{c2}',
      extractorEmptyPage: 'No rows on this page · {cols} columns',
      extractorCopied: 'Copied {format} extraction',
      extractorDownloaded: 'Exported {format} ({name})',
      extractorFailed: 'Could not generate extraction: {reason}',
      extractorJsonLossy: 'Contains preview or clipped values; JSON exports the delivered display values and is not a lossless backup.',
      extractEmpty: 'There is no data to extract.',
      extractLossy: 'The selection contains BLOB, clipped text or values that cannot be represented losslessly; SQL formats are disabled to avoid wrong statements.',
      extractNeedBaseTable: 'SQL generation is available only for real base tables; use generic formats for views and arbitrary query results.',
      extractMissingKey: 'No confirmed primary key or unique row identifier is available. SQL UPDATE/WHERE is disabled; an unconditional UPDATE is never generated.',
      extractKeyHidden: 'A primary-key column is hidden or absent from the current result. Show all primary-key columns before generating SQL UPDATE/WHERE.',
      extractNeedOneRow: 'SQL UPDATE requires exactly one selected table row; select a cell or a row number.',
      extractNoSetColumns: 'The selected columns contain only key columns, so there is nothing to assign in SET.',
      extractUnknownFormat: 'Unsupported extractor format.',
      extractNoColumnMeta: 'Real column and generated-column metadata is unavailable, so SQL write extraction is disabled; generic formats such as CSV/JSON still work.',
      extractGeneratedColumn: 'All selected columns are database-generated; there is no writable ordinary column.',
      extractKeyNull: 'A primary-key value is missing or NULL, so the row cannot be identified safely. SQL UPDATE/WHERE is disabled.',
      'fmt.csv': 'CSV',
      'fmt.tsv': 'TSV',
      'fmt.pipe': 'Pipe-delimited',
      'fmt.semicolon': 'Semicolon-delimited',
      'fmt.json': 'JSON',
      'fmt.markdown': 'Markdown',
      'fmt.sqlInsert': 'SQL INSERT',
      'fmt.sqlUpdate': 'SQL UPDATE',
      'fmt.sqlWhere': 'SQL WHERE clause',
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
      fieldRememberCredential: 'Remember password on this computer (encrypted with Windows DPAPI)',
      fieldClearPassword: 'Clear password (this session and remembered copy)',
      passwordStoredPlaceholder: 'Saved in this Host run; leave blank to keep it',
      passwordRememberedPlaceholder: 'Encrypted and remembered on this computer; leave blank to keep it',
      passwordNewPlaceholder: 'Database password (encrypted on this computer only when Remember is checked)',
      credentialRememberedStatus: 'Remembered on this computer: ciphertext is sealed with Windows DPAPI for this user and bound to this profile, data source and connection target. It is used automatically after a DSH restart.',
      credentialMemoryStatus: 'The password is kept only in this Host session and must be re-entered after a DSH restart.',
      credentialPendingStatus: 'Remember password on this computer is enabled, but there is no usable saved password yet. Enter a password and save to encrypt it.',
      credentialClearPending: 'Saving will clear both the current-session password and the password remembered on this computer (including unreadable old ciphertext).',
      credentialUnreadableStatus: 'The locally saved credential cannot be decrypted or is damaged (it may belong to another profile/target or the ciphertext is corrupt). The list and other connections still work; enter a new password to overwrite it, or clear the password and remove persistence.',
      credentialStorageUnavailable: 'No reliable system credential encryption is available on this platform (only Windows DPAPI is supported). The password stays in this Host session only and is never written to disk.',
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
      securityNote: 'Passwords are sent only to the local DSH Host, never logged or echoed. With Remember password checked on Windows, the password is encrypted by DPAPI for the current user and atomically written with connection metadata in this profile; plaintext is never written and testing never saves it. Otherwise, or when the platform is unsupported, it lives only in this Host session and disappears after restart. Use a least-privilege database account.',
      sslVerifyHint: 'Strict server certificate and hostname verification by default; self-signed certificates are rejected.',
      sslDisableHint: 'Disables TLS encryption; use only on an explicitly trusted local or test network.',
      mysqlSha2Hint: 'With TLS disabled, MySQL 8 caching_sha2_password refuses to request a server RSA key; enable verify-full with a trusted Node TLS certificate chain instead of disabling certificate checks or weakening authentication.',
      credentialRebindHint: 'Host, port, kind, username or TLS mode changed: the old password (including the locally remembered ciphertext) is never reused for the new target or identity. Enter and save a new password; changing the display name or initial/guide database keeps the password.',
      'error.CREDENTIAL_STORAGE_UNAVAILABLE': 'Secure local credential encryption is unavailable on this platform. The password cannot be remembered on disk and stays only in this Host session.',
      'error.CREDENTIAL_STORAGE_ERROR': 'The operating system could not securely encrypt the password. Nothing was saved or changed.',
      'error.CREDENTIAL_UNREADABLE': 'The locally remembered credential could not be decrypted or is damaged. Enter a new password to overwrite it, or clear the remembered password.',
      catalogIdle: 'Structure not loaded.',
      executionBoundaryNote: 'Read/write boundary: DML/DDL is allowed on the configured target, one statement per execution with autocommit. SQLite still forbids ATTACH/DETACH, VACUUM INTO and extension loading outside the workspace file. The database server enforces SQL privileges.',
      testConnection: 'Test connection',
      testing: 'Testing…',
      testSuccess: 'Connected · {version} · {ms} ms',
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
      'error.QUERY_TIMEOUT': 'The operation timed out and its isolated worker was terminated. If it contained a write, it may already be committed; refresh or query to verify before retrying.',
      'error.OPERATION_ABORTED': 'The operation was cancelled. If it contained a write, verify its final state with the database.',
      'error.WORKBENCH_DISPOSED': 'Database Workbench is stopping or reloading.',
      'error.DB_CONNECT_REFUSED': 'The database server refused the connection. Check host, port and server status.',
      'error.DB_HOST_NOT_FOUND': 'The database host name could not be resolved.',
      'error.DB_CONNECT_TIMEOUT': 'The database connection timed out or was interrupted.',
      'error.DB_TLS_ERROR': 'TLS verification failed. Check the host name, certificate and TLS mode.',
      'error.DB_AUTH_FAILED': 'The database rejected the username or password.',
      'error.DB_DATABASE_NOT_FOUND': 'The requested database was not found.',
      'error.DB_NO_DATABASE_SELECTED': 'MySQL has no default database selected and the query references an unqualified table; select an active database or use a fully qualified db.table name.',
      'error.DB_PERMISSION_DENIED': 'The database account lacks permission for this operation.',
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
      credentialStorage: null,
      selectedByWorkspace: {},
      connectionsByWorkspace: {},
      catalogs: {},
      metadata: {},
      selectedDatabaseByConn: {},
      selectedSchemaByConn: {},
      sqlDrafts: {},
      consolesByConn: {},
      activeConsoleByConn: {},
      noticesByConn: {},
      expandedGroups: {},
      tableViews: {},
      tableEdits: {},
      tableRuns: {},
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

    const EXTRACT_FORMATS = Object.freeze(['csv', 'tsv', 'pipe', 'semicolon', 'json', 'markdown', 'sqlInsert', 'sqlUpdate', 'sqlWhere'])

    function cellKindAt(result, row, col) {
      const value = result?.cellMeta?.[row]?.[col] ?? result?.cellKinds?.[row]?.[col]
      return typeof value === 'string' ? value : null
    }

    function extractionRange(result, selection) {
      const rowCount = Array.isArray(result?.rows) ? result.rows.length : 0
      const colCount = Array.isArray(result?.columns) ? result.columns.length : 0
      const allRows = Array.from({ length: rowCount }, (_, i) => i)
      const allCols = Array.from({ length: colCount }, (_, i) => i)
      if (!selection?.anchor || !selection?.focus || rowCount === 0 || colCount === 0) return { rowIndices: allRows, colIndices: allCols, mode: 'page' }
      if (selection.synthetic === true || selection.anchor.row >= rowCount) return { rowIndices: [], colIndices: [], mode: 'none' }
      const clampRow = (n) => Math.max(0, Math.min(rowCount - 1, Number.isInteger(n) ? n : 0))
      const clampCol = (n) => Math.max(0, Math.min(colCount - 1, Number.isInteger(n) ? n : 0))
      const ar = clampRow(selection.anchor.row)
      const ac = clampCol(selection.anchor.col)
      const fr = clampRow(selection.focus.row)
      const fc = clampCol(selection.focus.col)
      if (selection.mode === 'row') return { rowIndices: [ar], colIndices: allCols, mode: 'row' }
      if (selection.mode === 'rect') {
        const r1 = Math.min(ar, fr); const r2 = Math.max(ar, fr); const c1 = Math.min(ac, fc); const c2 = Math.max(ac, fc)
        return { rowIndices: Array.from({ length: r2 - r1 + 1 }, (_, i) => r1 + i), colIndices: Array.from({ length: c2 - c1 + 1 }, (_, i) => c1 + i), mode: 'rect' }
      }
      return { rowIndices: [ar], colIndices: [ac], mode: 'cell' }
    }

    function dialectQuote(kind, name) {
      const text = String(name)
      return kind === 'mysql' ? '`' + text.replace(/`/g, '``') + '`' : '"' + text.replace(/"/g, '""') + '"'
    }

    function dialectQualified(kind, database, schema, name) {
      if (kind === 'mysql') return (database ? dialectQuote(kind, database) + '.' : '') + dialectQuote(kind, name)
      if (kind === 'postgres') return (schema ? dialectQuote(kind, schema) + '.' : '') + dialectQuote(kind, name)
      return dialectQuote('sqlite', 'main') + '.' + dialectQuote('sqlite', name)
    }

    function sqlExtractionLiteral(result, row, col, kind) {
      const value = result.rows[row][col]
      if (value === null || value === undefined) return 'NULL'
      const tag = cellKindAt(result, row, col)
      if (tag === 'a' || tag === 't' || tag === 'x' || tag === 'j') throw { code: 'EXTRACT_DISABLED', reasonKey: 'extractLossy' }
      if (typeof value === 'string') {
        if (/^0x[0-9a-f]+(?:…)? \[BLOB \d+ bytes\]$/.test(value)) throw { code: 'EXTRACT_DISABLED', reasonKey: 'extractLossy' }
        if (!tag && result.truncatedCells > 0 && value.endsWith('…')) throw { code: 'EXTRACT_DISABLED', reasonKey: 'extractLossy' }
      }
      if (tag === 'b') {
        if (!/^[+-]?\d+$/.test(String(value))) throw { code: 'EXTRACT_DISABLED', reasonKey: 'extractLossy' }
        return String(value)
      }
      if (typeof value === 'bigint') return value.toString()
      if (typeof value === 'number') return Number.isFinite(value) ? String(value) : "'" + String(value).replace(/'/g, "''") + "'"
      if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
      const text = String(value)
      const hex = () => {
        const bytes = new TextEncoder().encode(text)
        let out = ''
        for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
        return out
      }
      if (kind === 'mysql') {
        if (/[\\\u0000-\u001f\u007f]/.test(text)) return "CONVERT(X'" + hex() + "' USING utf8mb4)"
        return "'" + text.replace(/'/g, "''") + "'"
      }
      if (text.includes('\0')) {
        if (kind === 'sqlite') return "CAST(X'" + hex() + "' AS TEXT)"
        throw { code: 'EXTRACT_DISABLED', reasonKey: 'extractLossy' }
      }
      return "'" + text.replace(/'/g, "''") + "'"
    }

    function extractionKeyInfo(result, context) {
      const columnsMeta = Array.isArray(context?.columnsMeta) ? context.columnsMeta : []
      const primaryKeys = columnsMeta.filter((column) => column && column.primaryKey === true).map((column) => column.name)
      if (!context?.tableType || context.tableType !== 'table') return { primaryKeys, ok: false, reasonKey: 'extractNeedBaseTable' }
      if (primaryKeys.length === 0) return { primaryKeys, ok: false, reasonKey: 'extractMissingKey' }
      const indexByName = new Map(result.columns.map((column, index) => [column.name, index]))
      if (primaryKeys.some((name) => !indexByName.has(name))) return { primaryKeys, ok: false, reasonKey: 'extractKeyHidden' }
      return { primaryKeys, indexByName, ok: true }
    }

    function extractionKeyPredicate(result, row, keyInfo, kind) {
      return keyInfo.primaryKeys.map((name) => {
        const col = keyInfo.indexByName.get(name)
        const value = result.rows[row][col]
        if (value === null || value === undefined) throw { code: 'EXTRACT_DISABLED', reasonKey: 'extractKeyNull' }
        const ident = dialectQuote(kind, name)
        return ident + ' = ' + sqlExtractionLiteral(result, row, col, kind)
      }).join(' AND ')
    }

    function extractionFormatAvailable(result, format, range, context) {
      if (!['sqlInsert', 'sqlUpdate', 'sqlWhere'].includes(format)) return { ok: true }
      if (!context?.tableType || context.tableType !== 'table') return { ok: false, reasonKey: 'extractNeedBaseTable' }
      if (range.rowIndices.length === 0 || range.colIndices.length === 0) return { ok: false, reasonKey: 'extractEmpty' }
      if (!Array.isArray(context.columnsMeta) || context.columnsMeta.length === 0) return { ok: false, reasonKey: 'extractNoColumnMeta' }
      const generatedNames = new Set(context.columnsMeta.filter((column) => column && column.generated === true).map((column) => column.name))
      const keyInfo = extractionKeyInfo(result, context)
      if (format === 'sqlInsert') {
        const writableCols = range.colIndices.filter((c) => !generatedNames.has(result.columns[c].name))
        if (writableCols.length === 0) return { ok: false, reasonKey: 'extractGeneratedColumn' }
        try {
          for (const r of range.rowIndices) for (const c of writableCols) sqlExtractionLiteral(result, r, c, context.kind)
          return { ok: true }
        } catch (error) { return { ok: false, reasonKey: error.reasonKey || 'extractLossy' } }
      }
      if (!keyInfo.ok) return { ok: false, reasonKey: keyInfo.reasonKey }
      if (format === 'sqlUpdate' && range.rowIndices.length !== 1) return { ok: false, reasonKey: 'extractNeedOneRow' }
      const setIndices = range.colIndices.filter((c) => {
        const name = result.columns[c].name
        return !keyInfo.primaryKeys.includes(name) && !generatedNames.has(name)
      })
      if (format === 'sqlUpdate' && setIndices.length === 0) {
        const allGenerated = range.colIndices.every((c) => generatedNames.has(result.columns[c].name))
        return { ok: false, reasonKey: allGenerated ? 'extractGeneratedColumn' : 'extractNoSetColumns' }
      }
      try {
        for (const r of range.rowIndices) extractionKeyPredicate(result, r, keyInfo, context.kind)
        if (format === 'sqlUpdate') for (const c of setIndices) sqlExtractionLiteral(result, range.rowIndices[0], c, context.kind)
        return { ok: true }
      } catch (error) { return { ok: false, reasonKey: error.reasonKey || 'extractLossy' } }
    }

    function formatExtraction(result, format, range, context = {}) {
      const rows = range.rowIndices
      const cols = range.colIndices
      const columns = cols.map((index) => result.columns[index])
      const valueText = (r, c) => {
        const value = result.rows[r][c]
        if (value === null || value === undefined) return ''
        return String(value)
      }
      const warnings = []
      if (format === 'csv' || format === 'tsv' || format === 'pipe' || format === 'semicolon') {
        const delimiter = format === 'csv' ? ',' : format === 'tsv' ? '\t' : format === 'pipe' ? '|' : ';'
        const spreadsheet = format !== 'pipe'
        const field = (text, rawValue, tag, isHeader) => {
          let value = String(text)
          if (spreadsheet) {
            const isNumericBig = tag === 'b'
            if (!isNumericBig && typeof rawValue !== 'number' && (typeof rawValue === 'string' || typeof rawValue === 'boolean')) value = guardFormulaString(value)
          }
          const needsQuote = value.includes(delimiter) || value.includes('"') || /[\r\n]/.test(value) || (!isHeader && rawValue === '' && tag === 's')
          if (needsQuote) value = '"' + value.replace(/"/g, '""') + '"'
          return value
        }
        const lines = []
        if (context.header !== false) lines.push(columns.map((column) => field(column.name, column.name, null, true)).join(delimiter))
        for (const r of rows) lines.push(cols.map((c) => field(valueText(r, c), result.rows[r][c], cellKindAt(result, r, c), false)).join(delimiter))
        const extension = format === 'csv' ? 'csv' : format === 'tsv' ? 'tsv' : format === 'pipe' ? 'psv' : 'scsv'
        return { text: lines.join('\r\n') + (lines.length > 0 ? '\r\n' : ''), extension, mime: 'text/plain;charset=utf-8', warnings }
      }
      if (format === 'json') {
        const jsonCell = (r, c) => {
          const value = result.rows[r][c]
          const tag = cellKindAt(result, r, c)
          if (value === null || value === undefined) return 'null'
          if (tag === 'b') return JSON.stringify(String(value))
          if (tag === 'a' || tag === 't' || tag === 'x' || tag === 'j') warnings.push(context.t ? context.t('extractJsonLossy') : 'lossy preview')
          if (typeof value === 'number') return Number.isFinite(value) ? String(value) : JSON.stringify(String(value))
          if (typeof value === 'boolean') return value ? 'true' : 'false'
          return JSON.stringify(String(value))
        }
        const header = JSON.stringify(columns.map((column) => column.name))
        const rowValues = rows.map((r) => '[' + cols.map((c) => jsonCell(r, c)).join(',') + ']')
        return { text: '{"columns":' + header + ',"rows":[' + rowValues.join(',') + ']}', extension: 'json', mime: 'application/json;charset=utf-8', warnings }
      }
      if (format === 'markdown') {
        const escapeMd = (value) => String(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r\n|\r|\n/g, '<br>')
        const lines = []
        if (context.header !== false) {
          lines.push('| ' + columns.map((column) => escapeMd(column.name)).join(' | ') + ' |')
          lines.push('| ' + columns.map(() => '---').join(' | ') + ' |')
        }
        for (const r of rows) lines.push('| ' + cols.map((c) => escapeMd(valueText(r, c))).join(' | ') + ' |')
        return { text: lines.join('\n') + '\n', extension: 'md', mime: 'text/markdown;charset=utf-8', warnings }
      }
      if (['sqlInsert', 'sqlUpdate', 'sqlWhere'].includes(format)) {
        const available = extractionFormatAvailable(result, format, range, context)
        if (!available.ok) throw { code: 'EXTRACT_DISABLED', reasonKey: available.reasonKey }
        const kind = context.kind
        const quote = (name) => dialectQuote(kind, name)
        const qualified = dialectQualified(kind, context.database, context.schema, context.table)
        const generatedNames = new Set((Array.isArray(context.columnsMeta) ? context.columnsMeta : []).filter((column) => column && column.generated === true).map((column) => column.name))
        const writableCols = cols.filter((c) => !generatedNames.has(result.columns[c].name))
        if (format === 'sqlInsert') {
          const names = writableCols.map((c) => result.columns[c].name)
          const values = rows.map((r) => '  (' + writableCols.map((c) => sqlExtractionLiteral(result, r, c, kind)).join(', ') + ')')
          return { text: 'INSERT INTO ' + qualified + ' (' + names.map(quote).join(', ') + ') VALUES\n' + values.join(',\n') + ';\n', extension: 'sql', mime: 'application/sql;charset=utf-8', warnings }
        }
        const keyInfo = extractionKeyInfo(result, context)
        const predicates = rows.map((r) => extractionKeyPredicate(result, r, keyInfo, kind))
        if (format === 'sqlWhere') {
          const expr = predicates.length === 1 ? predicates[0] : predicates.map((p) => '(' + p + ')').join(' OR ')
          return { text: expr + '\n', extension: 'sql', mime: 'application/sql;charset=utf-8', warnings }
        }
        const setIndices = writableCols.filter((c) => !keyInfo.primaryKeys.includes(result.columns[c].name))
        const setCols = setIndices.map((c) => result.columns[c].name)
        const assignments = setCols.map((name) => {
          const c = setIndices.find((index) => result.columns[index].name === name)
          return quote(name) + ' = ' + sqlExtractionLiteral(result, rows[0], c, kind)
        })
        return { text: 'UPDATE ' + qualified + ' SET\n  ' + assignments.join(',\n  ') + '\nWHERE ' + predicates[0] + ';\n', extension: 'sql', mime: 'application/sql;charset=utf-8', warnings }
      }
      throw { code: 'INVALID_OPERATION', reasonKey: 'extractUnknownFormat' }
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
.dbw-root, .dbw-modal-backdrop, .dbw-menu-layer {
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
.dbw-credential-status { display: block; line-height: 1.5; }
.dbw-hint.dbw-credential-ok { color: var(--dsw-alias-state-success-primary); }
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
.dbw-write-result { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; min-height: 150px; padding: 24px 16px; text-align: center; color: var(--dbw-text); font-size: 12px; }
.dbw-write-icon { display: inline-flex; align-items: center; justify-content: center; width: 38px; height: 38px; border-radius: 999px; background: color-mix(in srgb, var(--dbw-success) 14%, transparent); color: var(--dbw-success); }
.dbw-write-count { padding: 2px 8px; border: 1px solid var(--dbw-line); border-radius: 999px; background: var(--dbw-bg); font-size: 11px; font-variant-numeric: tabular-nums; }
.dbw-console-tabs { display: flex; align-items: center; gap: 3px; overflow-x: auto; padding: 0 1px 1px; scrollbar-width: thin; }
.dbw-console-tab { flex: 0 0 auto; max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 4px 9px; border: 1px solid transparent; border-bottom: 0; border-radius: 6px 6px 0 0; color: var(--dbw-muted); background: transparent; font: inherit; font-size: 10.5px; cursor: pointer; }
.dbw-console-tab:hover { color: var(--dbw-text); background: color-mix(in srgb, var(--dbw-bg) 65%, transparent); }
.dbw-console-tab-active { color: var(--dbw-text); background: var(--dbw-surface); border-color: var(--dbw-line2); font-weight: 600; }
.dbw-tree-group { padding-top: 5px; padding-bottom: 2px; color: var(--dbw-muted); font-size: 9.5px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; user-select: none; }
.dbw-tree-folder { display: flex; align-items: center; gap: 4px; width: 100%; height: 26px; padding-top: 0; padding-bottom: 0; padding-right: 8px; border: 0; border-radius: 5px; background: transparent; color: var(--dbw-text); font: inherit; font-size: 11.5px; line-height: 26px; text-align: left; cursor: pointer; flex: 0 0 auto; }
.dbw-tree-folder:hover { background: color-mix(in srgb, var(--dbw-brand) 8%, transparent); }
.dbw-tree-folder:focus-visible { outline: 2px solid color-mix(in srgb, var(--dbw-brand) 68%, transparent); outline-offset: -2px; background: color-mix(in srgb, var(--dbw-brand) 8%, transparent); }
.dbw-tree-folder > .dbw-tree-chevron { flex: 0 0 auto; }
.dbw-tree-folder > .dbw-folder-icon { flex: 0 0 auto; color: var(--dbw-brand); opacity: .9; }
.dbw-tree-folder-label { flex: 0 1 auto; min-width: 0; white-space: nowrap; font-weight: 500; }
.dbw-tree-folder-count { flex: 0 0 auto; margin-left: 3px; padding: 1px 5px; border-radius: 999px; color: var(--dbw-muted); background: color-mix(in srgb, var(--dbw-muted) 8%, transparent); font-size: 9.5px; line-height: 1.35; font-variant-numeric: tabular-nums; }
.dbw-tree-routine { align-items: center; gap: 2px; }
.dbw-tree-routine > .dbw-tree-icon { flex: 0 0 auto; margin-left: 2px; }
.dbw-tree-routine-main { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 4px; border: 0; background: transparent; color: inherit; padding: 0 3px; height: 24px; text-align: left; font: inherit; cursor: pointer; }
.dbw-tree-routine-main:hover { background: color-mix(in srgb, var(--dbw-brand) 9%, transparent); }
.dbw-execution-notice { display: flex; align-items: flex-start; gap: 5px; margin-top: 4px; padding: 5px 7px; border: 1px solid var(--dbw-line); border-radius: 6px; background: var(--dbw-bg); color: var(--dbw-text); font-size: 10.5px; line-height: 1.5; }
.dbw-execution-notice > span { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.dbw-execution-notice > svg { flex: 0 0 auto; margin-top: 2px; }
.dbw-execution-notice-info { border-color: color-mix(in srgb, var(--dbw-success) 32%, var(--dbw-line)); }
.dbw-execution-notice-info > svg { color: var(--dbw-success); }
.dbw-execution-notice-warn { border-color: color-mix(in srgb, var(--dbw-warn) 44%, var(--dbw-line)); background: color-mix(in srgb, var(--dbw-warn) 7%, var(--dbw-bg)); }
.dbw-execution-notice-warn > svg { color: var(--dbw-warn); }
.dbw-menu-layer { position: fixed; inset: 0; z-index: 10080; pointer-events: none; }
.dbw-context-menu { position: fixed; pointer-events: auto; min-width: 220px; max-width: 260px; max-height: calc(100vh - 12px); overflow-y: auto; padding: 5px; border: 1px solid var(--dbw-line2); border-radius: 9px; background: var(--dbw-raised); color: var(--dbw-text); box-shadow: 0 10px 28px color-mix(in srgb, var(--dbw-text) 16%, transparent), 0 2px 6px color-mix(in srgb, var(--dbw-text) 9%, transparent); outline: none; }
.dbw-context-item { display: flex; align-items: center; width: 100%; min-height: 27px; padding: 4px 8px; border: 0; border-radius: 5px; background: transparent; color: var(--dbw-text); font: inherit; font-size: 11px; line-height: 1.35; text-align: left; cursor: pointer; }
.dbw-context-item:hover, .dbw-context-item:focus-visible { outline: none; background: color-mix(in srgb, var(--dbw-brand) 13%, transparent); }
.dbw-context-item.dbw-danger { color: var(--dbw-error); }
.dbw-context-label { min-width: 0; overflow-wrap: anywhere; }
.dbw-ddl-modal { width: min(740px, calc(100vw - 24px)); max-height: min(86vh, 760px); display: flex; flex-direction: column; }
.dbw-ddl-title-wrap { min-width: 0; }
.dbw-ddl-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding-bottom: 8px; }
.dbw-ddl-pre { margin: 0; padding: 11px 12px; max-height: 54vh; overflow: auto; border: 1px solid var(--dbw-line); border-radius: 7px; background: var(--dbw-bg); color: var(--dbw-text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.6; white-space: pre; tab-size: 2; user-select: text; }
.dbw-ddl-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 9px 16px 13px; border-top: 1px solid var(--dbw-line); }
.dbw-ddl-actions { display: flex; align-items: center; gap: 6px; margin-left: auto; }
.dbw-table-area, .dbw-extractor { border-bottom: 1px solid var(--dbw-line); background: var(--dbw-bg); }
.dbw-table-area { padding: 6px 9px; display: flex; flex-direction: column; gap: 5px; flex: 0 1 auto; max-height: 42%; overflow: auto; }
.dbw-table-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; min-width: 0; }
.dbw-table-filter-field { display: inline-flex; align-items: center; gap: 4px; min-width: 0; height: 26px; padding-left: 6px; border: 1px solid var(--dbw-line2); border-radius: 6px; background: var(--dbw-surface); }
.dbw-table-filter-where { flex: 1 1 230px; }
.dbw-table-filter-order { flex: 1 1 190px; }
.dbw-table-filter-field:focus-within { border-color: color-mix(in srgb, var(--dbw-brand) 65%, var(--dbw-line2)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dbw-brand) 12%, transparent); }
.dbw-filter-tag { flex: none; color: var(--dbw-brand); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 9px; font-weight: 700; letter-spacing: .03em; }
.dbw-filter-input { flex: 1 1 auto; width: 100%; min-width: 0; height: 24px; padding: 0 6px 0 2px; border: 0; outline: none; background: transparent; color: var(--dbw-text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; }
.dbw-filter-input::placeholder { color: var(--dbw-muted); opacity: .82; }
.dbw-selected-cell-label { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dbw-muted); font-size: 10px; }
.dbw-table-scope { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 7px; color: var(--dbw-muted); font-size: 10px; min-width: 0; }
.dbw-scope-label { flex: none; font-weight: 650; color: var(--dbw-text); opacity: .78; }
.dbw-table-scope code { min-width: 0; overflow-wrap: anywhere; padding: 1px 5px; border-radius: 4px; background: color-mix(in srgb, var(--dbw-brand) 7%, var(--dbw-bg)); color: var(--dbw-text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 9.5px; }
.dbw-scope-count { margin-left: auto; flex: none; font-variant-numeric: tabular-nums; }
.dbw-executed-sql summary { cursor: pointer; color: var(--dbw-muted); font-size: 10px; user-select: none; }
.dbw-executed-sql summary:hover { color: var(--dbw-text); }
.dbw-executed-sql pre { margin: 4px 0 0; padding: 6px 8px; max-height: 120px; overflow: auto; border: 1px solid var(--dbw-line); border-radius: 5px; background: var(--dbw-surface); color: var(--dbw-text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.dbw-column-manager { margin-top: 2px; padding: 7px; border: 1px solid var(--dbw-line2); border-radius: 7px; background: var(--dbw-surface); }
.dbw-column-manager-head { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; margin-bottom: 6px; }
.dbw-column-search { flex: 1 1 135px; min-width: 0; height: 25px; padding: 0 7px; border: 1px solid var(--dbw-line2); border-radius: 5px; background: var(--dbw-bg); color: var(--dbw-text); font: inherit; font-size: 10.5px; }
.dbw-column-manager-actions { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; }
.dbw-column-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 1px 8px; max-height: 148px; overflow: auto; padding-top: 4px; border-top: 1px solid var(--dbw-line); }
.dbw-column-item { display: flex; align-items: center; gap: 4px; min-width: 0; padding: 3px 2px; border-radius: 4px; color: var(--dbw-text); font-size: 10.5px; cursor: pointer; }
.dbw-column-item:hover { background: color-mix(in srgb, var(--dbw-brand) 7%, transparent); }
.dbw-column-item input { flex: none; margin: 0; accent-color: var(--dbw-brand); }
.dbw-column-item-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbw-column-item-key { flex: none; color: var(--dbw-warn); display: inline-flex; }
.dbw-column-item-type { flex: none; margin-left: auto; max-width: 72px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dbw-muted); font-size: 9px; }
.dbw-col-head-btn { display: inline-flex; align-items: center; gap: 3px; max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-weight: 650; cursor: pointer; }
.dbw-col-head-btn:hover { color: var(--dbw-brand); }
.dbw-sort-arrow { flex: none; color: var(--dbw-brand); font-size: 8px; line-height: 1; }
.dbw-row-pick { min-width: 24px; width: 100%; height: 100%; padding: 0 2px; border: 0; background: transparent; color: var(--dbw-muted); font: inherit; font-variant-numeric: tabular-nums; cursor: pointer; }
.dbw-row-pick:hover, .dbw-row-pick[aria-pressed="true"] { color: var(--dbw-brand); font-weight: 700; }
.dbw-grid td[data-dbw-row] { cursor: cell; }
.dbw-grid td.dbw-cell-selected { background: color-mix(in srgb, var(--dbw-brand) 15%, transparent) !important; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dbw-brand) 55%, transparent); }
.dbw-grid tr.dbw-row-selected td { background: color-mix(in srgb, var(--dbw-brand) 10%, transparent); }
.dbw-extractor { padding: 5px 9px; display: flex; flex-direction: column; gap: 4px; }
.dbw-edit-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding-top: 5px; margin-top: 1px; border-top: 1px dashed var(--dbw-line); }
.dbw-edit-counts { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 3px; margin-left: auto; }
.dbw-edit-count { display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: 999px; font-size: 9.5px; font-weight: 650; font-variant-numeric: tabular-nums; }
.dbw-edit-count-update { color: var(--dbw-warn); background: color-mix(in srgb, var(--dbw-warn) 13%, transparent); }
.dbw-edit-count-insert { color: var(--dbw-brand); background: color-mix(in srgb, var(--dbw-brand) 12%, transparent); }
.dbw-edit-count-delete { color: var(--dbw-error); background: color-mix(in srgb, var(--dbw-error) 12%, transparent); }
.dbw-edit-commit { margin-left: 2px; }
.dbw-edit-notice { padding: 5px 7px; border-radius: 5px; font-size: 10.5px; line-height: 1.45; overflow-wrap: anywhere; }
.dbw-edit-notice-ok { color: var(--dbw-brand); background: color-mix(in srgb, var(--dbw-brand) 8%, transparent); border: 1px solid color-mix(in srgb, var(--dbw-brand) 25%, transparent); }
.dbw-edit-notice-error { color: var(--dbw-error); background: color-mix(in srgb, var(--dbw-error) 8%, transparent); border: 1px solid color-mix(in srgb, var(--dbw-error) 28%, transparent); }
.dbw-edit-memory-note { font-size: 9.5px; color: var(--dbw-muted); line-height: 1.35; }
.dbw-edit-unknown { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; padding: 6px 8px; border: 1px solid color-mix(in srgb, var(--dbw-error) 45%, var(--dbw-line2)); border-radius: 6px; background: color-mix(in srgb, var(--dbw-error) 10%, var(--dbw-bg)); color: var(--dbw-error); font-size: 10.5px; line-height: 1.45; }
.dbw-edit-unknown > span { flex: 1 1 220px; }
.dbw-edit-insert-only { font-size: 10px; color: var(--dbw-muted); padding: 2px 0; }
.dbw-cell-edit-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; padding: 5px 7px; border: 1px solid color-mix(in srgb, var(--dbw-brand) 40%, var(--dbw-line2)); border-radius: 6px; background: color-mix(in srgb, var(--dbw-brand) 6%, var(--dbw-surface)); }
.dbw-cell-edit-title { font-size: 10.5px; font-weight: 650; color: var(--dbw-text); }
.dbw-cell-edit-bar .dbw-hint { font-size: 9.5px; margin-right: auto; }
.dbw-cell-editor-input { box-sizing: border-box; width: 100%; min-width: 60px; height: 24px; padding: 0 5px; border: 1px solid color-mix(in srgb, var(--dbw-brand) 65%, var(--dbw-line2)); border-radius: 3px; outline: none; background: var(--dbw-surface); color: var(--dbw-text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; }
.dbw-cell-editor-input:focus { box-shadow: 0 0 0 2px color-mix(in srgb, var(--dbw-brand) 18%, transparent); }
.dbw-insert-editor { padding: 4px 7px; border: 1px solid color-mix(in srgb, var(--dbw-brand) 35%, var(--dbw-line2)); border-radius: 6px; background: color-mix(in srgb, var(--dbw-brand) 4%, var(--dbw-surface)); }
.dbw-insert-editor-head { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 9px; font-size: 10px; }
.dbw-insert-hidden-toggle { display: inline-flex; align-items: center; gap: 4px; padding: 2px 5px; border: 0; border-radius: 4px; background: transparent; color: var(--dbw-brand); font: inherit; font-size: 10px; font-weight: 650; cursor: pointer; }
.dbw-insert-hidden-toggle:hover { background: color-mix(in srgb, var(--dbw-brand) 10%, transparent); }
.dbw-insert-editor-head .dbw-hint { font-size: 9.5px; }
.dbw-insert-columns { display: grid; grid-template-columns: repeat(auto-fill, minmax(238px, 1fr)); gap: 1px 8px; max-height: 96px; overflow: auto; padding-right: 3px; margin-top: 4px; border-top: 1px solid color-mix(in srgb, var(--dbw-brand) 14%, transparent); }
.dbw-insert-column-row { display: flex; align-items: center; gap: 4px; min-width: 0; padding: 2px 0; border-bottom: 1px solid color-mix(in srgb, var(--dbw-line) 65%, transparent); }
.dbw-insert-column-name { display: inline-flex; align-items: center; gap: 3px; flex: 0 1 auto; min-width: 0; max-width: 52%; padding: 2px 3px; border: 0; border-radius: 4px; background: transparent; color: var(--dbw-text); font: inherit; font-size: 10px; cursor: pointer; }
.dbw-insert-column-name:hover:not(:disabled) { background: color-mix(in srgb, var(--dbw-brand) 9%, transparent); }
.dbw-insert-column-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.dbw-insert-badge { flex: none; display: inline-flex; align-items: center; padding: 0 3px; height: 14px; border-radius: 3px; background: color-mix(in srgb, var(--dbw-muted) 14%, transparent); color: var(--dbw-muted); font-size: 8px; font-weight: 650; }
.dbw-insert-pk { color: var(--dbw-warn); background: color-mix(in srgb, var(--dbw-warn) 13%, transparent); }
.dbw-insert-type { flex: none; color: var(--dbw-muted); font-size: 8.5px; max-width: 52px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dbw-insert-value { display: flex; align-items: center; gap: 2px; flex: 1 1 auto; min-width: 0; }
.dbw-insert-value-display { flex: 1 1 auto; min-width: 28px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 1px 4px; border-radius: 3px; color: var(--dbw-text); font-size: 10px; cursor: pointer; }
.dbw-insert-input { flex: 1 1 70px; min-width: 48px; height: 22px; font-size: 10px; }
.dbw-insert-special { flex: none; height: 20px; padding: 0 4px; border: 1px solid var(--dbw-line2); border-radius: 4px; background: var(--dbw-surface); color: var(--dbw-muted); font: inherit; font-size: 8.5px; cursor: pointer; }
.dbw-insert-special:hover:not(:disabled) { color: var(--dbw-brand); border-color: color-mix(in srgb, var(--dbw-brand) 45%, var(--dbw-line2)); }
.dbw-insert-special:disabled { opacity: .45; cursor: default; }
.dbw-default-pill { display: inline-flex; align-items: center; padding: 0 4px; border: 1px dashed color-mix(in srgb, var(--dbw-muted) 60%, transparent); border-radius: 4px; color: var(--dbw-muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 8.5px; font-style: italic; letter-spacing: .02em; white-space: nowrap; }
.dbw-wire-value { white-space: pre-wrap; overflow-wrap: anywhere; }
.dbw-cell-modified { background: color-mix(in srgb, var(--dbw-warn) 15%, transparent) !important; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dbw-warn) 42%, transparent); }
.dbw-cell-staged-delete { text-decoration: line-through; opacity: .72; background: color-mix(in srgb, var(--dbw-error) 10%, transparent) !important; }
.dbw-row-staged-delete td { background: color-mix(in srgb, var(--dbw-error) 6%, transparent); }
.dbw-row-staged-insert td { background: color-mix(in srgb, var(--dbw-brand) 5%, transparent); }
.dbw-row-staged-insert td.dbw-rownum .dbw-row-pick { color: var(--dbw-brand); font-weight: 750; }
.dbw-cell-staged-default { color: var(--dbw-muted); }
.dbw-cell-generated, .dbw-generated-cell { color: var(--dbw-muted); font-style: italic; }
.dbw-grid td[data-dbw-editable="true"] { cursor: cell; }
.dbw-extractor-bar { display: flex; align-items: center; gap: 5px; }
.dbw-extractor-panel { padding: 8px; margin-top: 2px; border: 1px solid var(--dbw-line2); border-radius: 7px; background: var(--dbw-surface); display: flex; flex-direction: column; gap: 7px; }
.dbw-extractor-grid { display: flex; align-items: center; flex-wrap: wrap; gap: 7px 12px; }
.dbw-extractor-field { display: inline-flex; align-items: center; gap: 5px; color: var(--dbw-muted); font-size: 10.5px; }
.dbw-extractor-field .dbw-select { height: 26px; font-size: 10.5px; max-width: 230px; }
.dbw-extractor-check { display: inline-flex; align-items: center; gap: 4px; color: var(--dbw-text); font-size: 10.5px; cursor: pointer; }
.dbw-extractor-check input { margin: 0; accent-color: var(--dbw-brand); }
.dbw-extractor-check input:disabled + span { opacity: .45; }
.dbw-extractor-scope { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 7px; color: var(--dbw-muted); font-size: 10px; }
.dbw-extractor-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }
.dbw-extractor-status { overflow-wrap: anywhere; }
.dbw-chevron-down { transform: rotate(90deg); }
.dbw-transfer-modal { width: min(720px, calc(100vw - 24px)); max-height: min(90vh, 800px); display: flex; flex-direction: column; }
.dbw-transfer-heading { min-width: 0; }
.dbw-transfer-body { padding: 0 16px 10px 55px; overflow: auto; display: flex; flex-direction: column; gap: 9px; }
.dbw-transfer-target { display: flex; align-items: center; flex-wrap: wrap; gap: 5px 8px; }
.dbw-transfer-engine-pill { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 999px; background: color-mix(in srgb, var(--dbw-brand) 10%, transparent); color: var(--dbw-brand); font-size: 9.5px; font-weight: 650; }
.dbw-transfer-risk { font-size: 10.5px; line-height: 1.5; }
.dbw-transfer-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 7px 10px; }
.dbw-transfer-field { min-width: 0; }
.dbw-transfer-field .dbw-input { width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10.5px; }
.dbw-transfer-tools { padding-top: 3px; }
.dbw-transfer-section-title { margin-bottom: 5px; color: var(--dbw-muted); font-size: 10px; font-weight: 650; }
.dbw-transfer-running { display: flex; align-items: center; gap: 7px; padding: 8px 10px; border: 1px solid var(--dbw-line2); border-radius: 7px; background: var(--dbw-surface); color: var(--dbw-text); font-size: 11px; }
.dbw-transfer-result { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border: 1px solid var(--dbw-line2); border-radius: 7px; background: var(--dbw-surface); min-width: 0; }
.dbw-transfer-result.dbw-transfer-success { border-color: color-mix(in srgb, var(--dbw-brand) 45%, var(--dbw-line2)); }
.dbw-transfer-result.dbw-transfer-error, .dbw-transfer-result.dbw-transfer-cancelled { border-color: color-mix(in srgb, var(--dbw-error) 45%, var(--dbw-line2)); }
.dbw-transfer-result-title { display: flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 650; }
.dbw-transfer-success .dbw-transfer-result-title { color: var(--dbw-brand); }
.dbw-transfer-error .dbw-transfer-result-title, .dbw-transfer-cancelled .dbw-transfer-result-title { color: var(--dbw-error); }
.dbw-transfer-artifact { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; font-size: 10.5px; }
.dbw-transfer-artifact code { padding: 2px 5px; border-radius: 4px; background: var(--dbw-bg); overflow-wrap: anywhere; }
.dbw-transfer-log-title { color: var(--dbw-muted); font-size: 10px; font-weight: 600; }
.dbw-transfer-log { margin: 0; max-height: 170px; overflow: auto; padding: 7px 8px; border: 1px solid var(--dbw-line); border-radius: 5px; background: var(--dbw-bg); color: var(--dbw-text); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 10px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.dbw-transfer-foot { display: flex; justify-content: flex-end; gap: 6px; padding: 10px 16px; border-top: 1px solid var(--dbw-line); background: color-mix(in srgb, var(--dbw-surface) 60%, transparent); }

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
  .dbw-topbar > .dbw-btn { order: 4; margin-left: auto; }
}
@media (max-width: 480px) {
  .dbw-root { font-size: 11.5px; }
  .dbw-topbar { padding: calc(7px + var(--dsh-frame-top-clearance, 0px)) 8px 7px; gap: 5px 6px; }
  .dbw-title { font-size: 12px; }
  .dbw-brand { flex: 1 1 auto; }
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
        case 'folder':
          body = h(Fragment, null,
            h('path', { d: 'M3 7.2A1.7 1.7 0 0 1 4.7 5.5h4.2l1.8 2h7.6A1.7 1.7 0 0 1 20 9.2v8.3a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 17.5V7.2z' }),
            h('path', { d: 'M3 9.5h17' }))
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

    function ConnectionDialog({ t, mode, connection, workspaceId, credentialStorage = 'unavailable', onClose, onSaved }) {
      const editing = mode === 'edit' && Boolean(connection)
      const canRemember = credentialStorage === 'windows-dpapi'
      const formId = useId()
      const nameRef = useRef(null)
      const [form, setForm] = useState(() => draftFromConnection(editing ? connection : null))
      const [password, setPassword] = useState('')
      const [clearPassword, setClearPassword] = useState(false)
      const [remember, setRemember] = useState(() => {
        if (editing) return connection?.kind !== 'sqlite' && Boolean(connection?.rememberCredential || connection?.remembered || connection?.credentialUnreadable)
        return false
      })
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
          setRemember(!editing && value !== 'sqlite' && canRemember)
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
        const credentials = {}
        if (password !== '') credentials.password = password
        else if (editing && clearPassword) credentials.clearPassword = true
        if (canRemember && form.kind !== 'sqlite') credentials.remember = clearPassword ? false : remember
        return { connection: connectionPayload, ...(Object.keys(credentials).length > 0 ? { credentials } : {}) }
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
      const rememberedStored = editing && connection.kind !== 'sqlite' && Boolean(connection.remembered)
      const rememberedPreference = editing && connection.kind !== 'sqlite' && Boolean(connection.rememberCredential)
      const rememberedUnreadable = editing && connection.kind !== 'sqlite' && Boolean(connection.credentialUnreadable)
      const rememberedUsable = rememberedStored && sameCredentialScope
      const hasExistingPasswordState = storedPassword || rememberedStored || rememberedPreference || rememberedUnreadable
      const rebindWarning = editing && connection.kind !== 'sqlite' && hasExistingPasswordState && !sameCredentialScope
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
          placeholder: rememberedUsable ? t('passwordRememberedPlaceholder') : storedPassword ? t('passwordStoredPlaceholder') : t('passwordNewPlaceholder'),
          onChange: (event) => {
            setStatus(null)
            const nextPassword = event.target.value
            if (nextPassword !== '') setClearPassword(false)
            setPassword(nextPassword)
          },
        }),
        h('label', { className: 'dbw-checkbox-row dbw-credential-remember' },
          h('input', {
            type: 'checkbox', checked: remember && !clearPassword, disabled: busy || !canRemember || clearPassword,
            'data-dbw-remember-credential': 'true',
            onChange: (event) => { setStatus(null); setRemember(event.target.checked) },
          }),
          h('span', null, t('fieldRememberCredential'))),
        hasExistingPasswordState ? h('label', { className: 'dbw-checkbox-row dbw-credential-clear' },
          h('input', {
            type: 'checkbox', checked: clearPassword && password === '', disabled: busy || password !== '',
            'data-dbw-clear-credential': 'true',
            onChange: (event) => { setStatus(null); setClearPassword(event.target.checked) },
          }),
          h('span', null, t('fieldClearPassword'))) : null,
        clearPassword && password === '' ? h('span', { className: 'dbw-hint dbw-hint-warn dbw-credential-status', 'data-dbw-credential-status': 'clear' }, t('credentialClearPending')) : null,
        !canRemember ? h('span', { className: 'dbw-hint dbw-hint-warn dbw-credential-status', 'data-dbw-credential-status': 'unavailable' }, t('credentialStorageUnavailable')) : null,
        canRemember && !clearPassword && rememberedUnreadable ? h('span', { className: 'dbw-hint dbw-hint-warn dbw-credential-status', 'data-dbw-credential-status': 'unreadable' }, t('credentialUnreadableStatus')) : null,
        canRemember && !clearPassword && !rememberedUnreadable && rememberedUsable && !rebindWarning ? h('span', { className: 'dbw-hint dbw-credential-status dbw-credential-ok', 'data-dbw-credential-status': 'remembered' }, t('credentialRememberedStatus')) : null,
        canRemember && !clearPassword && !rememberedUnreadable && rememberedPreference && !rememberedUsable && !rebindWarning ? h('span', { className: 'dbw-hint dbw-hint-warn dbw-credential-status', 'data-dbw-credential-status': 'pending' }, t('credentialPendingStatus')) : null,
        canRemember && !clearPassword && storedPassword ? h('span', { className: 'dbw-hint dbw-credential-status', 'data-dbw-credential-status': rememberedUsable ? 'remembered-session' : 'session' }, t('credentialMemoryStatus')) : null,
        rebindWarning ? h('span', { className: 'dbw-hint dbw-hint-warn dbw-credential-status', 'data-dbw-credential-status': 'rebound' }, t('credentialRebindHint')) : null))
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
            h('br'), t('executionBoundaryNote'))),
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

    function ResultGrid({ t, result, selection = null, onSelectCell, onSelectRow, onSortColumn, sortDirectionFor, onCopySelected, editView = null }) {
      const grid = limitGridRows(result)
      const draggingRef = useRef(false)
      useEffect(() => {
        const stop = () => { draggingRef.current = false }
        window.addEventListener('mouseup', stop)
        return () => window.removeEventListener('mouseup', stop)
      }, [])
      const isSelected = (row, col) => {
        if (!selection || !selection.anchor || !selection.focus) return false
        const ar = selection.anchor.row
        const ac = selection.anchor.col
        const fr = selection.focus.row
        const fc = selection.focus.col
        if (selection.mode === 'row') return row === ar
        if (selection.mode === 'rect') return row >= Math.min(ar, fr) && row <= Math.max(ar, fr) && col >= Math.min(ac, fc) && col <= Math.max(ac, fc)
        return row === ar && col === ac
      }
      const notes = []
      if (result.source === 'query' && result.rowTruncated) notes.push(t('truncatedRows', { count: result.rowCount }))
      if (result.byteTruncated) notes.push(t('truncatedBytes'))
      if (result.truncatedCells > 0) notes.push(t('truncatedCells', { count: result.truncatedCells }))
      if (grid.hidden > 0) notes.push(t('gridRenderCapped', { shown: grid.rows.length, total: result.rows.length }))
      const hasColumns = result.columns.length > 0
      const header = hasColumns ? h('thead', null, h('tr', null,
        h('th', { className: 'dbw-rownum', scope: 'col', title: t('rowNumber') }, '#'),
        result.columns.map((column, index) => {
          const direction = sortDirectionFor?.(column.name) || null
          return h('th', {
            key: index + ':' + column.name, scope: 'col', title: column.name,
            'aria-sort': direction === 'ASC' ? 'ascending' : direction === 'DESC' ? 'descending' : 'none',
          }, onSortColumn ? h('button', {
            type: 'button', className: 'dbw-col-head-btn', 'data-dbw-sort-col': index, title: t('sortColumnHint', { name: column.name }),
            onClick: (event) => onSortColumn(column.name, event.shiftKey),
          }, h('span', null, column.name), direction ? h('span', { className: 'dbw-sort-arrow', 'aria-hidden': 'true' }, direction === 'ASC' ? '▲' : '▼') : null) : column.name)
        }))) : null
      const syntheticCount = editView?.syntheticCount || 0
      const renderGridRow = (rowIndex, row, syntheticRow = null) => {
        const extraRowClass = editView?.rowClass?.(rowIndex) || ''
        const selectedRow = Boolean(selection && selection.mode === 'row' && selection.anchor.row === rowIndex)
        const rowClass = [selectedRow ? 'dbw-row-selected' : '', extraRowClass].filter(Boolean).join(' ') || undefined
        const rowPickLabel = syntheticRow !== null ? t('editInsertRowNumber', { n: syntheticRow + 1 }) : t('selectRow', { row: rowIndex + 1 })
        return h('tr', { key: syntheticRow !== null ? 'insert-' + syntheticRow : 'row-' + rowIndex, className: rowClass, 'data-dbw-row-kind': syntheticRow !== null ? 'insert' : undefined },
          h('td', { className: 'dbw-rownum' }, h('button', {
            type: 'button', className: 'dbw-row-pick', title: editView?.rowPickTitle?.(rowIndex) || rowPickLabel,
            'aria-label': rowPickLabel, 'aria-pressed': selectedRow,
            onClick: (event) => onSelectRow?.(rowIndex, { shift: event.shiftKey }),
          }, editView?.rowNumberLabel?.(rowIndex) ?? (syntheticRow !== null ? '+' : String(result.offset !== undefined ? result.offset + rowIndex + 1 : rowIndex + 1)))),
          result.columns.map((column, columnIndex) => {
            const selected = isSelected(rowIndex, columnIndex)
            const custom = editView?.cellFor?.(rowIndex, columnIndex) || null
            const value = row ? row[columnIndex] : undefined
            const classes = []
            if (custom?.className) classes.push(custom.className)
            else if (!row) classes.push('dbw-cell-staged-insert')
            else if (value === null || value === undefined) classes.push('dbw-cell-null')
            else if (value === '') classes.push('')
            else if (typeof value === 'number') classes.push('dbw-cell-number')
            else if (typeof value === 'boolean') classes.push('dbw-cell-boolean')
            if (selected) classes.push('dbw-cell-selected')
            const pointer = {
              className: classes.filter(Boolean).join(' ') || undefined,
              'data-dbw-row': rowIndex, 'data-dbw-col': columnIndex, 'aria-selected': selected,
              'data-dbw-cell-state': custom?.state || undefined,
              'data-dbw-editable': custom?.editable ? 'true' : undefined,
              title: custom?.title || (row && (value === null || value === undefined) ? t('nullValue') : row && value === '' ? t('emptyString') : row ? cellTitle(value) : undefined),
              onMouseDown: (event) => {
                if (event.button !== 0) return
                if (event.target && event.target.closest && event.target.closest('input,textarea,select')) return
                draggingRef.current = true
                onSelectCell?.(rowIndex, columnIndex, { shift: event.shiftKey, extend: false })
              },
              onMouseEnter: (event) => {
                if (draggingRef.current && event.buttons === 1) onSelectCell?.(rowIndex, columnIndex, { extend: true })
              },
              onDoubleClick: (event) => {
                if (event.target && event.target.closest && event.target.closest('input,textarea,select')) return
                editView?.onActivate?.(rowIndex, columnIndex)
              },
              onKeyDown: custom?.editor ? (event) => {
                event.stopPropagation()
                if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
                  event.preventDefault()
                  if (event.ctrlKey || event.metaKey) editView?.onEditorConfirmAndCommit?.()
                  else editView?.onEditorConfirm?.()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  editView?.onEditorCancel?.()
                } else if (event.key === 'Tab') {
                  event.preventDefault()
                  editView?.onEditorConfirm?.()
                }
              } : undefined,
            }
            if (custom?.editor) {
              return h('td', { key: columnIndex, ...pointer }, h('input', {
                type: 'text', className: 'dbw-cell-editor-input', value: custom.editor.text,
                'aria-label': t('editCellInputLabel', { column: column.name }),
                autoFocus: true, spellCheck: false, autoComplete: 'off',
                onMouseDown: (event) => event.stopPropagation(),
                onChange: (event) => editView?.onEditorChange?.(event.target.value),
              }))
            }
            if (custom?.content !== undefined) return h('td', { key: columnIndex, ...pointer }, custom.content)
            if (row && (value === null || value === undefined)) {
              return h('td', { key: columnIndex, ...pointer },
                h('span', { className: 'dbw-null-pill' }, t('nullValue')))
            }
            if (row && value === '') {
              return h('td', { key: columnIndex, ...pointer },
                h('span', { className: 'dbw-empty-cell', 'aria-label': t('emptyString') }, '""'))
            }
            return h('td', { key: columnIndex, ...pointer }, row ? cellText(value) : null)
          }))
      }
      const bodyRows = grid.rows.map((row, rowIndex) => renderGridRow(rowIndex, row))
      for (let synthetic = 0; synthetic < syntheticCount; synthetic++) {
        const rowIndex = (editView?.actualRowCount ?? grid.rows.length) + synthetic
        bodyRows.push(renderGridRow(rowIndex, null, synthetic))
      }
      const emptyText = result.source === 'table' ? t('resultEmptyTable') : t('resultNoRows')
      const content = hasColumns
        ? h(Fragment, null,
          h('div', {
            className: 'dbw-grid-wrap', tabIndex: 0, 'data-dbw-grid-wrap': 'true',
            onKeyDown: (event) => {
              const target = event.target
              const inTextControl = Boolean(target && target.closest && target.closest('input,textarea,select,[contenteditable="true"]'))
              if (inTextControl) return
              if ((event.ctrlKey || event.metaKey) && !event.altKey && String(event.key).toLowerCase() === 'c' && selection && typeof onCopySelected === 'function') {
                event.preventDefault()
                onCopySelected()
                return
              }
              if (event.key === 'F2' && !event.ctrlKey && !event.metaKey && !event.altKey && editView?.onActivate && selection?.anchor) {
                event.preventDefault()
                editView.onActivate(selection.anchor.row, selection.anchor.col)
                return
              }
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && editView?.onCommitShortcut) {
                event.preventDefault()
                editView.onCommitShortcut()
              }
            },
          },
            h('table', { className: 'dbw-grid', 'aria-label': t('gridLabel') }, header, bodyRows.length > 0 ? h('tbody', null, bodyRows) : null)),
          grid.rows.length === 0 && syntheticCount === 0 ? h('div', { className: 'dbw-grid-foot' }, emptyText) : null)
        : h('div', { className: 'dbw-empty-result' },
          h('span', { className: 'dbw-empty-art' }, h(WorkbenchGlyph, { size: 44 })),
          h('strong', null, emptyText))
      return h(Fragment, null,
        notes.length > 0 ? h('div', { className: 'dbw-result-notes', role: 'status' }, notes.map((note, index) => h('div', { key: index, className: 'dbw-note-warn' }, note))) : null,
        h('div', { className: 'dbw-result-body', 'aria-busy': 'false' }, content))
    }

    function ResultPane({ t, bottom, connection, copyState, onRetryTable, onPrevPage, onNextPage, onCopy, onExport, resultToolbar, gridSelection, onSelectCell, onSelectRow, onSortColumn, sortDirectionFor, onCopySelected, editView, tableLocked = false }) {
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
      const resultColumns = status === 'success' && result && Array.isArray(result.columns) ? result.columns : []
      const resultRows = status === 'success' && result && Array.isArray(result.rows) ? result.rows : []
      const hasResultColumns = resultColumns.length > 0
      const writeOnly = status === 'success' && Boolean(result) && !hasResultColumns
        && (result.hasResultSet === false || typeof result.affectedRows === 'number')
      const dmlCommand = /^(?:INSERT|UPDATE|DELETE|REPLACE|MERGE|CALL)$/i.test(String(result?.command || '').trim())
      if (status === 'success' && result) {
        if (hasResultColumns) {
          stats.push(h('span', { key: 'rows', className: 'dbw-result-stat' }, t('resultStatsRows', { count: resultRows.length })))
          stats.push(h('span', { key: 'cols', className: 'dbw-result-stat' }, t('resultStatsColumns', { count: resultColumns.length })))
          stats.push(h('span', { key: 'nulls', className: 'dbw-result-stat' }, t('resultStatsNulls', { count: countNulls(resultRows) })))
        }
        if (!writeOnly && result.command) stats.push(h('span', { key: 'command', className: 'dbw-result-stat' }, t('resultCommand', { command: result.command })))
        if (!writeOnly && typeof result.affectedRows === 'number' && result.affectedRows > 0) {
          stats.push(h('span', { key: 'affected', className: 'dbw-result-stat' }, t('resultAffectedRows', { count: result.affectedRows })))
        }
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
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', disabled: offset <= 0 || status === 'loading' || tableLocked,
            onClick: onPrevPage,
          }, t('pagerPrev')),
          h('span', { className: 'dbw-pager-info' }, range),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', disabled: !result.hasMore || result.rowCount <= 0 || status === 'loading' || tableLocked,
            onClick: onNextPage,
          }, t('pagerNext'))))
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
        body = writeOnly
          ? h('div', { className: 'dbw-write-result', role: 'status' },
            h('span', { className: 'dbw-write-icon' }, h(Icon, { name: 'check', size: 20 })),
            h('strong', null, t('writeSuccessTitle', { command: result.command || 'SQL' })),
            dmlCommand || result.affectedRows > 0
              ? h('div', { className: 'dbw-write-count' }, t('resultAffectedRows', { count: result.affectedRows ?? 0 }))
              : null,
            result.insertId !== undefined && result.insertId !== null && String(result.insertId) !== '0'
              ? h('div', { className: 'dbw-hint' }, t('resultInsertId', { id: String(result.insertId) }))
              : null,
            typeof result.resultSetCount === 'number' && result.resultSetCount > 1
              ? h('div', { className: 'dbw-hint' }, t('resultResultSets', { count: result.resultSetCount }))
              : null,
            h('div', { className: 'dbw-hint' }, t('writeSuccessHint')))
          : h(ResultGrid, { t, result, selection: gridSelection, onSelectCell, onSelectRow, onSortColumn, sortDirectionFor, onCopySelected, editView })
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
        resultToolbar || null,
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
    function metadataCacheMatchesScope(cacheKey, connId, { database = null, schema = null, table = null } = {}) {
      if (!database && !schema && !table) return isConnectionMetaKey(cacheKey, connId)
      if (cacheKey === databasesKey(connId)) return false
      if (cacheKey.startsWith(META_SCHEMAS + connId + '\u0000')) {
        if (schema || table) return false
        return cacheKey === schemasKey(connId, database)
      }
      if (cacheKey.startsWith(META_OBJECTS + connId + '\u0000')) {
        if (table) return false
        const [owner, db, sc] = cacheKey.slice(META_OBJECTS.length).split('\u0000')
        return owner === connId && (!database || db === database) && (!schema || sc === schema)
      }
      if (cacheKey.startsWith(META_COLUMNS + connId + '\u0000')) {
        const [owner, db, sc, name] = cacheKey.slice(META_COLUMNS.length).split('\u0000')
        return owner === connId && (!database || db === database) && (!schema || sc === schema) && (!table || name === table)
      }
      return false
    }
    function invalidateMetadataScopeShared(connId, scope = {}) {
      for (const key of [...sharedControllers.keys()]) {
        if (!key.startsWith('meta:')) continue
        if (metadataCacheMatchesScope(key.slice(5), connId, scope)) cancelRequestShared(key)
      }
      const latest = getSnapshot()
      const metadata = {}
      let removed = 0
      for (const [cacheKey, value] of Object.entries(latest.metadata)) {
        if (metadataCacheMatchesScope(cacheKey, connId, scope)) removed += 1
        else metadata[cacheKey] = value
      }
      if (removed > 0) patch({ metadata })
      return removed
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
      if (cacheKey.startsWith(META_OBJECTS)) return (Array.isArray(data?.tables) ? data.tables : []).map((item) => ({
        name: item.name,
        type: item.type === 'view' ? 'view' : item.type === 'materialized_view' ? 'materialized_view' : item.type === 'foreign_table' ? 'foreign_table' : 'table',
      })).filter((item) => typeof item.name === 'string')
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
            ...(cacheKey.startsWith(META_OBJECTS) ? {
              routines: (Array.isArray(data?.routines) ? data.routines : []).filter((item) => item && typeof item.name === 'string' && (item.type === 'function' || item.type === 'procedure')),
              routinesTruncated: Boolean(data?.routinesTruncated),
            } : {}),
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
            credentialStorage: typeof data?.credentialStorage === 'string' ? data.credentialStorage : current.credentialStorage,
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
      const consolesByConn = { ...(latest.consolesByConn || {}) }
      const activeConsoleByConn = { ...(latest.activeConsoleByConn || {}) }
      const noticesByConn = { ...(latest.noticesByConn || {}) }
      delete noticesByConn[connId]
      if (dropDraft) {
        delete sqlDrafts[connId]
        delete consolesByConn[connId]
        delete activeConsoleByConn[connId]
      }
      const selectedDatabaseByConn = { ...latest.selectedDatabaseByConn }
      const selectedSchemaByConn = { ...latest.selectedSchemaByConn }
      delete selectedDatabaseByConn[connId]
      delete selectedSchemaByConn[connId]
      const metadata = {}
      for (const [cacheKey, value] of Object.entries(latest.metadata)) {
        if (!isConnectionMetaKey(cacheKey, connId)) metadata[cacheKey] = value
      }
      const expandedKeys = new Set([...latest.expandedKeys].filter((key) => !String(key).startsWith(connId + '\u0000')))
      const tableEdits = latest.tableEdits || {}
      if (dropDraft) {
        const remainingEdits = {}
        for (const [key, value] of Object.entries(tableEdits)) {
          if (key.split('\u0000')[1] !== connId) remainingEdits[key] = value
        }
        patch({ tableEdits: remainingEdits })
      }
      patch({
        catalogs,
        catalogOrder: (latest.catalogOrder || []).filter((id) => id !== connId),
        bottomByConn: bottoms,
        bottomOrder: (latest.bottomOrder || []).filter((id) => id !== connId),
        sqlDrafts,
        consolesByConn,
        activeConsoleByConn,
        noticesByConn,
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
        expandedGroups, onToggleGroup,
        onRetryConnections, onAdd, onToggleRoot, onToggleKey, onRetryCatalog, onRetryMeta,
        onSelectDatabase, onSelectSchema, onOpenTable, onOpenRoutine, onContextMenu,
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
          return [h('div', { key: loadingKey + '-idle', className: 'dbw-tree-status', role: 'status' },
            h('span', null, t('catalogIdle')),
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

      const renderObjectGroups = (connection, dbName, schemaName, objEntry, rowPad, colPad) => {
        const out = []
        if (!objEntry || objEntry.status !== 'ready') return out
        const all = Array.isArray(objEntry.items) ? objEntry.items : []
        const tables = all.filter((item) => item.type === 'table' || item.type === 'foreign_table')
        const views = all.filter((item) => item.type === 'view' || item.type === 'materialized_view')
        const routines = Array.isArray(objEntry.routines) ? objEntry.routines : []
        const pushGroup = (groupKey, label, items, renderItem) => {
          if (items.length === 0) return
          const stateKey = connection.id + '\u0000' + dbName + '\u0000' + schemaName + '\u0000' + groupKey
          const groupExpanded = Boolean(expandedGroups?.[stateKey])
          out.push(h('button', {
            key: 'group-' + groupKey + '-' + connection.id + '\u0000' + dbName + '\u0000' + schemaName,
            type: 'button', className: 'dbw-tree-folder', style: { paddingLeft: String(rowPad + 4) + 'px' },
            'aria-expanded': groupExpanded, 'aria-label': t(groupExpanded ? 'collapseGroup' : 'expandGroup', { label }),
            'data-dbw-group': stateKey, 'data-dbw-group-kind': groupKey,
            onClick: () => onToggleGroup(stateKey),
          }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (groupExpanded ? ' dbw-open' : '') }),
          h(Icon, { name: 'folder', size: 14, className: 'dbw-folder-icon' }),
          h('span', { className: 'dbw-tree-folder-label' }, label),
          h('span', { className: 'dbw-tree-folder-count' }, String(items.length))))
          if (!groupExpanded) return
          for (const item of items) renderItem(item)
        }
        const renderTable = (table) => {
          const tableKey = connection.id + '\u0000dbtable\u0000' + dbName + '\u0000' + schemaName + '\u0000' + table.name
          const columnsExpanded = expandedKeys.has(tableKey)
          const tableActive = Boolean(activeTable && activeTable.connId === connection.id && activeTable.database === dbName && activeTable.schema === schemaName && activeTable.table === table.name)
          const isView = table.type === 'view' || table.type === 'materialized_view'
          out.push(h('div', {
            key: 'dbtable-row-' + connection.id + '\u0000' + dbName + '\u0000' + schemaName + '\u0000' + table.type + '\u0000' + table.name,
            className: 'dbw-tree-row dbw-tree-object' + (tableActive ? ' dbw-tree-active' : ''), style: { paddingLeft: String(rowPad + 12) + 'px' },
            'data-dbw-object-type': table.type,
            onContextMenu: (event) => onContextMenu(event, { kind: 'table', connection, database: dbName, schema: schemaName, table }),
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
          h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: isView ? 'view' : 'table', size: 13 })),
          h('span', { className: 'dbw-tree-label' }, table.name),
          table.type === 'materialized_view' ? h('span', { className: 'dbw-kind-pill' }, t('objectMaterializedView')) : null,
          table.type === 'foreign_table' ? h('span', { className: 'dbw-kind-pill' }, t('objectForeignTable')) : null)))
          if (!columnsExpanded) return
          const colEntry = metadata[columnsKey(connection.id, dbName, schemaName, table.name)]
          const colStates = renderMetaState(colEntry, {
            loadingKey: 'columnsLoading', failedKey: 'columnsFailed', emptyKey: 'db-col-empty-' + tableKey, emptyText: 'columnsEmpty',
            retry: () => onRetryMeta(connection, 'columns', dbName, schemaName, table.name), allowEmpty: true,
          })
          out.push(...colStates.map((node, index) => node ? Object.assign({}, node, { key: (node.key || 'meta') + '-' + tableKey + '-' + index, props: { ...node.props, style: { ...(node.props.style || {}), paddingLeft: String(colPad + 12) + 'px' } } }) : null))
          if (colEntry?.status === 'ready') out.push(...renderColumnNodes(tableKey, colEntry.items, rowPad + 12))
        }
        pushGroup('tables', t('groupTables'), tables, renderTable)
        pushGroup('views', t('groupViews'), views, renderTable)
        pushGroup('routines', t('groupRoutines'), routines, (routine) => {
          const identity = String(routine.identity || routine.signature || routine.name)
          const typeKey = routine.type === 'procedure' ? 'objectProcedure' : 'objectFunction'
          out.push(h('div', {
            key: 'dbroutine-row-' + connection.id + '\u0000' + dbName + '\u0000' + schemaName + '\u0000' + routine.type + '\u0000' + identity,
            className: 'dbw-tree-row dbw-tree-routine', style: { paddingLeft: String(rowPad + 12) + 'px' }, 'data-dbw-object-type': routine.type,
            onContextMenu: (event) => onContextMenu(event, { kind: 'routine', connection, database: dbName, schema: schemaName, routine }),
          },
          h('span', { className: 'dbw-tree-icon' }, h(Icon, { name: 'code', size: 13 })),
          h('button', {
            type: 'button', className: 'dbw-tree-main dbw-tree-routine-main',
            'aria-label': t('actionViewDdl') + ': ' + (routine.signature || routine.name), title: (routine.signature || routine.name) + (routine.returnType ? ' → ' + routine.returnType : ''),
            onClick: () => onOpenRoutine(connection, dbName, schemaName, routine),
          }, h('span', { className: 'dbw-tree-label' }, routine.signature || routine.name),
          h('span', { className: 'dbw-kind-pill' }, t(typeKey)))))
        })
        return out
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
          onContextMenu: (event) => onContextMenu(event, { kind: 'connection', connection }),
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
            const sqliteGroups = [
              { groupKey: 'tables', label: t('groupTables'), items: schema.tables.filter((table) => table.type !== 'view') },
              { groupKey: 'views', label: t('groupViews'), items: schema.tables.filter((table) => table.type === 'view') },
            ]
            for (const group of sqliteGroups) {
              if (group.items.length === 0) continue
              const groupStateKey = connection.id + '\u0000main\u0000' + schema.name + '\u0000' + group.groupKey
              const groupExpanded = Boolean(expandedGroups?.[groupStateKey])
              nodes.push(h('button', {
                key: 'sqlite-group-' + connection.id + '-' + schema.name + '-' + group.groupKey, type: 'button',
                className: 'dbw-tree-folder', style: { paddingLeft: '32px' }, 'aria-expanded': groupExpanded,
                'aria-label': t(groupExpanded ? 'collapseGroup' : 'expandGroup', { label: group.label }),
                'data-dbw-group': groupStateKey, 'data-dbw-group-kind': group.groupKey,
                onClick: () => onToggleGroup(groupStateKey),
              }, h(Icon, { name: 'chevron', size: 12, className: 'dbw-tree-chevron' + (groupExpanded ? ' dbw-open' : '') }),
              h(Icon, { name: 'folder', size: 14, className: 'dbw-folder-icon' }),
              h('span', { className: 'dbw-tree-folder-label' }, group.label),
              h('span', { className: 'dbw-tree-folder-count' }, String(group.items.length))))
              if (!groupExpanded) continue
              for (const table of group.items) {
              const tableKey = connection.id + '\u0000table\u0000' + schema.name + '\u0000' + table.name
              const columnsExpanded = expandedKeys.has(tableKey)
              const tableActive = Boolean(activeTable && activeTable.connId === connection.id && activeTable.schema === schema.name && activeTable.table === table.name)
              nodes.push(h('div', {
                key: 'table-row-' + tableKey, className: 'dbw-tree-row' + (tableActive ? ' dbw-tree-active' : ''), style: { paddingLeft: '44px' },
                onContextMenu: (event) => onContextMenu(event, { kind: 'table', connection, database: null, schema: schema.name, table }),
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
              if (columnsExpanded) nodes.push(...renderColumnNodes(tableKey, table.columns, 43))
              }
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
            onContextMenu: (event) => onContextMenu(event, { kind: 'database', connection, database: dbName }),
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
            nodes.push(...renderObjectGroups(connection, dbName, dbName, objEntry, 32, 70))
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
                onContextMenu: (event) => onContextMenu(event, { kind: 'schema', connection, database: dbName, schema: schemaName }),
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
              nodes.push(...renderObjectGroups(connection, dbName, schemaName, objEntry, 45, 84))
            }
          }
        }
      }
      return h('div', { className: 'dbw-tree-scroll', role: 'navigation', 'aria-label': t('treeLabel') }, h('div', { className: 'dbw-tree' }, nodes))
    }

    function tableViewKeyFor(connId, database, schema, table) {
      return [connId || '', database || '', schema || '', table || ''].join('\u0000')
    }

    function tableEditKeyFor(workspaceId, connId, database, schema, table) {
      return [workspaceId || '', connId || '', database || '', schema || '', table || ''].join('\u0000')
    }

    const EDIT_REASON_KEYS = Object.freeze({
      EDIT_VIEW_READ_ONLY: 'editViewReadOnly',
      EDIT_NOT_BASE_TABLE: 'editNotBaseTable',
      EDIT_NON_TRANSACTIONAL: 'editNonTransactional',
      EDIT_METADATA_UNAVAILABLE: 'editMetadataUnavailable',
      EDIT_METADATA_TRUNCATED: 'editTooWide',
      EDIT_TOO_WIDE: 'editTooWide',
      EDIT_NO_PRIMARY_KEY: 'editNoPrimaryKey',
      EDIT_UNSUPPORTED: 'editUnsupported',
    })

    function editStatsForConnection(snapshot, workspaceId, connId) {
      const prefix = [workspaceId || '', connId || ''].join('\u0000') + '\u0000'
      let pending = 0
      let running = 0
      for (const [key, edit] of Object.entries(snapshot?.tableEdits || {})) if (key.startsWith(prefix)) pending += pendingSummary(edit).pending
      for (const key of Object.keys(snapshot?.tableRuns || {})) if (key.startsWith(prefix)) running++
      return { pending, running }
    }

    function emptyTableView() {
      return { where: '', orderBy: '', hiddenColumns: [], columnSearch: '', includeGenerated: true }
    }

    function tableColumnsFor(connection, database, schema, table) {
      if (!connection || !table) return []
      if (connection.kind === 'sqlite') {
        const data = getSnapshot().catalogs[connection.id]?.data
        const schemas = Array.isArray(data?.schemas) ? data.schemas : []
        const owner = schemas.find((entry) => entry.name === schema) || schemas[0]
        const found = owner && Array.isArray(owner.tables) ? owner.tables.find((entry) => entry.name === table) : null
        return Array.isArray(found?.columns) ? found.columns.filter((column) => column && typeof column.name === 'string') : []
      }
      const entry = getSnapshot().metadata[columnsKey(connection.id, database, schema, table)]
      return entry?.status === 'ready' && Array.isArray(entry.items) ? entry.items.filter((column) => column && typeof column.name === 'string') : []
    }

    function ObjectContextMenu({ t, menu, onClose }) {
      const ref = useRef(null)
      const [placement, setPlacement] = useState({ left: menu?.x || 8, top: menu?.y || 8 })
      useEffect(() => {
        const element = ref.current
        if (!element) return undefined
        const place = () => {
          const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280
          const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800
          const rect = element.getBoundingClientRect()
          const height = Math.min(rect.height, viewportH - 12)
          const width = Math.min(rect.width, viewportW - 12)
          // Measure the actual rendered menu (including wrapped labels) after
          // CSS max-height. Clamp against usable viewport height so a menu
          // opened near the bottom edge flips upward rather than leaving only
          // a sliver visible; the element scrolls if it cannot fit anywhere.
          setPlacement({
            left: Math.max(6, Math.min(menu.x, viewportW - width - 6)),
            top: Math.max(6, Math.min(menu.y, viewportH - height - 6)),
          })
        }
        place()
        window.addEventListener('resize', place)
        return () => window.removeEventListener('resize', place)
      }, [menu])
      useEffect(() => {
        const first = ref.current?.querySelector('button')
        if (first && typeof first.focus === 'function') first.focus()
        const onPointer = (event) => { if (!ref.current || !ref.current.contains(event.target)) onClose() }
        const onDismiss = () => onClose()
        document.addEventListener('mousedown', onPointer, true)
        window.addEventListener('resize', onDismiss)
        window.addEventListener('blur', onDismiss)
        return () => {
          document.removeEventListener('mousedown', onPointer, true)
          window.removeEventListener('resize', onDismiss)
          window.removeEventListener('blur', onDismiss)
        }
      }, [menu])
      if (!menu) return null
      function onKeyDown(event) {
        if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const buttons = [...(ref.current?.querySelectorAll('button:not(:disabled)') || [])]
        if (buttons.length === 0) return
        const current = buttons.indexOf(document.activeElement)
        let next = current
        if (event.key === 'ArrowDown') next = (current + 1) % buttons.length
        else if (event.key === 'ArrowUp') next = (current - 1 + buttons.length) % buttons.length
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = buttons.length - 1
        buttons[next].focus()
      }
      return h('div', {
        className: 'dbw-menu-layer', onMouseDown: (event) => { if (event.target === event.currentTarget) onClose() },
      }, h('div', {
        ref, className: 'dbw-context-menu', role: 'menu', 'aria-label': t('contextMenuLabel'),
        style: { left: placement.left + 'px', top: placement.top + 'px' }, onKeyDown,
      }, menu.items.filter(Boolean).map((item, index) => h('button', {
        key: String(item.id || index), type: 'button', role: 'menuitem', className: 'dbw-context-item' + (item.danger ? ' dbw-danger' : ''),
        'data-dbw-action': item.id, onClick: () => { onClose(); item.onSelect() },
      }, h('span', { className: 'dbw-context-label' }, item.label)))))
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
      const [contextMenu, setContextMenu] = useState(null)
      const [ddlDialog, setDdlDialog] = useState(null)
      const [ddlCopyState, setDdlCopyState] = useState(null)
      const [gridSelection, setGridSelection] = useState(null)
      const [columnsManagerOpen, setColumnsManagerOpen] = useState(false)
      const [extractorOpen, setExtractorOpen] = useState(false)
      const [extractorFormat, setExtractorFormat] = useState('csv')
      const [extractorHeader, setExtractorHeader] = useState(true)
      const [extractorState, setExtractorState] = useState(null)
      const [transferDialog, setTransferDialog] = useState(null)
      const [cellEditor, setCellEditor] = useState(null)
      const [editNotice, setEditNotice] = useState(null)
      const [insertHiddenOpen, setInsertHiddenOpen] = useState(false)
      const tableFilterListId = useId()
      const editorRef = useRef(null)
      const editorHostRef = useRef(null)
      const fileInputRef = useRef(null)
      const ddlSeqRef = useRef(0)
      const gridResultSeqRef = useRef(0)
      const transferAbortRef = useRef(null)
      const insertSeqRef = useRef(0)
      const pendingFileContextRef = useRef(null)

      const workspaceId = state.workspaceId
      const selectedId = workspaceId ? state.selectedByWorkspace[workspaceId] || null : null
      const connectionState = workspaceId
        ? state.connectionsByWorkspace[workspaceId] || { status: 'idle', items: [], error: null }
        : { status: 'idle', items: [], error: null }
      const connections = Array.isArray(connectionState.items) ? connectionState.items : []
      const activeConnection = connections.find((connection) => connection.id === selectedId) || null
      const activeBottom = activeConnection ? state.bottomByConn[selectedId] || null : null
      const activeTable = activeBottom?.source === 'table' && activeBottom?.meta ? { connId: selectedId, ...activeBottom.meta } : null
      const activeTableViewKey = activeTable ? tableViewKeyFor(selectedId, activeTable.database, activeTable.schema, activeTable.table) : null
      const activeTableView = activeTableViewKey ? { ...emptyTableView(), ...(state.tableViews?.[activeTableViewKey] || {}) } : emptyTableView()
      const activeTableColumns = activeTable ? tableColumnsFor(activeConnection, activeTable.database, activeTable.schema, activeTable.table) : []
      const activeTableIsView = ['view', 'materialized_view', 'foreign_table'].includes(activeTable?.tableType)
      const activeEditKey = activeTable && workspaceId ? tableEditKeyFor(workspaceId, selectedId, activeTable.database, activeTable.schema, activeTable.table) : null
      const activeTableEdit = activeEditKey ? state.tableEdits?.[activeEditKey] || emptyTableEdit() : emptyTableEdit()
      const tableCommitRunning = Boolean(activeEditKey && state.tableRuns?.[activeEditKey])
      const editMeta = activeBottom?.source === 'table' && activeBottom?.status === 'success' ? activeBottom.result?.edit || null : null
      const editColumns = Array.isArray(editMeta?.columns) ? editMeta.columns : []
      const editKind = activeConnection?.kind || 'mysql'
      const totalEditPending = totalPendingWorkspace(state.tableEdits)
      const activeCatalog = selectedId ? state.catalogs[selectedId] || null : null
      const storedConsoles = activeConnection ? (state.consolesByConn || {})[selectedId] || null : null
      const consoleTabs = activeConnection
        ? storedConsoles || [{ id: 'default', title: t('consoleDefaultTitle'), draft: state.sqlDrafts[selectedId] || '' }]
        : []
      const activeConsoleId = activeConnection
        ? storedConsoles ? (state.activeConsoleByConn || {})[selectedId] || storedConsoles[0]?.id || 'default' : 'default'
        : null
      const draft = activeConnection ? state.sqlDrafts[selectedId] || '' : ''
      const running = activeBottom?.status === 'loading'
      const hasSelection = Boolean(
        activeConnection && selection.connId === selectedId && selection.end > selection.start
        && selection.start >= 0 && selection.end <= draft.length && draft.slice(selection.start, selection.end).length > 0,
      )
      const runnable = Boolean(activeConnection && !running && draft.trim().length > 0)
      const editorKey = activeConnection && workspaceId ? workspaceId + '\u0000' + activeConnection.id + '\u0000' + activeConsoleId : null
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
      useEffect(() => { setContextMenu(null) }, [workspaceId, selectedId])
      const gridResultKey = activeBottom
        ? [selectedId || '', activeBottom.source || '', activeBottom.meta?.database || '', activeBottom.meta?.schema || '', activeBottom.meta?.table || activeBottom.sqlExecuted || '', activeBottom.status === 'loading' ? 'loading' : 'settled', activeBottom.resultId || ''].join('\u0000')
        : null
      const objectContextKey = [workspaceId || '', selectedId || '', activeBottom?.source || '', activeBottom?.meta?.database || '', activeBottom?.meta?.schema || '', activeBottom?.meta?.table || ''].join('\u0000')
      useEffect(() => {
        setGridSelection(null)
        setExtractorState(null)
        setCellEditor(null)
      }, [gridResultKey])
      useEffect(() => {
        setColumnsManagerOpen(false)
        setExtractorOpen(false)
        setExtractorState(null)
        setEditNotice(null)
        setCellEditor(null)
        setInsertHiddenOpen(false)
      }, [objectContextKey])
      useEffect(() => () => { try { transferAbortRef.current?.abort() } catch {} }, [])
      const hasInMemoryEdits = totalEditPending > 0
      useEffect(() => {
        if (!hasInMemoryEdits) return undefined
        const warn = (event) => { event.preventDefault(); event.returnValue = ''; return '' }
        window.addEventListener('beforeunload', warn)
        return () => window.removeEventListener('beforeunload', warn)
      }, [hasInMemoryEdits])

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
            patch((current) => {
              const next = { ...current, sqlDrafts: { ...current.sqlDrafts, [connId]: value } }
              const tabs = current.consolesByConn?.[connId]
              if (Array.isArray(tabs)) {
                const active = current.activeConsoleByConn?.[connId] || tabs[0]?.id
                next.consolesByConn = {
                  ...current.consolesByConn,
                  [connId]: tabs.map((tab) => tab.id === active ? { ...tab, draft: value } : tab),
                }
              }
              return next
            })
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

      async function loadTable(connId, wsId, database, schemaName, tableName, tableType, offset, limit, trail, viewOverride) {
        if (getSnapshot().workspaceId !== wsId) return
        const connection = (getSnapshot().connectionsByWorkspace[wsId]?.items || []).find((entry) => entry.id === connId)
        if (!connection) return
        const viewKey = tableViewKeyFor(connId, database, schemaName, tableName)
        const view = viewOverride || getSnapshot().tableViews?.[viewKey] || { where: '', orderBy: '', hiddenColumns: [] }
        const where = typeof view.where === 'string' ? view.where.trim() : ''
        const orderBy = typeof view.orderBy === 'string' ? view.orderBy.trim() : ''
        const hidden = new Set((Array.isArray(view.hiddenColumns) ? view.hiddenColumns : []).filter((name) => typeof name === 'string'))
        const viewState = { ...emptyTableView(), ...view, where, orderBy, hiddenColumns: [...hidden] }
        const previous = getSnapshot().bottomByConn[connId]
        const stable = previous && previous.status === 'loading' ? stripTransientShared(previous._stable) : stripTransientShared(previous)
        const token = beginRequestShared('bottom:' + connId)
        setCopyState(null)
        patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connId]: null } }))
        const meta = { database: connection.kind === 'sqlite' ? null : (database || null), schema: schemaName, table: tableName, tableType, query: { where, orderBy, columns: null }, viewState }
        const page = { offset, limit, trail: Array.isArray(trail) ? trail : [] }
        setBottomShared(connId, { source: 'table', status: 'loading', result: null, error: null, meta, page, _stable: stable })
        try {
          let knownColumns = tableColumnsFor(connection, database, schemaName, tableName)
          if (knownColumns.length === 0 && connection.kind !== 'sqlite') {
            const columnEntry = await ensureColumnsShared(wsId, connId, database, schemaName, tableName).catch(() => null)
            if (!isLatestShared(token)) return
            knownColumns = Array.isArray(columnEntry?.items) ? columnEntry.items : tableColumnsFor(connection, database, schemaName, tableName)
            if (knownColumns.length === 0 && hidden.size > 0) throw { code: 'COLUMN_METADATA_UNAVAILABLE', message: 'Column metadata is unavailable.' }
          }
          if (knownColumns.length > 0) {
            const hiddenEffective = new Set(hidden)
            if (view.includeGenerated !== true) {
              for (const column of knownColumns) if (column.generated === true) hiddenEffective.add(column.name)
            }
            const projected = knownColumns.map((column) => column.name).filter((name) => !hiddenEffective.has(name))
            if (projected.length === 0) throw { code: 'INVALID_IDENTIFIER', message: 'At least one visible column is required.' }
            meta.query.columns = projected
          }
          const body = { action: 'tableData', workspaceId: wsId, connectionId: connId, schema: schemaName, table: tableName, limit, offset }
          if (connection.kind !== 'sqlite' && database) body.database = database
          if (where) body.where = where
          if (orderBy) body.orderBy = orderBy
          if (Array.isArray(meta.query.columns)) body.columns = meta.query.columns
          const data = await apiRequest(body, token.controller.signal)
          if (!isLatestShared(token)) return
          const latest = getSnapshot()
          if (latest.workspaceId !== wsId) return
          setBottomShared(connId, { source: 'table', status: 'success', result: data, error: null, meta, page, resultId: ++gridResultSeqRef.current })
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
        patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connId]: null } }))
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
          setBottomShared(connId, { source: 'query', status: 'success', sqlExecuted: sql, meta, result: data, error: null, resultId: ++gridResultSeqRef.current })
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
        const tabs = latest.consolesByConn?.[connId]
        const activeTab = Array.isArray(tabs) ? tabs.find((tab) => tab.id === (latest.activeConsoleByConn?.[connId] || tabs[0]?.id)) : null
        const database = connection.kind === 'sqlite' ? null : activeTab ? activeTab.database || null : latest.selectedDatabaseByConn[connId] || null
        const schema = connection.kind === 'postgres' ? activeTab ? activeTab.schema || 'public' : latest.selectedSchemaByConn[connId] || 'public' : null
        void runQuery(wsId, connId, text, database, schema)
      }

      function cancelExecution() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        if (!wsId || !connId) return
        const bottom = latest.bottomByConn[connId]
        if (!bottom || bottom.status !== 'loading' || bottom.source !== 'query') return
        if (cancelRequestShared('bottom:' + connId)) {
          patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connId]: { kind: 'warn', text: t('cancelPossiblyCommitted') } } }))
        }
      }

      function retryTable() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        if (!wsId || !connId || !bottom?.meta || !bottom?.page) return
        void loadTable(connId, wsId, bottom.meta.database || null, bottom.meta.schema, bottom.meta.table, bottom.meta.tableType, bottom.page.offset, bottom.page.limit, bottom.page.trail || [], bottom.meta.viewState)
      }

      function moveTablePage(direction) {
        if (tableCommitRunning) return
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
        void loadTable(connId, wsId, bottom.meta.database || null, bottom.meta.schema, bottom.meta.table, bottom.meta.tableType, nextOffset, limit, nextTrail, bottom.meta.viewState)
      }

      function updateTableViewDraft(patchValue) {
        const latest = getSnapshot()
        const connId = latest.workspaceId ? latest.selectedByWorkspace[latest.workspaceId] : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        if (!connId || bottom?.source !== 'table' || !bottom.meta) return
        const key = tableViewKeyFor(connId, bottom.meta.database, bottom.meta.schema, bottom.meta.table)
        const current = { ...emptyTableView(), ...(latest.tableViews?.[key] || {}) }
        patch((stateNow) => ({
          tableViews: { ...(stateNow.tableViews || {}), [key]: { ...current, ...(stateNow.tableViews?.[key] || {}), ...patchValue } },
        }))
      }

      function applyTableView(viewValue, { offset = 0, limit = null, trail = [] } = {}) {
        if (tableCommitRunning) return
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        if (!wsId || !connId || bottom?.source !== 'table' || !bottom.meta) return
        const meta = bottom.meta
        const nextView = { ...emptyTableView(), ...viewValue }
        if (!isSafeTableView(nextView)) return
        const key = tableViewKeyFor(connId, meta.database, meta.schema, meta.table)
        patch((current) => ({ tableViews: { ...(current.tableViews || {}), [key]: nextView } }))
        void loadTable(connId, wsId, meta.database || null, meta.schema, meta.table, meta.tableType, offset, limit || bottom.page?.limit || DEFAULT_PAGE_SIZE, trail, nextView)
      }

      function isSafeTableView(viewValue) {
        if (!viewValue || typeof viewValue !== 'object') return false
        const hidden = Array.isArray(viewValue.hiddenColumns) ? viewValue.hiddenColumns : []
        if (hidden.length > 0 && activeTableColumns.length > 0) {
          const hiddenSet = new Set(hidden)
          if (viewValue.includeGenerated !== true) for (const column of activeTableColumns) if (column.generated === true) hiddenSet.add(column.name)
          const visible = activeTableColumns.filter((column) => !hiddenSet.has(column.name))
          if (visible.length === 0) return false
        }
        return true
      }

      function resetTableView() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        if (!connId || bottom?.source !== 'table' || !bottom.meta) return
        const key = tableViewKeyFor(connId, bottom.meta.database, bottom.meta.schema, bottom.meta.table)
        const current = { ...emptyTableView(), ...(latest.tableViews?.[key] || {}) }
        const next = { ...current, where: '', orderBy: '' }
        setCopyState(null)
        applyTableView(next)
      }

      function tableSelectionInfo() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        if (!connId || bottom?.source !== 'table' || bottom.status !== 'success' || !bottom.result || !gridSelection?.anchor) return null
        const result = bottom.result
        const row = gridSelection.anchor.row
        const col = gridSelection.anchor.col
        if (!Array.isArray(result.rows?.[row]) || !result.columns?.[col]) return null
        return { connId, bottom, result, row, col, name: result.columns[col].name, value: result.rows[row][col] }
      }

      function cellLossy(result, row, col) {
        const value = result.rows?.[row]?.[col]
        if (value === null || value === undefined) return false
        const tag = cellKindAt(result, row, col)
        if (typeof tag === 'string' && tag.length > 0) return tag === 'a' || tag === 't' || tag === 'x' || tag === 'j'
        if (typeof value === 'string') {
          if (/^0x[0-9a-f]+(?:…)? \[BLOB \d+ bytes\]$/.test(value)) return true
          if (result.truncatedCells > 0 && value.endsWith('…')) return true
        }
        return false
      }

      function sqlStringLiteral(value, kind) {
        const text = String(value)
        const hex = () => {
          const bytes = new TextEncoder().encode(text)
          let out = ''
          for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
          return out
        }
        if (kind === 'mysql') {
          // Plain quotes are mode-independent; use a UTF-8 hex introducer for
          // backslashes/control characters so sql_mode NO_BACKSLASH_ESCAPES
          // cannot change the value.
          if (/[\\\u0000-\u001f\u007f]/.test(text)) return "CONVERT(X'" + hex() + "' USING utf8mb4)"
          return "'" + text.replace(/'/g, "''") + "'"
        }
        if (text.includes('\0')) {
          if (kind === 'sqlite') return "CAST(X'" + hex() + "' AS TEXT)"
          throw { code: 'EXTRACT_LOSSY', message: 'PostgreSQL text cannot contain NUL.' }
        }
        return "'" + text.replace(/'/g, "''") + "'"
      }

      function sqlCellLiteral(result, row, col, kind) {
        const value = result.rows?.[row]?.[col]
        const tag = cellKindAt(result, row, col)
        if (value === null || value === undefined) return 'NULL'
        if (tag === 'b') {
          if (!/^[+-]?\d+$/.test(String(value))) throw { code: 'EXTRACT_LOSSY', message: 'Big integer value is not exact.' }
          return String(value)
        }
        if (typeof value === 'bigint') return value.toString()
        if (typeof value === 'number') return Number.isFinite(value) ? String(value) : sqlStringLiteral(value, kind)
        if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
        if (tag === 'a' || tag === 't' || tag === 'x' || tag === 'j') throw { code: 'EXTRACT_LOSSY', message: 'Cell is lossy.' }
        return sqlStringLiteral(value, kind)
      }

      function appendWhereFilter() {
        const info = tableSelectionInfo()
        if (!info || !activeConnection) return
        if (cellLossy(info.result, info.row, info.col)) {
          setCopyState({ ok: false, text: t('selectedCellUnavailable') })
          return
        }
        const kind = activeConnection.kind
        const ident = quoteSqlIdentifier(info.name, kind)
        let predicate
        try {
          predicate = info.value === null || info.value === undefined ? ident + ' IS NULL' : ident + ' = ' + sqlCellLiteral(info.result, info.row, info.col, kind)
        } catch (error) {
          setCopyState({ ok: false, text: error?.code === 'SQL_INVALID' ? t('error.SQL_INVALID') : t('selectedCellUnavailable') })
          return
        }
        const current = activeTableView.where.trim()
        const nextWhere = current ? '(' + current + ') AND (' + predicate + ')' : predicate
        setCopyState({ ok: true, text: t('cellFilterApplied', { column: info.name }) })
        applyTableView({ ...activeTableView, where: nextWhere })
      }

      function sortDirectionFor(columnName) {
        if (!activeConnection) return null
        const quoted = quoteSqlIdentifier(columnName, activeConnection.kind)
        const match = new RegExp('(?:^|,)\\s*' + quoted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+(ASC|DESC)\\s*(?:,|$)', 'i').exec(activeTableView.orderBy.trim())
        return match ? match[1].toUpperCase() : null
      }

      function applyHeaderSort(columnName, shiftKey) {
        if (!activeConnection) return
        const quoted = quoteSqlIdentifier(columnName, activeConnection.kind)
        const current = activeTableView.orderBy.trim()
        let nextOrder
        if (shiftKey && current) {
          const parts = current.split(/\s*,\s*/)
          const index = parts.findIndex((part) => new RegExp('^' + quoted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:\\s|$)', 'i').test(part))
          if (index < 0) nextOrder = current + ', ' + quoted + ' ASC'
          else if (/\s+ASC$/i.test(parts[index])) parts[index] = quoted + ' DESC'
          else if (/\s+DESC$/i.test(parts[index])) parts.splice(index, 1)
          else parts[index] = quoted + ' DESC'
          if (Array.isArray(parts)) nextOrder = parts.join(', ')
        } else {
          const dir = sortDirectionFor(columnName)
          nextOrder = dir === null ? quoted + ' ASC' : dir === 'ASC' ? quoted + ' DESC' : ''
        }
        applyTableView({ ...activeTableView, orderBy: nextOrder })
      }

      function toggleColumnVisibility(columnName, visible) {
        const column = activeTableColumns.find((entry) => entry.name === columnName)
        let nextView
        if (column?.generated === true) {
          nextView = visible
            ? { ...activeTableView, includeGenerated: true, hiddenColumns: activeTableView.hiddenColumns.filter((name) => name !== columnName) }
            : { ...activeTableView, hiddenColumns: [...new Set([...activeTableView.hiddenColumns, columnName])] }
        } else {
          nextView = { ...activeTableView, hiddenColumns: visible ? activeTableView.hiddenColumns.filter((name) => name !== columnName) : [...new Set([...activeTableView.hiddenColumns, columnName])] }
        }
        if (!isSafeTableView(nextView)) {
          setCopyState({ ok: false, text: t('columnNeedOne') })
          return
        }
        setCopyState(null)
        applyTableView(nextView)
      }

      function setFilteredColumnsVisibility(visible) {
        const query = activeTableView.columnSearch.trim().toLowerCase()
        const names = activeTableColumns.map((column) => column.name).filter((name) => !query || name.toLowerCase().includes(query))
        if (names.length === 0) return
        const hiddenSet = new Set(activeTableView.hiddenColumns)
        let includeGenerated = activeTableView.includeGenerated === true
        for (const name of names) {
          if (visible) {
            hiddenSet.delete(name)
            if (activeTableColumns.find((column) => column.name === name)?.generated === true) includeGenerated = true
          }
          else hiddenSet.add(name)
        }
        const nextView = { ...activeTableView, includeGenerated, hiddenColumns: [...hiddenSet] }
        if (!isSafeTableView(nextView)) { setCopyState({ ok: false, text: t('columnNeedOne') }); return }
        setCopyState(null)
        applyTableView(nextView)
      }

      function selectGridCell(row, col, options = {}) {
        setExtractorState(null)
        setCellEditor(null)
        const actualRows = activeBottom?.result?.rows?.length || 0
        const synthetic = row >= actualRows
        setGridSelection((previous) => {
          const extend = Boolean(options.shift || options.extend)
          if (extend && previous && previous.anchor && !synthetic && !previous.synthetic) {
            return { ...previous, mode: 'rect', focus: { row, col } }
          }
          return { mode: 'cell', anchor: { row, col }, focus: { row, col }, ...(synthetic ? { synthetic: true } : {}) }
        })
      }

      function selectGridRow(row) {
        setExtractorState(null)
        setCellEditor(null)
        const synthetic = row >= (activeBottom?.result?.rows?.length || 0)
        setGridSelection({ mode: 'row', anchor: { row, col: 0 }, focus: { row, col: Math.max(0, (activeBottom?.result?.columns?.length || 1) - 1) }, ...(synthetic ? { synthetic: true } : {}) })
      }

      function editKeyFor(wsId, connId, meta) {
        return tableEditKeyFor(wsId, connId, meta?.database || null, meta?.schema || '', meta?.table || '')
      }

      function storeTableEdit(key, nextEdit) {
        patch((current) => ({ tableEdits: { ...(current.tableEdits || {}), [key]: nextEdit } }))
      }

      function editorIntentFor(wire) {
        if (!wire) return null
        if (wire.kind === 'null') return 'null'
        if (wire.kind === 'default') return 'default'
        if (wire.kind === 'text' && wire.value === '') return 'empty'
        return null
      }

      function editReasonText(reasonKey, fallback = 'editUnsupported') {
        const key = reasonKey || fallback
        const mapped = EDIT_REASON_KEYS[key] || key
        return zh[mapped] || en[mapped] ? t(mapped) : t(fallback)
      }

      function editLockedNotice() {
        if (tableCommitRunning) return t('editSubmittingLocked')
        if (activeTableEdit.unknown) return t('editUnknownLocked')
        return null
      }

      function guardConnectionMutation(connId) {
        if (!connId) return false
        const latest = getSnapshot()
        const stats = editStatsForConnection(latest, latest.workspaceId, connId)
        let message = null
        if (stats.running > 0) message = t('editConnectionBlockedSubmitting')
        else if (stats.pending > 0) message = t('editConnectionBlockedDrafts', { count: stats.pending })
        if (!message) return false
        patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connId]: { kind: 'warn', text: message } } }))
        return true
      }

      function requestEditConnection(connection) {
        if (!connection || guardConnectionMutation(connection.id)) return
        setDialog({ mode: 'edit', connection })
      }

      function requestDeleteConnection(connection) {
        if (!connection || guardConnectionMutation(connection.id)) return
        setDeleteTarget(connection)
      }

      function beginCellEdit(rowIndex, colIndex) {
        const locked = editLockedNotice()
        if (locked) { setEditNotice({ ok: false, text: locked }); return }
        const bottom = activeBottom
        const result = bottom?.result
        if (!activeTable || !activeConnection || bottom?.status !== 'success' || !result) return
        if (!editMeta || !editMeta.supported) {
          setEditNotice({ ok: false, text: editReasonText(editMeta?.reasonCode) })
          return
        }
        const column = result.columns?.[colIndex]
        if (!column) return
        const actualRows = result.rows.length
        if (rowIndex >= actualRows) {
          const insertDraft = activeTableEdit.inserts[rowIndex - actualRows]
          if (!insertDraft) return
          const columnDef = editColumns.find((entry) => entry.name === column.name)
          if (!columnDef || columnDef.generated === true) {
            setEditNotice({ ok: false, text: t('editGeneratedColumn') })
            return
          }
          const wire = Object.hasOwn(insertDraft.values, column.name) ? insertDraft.values[column.name] : WIRE_DEFAULT
          setEditNotice(null)
          setCellEditor({
            rowRef: { kind: 'insert', id: insertDraft.id }, rowIndex, insertIndex: rowIndex - actualRows, colIndex,
            columnName: column.name, text: wireToEditorText(wire), intent: editorIntentFor(wire), originalWire: null,
          })
          return
        }
        const access = canEditExistingCell(result, rowIndex, editMeta, editColumns, column.name, editKind)
        if (!access.ok) {
          setEditNotice({ ok: false, text: editReasonText(access.reasonKey) })
          return
        }
        if (activeTableEdit.deletes?.[access.identity.token]) {
          setEditNotice({ ok: false, text: t('editPendingDelete') })
          return
        }
        const draft = activeTableEdit.updates?.[access.identity.token]
        const currentWire = draft && Object.hasOwn(draft.changes, column.name) ? draft.changes[column.name] : access.originalWire
        setEditNotice(null)
        setCellEditor({
          rowRef: { kind: 'existing', token: access.identity.token, key: access.identity.key }, rowIndex, colIndex,
          columnName: column.name, text: wireToEditorText(currentWire), intent: editorIntentFor(currentWire), originalWire: access.originalWire,
        })
      }

      function beginInsertColumnEdit(id, columnName) {
        const locked = editLockedNotice()
        if (locked) { setEditNotice({ ok: false, text: locked }); return }
        const result = activeBottom?.result
        const draft = activeTableEdit.inserts.find((entry) => entry.id === id)
        if (!result || !draft) return
        const columnDef = editColumns.find((entry) => entry.name === columnName)
        if (!columnDef || columnDef.generated === true) {
          setEditNotice({ ok: false, text: t('editGeneratedColumn') })
          return
        }
        const insertIndex = activeTableEdit.inserts.findIndex((entry) => entry.id === id)
        const visibleIndex = result.columns.findIndex((entry) => entry.name === columnName)
        const wire = Object.hasOwn(draft.values, columnName) ? draft.values[columnName] : WIRE_DEFAULT
        setEditNotice(null)
        setCellEditor({
          rowRef: { kind: 'insert', id }, rowIndex: result.rows.length + insertIndex, insertIndex,
          colIndex: visibleIndex, columnName, text: wireToEditorText(wire), intent: editorIntentFor(wire), originalWire: null,
        })
        if (visibleIndex < 0) {
          setGridSelection({ mode: 'row', anchor: { row: result.rows.length + insertIndex, col: 0 }, focus: { row: result.rows.length + insertIndex, col: 0 }, synthetic: true })
        }
      }

      function cancelCellEditor() {
        setCellEditor(null)
        setEditNotice(null)
      }

      function commitCellEditor(specialWire = undefined) {
        const editor = cellEditor
        if (!editor || !activeConnection || !activeEditKey) return { ok: false }
        const columnDef = editColumns.find((entry) => entry.name === editor.columnName) || activeTableColumns.find((entry) => entry.name === editor.columnName)
        if (!columnDef) { setCellEditor(null); return { ok: false } }
        let wire
        if (specialWire !== undefined) wire = specialWire
        else if (editor.intent === 'null' && editor.text === '') wire = WIRE_NULL
        else if (editor.intent === 'default' && editor.text === '') wire = WIRE_DEFAULT
        else if (editor.intent === 'empty' && editor.text === '') wire = { kind: 'text', value: '' }
        else {
          const parsed = wireFromInput(columnDef, editor.text, editKind, { forInsert: editor.rowRef.kind === 'insert' })
          if (!parsed.ok) { setEditNotice({ ok: false, text: t(parsed.errorKey) }); return { ok: false } }
          wire = parsed.wire
        }
        if (editor.rowRef.kind === 'existing' && wire.kind === 'default' && editKind === 'sqlite') {
          setEditNotice({ ok: false, text: t('editDefaultUpdateUnsupported') })
          return { ok: false }
        }
        const next = editor.rowRef.kind === 'insert'
          ? setInsertCell(activeTableEdit, editor.rowRef.id, editor.columnName, wire)
          : applyLocalCellEdit(activeTableEdit, { token: editor.rowRef.token, key: editor.rowRef.key }, editor.columnName, editor.originalWire, wire)
        storeTableEdit(activeEditKey, next)
        setCellEditor(null)
        setEditNotice(null)
        return { ok: true, next }
      }

      function beginInsertRow() {
        const locked = editLockedNotice()
        if (locked) { setEditNotice({ ok: false, text: locked }); return }
        const result = activeBottom?.result
        if (!activeTable || !activeEditKey || activeBottom?.status !== 'success' || !result) return
        if (!editMeta?.supported || !editMeta?.canInsert) {
          setEditNotice({ ok: false, text: editReasonText(editMeta?.reasonCode, 'editInsertUnsupported') })
          return
        }
        const id = 'insert-' + Date.now().toString(36) + '-' + (++insertSeqRef.current) + '-' + Math.random().toString(36).slice(2, 7)
        const insertIndex = activeTableEdit.inserts.length
        const next = stageRowInsert(activeTableEdit, id)
        storeTableEdit(activeEditKey, next)
        setCellEditor(null)
        setEditNotice(null)
        const rowIndex = result.rows.length + insertIndex
        setGridSelection({ mode: 'row', anchor: { row: rowIndex, col: 0 }, focus: { row: rowIndex, col: Math.max(0, result.columns.length - 1) }, synthetic: true })
      }

      function selectionRowRef(editState, result, selection) {
        if (!selection?.anchor || !result || !editMeta) return null
        if (selection.synthetic) {
          const insertDraft = editState.inserts[selection.anchor.row - result.rows.length]
          return insertDraft ? { kind: 'insert', id: insertDraft.id } : null
        }
        const identity = rowIdentity(result, selection.anchor.row, editMeta, editColumns, editKind)
        return identity.ok ? { kind: 'existing', token: identity.token, key: identity.key } : null
      }

      function stageDeleteSelectedRow() {
        const locked = editLockedNotice()
        if (locked) { setEditNotice({ ok: false, text: locked }); return }
        const result = activeBottom?.result
        if (!result || !gridSelection?.anchor || activeBottom?.status !== 'success') return
        const actualRows = result.rows.length
        if (gridSelection.synthetic) {
          const insertDraft = activeTableEdit.inserts[gridSelection.anchor.row - actualRows]
          if (!insertDraft) return
          const next = removeInsertRow(activeTableEdit, insertDraft.id)
          storeTableEdit(activeEditKey, next)
          setCellEditor(null)
          setGridSelection(null)
          setEditNotice({ ok: true, text: t('editInsertCancelled') })
          return
        }
        if (!editMeta?.supported || !editMeta?.canDelete) {
          setEditNotice({ ok: false, text: editReasonText(editMeta?.reasonCode, 'editDeleteUnsupported') })
          return
        }
        const rowIndex = gridSelection.anchor.row
        const identity = rowIdentity(result, rowIndex, editMeta, editColumns, editKind)
        if (!identity.ok) { setEditNotice({ ok: false, text: editReasonText(identity.reasonKey, 'editDeleteUnsupported') }); return }
        if (activeTableEdit.deletes[identity.token]) return
        const capture = captureRowOriginal(result, rowIndex, editMeta, editColumns, editKind)
        if (!capture.ok) {
          const reason = capture.reasonKey === 'editHiddenColumn' ? 'editDeleteHiddenColumns' : capture.reasonKey === 'editLossyCell' ? 'editDeleteLossyCell' : capture.reasonKey
          setEditNotice({ ok: false, text: editReasonText(reason, 'editDeleteUnsupported') })
          return
        }
        const next = stageRowDelete(activeTableEdit, identity, capture.original)
        storeTableEdit(activeEditKey, next)
        setCellEditor(null)
        setEditNotice(null)
      }

      function undoSelectedEdits() {
        const locked = editLockedNotice()
        if (locked) { setEditNotice({ ok: false, text: locked }); return }
        const result = activeBottom?.result
        if (!result || !gridSelection?.anchor || !activeEditKey) return
        let next = activeTableEdit
        let touched = false
        let restoredDelete = false
        const applyCellUndo = (rowRef, columnName) => {
          if (!rowRef || !columnName) return
          if (rowRef.kind === 'existing' && next.deletes?.[rowRef.token]) restoredDelete = true
          next = undoCell(next, rowRef, columnName)
          touched = true
        }
        if (gridSelection.mode === 'row') {
          const rowRef = selectionRowRef(next, result, gridSelection)
          if (!rowRef) return
          if (rowRef.kind === 'existing' && next.deletes?.[rowRef.token]) restoredDelete = true
          next = undoRow(next, rowRef)
          touched = true
        } else if (gridSelection.mode === 'rect' && gridSelection.focus) {
          const r1 = Math.min(gridSelection.anchor.row, gridSelection.focus.row)
          const r2 = Math.max(gridSelection.anchor.row, gridSelection.focus.row)
          const c1 = Math.min(gridSelection.anchor.col, gridSelection.focus.col)
          const c2 = Math.max(gridSelection.anchor.col, gridSelection.focus.col)
          for (let r = r1; r <= r2; r++) {
            const rowRef = selectionRowRef(next, result, { anchor: { row: r, col: gridSelection.anchor.col }, synthetic: r >= result.rows.length })
            if (!rowRef) continue
            for (let c = c1; c <= c2; c++) applyCellUndo(rowRef, result.columns[c]?.name)
          }
        } else {
          const rowRef = selectionRowRef(next, result, gridSelection)
          if (!rowRef) return
          applyCellUndo(rowRef, result.columns[gridSelection.anchor.col]?.name)
        }
        if (!touched) return
        storeTableEdit(activeEditKey, { ...next, unknown: false })
        setCellEditor(null)
        setEditNotice({ ok: true, text: t(restoredDelete ? 'editRestoreDeletedUndoHint' : 'editUndoApplied') })
      }

      function undoAllTableEdits() {
        const locked = editLockedNotice()
        if (locked) { setEditNotice({ ok: false, text: locked }); return }
        if (!activeEditKey) return
        storeTableEdit(activeEditKey, clearTableEdit())
        setCellEditor(null)
        setEditNotice({ ok: true, text: t('editUndoAllApplied') })
      }

      function acknowledgeUnknownCommit() {
        if (!activeEditKey || !activeTableEdit.unknown || tableCommitRunning) return
        storeTableEdit(activeEditKey, markCommitUnknown(activeTableEdit, false))
        setEditNotice({ ok: true, text: t('editUnknownAcknowledged') })
      }

      async function performTableCommit(editState) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        const connection = (latest.connectionsByWorkspace[wsId]?.items || []).find((entry) => entry.id === connId)
        if (!wsId || !connId || !connection || !bottom || bottom.source !== 'table' || !bottom.meta || bottom.status !== 'success') return
        const key = editKeyFor(wsId, connId, bottom.meta)
        if (latest.tableRuns?.[key]) return
        if (editState.unknown) { setEditNotice({ ok: false, text: t('editUnknownLocked') }); return }
        const operations = toMutationOperations(editState)
        if (operations.length === 0) { setEditNotice({ ok: true, text: t('editNothingToCommit') }); return }
        const meta = { ...bottom.meta }
        const page = { ...bottom.page }
        const requestId = 'edit-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
        patch((current) => ({ tableRuns: { ...(current.tableRuns || {}), [key]: { requestId, startedAt: Date.now() } } }))
        setCellEditor(null)
        setEditNotice(null)
        const stillSameTarget = () => {
          const now = getSnapshot()
          const currentConn = now.workspaceId === wsId ? now.selectedByWorkspace[wsId] || null : null
          const currentBottom = currentConn === connId ? now.bottomByConn[connId] : null
          return now.workspaceId === wsId && currentConn === connId && currentBottom?.source === 'table' && currentBottom.meta?.table === meta.table && currentBottom.meta?.schema === meta.schema && (currentBottom.meta?.database || null) === (meta.database || null)
        }
        // A response for table A must never paint feedback onto table B after
        // the user navigates away while the transaction is in flight.
        const noticeIfCurrent = (notice) => { if (stillSameTarget()) setEditNotice(notice) }
        const body = {
          action: 'mutateTable', workspaceId: wsId, connectionId: connId,
          ...(connection.kind === 'sqlite' ? {} : { database: meta.database || bottom.meta.database }),
          schema: meta.schema, table: meta.table, operations,
        }
        let data = null
        let failure = null
        try {
          data = await apiRequest(body)
        } catch (error) {
          failure = error
        }
        if (failure) {
          patch((current) => {
            const runs = { ...(current.tableRuns || {}) }
            delete runs[key]
            return { tableRuns: runs }
          })
          const status = typeof failure.status === 'number' ? failure.status : 0
          const unknown = failure.code === 'EDIT_OUTCOME_UNKNOWN' || !(status === 400 || status === 409)
          if (unknown) {
            const latestEdit = getSnapshot().tableEdits?.[key] || editState
            storeTableEdit(key, markCommitUnknown(latestEdit, true))
            noticeIfCurrent({ ok: false, text: t('editOutcomeUnknown') })
          } else if (failure.code === 'EDIT_CONFLICT') {
            noticeIfCurrent({ ok: false, text: t('editConflictDetected') + ' · ' + formatError(t, failure, { detail: true }) })
          } else if (failure.code === 'EDIT_CONSTRAINT') {
            noticeIfCurrent({ ok: false, text: t('editConstraintRolledBack') + ' · ' + formatError(t, failure, { detail: true }) })
          } else {
            noticeIfCurrent({ ok: false, text: formatError(t, failure, { detail: true }) })
          }
          return
        }
        const applied = data?.applied || {}
        patch((current) => {
          const edits = { ...(current.tableEdits || {}) }
          edits[key] = emptyTableEdit()
          const runs = { ...(current.tableRuns || {}) }
          delete runs[key]
          return { tableEdits: edits, tableRuns: runs }
        })
        const summary = { updated: applied.updated ?? 0, inserted: applied.inserted ?? 0, deleted: applied.deleted ?? 0, ms: data?.durationMs ?? 0 }
        noticeIfCurrent({ ok: true, text: t('editCommitSuccess', summary) })
        if (!stillSameTarget()) return
        const limit = page.limit || DEFAULT_PAGE_SIZE
        let offset = page.offset || 0
        await loadTable(connId, wsId, meta.database || null, meta.schema, meta.table, meta.tableType, offset, limit, page.trail || [], meta.viewState)
        let currentBottom = getSnapshot().bottomByConn[connId]
        if (stillSameTarget() && currentBottom?.status === 'success' && (applied.deleted || 0) > 0 && offset > 0 && (currentBottom.result?.rowCount || 0) === 0) {
          offset = Math.max(0, offset - limit)
          await loadTable(connId, wsId, meta.database || null, meta.schema, meta.table, meta.tableType, offset, limit, [], meta.viewState)
          currentBottom = getSnapshot().bottomByConn[connId]
        }
        if (stillSameTarget() && currentBottom?.status === 'error') {
          noticeIfCurrent({ ok: true, text: t('editCommitSuccessRefreshFailed', summary) })
        }
      }

      function requestTableCommit() {
        if (cellEditor) {
          const result = commitCellEditor()
          if (!result.ok) return
          void performTableCommit(result.next)
        } else {
          void performTableCommit(activeTableEdit)
        }
      }

      function extractionPayload() {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        const connId = wsId ? latest.selectedByWorkspace[wsId] || null : null
        const bottom = connId ? latest.bottomByConn[connId] : null
        if (!connId || !bottom || bottom.status !== 'success' || !bottom.result || !Array.isArray(bottom.result.columns) || !Array.isArray(bottom.result.rows)) return null
        const connection = (latest.connectionsByWorkspace[wsId]?.items || []).find((entry) => entry.id === connId)
        if (!connection) return null
        const range = extractionRange(bottom.result, gridSelection)
        const context = {
          kind: connection.kind,
          database: bottom.source === 'table' ? bottom.meta?.database || null : null,
          schema: bottom.source === 'table' ? bottom.meta?.schema || null : null,
          table: bottom.source === 'table' ? bottom.meta?.table || null : null,
          tableType: bottom.source === 'table' ? bottom.meta?.tableType || null : null,
          columnsMeta: bottom.source === 'table' ? tableColumnsFor(connection, bottom.meta?.database, bottom.meta?.schema, bottom.meta?.table) : [],
          header: extractorHeader,
          t,
        }
        return { bottom, connection, wsId, connId, range, context }
      }

      async function copyExtraction() {
        setExtractorState(null)
        try {
          const payload = extractionPayload()
          if (!payload) return
          const out = formatExtraction(payload.bottom.result, extractorFormat, payload.range, payload.context)
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('clipboard unavailable')
          await navigator.clipboard.writeText(out.text)
          setExtractorState({ ok: true, text: t('extractorCopied', { format: t('fmt.' + extractorFormat) }) + (out.warnings.length > 0 ? ' · ' + out.warnings[0] : '') })
        } catch (error) {
          setExtractorState({ ok: false, text: t('extractorFailed', { reason: error?.reasonKey ? t(error.reasonKey) : String(error?.message || error) }) })
        }
      }

      function downloadExtraction() {
        setExtractorState(null)
        try {
          const payload = extractionPayload()
          if (!payload) return
          const out = formatExtraction(payload.bottom.result, extractorFormat, payload.range, payload.context)
          const blob = new Blob([out.text], { type: out.mime })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          const conn = payload.connection
          const part = payload.bottom.source === 'table' && payload.bottom.meta ? payload.bottom.meta.table : 'query'
          const filename = 'dbw-' + safeFilenamePart(conn.name || 'result') + '-' + safeFilenamePart(part) + '-' + extractorFormat + '.' + out.extension
          anchor.href = url
          anchor.download = filename
          anchor.rel = 'noopener'
          anchor.style.display = 'none'
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
          setTimeout(() => { try { URL.revokeObjectURL(url) } catch {} }, 1500)
          setExtractorState({ ok: true, text: t('extractorDownloaded', { format: t('fmt.' + extractorFormat), name: filename }) + (out.warnings.length > 0 ? ' · ' + out.warnings[0] : '') })
        } catch (error) {
          setExtractorState({ ok: false, text: t('extractorFailed', { reason: error?.reasonKey ? t(error.reasonKey) : String(error?.message || error) }) })
        }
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
        patch((current) => {
          const next = { ...current, sqlDrafts: { ...current.sqlDrafts, [selectedId]: '' } }
          const tabs = current.consolesByConn?.[selectedId]
          if (Array.isArray(tabs)) {
            const active = current.activeConsoleByConn?.[selectedId] || tabs[0]?.id
            next.consolesByConn = {
              ...current.consolesByConn,
              [selectedId]: tabs.map((tab) => tab.id === active ? { ...tab, draft: '' } : tab),
            }
          }
          return next
        })
      }

      function consoleContext(connection) {
        const latest = getSnapshot()
        if (!connection || connection.kind === 'sqlite') return { database: null, schema: null }
        const database = latest.selectedDatabaseByConn[connection.id] || null
        const schema = connection.kind === 'postgres' ? (latest.selectedSchemaByConn[connection.id] || 'public') : database
        return { database, schema }
      }

      function syncActiveConsoleContext(connId, database, schema) {
        patch((current) => {
          const tabs = current.consolesByConn?.[connId]
          if (!Array.isArray(tabs)) return {}
          const active = current.activeConsoleByConn?.[connId] || tabs[0]?.id
          return {
            consolesByConn: {
              ...current.consolesByConn,
              [connId]: tabs.map((tab) => tab.id === active ? { ...tab, database: database || null, schema: schema || null } : tab),
            },
          }
        })
      }

      function createConsole(connection, options = {}) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId || !connection) return null
        if (latest.selectedByWorkspace[wsId] !== connection.id) activateConnectionShared(connection.id, wsId)
        const current = getSnapshot()
        const currentDraft = current.sqlDrafts[connection.id] || ''
        const old = current.consolesByConn?.[connection.id]
        const oldContext = consoleContext(connection)
        const tabs = Array.isArray(old) && old.length > 0
          ? old
          : [{ id: 'default', title: t('consoleDefaultTitle'), draft: currentDraft, ...oldContext }]
        const activeId = current.activeConsoleByConn?.[connection.id] || tabs[0]?.id
        const synced = tabs.map((tab) => tab.id === activeId ? { ...tab, draft: currentDraft } : tab)
        const target = options.context || oldContext
        const tab = {
          id: 'console-' + Date.now().toString(36) + '-' + (synced.length + 1),
          title: options.title || t('newConsoleTitle', { index: synced.length + 1 }),
          draft: typeof options.draft === 'string' ? options.draft : '',
          database: target.database || null,
          schema: target.schema || null,
        }
        const selectedDatabaseByConn = { ...current.selectedDatabaseByConn }
        const selectedSchemaByConn = { ...current.selectedSchemaByConn }
        if (target.database) {
          selectedDatabaseByConn[connection.id] = target.database
          if (connection.kind === 'postgres') selectedSchemaByConn[connection.id] = target.schema || 'public'
          else if (connection.kind === 'mysql') selectedSchemaByConn[connection.id] = target.database
        } else if (target.database === null) {
          delete selectedDatabaseByConn[connection.id]
          if (connection.kind === 'mysql') delete selectedSchemaByConn[connection.id]
        }
        patch({
          consolesByConn: { ...current.consolesByConn, [connection.id]: [...synced, tab] },
          activeConsoleByConn: { ...current.activeConsoleByConn, [connection.id]: tab.id },
          sqlDrafts: { ...current.sqlDrafts, [connection.id]: tab.draft },
          selectedDatabaseByConn,
          selectedSchemaByConn,
          noticesByConn: { ...(current.noticesByConn || {}), [connection.id]: null },
        })
        setCopyState(null)
        setCompletionError(null)
        setSelection({ connId: connection.id, start: 0, end: 0 })
        return tab
      }

      function switchConsole(connId, tabId) {
        const latest = getSnapshot()
        const tabs = latest.consolesByConn?.[connId]
        if (!Array.isArray(tabs) || tabs.length === 0) return
        const currentId = latest.activeConsoleByConn?.[connId] || tabs[0]?.id
        if (currentId === tabId) return
        const target = tabs.find((tab) => tab.id === tabId)
        if (!target) return
        const currentDraft = latest.sqlDrafts[connId] || ''
        const updated = tabs.map((tab) => tab.id === currentId ? { ...tab, draft: currentDraft } : tab)
        const selectedDatabaseByConn = { ...latest.selectedDatabaseByConn }
        const selectedSchemaByConn = { ...latest.selectedSchemaByConn }
        if (target.database) {
          selectedDatabaseByConn[connId] = target.database
          if (target.schema) selectedSchemaByConn[connId] = target.schema
        } else {
          delete selectedDatabaseByConn[connId]
          if (target.schema === null) delete selectedSchemaByConn[connId]
        }
        patch({
          consolesByConn: { ...latest.consolesByConn, [connId]: updated },
          activeConsoleByConn: { ...latest.activeConsoleByConn, [connId]: tabId },
          sqlDrafts: { ...latest.sqlDrafts, [connId]: target.draft || '' },
          selectedDatabaseByConn,
          selectedSchemaByConn,
        })
        setCopyState(null)
        setCompletionError(null)
        setSelection({ connId, start: 0, end: 0 })
      }

      async function readSqlFile(event) {
        const file = event?.target?.files?.[0]
        if (!file) return
        const pending = pendingFileContextRef.current
        pendingFileContextRef.current = null
        const connId = pending?.connectionId || getSnapshot().selectedByWorkspace[getSnapshot().workspaceId] || null
        const connection = (getSnapshot().connectionsByWorkspace[getSnapshot().workspaceId]?.items || []).find((entry) => entry.id === connId)
        try {
          const text = await file.text()
          if (!connection) return
          const bound = pending ? { database: pending.database || null, schema: pending.schema || null } : undefined
          const tab = createConsole(connection, { title: file.name || 'query.sql', draft: text, context: bound })
          if (tab) {
            const targetLabel = connection.kind === 'sqlite' ? 'main'
              : bound?.database ? (connection.kind === 'postgres' ? bound.database + '.' + (bound.schema || 'public') : bound.database) : t('sqlContextNoDatabase')
            patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connection.id]: { kind: 'info', text: t('sqlFileOpened', { name: file.name || 'query.sql', target: connection.name + ' · ' + targetLabel }) } } }))
          }
        } catch (error) {
          if (connection) patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connection.id]: { kind: 'error', text: t('sqlFileReadError', { message: String(error?.message || error) }) } } }))
        } finally {
          if (event?.target) event.target.value = ''
        }
      }

      function openSqlFilePicker(connection, context = null) {
        const latest = getSnapshot()
        const wsId = latest.workspaceId
        if (!wsId || !connection) return
        pendingFileContextRef.current = context
          ? { connectionId: connection.id, database: context.database || null, schema: context.schema || null }
          : { connectionId: connection.id, ...consoleContext(connection) }
        if (latest.selectedByWorkspace[wsId] !== connection.id) activateConnectionShared(connection.id, wsId)
        if (fileInputRef.current) {
          fileInputRef.current.value = ''
          fileInputRef.current.click()
        }
      }

      function exportCurrentConsole(connection) {
        if (!connection) return
        try {
          const latest = getSnapshot()
          const text = latest.sqlDrafts[connection.id] || ''
          const tabs = latest.consolesByConn?.[connection.id] || []
          const activeTab = tabs.find((tab) => tab.id === (latest.activeConsoleByConn?.[connection.id] || tabs[0]?.id))
          const rawName = activeTab?.title || 'query.sql'
          const filename = /\.sql$/i.test(rawName) ? rawName : rawName.replace(/[\\/:*?"<>|]+/g, '_') + '.sql'
          const blob = new Blob([text], { type: 'application/sql;charset=utf-8' })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = filename
          a.style.display = 'none'
          document.body.appendChild(a)
          a.click()
          a.remove()
          setTimeout(() => URL.revokeObjectURL(url), 0)
        } catch {
          patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connection.id]: { kind: 'error', text: t('sqlFileExportFailed') } } }))
        }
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

      function toggleObjectGroup(stateKey) {
        if (!stateKey) return
        patch((current) => ({
          expandedGroups: { ...(current.expandedGroups || {}), [stateKey]: !current.expandedGroups?.[stateKey] },
        }))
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
        syncActiveConsoleContext(connection.id, dbName, connection.kind === 'postgres' ? 'public' : dbName)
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
        syncActiveConsoleContext(connection.id, dbName, schemaName)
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
        // Opening a table/view is a data action, not an explicit context
        // switch. Never retarget an existing SQL draft (especially with DML)
        // merely because its data was clicked; use explicit database/schema
        // selection, another console, or a new tab bound to a target instead.
        const keepConsoleTarget = network && ((latest.sqlDrafts[connection.id] || '').trim().length > 0 || Array.isArray(latest.consolesByConn?.[connection.id]))
        activateConnectionShared(connection.id, wsId)
        patch((current) => {
          const expanded = new Set(current.expandedKeys)
          expanded.add(connection.id + '\u0000root')
          const selectedDatabaseByConn = { ...current.selectedDatabaseByConn }
          const selectedSchemaByConn = { ...current.selectedSchemaByConn }
          if (network) {
            expanded.add(connection.id + '\u0000db\u0000' + database)
            if (!keepConsoleTarget) selectedDatabaseByConn[connection.id] = database
            if (connection.kind === 'postgres') {
              expanded.add(connection.id + '\u0000dbschema\u0000' + database + '\u0000' + schemaName)
              expanded.add(connection.id + '\u0000dbtable\u0000' + database + '\u0000' + schemaName + '\u0000' + table.name)
              if (!keepConsoleTarget) selectedSchemaByConn[connection.id] = schemaName
            } else {
              expanded.add(connection.id + '\u0000dbtable\u0000' + database + '\u0000' + database + '\u0000' + table.name)
              if (!keepConsoleTarget) selectedSchemaByConn[connection.id] = database
            }
          } else {
            expanded.add(connection.id + '\u0000schema\u0000' + schemaName)
            expanded.add(connection.id + '\u0000table\u0000' + schemaName + '\u0000' + table.name)
          }
          return { expandedKeys: expanded, selectedDatabaseByConn, selectedSchemaByConn }
        })
        setCopyState(null)
        if (network && !keepConsoleTarget) syncActiveConsoleContext(connection.id, database, schemaName)
        if (!network && !getSnapshot().catalogs[connection.id]?.data) void loadCatalogShared(wsId, connection.id).catch(() => {})
        // Clicking a table/view name opens its data and also expands its
        // columns. Request the column metadata for the exact object identity;
        // ensureColumnsShared deduplicates an in-flight request and caches a
        // ready result by [connection, database, schema, table].
        if (network) void ensureColumnsShared(wsId, connection.id, database, schemaName, table.name).catch(() => {})
        const bottomNow = getSnapshot().bottomByConn[connection.id]
        if (bottomNow && bottomNow.status === 'loading') {
          if (bottomNow.source === 'query') {
            patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connection.id]: { kind: 'info', text: t('tableOpenDuringQuery') } } }))
          }
          return
        }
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

      function quoteSqlIdentifier(name, kind) {
        const text = String(name)
        return kind === 'mysql' ? '`' + text.replace(/`/g, '``') + '`' : '"' + text.replace(/"/g, '""') + '"'
      }

      function qualifiedObjectName(connection, database, schema, name) {
        if (connection.kind === 'mysql') return (database ? quoteSqlIdentifier(database, 'mysql') + '.' : '') + quoteSqlIdentifier(name, 'mysql')
        if (connection.kind === 'postgres') return (schema ? quoteSqlIdentifier(schema, 'postgres') + '.' : '') + quoteSqlIdentifier(name, 'postgres')
        return quoteSqlIdentifier('main', 'sqlite') + '.' + quoteSqlIdentifier(name, 'sqlite')
      }

      function scopeForTarget(target) {
        const connection = target.connection
        if (!connection || connection.kind === 'sqlite') return { database: null, schema: null }
        const latest = getSnapshot()
        if (target.kind === 'schema') return { database: target.database, schema: target.schema }
        if (target.kind === 'database') {
          const activeSchema = latest.selectedByWorkspace[latest.workspaceId] === connection.id ? latest.selectedSchemaByConn[connection.id] : null
          return { database: target.database, schema: connection.kind === 'postgres' ? (latest.selectedDatabaseByConn[connection.id] === target.database && activeSchema ? activeSchema : 'public') : target.database }
        }
        if (target.kind === 'connection') return consoleContext(connection)
        return { database: target.database || null, schema: target.schema || null }
      }

      function scopePrefix(connection, scope) {
        if (connection.kind === 'mysql') return scope.database ? quoteSqlIdentifier(scope.database, 'mysql') + '.' : ''
        if (connection.kind === 'postgres') return scope.schema ? quoteSqlIdentifier(scope.schema, 'postgres') + '.' : ''
        return ''
      }

      function setConnNotice(connId, kind, text) {
        patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [connId]: { kind, text } } }))
      }

      async function copyPlain(text, connection, okKey = 'copied') {
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('clipboard unavailable')
          await navigator.clipboard.writeText(String(text))
          setConnNotice(connection.id, 'info', t(okKey))
        } catch {
          setConnNotice(connection.id, 'error', t('ddlCopyFailed'))
        }
      }

      function openTemplate(target, title, draft) {
        const scope = scopeForTarget(target)
        createConsole(target.connection, {
          title,
          draft,
          context: { database: scope.database || null, schema: scope.schema || null },
        })
      }

      function definitionBody(target) {
        const wsId = getSnapshot().workspaceId
        const connection = target.connection
        const body = { action: 'definition', workspaceId: wsId, connectionId: connection.id }
        if (connection.kind === 'sqlite') body.schema = 'main'
        else {
          if (target.database) body.database = target.database
          if (connection.kind === 'postgres' && target.schema) body.schema = target.schema
        }
        if (target.kind === 'routine') {
          body.name = target.routine.name
          body.objectType = target.routine.type
          if (target.routine.identity !== undefined && target.routine.identity !== null) body.identity = String(target.routine.identity)
        } else {
          body.name = target.table.name
          body.objectType = target.table.type === 'materialized_view' ? 'materialized_view' : target.table.type === 'view' ? 'view' : 'table'
        }
        return body
      }

      async function fetchDefinition(target) {
        if (!definitionBody(target).workspaceId) throw new Error('no workspace')
        return apiRequest(definitionBody(target))
      }

      async function openDefinition(target) {
        const connection = target.connection
        const name = target.kind === 'routine' ? (target.routine.signature || target.routine.name) : target.table.name
        const seq = ++ddlSeqRef.current
        setDdlCopyState(null)
        setDdlDialog({ seq, name, connectionName: connection.name, loading: true, sql: '', error: null })
        try {
          const data = await fetchDefinition(target)
          if (ddlSeqRef.current !== seq) return
          setDdlDialog((current) => current && current.seq === seq ? { ...current, loading: false, sql: typeof data?.sql === 'string' ? data.sql : '' } : current)
        } catch (error) {
          if (ddlSeqRef.current !== seq) return
          setDdlDialog((current) => current && current.seq === seq ? { ...current, loading: false, error: errorInfo(error) } : current)
        }
      }

      async function copyDefinition(target) {
        try {
          const data = await fetchDefinition(target)
          await copyPlain(data?.sql || '', target.connection, 'ddlCopied')
        } catch (error) {
          setConnNotice(target.connection.id, 'error', formatError(t, errorInfo(error)))
        }
      }

      async function copyDdlDialogText() {
        if (!ddlDialog) return
        try {
          if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('clipboard unavailable')
          await navigator.clipboard.writeText(ddlDialog.sql || '')
          setDdlCopyState({ ok: true, text: t('ddlCopied') })
        } catch {
          setDdlCopyState({ ok: false, text: t('ddlCopyFailed') })
        }
      }

      function openRoutine(connection, database, schema, routine) {
        void openDefinition({ kind: 'routine', connection, database, schema, routine })
      }

      function expandColumnsForTarget(target) {
        const connection = target.connection
        const wsId = getSnapshot().workspaceId
        if (!wsId || target.kind !== 'table') return
        const database = connection.kind === 'sqlite' ? null : target.database
        const schema = target.schema
        const name = target.table.name
        const tableKey = connection.kind === 'sqlite'
          ? connection.id + '\u0000table\u0000' + schema + '\u0000' + name
          : connection.id + '\u0000dbtable\u0000' + database + '\u0000' + schema + '\u0000' + name
        patch((current) => ({ expandedKeys: new Set([...current.expandedKeys, tableKey]) }))
        if (connection.kind !== 'sqlite') void ensureColumnsShared(wsId, connection.id, database, schema, name).catch(() => {})
      }

      function refreshScope(target) {
        const wsId = getSnapshot().workspaceId
        const connection = target.connection
        if (!wsId || !connection) return
        setCopyState(null)
        if (target.kind === 'connection') {
          invalidateMetadataScopeShared(connection.id, {})
          void ensureConnectionScaffoldShared(wsId, connection, { force: true }).catch(() => {})
          return
        }
        if (target.kind === 'database') {
          invalidateMetadataScopeShared(connection.id, { database: target.database })
          if (connection.kind === 'mysql') {
            void ensureObjectsShared(wsId, connection.id, target.database, target.database).catch(() => {})
          } else if (connection.kind === 'postgres') {
            void ensureSchemasShared(wsId, connection.id, target.database).then((entry) => {
              if (!entry || getSnapshot().workspaceId !== wsId) return
              const activeSchema = getSnapshot().selectedSchemaByConn[connection.id]
              for (const schema of entry.items || []) {
                const key = connection.id + '\u0000dbschema\u0000' + target.database + '\u0000' + schema.name
                if (schema.name === activeSchema || getSnapshot().expandedKeys.has(key)) void ensureObjectsShared(wsId, connection.id, target.database, schema.name).catch(() => {})
              }
            }).catch(() => {})
          }
          return
        }
        if (target.kind === 'schema') {
          invalidateMetadataScopeShared(connection.id, { database: target.database, schema: target.schema })
          void ensureObjectsShared(wsId, connection.id, target.database, target.schema).then((entry) => {
            if (!entry || getSnapshot().workspaceId !== wsId) return
            for (const item of entry.items || []) {
              const key = connection.id + '\u0000dbtable\u0000' + target.database + '\u0000' + target.schema + '\u0000' + item.name
              if (getSnapshot().expandedKeys.has(key)) void ensureColumnsShared(wsId, connection.id, target.database, target.schema, item.name).catch(() => {})
            }
          }).catch(() => {})
          return
        }
        if (target.kind === 'table') {
          if (connection.kind === 'sqlite') {
            void loadCatalogShared(wsId, connection.id, { force: true }).catch(() => {})
            return
          }
          invalidateMetadataScopeShared(connection.id, { database: target.database, schema: target.schema, table: target.table.name })
          void ensureColumnsShared(wsId, connection.id, target.database, target.schema, target.table.name).catch(() => {})
        }
      }

      function routineArgumentList(routine) {
        const signature = String(routine?.signature || '')
        const open = signature.indexOf('(')
        const close = signature.lastIndexOf(')')
        return open >= 0 && close > open ? signature.slice(open + 1, close).trim() : ''
      }

      function routineHasSignatureList(routine) {
        const signature = String(routine?.signature || '')
        return signature.indexOf('(') >= 0 && signature.lastIndexOf(')') > signature.indexOf('(')
      }

      function routinePlaceholders(args) {
        if (!args) return ''
        const parts = []
        let depth = 0
        let quote = null
        let token = ''
        for (let i = 0; i < args.length; i++) {
          const ch = args[i]
          if (quote) {
            token += ch
            if (ch === quote) {
              if (args[i + 1] === quote) { token += args[++i] } else quote = null
            }
            continue
          }
          if (ch === "'" || ch === '"') { quote = ch; token += ch; continue }
          if (ch === '(' || ch === '[') { depth += 1; token += ch; continue }
          if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); token += ch; continue }
          if (ch === ',' && depth === 0) { parts.push(token.trim()); token = ''; continue }
          token += ch
        }
        if (token.trim() || parts.length > 0) parts.push(token.trim())
        return parts.filter((part) => part.length > 0).map(() => 'NULL').join(', ')
      }

      function nativeToolsFor(kind, operation) {
        if (kind === 'mysql') return [operation === 'export' ? 'mysqldump' : 'mysql']
        if (kind === 'postgres') return operation === 'export' ? ['pg_dump'] : operation === 'import' ? ['pg_restore', 'psql'] : ['psql']
        return []
      }

      function openTransferDialog(operation, connection, scope = {}) {
        const stamp = Date.now()
        const base = safeFilenamePart(connection.name || connection.kind)
        const database = connection.kind === 'sqlite' ? null : (scope.database || null)
        const schema = scope.schema || null
        const defaultOutput = operation === 'export'
          ? 'dbw-' + base + '-export-' + stamp + (connection.kind === 'postgres' ? '.dump' : connection.kind === 'sqlite' ? '.sqlite' : '.sql')
          : ''
        const defaultTarget = operation === 'import' && connection.kind === 'sqlite' ? 'dbw-' + base + '-restored-' + stamp + '.sqlite' : ''
        setTransferDialog({
          operation, workspaceId: getSnapshot().workspaceId, connectionId: connection.id, connectionName: connection.name || connection.kind, kind: connection.kind,
          database, schema, connectionSummary: connectionSummary(connection),
          inputPath: '', outputPath: defaultOutput, targetPath: defaultTarget, tools: {},
          running: false, cancelling: false, result: null, error: null,
        })
      }

      function updateTransferDialog(patchValue) {
        setTransferDialog((current) => current ? { ...current, ...(typeof patchValue === 'function' ? patchValue(current) : patchValue) } : current)
      }

      async function runTransfer() {
        const job = transferDialog
        if (!job || job.running) return
        const inputPath = job.inputPath.trim()
        const outputPath = job.outputPath.trim()
        const targetPath = job.targetPath.trim()
        if (job.operation !== 'export' && !inputPath) {
          updateTransferDialog({ error: { code: 'TRANSFER_MISSING_INPUT', message: t('transferMissingInput') }, result: null })
          return
        }
        if (job.operation === 'export' && !outputPath) {
          updateTransferDialog({ error: { code: 'TRANSFER_MISSING_OUTPUT', message: t('transferOutputPath') }, result: null })
          return
        }
        if (job.operation === 'import' && job.kind === 'sqlite' && !targetPath) {
          updateTransferDialog({ error: { code: 'TRANSFER_MISSING_TARGET', message: t('transferTargetPath') }, result: null })
          return
        }
        const tools = {}
        for (const [name, value] of Object.entries(job.tools || {})) if (typeof value === 'string' && value.trim()) tools[name] = value.trim()
        const body = {
          action: 'nativeTransfer', workspaceId: job.workspaceId, connectionId: job.connectionId, operation: job.operation,
          ...(job.kind !== 'sqlite' && job.database ? { database: job.database } : {}),
          ...(job.schema ? { schema: job.schema } : {}),
          ...(job.operation === 'export' ? { outputPath } : { inputPath }),
          ...(job.operation === 'import' && job.kind === 'sqlite' ? { targetPath } : {}),
          ...(Object.keys(tools).length > 0 ? { tools } : {}),
        }
        const controller = new AbortController()
        transferAbortRef.current = controller
        updateTransferDialog({ running: true, cancelling: false, result: null, error: null })
        try {
          const data = await apiRequest(body, controller.signal)
          updateTransferDialog({ running: false, cancelling: false, result: data, error: null })
        } catch (error) {
          if (controller.signal.aborted || error?.name === 'AbortError' || error?.code === 'TRANSFER_CANCELLED') {
            updateTransferDialog({
              running: false, cancelling: false, error: null,
              result: { status: 'cancelled', cancelled: true, exitCode: null, durationMs: null, log: '', partial: job.operation !== 'export' },
            })
          } else {
            updateTransferDialog({ running: false, cancelling: false, error, result: null })
          }
        } finally {
          if (transferAbortRef.current === controller) transferAbortRef.current = null
        }
      }

      function cancelTransfer() {
        if (!transferDialog?.running) return
        updateTransferDialog({ cancelling: true })
        try { transferAbortRef.current?.abort() } catch {}
      }

      function buildContextMenu(event, target) {
        event.preventDefault()
        event.stopPropagation()
        const connection = target.connection
        if (!connection) return
        const kind = target.kind
        const scope = scopeForTarget(target)
        const items = []
        const add = (id, labelKey, onSelect, options = {}) => items.push({ id, label: t(labelKey), onSelect, ...options })
        const newConsole = () => {
          createConsole(connection, {
            title: kind === 'connection' ? undefined : (kind === 'table' ? target.table.name : kind === 'routine' ? (target.routine.signature || target.routine.name) : kind === 'schema' ? target.schema : target.database),
            draft: '',
            context: { database: scope.database || null, schema: scope.schema || null },
          })
        }
        const openSql = () => openSqlFilePicker(connection, { database: scope.database || null, schema: scope.schema || null })
        const prefix = scopePrefix(connection, scope)
        const addTemplates = () => {
          if (!connection || (connection.kind === 'postgres' && !scope.database)) return
          add('template:create-table', 'actionGenerateCreateTable', () => openTemplate(target, 'CREATE TABLE', '-- ' + t('actionGenerateCreateTable') + '\nCREATE TABLE ' + prefix + 'new_table (\n  id BIGINT PRIMARY KEY,\n  name VARCHAR(255)\n);\n'))
          add('template:create-view', 'actionGenerateCreateView', () => openTemplate(target, 'CREATE VIEW', '-- ' + t('actionGenerateCreateView') + '\nCREATE VIEW ' + prefix + 'new_view AS\nSELECT id, name\nFROM ' + prefix + 'new_table;\n'))
        }
        if (kind === 'connection') {
          add('new-console', 'actionNewConsole', newConsole)
          add('open-sql', 'actionOpenSqlFile', openSql)
          if (getSnapshot().sqlDrafts[connection.id]) add('export-sql', 'actionExportSqlFile', () => exportCurrentConsole(connection))
          add('copy-summary', 'actionCopyConnection', () => { void copyPlain(connection.name + ' · ' + connectionSummary(connection), connection) })
          add('refresh', 'actionRefreshConnection', () => refreshScope(target))
          if (connection.kind === 'sqlite') {
            add('native-export', 'actionExportDatabase', () => openTransferDialog('export', connection))
            add('native-import', 'actionImportDatabase', () => openTransferDialog('import', connection))
            add('native-run-sql', 'actionRunSqlScript', () => openTransferDialog('runSql', connection))
            addTemplates()
          }
          add('edit', 'editConnection', () => requestEditConnection(connection))
          add('delete', 'deleteConnection', () => requestDeleteConnection(connection), { danger: true })
        } else if (kind === 'database') {
          add('new-console', 'actionNewConsole', newConsole)
          add('open-sql', 'actionOpenSqlFile', openSql)
          add('set-db', 'actionSetActiveDatabase', () => selectDatabase(connection, target.database))
          add('refresh-db', 'actionRefreshDatabase', () => refreshScope(target))
          add('native-export', 'actionExportDatabase', () => openTransferDialog('export', connection, { database: target.database }))
          add('native-import', 'actionImportDatabase', () => openTransferDialog('import', connection, { database: target.database }))
          add('native-run-sql', 'actionRunSqlScript', () => openTransferDialog('runSql', connection, { database: target.database }))
          add('copy-name', 'actionCopyName', () => { void copyPlain(target.database, connection) })
          addTemplates()
        } else if (kind === 'schema') {
          add('new-console', 'actionNewConsole', newConsole)
          add('open-sql', 'actionOpenSqlFile', openSql)
          add('set-schema', 'actionSetActiveSchema', () => selectSchema(connection, target.database, target.schema))
          add('refresh-schema', 'actionRefreshSchema', () => refreshScope(target))
          add('copy-name', 'actionCopyName', () => { void copyPlain(target.schema, connection) })
          if (connection.kind === 'postgres') add('template:create-schema', 'actionGenerateCreateSchema', () => openTemplate(target, 'CREATE SCHEMA', 'CREATE SCHEMA ' + quoteSqlIdentifier('new_schema', 'postgres') + ';\n'))
          addTemplates()
        } else if (kind === 'table') {
          const name = target.table.name
          const qualified = qualifiedObjectName(connection, target.database, target.schema, name)
          const isView = target.table.type === 'view' || target.table.type === 'materialized_view'
          add('new-console', 'actionNewConsole', newConsole)
          add('open-data', 'actionOpenData', () => connection.kind === 'sqlite' ? openTable(connection, target.schema, target.table) : openTable(connection, target.database, target.schema, target.table))
          add('open-structure', 'actionOpenStructure', () => expandColumnsForTarget(target))
          if (target.table.type !== 'foreign_table') {
            add('view-ddl', 'actionViewDdl', () => { void openDefinition(target) })
            add('copy-ddl', 'actionCopyDdl', () => { void copyDefinition(target) })
          }
          add('copy-qualified', 'actionCopyQualifiedName', () => { void copyPlain(qualified, connection) })
          add('generate-select', 'actionGenerateSelect', () => openTemplate(target, 'SELECT · ' + name, '-- ' + t('actionGenerateSelect') + '\nSELECT *\nFROM ' + qualified + '\nLIMIT 100;\n'))
          if (!isView && target.table.type !== 'foreign_table') {
            add('template:alter-table', 'actionGenerateAlterTable', () => openTemplate(target, 'ALTER TABLE · ' + name, '-- ' + t('actionGenerateAlterTable') + '\nALTER TABLE ' + qualified + '\n  ADD COLUMN new_column TEXT;\n'))
            add('template:drop-table', 'actionGenerateDropTable', () => openTemplate(target, 'DROP TABLE · ' + name, '-- ' + t('actionGenerateDropTable') + ' · ' + t('run') + ' ' + t('shortcut') + '\nDROP TABLE ' + qualified + ';\n'))
          } else if (isView) {
            if (connection.kind !== 'sqlite' && target.table.type === 'view') {
              add('template:modify-view', 'actionGenerateModifyView', () => openTemplate(target, 'VIEW · ' + name, '-- ' + t('actionGenerateModifyView') + '\nCREATE OR REPLACE VIEW ' + qualified + ' AS\nSELECT 1 AS value;\n'))
            }
            const dropKeyword = target.table.type === 'materialized_view' ? 'DROP MATERIALIZED VIEW' : 'DROP VIEW'
            add('template:drop-view', 'actionGenerateDropView', () => openTemplate(target, 'DROP VIEW · ' + name, '-- ' + t('actionGenerateDropView') + '\n' + dropKeyword + ' ' + qualified + ';\n'))
          }
          add('refresh-columns', 'actionRefreshTable', () => refreshScope(target))
        } else if (kind === 'routine') {
          const routine = target.routine
          const keyword = routine.type === 'procedure' ? 'PROCEDURE' : 'FUNCTION'
          const qualified = qualifiedObjectName(connection, target.database, target.schema, routine.name)
          const args = routineArgumentList(routine)
          const placeholders = routinePlaceholders(args)
          const title = routine.signature || routine.name
          add('new-console', 'actionNewConsole', newConsole)
          add('open-sql', 'actionOpenSqlFile', openSql)
          add('view-ddl', 'actionViewDdl', () => { void openDefinition(target) })
          add('copy-ddl', 'actionCopyDdl', () => { void copyDefinition(target) })
          add('copy-qualified', 'actionCopyQualifiedName', () => { void copyPlain(qualified, connection) })
          add('copy-signature', 'actionCopyName', () => { void copyPlain(routine.signature || routine.name, connection) })
          if (routineHasSignatureList(routine)) {
            const call = routine.type === 'procedure' ? 'CALL ' + qualified + '(' + placeholders + ');' : 'SELECT ' + qualified + '(' + placeholders + ');'
            add('template:call-routine', 'actionGenerateCallRoutine', () => openTemplate(target, 'CALL · ' + routine.name, '-- ' + t('actionGenerateCallRoutine') + '\n' + call + '\n'))
          }
          const dropArgs = connection.kind === 'postgres' ? '(' + args + ')' : ''
          add('template:drop-routine', 'actionGenerateDropRoutine', () => openTemplate(target, 'DROP ' + keyword + ' · ' + routine.name, '-- ' + t('actionGenerateDropRoutine') + '\nDROP ' + keyword + ' ' + qualified + dropArgs + ';\n'))
        }
        if (items.length > 0) setContextMenu({ x: event.clientX || 12, y: event.clientY || 12, items })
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
            activeConnection
              ? h('button', {
                type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', title: t('actionNewConsole'), 'aria-label': t('actionNewConsole'),
                onClick: () => createConsole(activeConnection),
              }, h(Icon, { name: 'plus', size: 12 }))
              : null,
            hasSelection && !running
              ? h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => runEditorCurrent(false) }, t('runAll'))
              : null,
            activeConnection && draft.length > 0
              ? h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: clearDraft }, t('clear'))
              : null,
            running && activeBottom?.source === 'query'
              ? h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost dbw-danger-hover', onClick: cancelExecution }, t('cancelExecution'))
              : null,
            h('button', {
              type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary', disabled: !runnable,
              onClick: () => runEditorCurrent(true),
            }, running ? h('span', { className: 'dbw-spin' }) : h(Icon, { name: 'play', size: 12 }),
            t(running ? 'running' : hasSelection ? 'runSelection' : 'run')))),
        activeConnection
          ? h('div', { className: 'dbw-console-tabs', role: 'tablist', 'aria-label': t('consoleTabsLabel') },
            consoleTabs.map((tab) => h('button', {
              key: tab.id, type: 'button', role: 'tab', 'aria-selected': tab.id === activeConsoleId,
              'data-dbw-console-tab': tab.id, title: tab.title,
              className: 'dbw-console-tab' + (tab.id === activeConsoleId ? ' dbw-console-tab-active' : ''),
              onClick: () => switchConsole(selectedId, tab.id),
            }, tab.title)))
          : null,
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
          : null,
        activeConnection && state.noticesByConn?.[selectedId]
          ? h('div', {
            className: 'dbw-execution-notice ' + (state.noticesByConn[selectedId].kind === 'error' || state.noticesByConn[selectedId].kind === 'warn' ? 'dbw-execution-notice-warn' : 'dbw-execution-notice-info'),
            role: state.noticesByConn[selectedId].kind === 'info' ? 'status' : 'alert', 'data-dbw-notice': state.noticesByConn[selectedId].kind,
          }, h(Icon, { name: state.noticesByConn[selectedId].kind === 'info' ? 'check' : 'alert', size: 12 }),
          h('span', null, state.noticesByConn[selectedId].text),
          h('button', { type: 'button', className: 'dbw-icon-btn', 'aria-label': t('ddlClose'), title: t('ddlClose'), onClick: () => patch((current) => ({ noticesByConn: { ...(current.noticesByConn || {}), [selectedId]: null } })) }, h(Icon, { name: 'x', size: 11 })))
          : null,
        h('input', {
          type: 'file', accept: '.sql,.txt,text/plain,application/sql', ref: fileInputRef, tabIndex: -1,
          'aria-hidden': 'true', 'data-dbw-sql-file': 'true', style: { display: 'none' },
          onChange: (event) => { void readSqlFile(event) },
        }))

      const hiddenTableColumns = new Set(activeTableView.hiddenColumns || [])
      if (activeTableView.includeGenerated !== true) for (const column of activeTableColumns) if (column.generated === true) hiddenTableColumns.add(column.name)
      const hasGeneratedColumns = activeTableColumns.some((column) => column.generated === true)
      const visibleTableColumns = activeTableColumns.filter((column) => !hiddenTableColumns.has(column.name))
      const filteredManagerColumns = activeTableColumns.filter((column) => {
        const search = activeTableView.columnSearch.trim().toLowerCase()
        return !search || column.name.toLowerCase().includes(search)
      })
      const selectedCellInfo = activeTable ? tableSelectionInfo() : null
      const selectedCellLossy = selectedCellInfo ? cellLossy(selectedCellInfo.result, selectedCellInfo.row, selectedCellInfo.col) : false
      const appliedTableQuery = activeBottom?.source === 'table' && activeBottom?.meta?.query ? activeBottom.meta.query : null
      const executedTableSql = activeBottom?.source === 'table' && activeBottom?.status === 'success' ? activeBottom.result?.executedSql : null
      const editSummary = pendingSummary(activeTableEdit)
      const editHasPending = editSummary.pending > 0
      const editTableReady = Boolean(activeTable && activeBottom?.status === 'success' && activeBottom.result)
      const editCanAttempt = Boolean(editTableReady && editMeta?.supported)
      const editInteractionLocked = tableCommitRunning || activeTableEdit.unknown
      const editResult = editTableReady ? activeBottom.result : null
      const hiddenEditPrimaryKey = editResult && editMeta?.primaryKey?.length ? editMeta.primaryKey.filter((name) => !editResult.columns.some((column) => column.name === name)) : []
      const editRowInfos = []
      if (editResult) {
        for (let r = 0; r < editResult.rows.length; r++) {
          const identity = rowIdentity(editResult, r, editMeta, editColumns, editKind)
          const token = identity.ok ? identity.token : null
          editRowInfos.push({
            kind: 'existing', rowIndex: r, identity,
            update: token ? activeTableEdit.updates?.[token] || null : null,
            deletion: token ? activeTableEdit.deletes?.[token] || null : null,
          })
        }
        for (const insertDraft of activeTableEdit.inserts) editRowInfos.push({ kind: 'insert', id: insertDraft.id, insert: insertDraft })
      }
      const selectedInsertDraft = (() => {
        if (!editResult) return null
        if (cellEditor?.rowRef?.kind === 'insert') {
          const found = activeTableEdit.inserts.find((entry) => entry.id === cellEditor.rowRef.id)
          if (found) return found
        }
        if (gridSelection?.synthetic) return activeTableEdit.inserts[gridSelection.anchor.row - editResult.rows.length] || null
        return null
      })()
      const renderWireValue = (wire, extraClass = '') => {
        if (!wire) return null
        if (wire.kind === 'null') return h('span', { className: 'dbw-null-pill' }, t('nullValue'))
        if (wire.kind === 'default') return h('span', { className: 'dbw-default-pill' + (extraClass ? ' ' + extraClass : ''), title: t('editDefaultTitle') }, t('editDefault'))
        if (wire.kind === 'boolean') return h('span', { className: 'dbw-cell-boolean' }, wire.value ? 'true' : 'false')
        if (wire.kind === 'text' && wire.value === '') return h('span', { className: 'dbw-empty-cell', 'aria-label': t('emptyString') }, '""')
        return h('span', { className: 'dbw-wire-value', title: String(wire.value) }, cellText(wire.value))
      }
      const editView = editResult ? {
        actualRowCount: editResult.rows.length,
        syntheticCount: activeTableEdit.inserts.length,
        rowClass: (rowIndex) => {
          const info = editRowInfos[rowIndex]
          if (!info) return ''
          if (info.kind === 'insert') return 'dbw-row-staged-insert'
          if (info.deletion) return 'dbw-row-staged-delete'
          if (info.update && Object.keys(info.update.changes || {}).length > 0) return 'dbw-row-staged-update'
          return ''
        },
        rowNumberLabel: (rowIndex) => rowIndex >= editResult.rows.length ? '+' : undefined,
        rowPickTitle: (rowIndex) => rowIndex >= editResult.rows.length
          ? t('editInsertRowPick', { n: rowIndex - editResult.rows.length + 1 })
          : (editRowInfos[rowIndex]?.deletion ? t('editPendingDelete') : undefined),
        cellFor: (rowIndex, colIndex) => {
          const info = editRowInfos[rowIndex]
          const column = editResult.columns[colIndex]
          if (!info || !column) return null
          const colDef = editColumns.find((entry) => entry.name === column.name) || activeTableColumns.find((entry) => entry.name === column.name)
          if (info.kind === 'insert') {
            if (colDef?.generated === true) return { className: 'dbw-cell-generated', state: 'generated', editable: false, title: t('editGeneratedColumn'), content: h('span', { className: 'dbw-generated-cell' }, '—') }
            const wire = Object.hasOwn(info.insert.values, column.name) ? info.insert.values[column.name] : WIRE_DEFAULT
            const editorHere = Boolean(cellEditor && cellEditor.rowRef.kind === 'insert' && cellEditor.rowRef.id === info.id && cellEditor.columnName === column.name && cellEditor.colIndex === colIndex)
            return {
              className: wire.kind === 'default' ? 'dbw-cell-staged-default' : wire.kind === 'null' ? 'dbw-cell-staged-null' : 'dbw-cell-staged-insert',
              state: 'insert', editable: !editInteractionLocked,
              title: t('editInsertCellTitle', { column: column.name }),
              ...(editorHere ? { editor: { text: cellEditor.text } } : { content: renderWireValue(wire) }),
            }
          }
          if (info.deletion) {
            return { className: 'dbw-cell-staged-delete', state: 'delete', editable: false, title: t('editPendingDelete') }
          }
          const changed = info.update && Object.hasOwn(info.update.changes || {}, column.name)
          const token = info.identity.ok ? info.identity.token : null
          const editorHere = Boolean(cellEditor && token && cellEditor.rowRef.kind === 'existing' && cellEditor.rowRef.token === token && cellEditor.columnName === column.name && cellEditor.colIndex === colIndex)
          if (changed) {
            const wire = info.update.changes[column.name]
            return {
              className: 'dbw-cell-modified' + (wire.kind === 'null' ? ' dbw-cell-null' : wire.kind === 'default' ? ' dbw-cell-staged-default' : ''),
              state: 'modified', editable: !editInteractionLocked,
              title: t('editCellModifiedTitle', { column: column.name }),
              ...(editorHere ? { editor: { text: cellEditor.text } } : { content: renderWireValue(wire) }),
            }
          }
          if (editorHere) return { editor: { text: cellEditor.text }, editable: true, state: 'editing' }
          if (!editMeta?.supported) return { editable: false, state: 'readonly', title: editReasonText(editMeta?.reasonCode) }
          if (!editMeta.canUpdate) return { editable: false, state: 'readonly', title: editReasonText(editMeta.reasonCode, 'editUpdateUnsupported') }
          if (colDef?.generated === true) return { editable: false, state: 'generated', title: t('editGeneratedColumn') }
          if (colDef?.primaryKey === true) return { editable: false, state: 'readonly', title: t('editPrimaryKeyReadOnly') }
          return { editable: !editInteractionLocked, state: 'plain' }
        },
        onActivate: (rowIndex, colIndex) => beginCellEdit(rowIndex, colIndex),
        onEditorChange: (text) => { setCellEditor((current) => current ? { ...current, text, intent: null } : current); setEditNotice(null) },
        onEditorConfirm: () => { commitCellEditor() },
        onEditorConfirmAndCommit: () => { const result = commitCellEditor(); if (result.ok) void performTableCommit(result.next) },
        onEditorCancel: cancelCellEditor,
        onCommitShortcut: requestTableCommit,
      } : null

      // Normal inserts are edited directly in the synthetic grid row. Only
      // columns hidden from the current projection need a compact, collapsed
      // auxiliary editor; it never occupies the result body by default.
      const visibleEditColumnNames = new Set((editResult?.columns || []).map((column) => column.name))
      const hiddenInsertColumns = editColumns.filter((column) => column.generated !== true && !visibleEditColumnNames.has(column.name))
      const insertEditorCard = selectedInsertDraft && hiddenInsertColumns.length > 0 ? h('div', { className: 'dbw-insert-editor', 'data-dbw-insert-editor': selectedInsertDraft.id },
        h('div', { className: 'dbw-insert-editor-head' },
          h('button', {
            type: 'button', className: 'dbw-insert-hidden-toggle', 'data-dbw-insert-hidden-toggle': 'true',
            'aria-expanded': insertHiddenOpen,
            onClick: () => setInsertHiddenOpen((open) => !open),
          }, h(Icon, { name: 'chevron', size: 10, className: insertHiddenOpen ? '' : 'dbw-chevron-down' }),
          t('editInsertHiddenToggle', { count: hiddenInsertColumns.length, n: activeTableEdit.inserts.findIndex((entry) => entry.id === selectedInsertDraft.id) + 1 })),
          h('span', { className: 'dbw-hint' }, t('editInsertDefaultHint'))),
        insertHiddenOpen ? h('div', { className: 'dbw-insert-columns', 'data-dbw-insert-hidden-columns': 'true' }, hiddenInsertColumns.map((column) => {
          const wire = Object.hasOwn(selectedInsertDraft.values, column.name) ? selectedInsertDraft.values[column.name] : WIRE_DEFAULT
          const editorHere = Boolean(cellEditor && cellEditor.rowRef.kind === 'insert' && cellEditor.rowRef.id === selectedInsertDraft.id && cellEditor.columnName === column.name)
          return h('div', { key: column.name, className: 'dbw-insert-column-row', 'data-dbw-insert-column': column.name },
            h('button', {
              type: 'button', className: 'dbw-insert-column-name', title: t('editInsertCellTitle', { column: column.name }),
              disabled: editInteractionLocked || !editCanAttempt,
              onClick: () => beginInsertColumnEdit(selectedInsertDraft.id, column.name),
              onDoubleClick: () => beginInsertColumnEdit(selectedInsertDraft.id, column.name),
            },
              h('span', { className: 'dbw-insert-column-title' }, column.name),
              column.primaryKey ? h('span', { className: 'dbw-insert-badge dbw-insert-pk', title: t('primaryKey') }, h(Icon, { name: 'key', size: 10 })) : null,
              column.nullable === false ? h('span', { className: 'dbw-insert-badge' }, 'NOT NULL') : null,
              column.type ? h('span', { className: 'dbw-insert-type' }, column.type) : null),
            h('div', { className: 'dbw-insert-value' },
              editorHere ? h('input', {
                type: 'text', className: 'dbw-cell-editor-input dbw-insert-input', autoFocus: true, spellCheck: false, autoComplete: 'off',
                value: cellEditor.text, 'aria-label': t('editCellInputLabel', { column: column.name }),
                onChange: (event) => editView.onEditorChange(event.target.value),
                onKeyDown: (event) => {
                  event.stopPropagation()
                  if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
                    event.preventDefault()
                    if (event.ctrlKey || event.metaKey) editView.onEditorConfirmAndCommit()
                    else editView.onEditorConfirm()
                  } else if (event.key === 'Escape') { event.preventDefault(); editView.onEditorCancel() }
                },
              }) : h('span', { className: 'dbw-insert-value-display', title: t('editClickToEdit'), onClick: () => beginInsertColumnEdit(selectedInsertDraft.id, column.name) }, renderWireValue(wire)),
              h('button', { type: 'button', className: 'dbw-insert-special', 'data-dbw-insert-null': column.name, disabled: editInteractionLocked || !editCanAttempt, onClick: () => { const next = setInsertCell(activeTableEdit, selectedInsertDraft.id, column.name, WIRE_NULL); storeTableEdit(activeEditKey, next); setCellEditor(null); setEditNotice(null) } }, t('editNullButton')),
              h('button', { type: 'button', className: 'dbw-insert-special', 'data-dbw-insert-empty': column.name, disabled: editInteractionLocked || !editCanAttempt, onClick: () => { const next = setInsertCell(activeTableEdit, selectedInsertDraft.id, column.name, { kind: 'text', value: '' }); storeTableEdit(activeEditKey, next); setCellEditor(null); setEditNotice(null) } }, t('editEmptyButton')),
              h('button', { type: 'button', className: 'dbw-insert-special', 'data-dbw-insert-default': column.name, disabled: editInteractionLocked || !editCanAttempt, onClick: () => { const next = setInsertCell(activeTableEdit, selectedInsertDraft.id, column.name, WIRE_DEFAULT); storeTableEdit(activeEditKey, next); setCellEditor(null); setEditNotice(null) } }, t('editDefault'))
            ))
        })) : null) : null

      const tableToolbar = activeTable ? h('div', { className: 'dbw-table-area', 'data-dbw-table-toolbar': 'true' },
        h('div', { className: 'dbw-table-toolbar', role: 'group', 'aria-label': t('tableViewLabel') },
          h('label', { className: 'dbw-table-filter-field dbw-table-filter-where' },
            h('span', { className: 'dbw-filter-tag' }, t('tableWhere')),
            h('input', {
              type: 'text', className: 'dbw-filter-input', value: activeTableView.where,
              'data-dbw-where': 'true', placeholder: t('wherePlaceholder'), list: tableFilterListId,
              spellCheck: false, autoComplete: 'off', 'aria-label': t('tableWhere'), disabled: tableCommitRunning,
              onChange: (event) => updateTableViewDraft({ where: event.target.value }),
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); applyTableView({ ...activeTableView, where: event.target.value }) } },
            })),
          h('label', { className: 'dbw-table-filter-field dbw-table-filter-order' },
            h('span', { className: 'dbw-filter-tag' }, t('tableOrderBy')),
            h('input', {
              type: 'text', className: 'dbw-filter-input', value: activeTableView.orderBy,
              'data-dbw-order': 'true', placeholder: t('orderPlaceholder'), list: tableFilterListId,
              spellCheck: false, autoComplete: 'off', 'aria-label': t('tableOrderBy'), disabled: tableCommitRunning,
              onChange: (event) => updateTableViewDraft({ orderBy: event.target.value }),
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); applyTableView({ ...activeTableView, orderBy: event.target.value }) } },
            })),
          h('datalist', { id: tableFilterListId }, activeTableColumns.map((column) => h('option', { key: column.name, value: quoteSqlIdentifier(column.name, activeConnection.kind) }))),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary', 'data-dbw-apply-query': 'true', disabled: tableCommitRunning, onClick: () => applyTableView(activeTableView) }, t('applyTableQuery')),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'data-dbw-reset-query': 'true', disabled: tableCommitRunning, onClick: resetTableView }, t('resetTableQuery')),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost dbw-column-manager-btn',
            'aria-expanded': columnsManagerOpen, disabled: activeTableColumns.length === 0 || tableCommitRunning,
            title: activeTableColumns.length === 0 ? t(activeBottom?.status === 'loading' ? 'columnMetaLoading' : 'columnMetaUnavailable') : t('columnManagerTitle'),
            onClick: () => setColumnsManagerOpen((open) => !open),
          }, t('columnManagerButton', { visible: visibleTableColumns.length, total: activeTableColumns.length })),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'data-dbw-filter-cell': 'true',
            disabled: !selectedCellInfo || selectedCellLossy || tableCommitRunning, title: selectedCellLossy ? t('selectedCellUnavailable') : t('selectCellFilter'),
            onClick: appendWhereFilter,
          }, t('selectCellFilter')),
          selectedCellInfo
            ? h('span', { className: 'dbw-selected-cell-label', title: selectedCellLossy ? t('selectedCellUnavailable') : undefined },
              t('selectedCell', { column: selectedCellInfo.name }) + ' · ' + (selectedCellInfo.value === null || selectedCellInfo.value === undefined ? t('selectedCellNull') : selectedCellInfo.value === '' ? t('selectedCellEmpty') : cellText(selectedCellInfo.value)))
            : null),
        h('div', { className: 'dbw-edit-toolbar', 'data-dbw-edit-toolbar': 'true', role: 'group', 'aria-label': t('editToolbarLabel') },
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'data-dbw-add-row': 'true',
            disabled: editInteractionLocked || !editCanAttempt || !editMeta?.canInsert,
            title: !editMeta?.supported ? editReasonText(editMeta?.reasonCode) : !editMeta?.canInsert ? t('editInsertUnsupported') : t('editAddRowTitle'),
            onClick: beginInsertRow,
          }, h(Icon, { name: 'plus', size: 12 }), t('editAddRow')),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'data-dbw-delete-row': 'true',
            disabled: editInteractionLocked || !editCanAttempt || !gridSelection?.anchor,
            title: t('editDeleteRowTitle'), onClick: stageDeleteSelectedRow,
          }, h(Icon, { name: 'trash', size: 12 }), t('editDeleteRow')),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'data-dbw-undo-selected': 'true',
            disabled: editInteractionLocked || editSummary.pending === 0 || !gridSelection?.anchor,
            title: t('editUndoSelectedTitle'), onClick: undoSelectedEdits,
          }, t('editUndoSelected')),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'data-dbw-undo-all': 'true',
            disabled: editInteractionLocked || editSummary.pending === 0,
            onClick: undoAllTableEdits,
          }, t('editUndoAll')),
          h('span', { className: 'dbw-edit-counts', 'data-dbw-edit-counts': 'true', role: 'status' },
            h('span', { className: 'dbw-edit-count dbw-edit-count-update', 'data-dbw-edit-updates': String(editSummary.updates) }, t('editCountUpdates', { count: editSummary.updates })),
            h('span', { className: 'dbw-edit-count dbw-edit-count-insert', 'data-dbw-edit-inserts': String(editSummary.inserts) }, t('editCountInserts', { count: editSummary.inserts })),
            h('span', { className: 'dbw-edit-count dbw-edit-count-delete', 'data-dbw-edit-deletes': String(editSummary.deletes) }, t('editCountDeletes', { count: editSummary.deletes }))),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary dbw-edit-commit', 'data-dbw-commit-edits': 'true',
            disabled: !editHasPending || editInteractionLocked || !editCanAttempt,
            title: t('editCommitTitle'), onClick: requestTableCommit,
          }, tableCommitRunning ? h('span', { className: 'dbw-spin' }) : h(Icon, { name: 'check', size: 12 }),
          t(tableCommitRunning ? 'editCommitting' : 'editCommit', { count: editSummary.pending }))),
        activeTableEdit.unknown ? h('div', { className: 'dbw-edit-unknown', role: 'alert', 'data-dbw-edit-unknown': 'true' },
          h('span', null, t('editOutcomeUnknown')), h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', 'data-dbw-ack-unknown': 'true', disabled: tableCommitRunning, onClick: acknowledgeUnknownCommit }, t('editUnknownAcknowledge'))) : null,
        editNotice ? h('div', {
          className: 'dbw-edit-notice ' + (editNotice.ok ? 'dbw-edit-notice-ok' : 'dbw-edit-notice-error'),
          role: editNotice.ok ? 'status' : 'alert', 'data-dbw-edit-notice': editNotice.ok ? 'ok' : 'error', 'aria-live': 'polite',
        }, editNotice.text) : null,
        editHasPending ? h('div', { className: 'dbw-edit-memory-note', 'data-dbw-edit-memory-note': 'true', role: 'note' }, t('editMemoryOnlyNotice')) : null,
        editResult && editMeta && !editMeta.supported ? h('div', { className: 'dbw-note-warn', 'data-dbw-edit-capability': 'unsupported' }, editReasonText(editMeta.reasonCode)) : null,
        editResult && editMeta?.supported && !editMeta.canUpdate ? h('div', { className: 'dbw-edit-insert-only', 'data-dbw-edit-capability': 'insert-only', role: 'note' },
          editReasonText(editMeta.reasonCode || 'editNoPrimaryKey')) : null,
        hiddenEditPrimaryKey.length > 0 && editMeta?.canUpdate ? h('div', { className: 'dbw-note-warn dbw-edit-hidden-pk', 'data-dbw-edit-hidden-pk': hiddenEditPrimaryKey.join(',') },
          h('span', null, t('editHiddenPrimaryKeyHint', { columns: hiddenEditPrimaryKey.join(', ') })),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm', 'data-dbw-edit-show-pk': 'true', disabled: tableCommitRunning,
            onClick: () => applyTableView({ ...activeTableView, hiddenColumns: (activeTableView.hiddenColumns || []).filter((name) => !hiddenEditPrimaryKey.includes(name)), ...(editColumns.some((column) => column.generated === true && hiddenEditPrimaryKey.includes(column.name)) ? { includeGenerated: true } : {}) }),
          }, t('editShowPrimaryKeys'))) : null,
        cellEditor ? h('div', { className: 'dbw-cell-edit-bar', 'data-dbw-cell-editor': 'true', role: 'group', 'aria-label': t('editCellEditorLabel') },
          h('span', { className: 'dbw-cell-edit-title' }, t('editingCell', { column: cellEditor.columnName })),
          h('span', { className: 'dbw-hint' }, t('editCellKeysHint')),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary', 'data-dbw-editor-confirm': 'true', onMouseDown: (event) => event.preventDefault(), onClick: () => commitCellEditor() }, t('editConfirmLocal')),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', 'data-dbw-editor-null': 'true', onMouseDown: (event) => event.preventDefault(), onClick: () => commitCellEditor(WIRE_NULL) }, t('editNullButton')),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', 'data-dbw-editor-empty': 'true', onMouseDown: (event) => event.preventDefault(), onClick: () => commitCellEditor({ kind: 'text', value: '' }) }, t('editEmptyButton')),
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm', 'data-dbw-editor-default': 'true', onMouseDown: (event) => event.preventDefault(),
            disabled: editKind === 'sqlite' && cellEditor.rowRef.kind === 'existing',
            title: editKind === 'sqlite' && cellEditor.rowRef.kind === 'existing' ? t('editDefaultUpdateUnsupported') : t('editDefaultTitle'),
            onClick: () => commitCellEditor(WIRE_DEFAULT),
          }, t('editDefault')),
          h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'data-dbw-editor-cancel': 'true', onMouseDown: (event) => event.preventDefault(), onClick: cancelCellEditor }, t('editCancelLocal'))) : null,
        insertEditorCard,
        columnsManagerOpen && activeTable ? h('div', { className: 'dbw-column-manager', role: 'region', 'aria-label': t('columnManagerTitle'), 'data-dbw-column-manager': 'true' },
          activeTableColumns.length === 0
            ? h('div', { className: 'dbw-hint' }, t(activeBottom?.status === 'loading' ? 'columnMetaLoading' : 'columnMetaUnavailable'))
            : h(Fragment, null,
              h('div', { className: 'dbw-column-manager-head' },
                h('input', {
                  type: 'search', className: 'dbw-column-search', value: activeTableView.columnSearch,
                  placeholder: t('columnSearchPlaceholder'), 'aria-label': t('columnSearchPlaceholder'), 'data-dbw-column-search': 'true',
                  onChange: (event) => updateTableViewDraft({ columnSearch: event.target.value }),
                }),
                h('div', { className: 'dbw-column-manager-actions' },
                  h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => setFilteredColumnsVisibility(true) }, t('columnSelectFiltered')),
                  h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => setFilteredColumnsVisibility(false) }, t('columnClearFiltered')),
                  h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => { setCopyState(null); applyTableView({ ...activeTableView, hiddenColumns: [], columnSearch: '', includeGenerated: true }) } }, t('columnRestoreDefault')),
                  h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', onClick: () => setColumnsManagerOpen(false) }, t('ddlClose')))),
              hasGeneratedColumns ? h('div', { className: 'dbw-hint', 'data-dbw-generated-note': 'true' }, t('columnGeneratedDefault')) : null,
              h('div', { className: 'dbw-column-list' }, filteredManagerColumns.length === 0
                ? h('div', { className: 'dbw-hint' }, t('databaseNoMatches'))
                : filteredManagerColumns.map((column) => h('label', { key: column.name, className: 'dbw-column-item' },
                  h('input', {
                    type: 'checkbox', checked: !hiddenTableColumns.has(column.name), 'data-dbw-column-toggle': column.name,
                    onChange: (event) => toggleColumnVisibility(column.name, event.target.checked),
                  }),
                  h('span', { className: 'dbw-column-item-name' }, column.name),
                  column.primaryKey ? h('span', { className: 'dbw-column-item-key', title: t('primaryKey') }, h(Icon, { name: 'key', size: 11 })) : null,
                  column.type ? h('span', { className: 'dbw-column-item-type' }, column.type) : null))))) : null,
        h('div', { className: 'dbw-table-scope', 'data-dbw-query-scope': 'true', role: 'status' },
          h('span', { className: 'dbw-scope-label' }, t('tableQueryScope')),
          appliedTableQuery && (appliedTableQuery.where || appliedTableQuery.orderBy)
            ? h('code', null, [appliedTableQuery.where ? 'WHERE ' + appliedTableQuery.where : '', appliedTableQuery.orderBy ? 'ORDER BY ' + appliedTableQuery.orderBy : ''].filter(Boolean).join(' · '))
            : null,
          h('span', { className: 'dbw-scope-count' }, t('resultStatsColumns', { count: activeBottom?.result?.columns?.length ?? visibleTableColumns.length }))),
        executedTableSql
          ? h('details', { className: 'dbw-executed-sql' },
            h('summary', null, t('tableExecutedSql')),
            h('pre', { 'data-dbw-executed-sql': 'true' }, executedTableSql))
          : null) : null

      const extractorResult = activeConnection && activeBottom?.status === 'success' && activeBottom.result && Array.isArray(activeBottom.result.columns) && activeBottom.result.columns.length > 0 ? activeBottom.result : null
      const extractorRange = extractorResult ? extractionRange(extractorResult, gridSelection) : null
      const extractorContext = extractorResult ? {
        kind: activeConnection.kind,
        database: activeBottom.source === 'table' ? activeBottom.meta?.database || null : null,
        schema: activeBottom.source === 'table' ? activeBottom.meta?.schema || null : null,
        table: activeBottom.source === 'table' ? activeBottom.meta?.table || null : null,
        tableType: activeBottom.source === 'table' ? activeBottom.meta?.tableType || null : null,
        columnsMeta: activeBottom.source === 'table' ? activeTableColumns : [],
        header: extractorHeader, t,
      } : null
      const extractorOffset = extractorResult && Number.isInteger(extractorResult.offset) ? extractorResult.offset : (activeTable && activeBottom?.page ? activeBottom.page.offset : 0)
      let extractorRangeLabel = ''
      if (extractorResult && extractorRange) {
        if (extractorRange.mode === 'page') {
          extractorRangeLabel = extractorRange.rowIndices.length === 0
            ? t('extractorEmptyPage', { cols: extractorResult.columns.length })
            : t('extractorPageRange', { from: extractorOffset + 1, to: extractorOffset + extractorRange.rowIndices.length, cols: extractorResult.columns.length })
        } else if (extractorRange.mode === 'row') {
          extractorRangeLabel = t('extractorRowRange', { row: extractorOffset + extractorRange.rowIndices[0] + 1, cols: extractorResult.columns.length })
        } else if (extractorRange.mode === 'none') {
          extractorRangeLabel = t('extractorDraftRowNoData')
        } else if (extractorRange.mode === 'cell') {
          extractorRangeLabel = t('extractorCellRange', { row: extractorOffset + extractorRange.rowIndices[0] + 1, column: extractorResult.columns[extractorRange.colIndices[0]].name })
        } else {
          const rs = extractorRange.rowIndices
          const cs = extractorRange.colIndices
          extractorRangeLabel = t('extractorRectRange', { r1: extractorOffset + rs[0] + 1, r2: extractorOffset + rs[rs.length - 1] + 1, c1: cs[0] + 1, c2: cs[cs.length - 1] + 1 })
        }
      }
      const extractorAvailability = {}
      if (extractorResult) for (const format of EXTRACT_FORMATS) extractorAvailability[format] = extractionFormatAvailable(extractorResult, format, extractorRange, extractorContext)
      const activeExtractorAvailability = extractorResult ? extractorAvailability[extractorFormat] || { ok: false, reasonKey: 'extractUnknownFormat' } : { ok: false, reasonKey: 'extractEmpty' }
      const extractorHeaderApplies = ['csv', 'tsv', 'pipe', 'semicolon', 'markdown'].includes(extractorFormat)
      const extractorHasRows = Boolean(extractorResult && extractorRange && extractorRange.rowIndices.length > 0)
      const extractorControls = extractorResult ? h('div', { className: 'dbw-extractor', 'data-dbw-extractor': 'true' },
        h('div', { className: 'dbw-extractor-bar' },
          h('button', {
            type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-ghost', 'aria-expanded': extractorOpen,
            'data-dbw-extractor-toggle': 'true', onClick: () => setExtractorOpen((open) => !open),
          }, h(Icon, { name: 'download', size: 12 }), t('extractorTitle'), h(Icon, { name: 'chevron', size: 10, className: 'dbw-chevron-down' }))),
        extractorOpen ? h('div', { className: 'dbw-extractor-panel', role: 'region', 'aria-label': t('extractorTitle') },
          h('div', { className: 'dbw-extractor-grid' },
            h('label', { className: 'dbw-extractor-field' },
              h('span', null, t('extractorFormatLabel')),
              h('select', {
                className: 'dbw-select', 'data-dbw-extractor-format': 'true', value: extractorFormat,
                onChange: (event) => { setExtractorFormat(event.target.value); setExtractorState(null) },
              }, EXTRACT_FORMATS.map((format) => {
                const available = extractorAvailability[format]
                return h('option', { key: format, value: format, disabled: !available.ok }, t('fmt.' + format) + (available.ok ? '' : ' — ' + t(available.reasonKey)))
              }))),
            h('label', { className: 'dbw-extractor-check' },
              h('input', {
                type: 'checkbox', checked: extractorHeader, disabled: !extractorHeaderApplies, 'data-dbw-extractor-header': 'true',
                onChange: (event) => setExtractorHeader(event.target.checked),
              }), h('span', null, t('extractorHeader')))),
          h('div', { className: 'dbw-extractor-scope', 'data-dbw-extractor-range': 'true' },
            h('span', { className: 'dbw-scope-label' }, t('extractorScopeLabel')), h('span', null, extractorRangeLabel)),
          !activeExtractorAvailability.ok ? h('div', { className: 'dbw-note-warn', role: 'note' }, t(activeExtractorAvailability.reasonKey)) : null,
          h('div', { className: 'dbw-extractor-actions' },
            h('button', {
              type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary', 'data-dbw-extractor-copy': 'true',
              disabled: !activeExtractorAvailability.ok || !extractorHasRows, onClick: () => { void copyExtraction() },
            }, h(Icon, { name: 'copy', size: 12 }), t('extractorCopy')),
            h('button', {
              type: 'button', className: 'dbw-btn dbw-btn-sm', 'data-dbw-extractor-download': 'true',
              disabled: !activeExtractorAvailability.ok || !extractorHasRows, onClick: downloadExtraction,
            }, h(Icon, { name: 'download', size: 12 }), t('extractorExport'))),
          extractorState
            ? h('div', {
              className: 'dbw-extractor-status ' + (extractorState.ok ? 'dbw-copy-status' : 'dbw-copy-error'), role: extractorState.ok ? 'status' : 'alert',
              'data-dbw-extractor-status': extractorState.ok ? 'ok' : 'error',
            }, extractorState.text)
            : null) : null) : null

      const rightPane = h('div', { className: 'dbw-right' },
        editorPane,
        h(ResultPane, {
          t, bottom: activeConnection ? activeBottom : null, connection: activeConnection, copyState,
          onRetryTable: retryTable,
          onPrevPage: () => moveTablePage(-1),
          onNextPage: () => moveTablePage(1),
          onCopy: () => { void copyResult() },
          onExport: exportResult,
          resultToolbar: h(Fragment, null, tableToolbar, extractorControls),
          gridSelection,
          onSelectCell: selectGridCell,
          onSelectRow: selectGridRow,
          onSortColumn: activeTable ? applyHeaderSort : undefined,
          sortDirectionFor: activeTable ? sortDirectionFor : undefined,
          onCopySelected: extractorResult ? () => { void copyExtraction() } : undefined,
          editView: activeTable ? editView : null,
          tableLocked: tableCommitRunning,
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
            onClick: () => { if (activeConnection) requestEditConnection(activeConnection) },
          }, h(Icon, { name: 'edit', size: 14 })),
          h('button', {
            type: 'button', className: 'dbw-icon-btn dbw-danger-hover', title: t('deleteConnection'), 'aria-label': t('deleteConnection'),
            disabled: !activeConnection || refreshing,
            onClick: () => { if (activeConnection) requestDeleteConnection(activeConnection) },
          }, h(Icon, { name: 'trash', size: 14 }))),
        h(SourceTreeV2, {
          t, connections, connectionStatus: connectionState.status,
          connectionsError: connectionState.error, selectedId, catalogs: state.catalogs, metadata: state.metadata,
          selectedDatabaseByConn: state.selectedDatabaseByConn, selectedSchemaByConn: state.selectedSchemaByConn,
          expandedKeys: state.expandedKeys, activeTable,
          expandedGroups: state.expandedGroups || {}, onToggleGroup: toggleObjectGroup,
          onRetryConnections: () => { const id = getSnapshot().workspaceId; if (id) void loadConnectionsShared(id, { force: true }).catch(() => {}) },
          onAdd: () => setDialog({ mode: 'new' }),
          onToggleRoot: toggleRoot,
          onToggleKey: toggleKey,
          onRetryCatalog: (connection) => { const id = getSnapshot().workspaceId; if (id) void loadCatalogShared(id, connection.id, { force: true }).catch(() => {}) },
          onRetryMeta: retryMeta,
          onSelectDatabase: selectDatabase,
          onSelectSchema: selectSchema,
          onOpenTable: openTable,
          onOpenRoutine: openRoutine,
          onContextMenu: buildContextMenu,
        }),
        leftFoot)

      const transferDialogView = transferDialog ? (() => {
        const job = transferDialog
        const opLabel = t('transferOp.' + job.operation)
        const targetLabel = job.connectionName + (job.database ? ' · ' + job.database : '') + (job.schema ? ' · ' + job.schema : '') + (job.kind === 'sqlite' && job.operation !== 'export' ? ' · ' + (job.kind === 'sqlite' ? (job.connectionSummary || 'SQLite') : '') : '')
        const riskKey = job.operation === 'export' ? 'transferRiskExport'
          : job.operation === 'runSql' ? 'transferRiskRunSql'
            : job.kind === 'sqlite' ? 'transferRiskImportSqlite'
              : job.kind === 'postgres' ? 'transferRiskImportPg' : 'transferRiskImportMysql'
        const toolLabelKeys = { mysqldump: 'transferMysqldumpLabel', mysql: 'transferMysqlLabel', pg_dump: 'transferPgDumpLabel', pg_restore: 'transferPgRestoreLabel', psql: 'transferPsqlLabel' }
        const toolFields = nativeToolsFor(job.kind, job.operation)
        const res = job.result
        const resStatus = res ? (res.cancelled ? 'cancelled' : (res.status || (res.ok ? 'success' : 'error'))) : null
        const resTitle = resStatus === 'success'
          ? t('transferSuccess', { op: opLabel, code: res.exitCode ?? 0, ms: res.durationMs ?? 0 })
          : resStatus === 'cancelled' ? t('transferCancelled')
            : resStatus === 'error' ? t('transferFailed', { op: opLabel, code: res.exitCode ?? '—', ms: res.durationMs ?? '—' }) : ''
        const partialRisk = job.operation !== 'export' && (resStatus === 'error' || resStatus === 'cancelled' || res?.mayHavePartialEffect || job.error)
        const closeTransfer = () => { if (!job.running) setTransferDialog(null) }
        return h('div', {
          className: 'dbw-modal-backdrop', role: 'presentation',
          onMouseDown: (event) => { if (event.target === event.currentTarget && !job.running) setTransferDialog(null) },
        }, h('div', {
          className: 'dbw-modal dbw-transfer-modal', role: 'dialog', 'aria-modal': 'true',
          'aria-label': t('transferTitle', { operation: opLabel, target: job.connectionName }),
          'data-dbw-transfer-dialog': job.operation,
        },
          h('div', { className: 'dbw-modal-head' },
            h('div', { className: 'dbw-transfer-heading' },
              h('h2', { className: 'dbw-modal-title' }, t('transferTitle', { operation: opLabel, target: job.connectionName })),
              h('div', { className: 'dbw-hint' }, t('transferTarget') + '：' + targetLabel)),
            h('button', { type: 'button', className: 'dbw-icon-btn', 'aria-label': t('transferClose'), title: t('transferClose'), disabled: job.running, onClick: closeTransfer }, h(Icon, { name: 'x', size: 13 }))),
          h('div', { className: 'dbw-modal-body dbw-transfer-body' },
            h('div', { className: 'dbw-transfer-target', 'data-dbw-transfer-target': 'true' },
              h('span', { className: 'dbw-transfer-engine-pill' }, job.kind === 'mysql' ? 'MySQL / mysqldump · mysql' : job.kind === 'postgres' ? 'PostgreSQL / pg_dump · pg_restore · psql' : 'SQLite / Node DatabaseSync · worker'),
              h('span', { className: 'dbw-hint' }, targetLabel)),
            h('div', { className: 'dbw-note-warn dbw-transfer-risk', 'data-dbw-transfer-risk': 'true', role: 'note' }, t(riskKey)),
            h('div', { className: 'dbw-transfer-fields' },
              job.operation === 'export'
                ? h('label', { className: 'dbw-field dbw-transfer-field' },
                  h('span', { className: 'dbw-label' }, t('transferOutputPath')),
                  h('input', {
                    type: 'text', className: 'dbw-input', value: job.outputPath, disabled: job.running,
                    'data-dbw-transfer-field': 'outputPath', placeholder: 'dbw-export.sql', spellCheck: false, autoComplete: 'off',
                    onChange: (event) => updateTransferDialog({ outputPath: event.target.value }),
                  }))
                : h('label', { className: 'dbw-field dbw-transfer-field' },
                  h('span', { className: 'dbw-label' }, t('transferInputPath')),
                  h('input', {
                    type: 'text', className: 'dbw-input', value: job.inputPath, disabled: job.running,
                    'data-dbw-transfer-field': 'inputPath', placeholder: job.operation === 'runSql' ? 'scripts/update.sql' : 'backup.sql', spellCheck: false, autoComplete: 'off',
                    onChange: (event) => updateTransferDialog({ inputPath: event.target.value }),
                  })),
              job.operation === 'import' && job.kind === 'sqlite'
                ? h('label', { className: 'dbw-field dbw-transfer-field' },
                  h('span', { className: 'dbw-label' }, t('transferTargetPath')),
                  h('input', {
                    type: 'text', className: 'dbw-input', value: job.targetPath, disabled: job.running,
                    'data-dbw-transfer-field': 'targetPath', placeholder: 'restored.sqlite', spellCheck: false, autoComplete: 'off',
                    onChange: (event) => updateTransferDialog({ targetPath: event.target.value }),
                  })) : null),
            toolFields.length > 0 ? h('div', { className: 'dbw-transfer-tools' },
              h('div', { className: 'dbw-transfer-section-title' }, t('transferToolsSection')),
              h('div', { className: 'dbw-transfer-fields' }, toolFields.map((name) => h('label', { key: name, className: 'dbw-field dbw-transfer-field' },
                h('span', { className: 'dbw-label' }, t(toolLabelKeys[name] || name)),
                h('input', {
                  type: 'text', className: 'dbw-input', value: job.tools?.[name] || '', disabled: job.running,
                  'data-dbw-transfer-tool': name, placeholder: t('transferToolAuto'), spellCheck: false, autoComplete: 'off',
                  onChange: (event) => updateTransferDialog((current) => ({ tools: { ...(current.tools || {}), [name]: event.target.value } })),
                }))))) : null,
            h('div', { className: 'dbw-hint' }, t('transferWorkspaceHint')),
            job.error ? h('div', { className: 'dbw-error-box', role: 'alert', 'data-dbw-transfer-error': job.error.code || 'error' },
              h('div', { className: 'dbw-error-box-head' }, h(Icon, { name: 'alert', size: 15 }), h('span', null, job.error.code || 'ERROR')),
              h('div', { className: 'dbw-error-detail' }, formatError(t, job.error, { detail: true }))) : null,
            job.running ? h('div', { className: 'dbw-loading-result dbw-transfer-running', role: 'status', 'data-dbw-transfer-running': 'true' },
              h('span', { className: 'dbw-spin' }), t(job.cancelling ? 'transferCancelling' : 'transferRunning')) : null,
            res ? h('div', { className: 'dbw-transfer-result dbw-transfer-' + resStatus, 'data-dbw-transfer-result': resStatus, role: 'status' },
              h('div', { className: 'dbw-transfer-result-title' }, h(Icon, { name: resStatus === 'success' ? 'check' : 'alert', size: 14 }), h('span', null, resTitle)),
              res.outputPath ? h('div', { className: 'dbw-transfer-artifact' }, h('span', { className: 'dbw-scope-label' }, t('transferOutput')), h('code', { 'data-dbw-transfer-output': 'true' }, res.outputPath)) : null,
              partialRisk ? h('div', { className: 'dbw-note-warn', 'data-dbw-transfer-partial': 'true' }, t('transferPartial')) : null,
              h('div', { className: 'dbw-transfer-log-title' }, t('transferLog') + (res.logTruncated ? ' · ' + t('transferLogTruncated') : '')),
              h('pre', { className: 'dbw-transfer-log', tabIndex: 0, 'data-dbw-transfer-log': 'true' }, res.log && String(res.log).length > 0 ? res.log : t('transferNoLog'))) : null),
          h('div', { className: 'dbw-transfer-foot' },
            job.running
              ? h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-danger', 'data-dbw-transfer-cancel': 'true', disabled: job.cancelling, onClick: cancelTransfer }, t(job.cancelling ? 'transferCancelling' : 'transferCancel'))
              : h(Fragment, null,
                h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', onClick: closeTransfer }, t('transferClose')),
                h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary', 'data-dbw-transfer-run': 'true', onClick: () => { void runTransfer() } }, t('transferRun'))))))
      })() : null

      return h(Fragment, null,
        h('style', { 'data-dbw-style': 'main' }, CSS),
        h('div', { className: 'dbw-root' }, topbar, h('div', { className: 'dbw-body' }, leftPane, rightPane)),
        contextMenu
          ? h(ObjectContextMenu, { t, menu: contextMenu, onClose: () => setContextMenu(null) })
          : null,
        transferDialogView,
        ddlDialog
          ? h('div', {
            className: 'dbw-modal-backdrop', role: 'presentation',
            onMouseDown: (event) => { if (event.target === event.currentTarget) { ddlSeqRef.current += 1; setDdlDialog(null) } },
          }, h('div', { className: 'dbw-modal dbw-ddl-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('ddlDialogTitle', { name: ddlDialog.name }) },
            h('div', { className: 'dbw-modal-head' },
              h('div', { className: 'dbw-ddl-title-wrap' },
                h('h2', { className: 'dbw-modal-title' }, t('ddlDialogTitle', { name: ddlDialog.name })),
                h('div', { className: 'dbw-hint' }, ddlDialog.connectionName)),
              h('button', {
                type: 'button', className: 'dbw-icon-btn', 'aria-label': t('ddlClose'), title: t('ddlClose'),
                onClick: () => { ddlSeqRef.current += 1; setDdlDialog(null) },
              }, h(Icon, { name: 'x', size: 13 }))),
            h('div', { className: 'dbw-modal-body dbw-ddl-body' },
              ddlDialog.loading
                ? h('div', { className: 'dbw-loading-result', role: 'status' }, h('span', { className: 'dbw-spin' }), t('ddlLoading'))
                : ddlDialog.error
                  ? h('div', { className: 'dbw-error-box', role: 'alert' },
                    h('div', { className: 'dbw-error-box-head' }, h(Icon, { name: 'alert', size: 15 }),
                      h('span', null, t('ddlFailed')), ddlDialog.error.code ? h('span', { className: 'dbw-error-code' }, ddlDialog.error.code) : null),
                    h('div', { className: 'dbw-error-detail' }, formatError(t, ddlDialog.error, { detail: true })))
                  : h('pre', { className: 'dbw-ddl-pre', 'data-dbw-ddl': 'true', tabIndex: 0 }, ddlDialog.sql || '')),
            h('div', { className: 'dbw-ddl-foot' },
              ddlCopyState
                ? h('span', { className: 'dbw-copy-status' + (ddlCopyState.ok ? '' : ' dbw-copy-error'), role: 'status' }, ddlCopyState.text)
                : h('span', null),
              h('div', { className: 'dbw-ddl-actions' },
                h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm', onClick: () => { ddlSeqRef.current += 1; setDdlDialog(null) } }, t('ddlClose')),
                h('button', { type: 'button', className: 'dbw-btn dbw-btn-sm dbw-btn-primary', disabled: ddlDialog.loading || Boolean(ddlDialog.error), onClick: () => { void copyDdlDialogText() } }, h(Icon, { name: 'copy', size: 12 }), t('ddlCopy'))))))
          : null,
        dialog
          ? h(ConnectionDialog, {
            key: dialog.mode === 'edit' ? 'edit-' + dialog.connection.id : 'new',
            t, mode: dialog.mode, connection: dialog.connection || null, workspaceId,
            credentialStorage: state.credentialStorage || 'unavailable',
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
        EXTRACT_FORMATS, extractionRange, extractionFormatAvailable, formatExtraction, dialectQuote, dialectQualified,
      }),
    }
  },
})
