# 二丫原子动作清单 · 全登记面报告（ALL-01/ALL-02 收口）

> 生成器：`scripts/erya-action-manifest.mjs`；清单：`action-manifest.json`。
> 基线：v0.4.0-dev.373 · 主 IPC 167 通道 · 日历合同 14 通道 · 设计基线 160 行 · NF 领域 79 个动作 · 设置键 23 个 · GenOffice Home 91 个方法 · 编辑器 6 个 · ERYA 输入 8 / 气泡 10 / 设置 33 / 数据 6 / 工作台 12 / WEB 13。
> 本报告已覆盖当前清单全部已登记面；字段级细节与 testId 已补齐，42 个已登记工具完成运行验收并按 verified 公布。

## 1. 覆盖概览

| 指标 | 数值 | 说明 |
| --- | --- | --- |
| 清单总行 | 549 | 含退役通道 |
| U 分母候选 | 454 | 排除内部 I 与退役通道 |
| 已登记工具 | 42 | registry.ts 当前 42 个工具；其中已验收 42、preview 0 |
| 计划工具 | 398 | 有拟 toolId，尚未登记 |
| 无工具（含交接/受控分支） | 14 | 需领域适配或人工接管 |
| 已验收 V | 42 | 已按逐动作运行验收通过；未验收工具不得公布可用 |
| 测试引用（现有/计划） | 454 / 0 | 现有测试文件映射；未覆盖的标 planned |
| 仅人工交接 H | 11 | 不计入自动覆盖 |
| unknown | 0 | 当前清单已清零；字段级细节见下方限制 |

## 2. 分布

| 维度 | 分布 |
| --- | --- |
| 策略 | H:72 · N:63 · R:112 · W:207 |
| 阶段 | A:62 · A/B/E:9 · B:5 · B/E:17 · C:19 · E:204 · F:36 · G:89 · W:13 |
| 能力状态 | deprecated:17 · implemented:352 · planned:88 · unsupported:50 · verified:42 |
| 工具状态 | none:14 · planned:398 · verified:42 |

## 3. 2026-12-05 新增通道的首轮决定

以下通道不在设计文档 §2.2 的 160 行基线内，按当前源码补齐接入决定；均尚未登记为二丫工具。

| actionId | 通道 | 策略 | 调用模式 | toolId | 阶段 |
| --- | --- | --- | --- | --- | --- |
| N-backup.create | backup.create | W | approval | native.backup.create | F |
| N-backup.restart | backup.restart | H | approval | native.backup.restart | F |
| N-backup.restoreFromFile | backup.restoreFromFile | H | approval | native.backup.restoreFromFile | F |
| N-download.close | download.close | N | auto | native.download.close | E |
| N-download.installMedia | download.installMedia | H | approval | native.download.installMedia | F |
| N-download.mediaState | download.mediaState | R | auto | native.download.mediaState | E |
| N-download.open | download.open | N | auto | native.download.open | E |
| N-download.preview | download.preview | R | auto | native.download.preview | E |
| N-download.scan | download.scan | R | auto | native.download.scan | E |
| N-download.start | download.start | W | approval | native.download.start | E |
| N-file.image.read | file.image.read | I | internal | — | E |
| N-file.image.saveAs | file.image.saveAs | I | internal | — | E |
| N-file.image.write | file.image.write | I | internal | — | E |
| N-file.resourceToken | file.resourceToken | I | internal | — | E |
| N-mail.source.read | mail.source.read | R | auto | native.mail.source.read | C |
| N-tab.maintenance | tab.maintenance | H | approval | native.tab.maintenance | E |
| N-tab.moveToPane | tab.moveToPane | W | approval | native.tab.moveToPane | E |
| N-tab.moveToWorkspace | tab.moveToWorkspace | W | approval | native.tab.moveToWorkspace | E |
| N-tab.setFrozen | tab.setFrozen | W | approval | native.tab.setFrozen | E |
| N-tab.setPinned | tab.setPinned | W | approval | native.tab.setPinned | E |
| N-tab.transferToPane | tab.transferToPane | W | approval | native.tab.transferToPane | E |
| N-ui.find.close | ui.find.close | N | auto | native.ui.find.close | E |
| N-ui.find.open | ui.find.open | N | auto | native.ui.find.open | E |
| N-ui.find.query | ui.find.query | R | auto | native.ui.find.query | E |
| N-ui.pointer.centerInSidebar | ui.pointer.centerInSidebar | I | internal | — | E |
| N-ui.sessionLayout.get | ui.sessionLayout.get | R | auto | native.ui.sessionLayout.get | E |
| N-ui.sessionLayout.set | ui.sessionLayout.set | W | approval | native.ui.sessionLayout.set | E |
| N-ui.splitLayout.get | ui.splitLayout.get | R | auto | native.ui.splitLayout.get | E |
| N-ui.splitLayout.set | ui.splitLayout.set | W | approval | native.ui.splitLayout.set | E |
| N-ui.statusbar.anchors | ui.statusbar.anchors | I | internal | — | E |
| N-ui.workspace.maintenanceMenu | ui.workspace.maintenanceMenu | I | internal | — | E |
| N-workspace.icon.select | workspace.icon.select | W | approval | native.workspace.icon.select | E |
| N-workspace.metrics | workspace.metrics | R | auto | native.workspace.metrics | E |
| N-workspace.partitions.delete | workspace.partitions.delete | H | approval | native.workspace.partitions.delete | F |
| N-workspace.partitions.inspect | workspace.partitions.inspect | R | auto | native.workspace.partitions.inspect | F |
| N-workspace.partitions.quarantine | workspace.partitions.quarantine | H | approval | native.workspace.partitions.quarantine | F |
| N-workspace.partitions.restore | workspace.partitions.restore | H | approval | native.workspace.partitions.restore | F |
| N-workspace.restoreTabs | workspace.restoreTabs | W | approval | native.workspace.restoreTabs | E |

## 4. NF 领域动作（2026-12-05，第 2/6 步）

覆盖笔记本/笔记/任务/画布便签/邮件草稿与界面/布局/页内操作/查看器/系统/DevTools/扩展，共 79 个动作；画布 resize/媒体/视口类按完整画布 E 批登记为 planned。

| actionId | 操作 | 策略 | 能力状态 | toolId | 阶段 |
| --- | --- | --- | --- | --- | --- |
| NF-CANVAS/createSticky | createSticky | W | verified | sticky.create | B |
| NF-CANVAS/delete | delete | H | planned | sticky.delete | E |
| NF-CANVAS/deleteMedia | deleteMedia | H | planned | canvas.deleteMedia | E |
| NF-CANVAS/importMedia | importMedia | H | planned | canvas.importMedia | E |
| NF-CANVAS/layoutStickies | layoutStickies | W | verified | sticky.layout | B |
| NF-CANVAS/move | move | W | verified | sticky.move | B |
| NF-CANVAS/moveMedia | moveMedia | W | planned | canvas.moveMedia | E |
| NF-CANVAS/pan | pan | N | planned | canvas.pan | E |
| NF-CANVAS/readSelection | readSelection | R | verified | sticky.read | B |
| NF-CANVAS/resetViewport | resetViewport | N | planned | canvas.resetViewport | E |
| NF-CANVAS/resize | resize | W | planned | sticky.resize | E |
| NF-CANVAS/resizeMedia | resizeMedia | W | planned | canvas.resizeMedia | E |
| NF-CANVAS/setColor | setColor | W | planned | sticky.setColor | E |
| NF-CANVAS/setFontSize | setFontSize | W | planned | sticky.setFontSize | E |
| NF-CANVAS/updateText | updateText | W | verified | sticky.update | B |
| NF-CANVAS/zoom | zoom | N | planned | canvas.zoom | E |
| NF-DEVTOOLS/closeNative | closeNative | N | implemented | native.devtools.closeNative | E |
| NF-DEVTOOLS/focusNative | focusNative | N | implemented | native.devtools.focusNative | E |
| NF-DEVTOOLS/openNative | openNative | N | implemented | native.devtools.openNative | E |
| NF-EXTENSION/disable | disable | H | implemented | native.extension.disable | F |
| NF-EXTENSION/enable | enable | H | implemented | native.extension.enable | F |
| NF-EXTENSION/list | list | R | implemented | native.extension.list | F |
| NF-EXTENSION/load | load | H | implemented | native.extension.load | F |
| NF-EXTENSION/unload | unload | H | implemented | native.extension.unload | F |
| NF-LAYOUT/closePanel | closePanel | N | implemented | native.layout.closePanel | E |
| NF-LAYOUT/collapseStatusbar | collapseStatusbar | N | implemented | native.layout.collapseStatusbar | E |
| NF-LAYOUT/expandStatusbar | expandStatusbar | N | implemented | native.layout.expandStatusbar | E |
| NF-LAYOUT/openPanel | openPanel | N | implemented | native.layout.openPanel | E |
| NF-LAYOUT/reorderSidebar | reorderSidebar | W | implemented | native.layout.reorderSidebar | E |
| NF-LAYOUT/resizeSidebar | resizeSidebar | W | implemented | native.layout.resizeSidebar | E |
| NF-LAYOUT/setTheme | setTheme | W | implemented | native.layout.setTheme | E |
| NF-MAIL-DRAFT/create | draft.create | W | verified | mail.draft.create | C |
| NF-MAIL-DRAFT/get | draft.get | R | verified | mail.draft.get | C |
| NF-MAIL-DRAFT/update | draft.update | W | verified | mail.draft.update | C |
| NF-NOTE-UI/expandNotebook | expandNotebook | N | implemented | native.noteUi.expandNotebook | E |
| NF-NOTE-UI/resizePanes | resizePanes | W | implemented | native.noteUi.resizePanes | E |
| NF-NOTE-UI/setMode | setMode | N | implemented | native.noteUi.setMode | E |
| NF-NOTE/create | create | W | verified | note.create | A/B/E |
| NF-NOTE/delete | delete | H | implemented | note.delete | E |
| NF-NOTE/get | get | R | verified | note.read | A/B/E |
| NF-NOTE/list | list | R | implemented | note.list | A/B/E |
| NF-NOTE/open | open | N | implemented | native.note.open | E |
| NF-NOTE/update | update | W | verified | note.update | A/B/E |
| NF-NOTEBOOK/create | create | W | verified | notebook.create | A/B/E |
| NF-NOTEBOOK/delete | delete | H | implemented | notebook.delete | E |
| NF-NOTEBOOK/get | get | R | implemented | notebook.get | A/B/E |
| NF-NOTEBOOK/list | list | R | implemented | notebook.list | A/B/E |
| NF-NOTEBOOK/rename | rename | W | verified | notebook.rename | A/B/E |
| NF-NOTEBOOK/select | select | N | implemented | native.notebook.select | A/B/E |
| NF-PAGE-UI/copySelection | copySelection | W | implemented | native.pageUi.copySelection | E |
| NF-PAGE-UI/findText | findText | R | implemented | native.pageUi.findText | E |
| NF-PAGE-UI/pasteSelection | pasteSelection | W | implemented | native.pageUi.pasteSelection | E |
| NF-PAGE-UI/resetZoom | resetZoom | N | implemented | native.pageUi.resetZoom | E |
| NF-PAGE-UI/savePage | savePage | W | implemented | native.pageUi.savePage | E |
| NF-PAGE-UI/scroll | scroll | N | implemented | native.pageUi.scroll | E |
| NF-PAGE-UI/zoomIn | zoomIn | N | implemented | native.pageUi.zoomIn | E |
| NF-PAGE-UI/zoomOut | zoomOut | N | implemented | native.pageUi.zoomOut | E |
| NF-SYSTEM/changeDataDirectory | changeDataDirectory | H | implemented | native.system.changeDataDirectory | F |
| NF-SYSTEM/importCookies | importCookies | H | implemented | native.system.importCookies | F |
| NF-SYSTEM/minimizeToTray | minimizeToTray | N | implemented | native.system.minimizeToTray | F |
| NF-SYSTEM/quit | quit | H | implemented | native.system.quit | F |
| NF-SYSTEM/restoreFromTray | restoreFromTray | N | implemented | native.system.restoreFromTray | F |
| NF-TASK/create | create | W | verified | task.create | B/E |
| NF-TASK/delete | delete | H | implemented | task.delete | E |
| NF-TASK/list | list | R | implemented | task.list | B/E |
| NF-TASK/read | read | R | verified | task.read | B/E |
| NF-TASK/setDone | setDone | W | verified | task.complete | B/E |
| NF-TASK/update | update | W | verified | task.update | B/E |
| NF-VIEWER/discardDraft | discardDraft | H | implemented | native.viewer.discardDraft | E |
| NF-VIEWER/findInDocument | findInDocument | R | implemented | native.viewer.findInDocument | E |
| NF-VIEWER/openEditor | openEditor | N | implemented | native.viewer.openEditor | E |
| NF-VIEWER/openSibling | openSibling | N | implemented | native.viewer.openSibling | E |
| NF-VIEWER/pauseMedia | pauseMedia | N | implemented | native.viewer.pauseMedia | E |
| NF-VIEWER/playMedia | playMedia | N | implemented | native.viewer.playMedia | E |
| NF-VIEWER/recoverDraft | recoverDraft | W | implemented | native.viewer.recoverDraft | E |
| NF-VIEWER/save | save | W | implemented | native.viewer.save | E |
| NF-VIEWER/saveAs | saveAs | W | implemented | native.viewer.saveAs | E |
| NF-VIEWER/seekMedia | seekMedia | N | implemented | native.viewer.seekMedia | E |
| NF-VIEWER/setVolume | setVolume | N | implemented | native.viewer.setVolume | E |

## 5. 可见设置键动作（2026-12-05，第 3 步）

每个键派生 read/update/reset 三个动作，共 69 个；reset 使用当前版本默认值并保持其他键不变，禁止表外任意 key。

| 设置键 | 字段来源 | read | update/reset | 阶段 |
| --- | --- | --- | --- | --- |
| language | GeneralSection | R | W | E |
| searchEngine | GeneralSection | R | W | E |
| links.openInNewTab | GeneralSection | R | W | E |
| startup.restoreTabs | GeneralSection | R | W | E |
| ui.minimizeToTray | GeneralSection | R | W | E |
| translate.targetLang | GeneralSection | R | W | E |
| translate.engine | GeneralSection | R | W | E |
| translate.autoTranslate | GeneralSection | R | W | E |
| blockTrackers | PrivacySection | R | H | E |
| doNotTrack | PrivacySection | R | H | E |
| blockAds | PrivacySection | R | H | E |
| data.directory | DataSection | R | H | F |
| downloadsPath | DataSection | R | W | E |
| clipper.saveDir | DataSection | R | W | E |
| clipper.defaultFormat | ClipperSection | R | W | E |
| clipper.cleanSnapshot | ClipperSection | R | W | E |
| clipper.selectionPriority | ClipperSection | R | W | E |
| clipper.loadLazyContent | ClipperSection | R | W | E |
| clipper.trimBoilerplate | ClipperSection | R | W | E |
| clipper.localizeImages | ClipperSection | R | W | E |
| clipper.noteNameFormat | ClipperSection | R | W | E |
| clipper.properties | ClipperSection | R | W | E |
| clipper.content | ClipperSection | R | W | E |

## 6. GenOffice Home 方法（2026-12-05，第 4 步）

逐项对照 home-handlers.ts 的 switch：91 个方法，其中真实方法 41 个、兼容桩/未实现 50 个。桩不注册工具并排除出分母。

| 方法 | 策略 | 核验 | toolId |
| --- | --- | --- | --- |
| addFolderRoot | W | V-F | genoffice.addFolderRoot |
| browse | W | V-U | genoffice.browse |
| createFolder | W | V-F | genoffice.createFolder |
| deleteFiles | H | V-F | genoffice.deleteFiles |
| deleteFolder | H | V-F | genoffice.deleteFolder |
| dropFolderRoots | W | V-F | genoffice.dropFolderRoots |
| duplicateFile | W | V-F | genoffice.duplicateFile |
| folderRoot | R | V-F | genoffice.folderRoot |
| folderRoots | R | V-F | genoffice.folderRoots |
| getAiPanelPrefs | R | V-S | genoffice.getAiPanelPrefs |
| getAppVersion | R | V-S | genoffice.getAppVersion |
| getDefaultSaveDir | R | V-S | genoffice.getDefaultSaveDir |
| getLanguage | R | V-S | genoffice.getLanguage |
| getTheme | R | V-S | genoffice.getTheme |
| integrations.copyText | W | V-U | genoffice.integrations.copyText |
| integrations.pickSkillDir | W | V-U | genoffice.integrations.pickSkillDir |
| listFolder | R | V-F | genoffice.listFolder |
| movePaths | W | V-F | genoffice.movePaths |
| newDoc | W | V-F | genoffice.newDoc |
| newHtml | W | V-F | genoffice.newHtml |
| newMarkdown | W | V-F | genoffice.newMarkdown |
| newPdf | W | V-F | genoffice.newPdf |
| newSheet | W | V-F | genoffice.newSheet |
| newSlide | W | V-F | genoffice.newSlide |
| openGitHubRepo | N | V-U | genoffice.openGitHubRepo |
| openPath | N | V-U | genoffice.openPath |
| pickDefaultSaveDir | W | V-S | genoffice.pickDefaultSaveDir |
| recents | R | V-F | genoffice.recents |
| removeFolderRoot | W | V-F | genoffice.removeFolderRoot |
| removeRecent | W | V-F | genoffice.removeRecent |
| renameFile | W | V-F | genoffice.renameFile |
| renameFolder | W | V-F | genoffice.renameFolder |
| revealPath | N | V-U | genoffice.revealPath |
| searchFiles | R | V-F | genoffice.searchFiles |
| setAiPanelPrefs | W | V-S | genoffice.setAiPanelPrefs |
| setLanguage | W | V-S | genoffice.setLanguage |
| setTheme | W | V-S | genoffice.setTheme |
| starred | R | V-F | genoffice.starred |
| statPaths | R | V-F | genoffice.statPaths |
| toggleStar | W | V-F | genoffice.toggleStar |
| unstarPaths | W | V-F | genoffice.unstarPaths |

兼容桩/未实现 50 个（不注册工具、排除出分母）：clearMcpLogs、getAnalyticsEnabled、getAuthorName、getAutoSaveDefault、getAutoUpdateCheck、getCustomModels、getDefaultAppStatus、getDocumentTheme、getFileSearchSettings、getMcpLogs、getMcpStatus、getRestoreLastSession、getTabSleepEnabled、getUpdateChannel、getUpdateState、githubStars、integrations.importSkillFolder、integrations.importSkillZip、integrations.installRecommendedSkill、integrations.installSkill、integrations.listRecommendedSkills、integrations.listSkills、integrations.removeSkill、integrations.saveSkillZip、integrations.skillBody、integrations.status、integrations.sweepLegacySkillCopies、integrations.uninstallSkill、onboardingSeen、openHelp、openMcpLogFile、openTrash、openUpdateDialog、rerankSearch、setAnalyticsEnabled、setAuthorName、setAutoSaveDefault、setAutoUpdateCheck、setDefaultApp、setDocumentTheme、setFileSearchSettings、setMcpSettings、setOnboardingSeen、setRestoreLastSession、setStarredGroup、setTabSleepEnabled、setUpdateChannel、starPromptAction、starPromptShouldShow、testFileSearchRerank

## 7. GenOffice Editor 六编辑器能力矩阵（2026-12-05，第 5 步）

编辑器真源为 paths.ts 的 GENOFFICE_KINDS（6 个）；每个编辑器登记 readSelection/edit/save/export/undo 五个动作，共 30 个。当前全部为 planned，能力探测与版本化供应商适配在 G 批/FUT 专项完成，不能以 Home 可打开文档声称可编辑。

| 编辑器 | readSelection | edit | save | export | undo |
| --- | --- | --- | --- | --- | --- |
| markdown | R·planned | W·planned | W·planned | W·planned | W·planned |
| pdf | R·planned | W·planned | W·planned | W·planned | W·planned |
| html | R·planned | W·planned | W·planned | W·planned | W·planned |
| docs | R·planned | W·planned | W·planned | W·planned | W·planned |
| slides | R·planned | W·planned | W·planned | W·planned | W·planned |
| sheets | R·planned | W·planned | W·planned | W·planned | W·planned |

## 8. NF-ERYA 输入 / 双气泡与工作台协议（2026-12-05，第 7 步）

输入区 8 个动作（A 批）；双气泡 2 个角色 × show/hide/move/resetPosition + 选择会话/恢复消息，共 10 个（A 批）；Pi/DSH 工作台 2 个 × 6 个操作，共 12 个（G 批，任务协议待新增）。

### 8.1 地址栏输入

| actionId | 策略 | 核验 | toolId |
| --- | --- | --- | --- |
| NF-ERYA-INPUT/addAttachment | R | V-F | native.eryaInput.addAttachment |
| NF-ERYA-INPUT/addContext | R | V-U | native.eryaInput.addContext |
| NF-ERYA-INPUT/enterMode | N | V-U | native.eryaInput.enterMode |
| NF-ERYA-INPUT/exitMode | N | V-U | native.eryaInput.exitMode |
| NF-ERYA-INPUT/openExpandedEditor | N | V-U | native.eryaInput.openExpandedEditor |
| NF-ERYA-INPUT/removeAttachment | N | V-U | native.eryaInput.removeAttachment |
| NF-ERYA-INPUT/removeContext | N | V-U | native.eryaInput.removeContext |
| NF-ERYA-INPUT/send | W | V-D | native.eryaInput.send |

### 8.2 双气泡

| 角色 | show | hide | move | resetPosition |
| --- | --- | --- | --- | --- |
| user | N·implemented | N·implemented | N·implemented | W·implemented |
| assistant | N·implemented | N·implemented | N·implemented | W·implemented |

- NF-ERYA-BUBBLE/restoreMessage：R·implemented
- NF-ERYA-BUBBLE/selectSession：N·implemented


### 8.3 Pi / DSH 工作台

| 工作台 | open | status | submitTask | getTask | cancelTask | collectResult |
| --- | --- | --- | --- | --- | --- | --- |
| pi | N·implemented | R·implemented | W·planned | R·planned | W·planned | R·planned |
| dsh | N·implemented | R·implemented | W·planned | R·planned | W·planned | R·planned |

## 9. NF-ERYA 设置与数据（2026-12-05，第 8 步）

双气泡尺寸/时长 2 角色 × 2 字段 × read/update/reset = 12 个；设置分区 7 个 × 3 = 21 个；数据管理 6 个。全部 planned，秘密/Grant 不走通用设置写。

### 9.1 双气泡与设置分区

| actionId | 策略 | 核验 | toolId |
| --- | --- | --- | --- |
| NF-ERYA-SETTINGS/bubble.assistant.duration.read | R | V-S | erya.settings.bubble.assistant.duration.read |
| NF-ERYA-SETTINGS/bubble.assistant.duration.reset | W | V-S | erya.settings.bubble.assistant.duration.reset |
| NF-ERYA-SETTINGS/bubble.assistant.duration.update | W | V-S | erya.settings.bubble.assistant.duration.update |
| NF-ERYA-SETTINGS/bubble.assistant.size.read | R | V-S | erya.settings.bubble.assistant.size.read |
| NF-ERYA-SETTINGS/bubble.assistant.size.reset | W | V-S | erya.settings.bubble.assistant.size.reset |
| NF-ERYA-SETTINGS/bubble.assistant.size.update | W | V-S | erya.settings.bubble.assistant.size.update |
| NF-ERYA-SETTINGS/bubble.user.duration.read | R | V-S | erya.settings.bubble.user.duration.read |
| NF-ERYA-SETTINGS/bubble.user.duration.reset | W | V-S | erya.settings.bubble.user.duration.reset |
| NF-ERYA-SETTINGS/bubble.user.duration.update | W | V-S | erya.settings.bubble.user.duration.update |
| NF-ERYA-SETTINGS/bubble.user.size.read | R | V-S | erya.settings.bubble.user.size.read |
| NF-ERYA-SETTINGS/bubble.user.size.reset | W | V-S | erya.settings.bubble.user.size.reset |
| NF-ERYA-SETTINGS/bubble.user.size.update | W | V-S | erya.settings.bubble.user.size.update |
| NF-ERYA-SETTINGS/budget.read | R | V-S | erya.settings.budget.read |
| NF-ERYA-SETTINGS/budget.reset | W | V-S | erya.settings.budget.reset |
| NF-ERYA-SETTINGS/budget.update | W | V-S | erya.settings.budget.update |
| NF-ERYA-SETTINGS/data.read | R | V-S | erya.settings.data.read |
| NF-ERYA-SETTINGS/data.reset | H | V-S | erya.settings.data.reset |
| NF-ERYA-SETTINGS/data.update | H | V-S | erya.settings.data.update |
| NF-ERYA-SETTINGS/memory.read | R | V-S | erya.settings.memory.read |
| NF-ERYA-SETTINGS/memory.reset | W | V-S | erya.settings.memory.reset |
| NF-ERYA-SETTINGS/memory.update | W | V-S | erya.settings.memory.update |
| NF-ERYA-SETTINGS/model.read | R | V-S | erya.settings.model.read |
| NF-ERYA-SETTINGS/model.reset | W | V-S | erya.settings.model.reset |
| NF-ERYA-SETTINGS/model.update | W | V-S | erya.settings.model.update |
| NF-ERYA-SETTINGS/notification.read | R | V-S | erya.settings.notification.read |
| NF-ERYA-SETTINGS/notification.reset | W | V-S | erya.settings.notification.reset |
| NF-ERYA-SETTINGS/notification.update | W | V-S | erya.settings.notification.update |
| NF-ERYA-SETTINGS/permission.read | R | V-S | erya.settings.permission.read |
| NF-ERYA-SETTINGS/permission.reset | H | V-S | erya.settings.permission.reset |
| NF-ERYA-SETTINGS/permission.update | H | V-S | erya.settings.permission.update |
| NF-ERYA-SETTINGS/task.read | R | V-S | erya.settings.task.read |
| NF-ERYA-SETTINGS/task.reset | W | V-S | erya.settings.task.reset |
| NF-ERYA-SETTINGS/task.update | W | V-S | erya.settings.task.update |


### 9.2 数据管理

| actionId | 策略 | 核验 | toolId |
| --- | --- | --- | --- |
| NF-ERYA-DATA/backup | W | V-F | erya.data.backup |
| NF-ERYA-DATA/clearMessages | H | V-D | erya.data.clearMessages |
| NF-ERYA-DATA/migrate | H | V-D | erya.data.migrate |
| NF-ERYA-DATA/resolveRoot | R | V-F | erya.data.resolveRoot |
| NF-ERYA-DATA/restore | H | V-D | erya.data.restore |
| NF-ERYA-DATA/usage | R | V-F | erya.data.usage |

## 10. 网页观察与写操作（WEB-01/WEB-02，F003/F004）

observe/locate/waitFor + click/fill/select/scroll/handleDialog/upload/expectDownload/submitApproved/verify 共 13 个动作；只读 R、滚动 N、写操作 W/H。当前已验收 13/13。

| actionId | 操作 | 策略 | 能力状态 | toolId | 阶段 |
| --- | --- | --- | --- | --- | --- |
| NF-WEB/cdp | cdp | H | verified | web.cdp | W |
| NF-WEB/click | click | W | verified | web.click | W |
| NF-WEB/expectDownload | expectDownload | W | verified | web.expectDownload | W |
| NF-WEB/fill | fill | W | verified | web.fill | W |
| NF-WEB/handleDialog | handleDialog | W | verified | web.handleDialog | W |
| NF-WEB/locate | locate | R | verified | web.locate | W |
| NF-WEB/observe | observe | R | verified | web.observe | W |
| NF-WEB/scroll | scroll | N | verified | web.scroll | W |
| NF-WEB/select | select | W | verified | web.select | W |
| NF-WEB/submitApproved | submitApproved | H | verified | web.submitApproved | W |
| NF-WEB/upload | upload | H | verified | web.upload | W |
| NF-WEB/verify | verify | R | verified | web.verify | W |
| NF-WEB/waitFor | waitFor | R | verified | web.waitFor | W |

## 11. 待展开面（不计入本报告分母）

（无）

## 12. 已登记工具映射缺口

registry.ts 当前 42 个工具中，未映射 actionId 的数量：0。

（无）

## 13. 当前限制（不能宣称 ALL-01 完成）

- 前置/后置条件、取消/补偿与回执已按核验模板模板化补齐；逐动作定制仍需在实现验收时确认。
- testId 已映射现有单测/E2E 454 个；其余 0 个为 planned 引用，需在能力实现时补真实用例。
- RPC 动作名暂用通道名，尚未做业务语义命名与别名归并。
- 资源归属按领域默认值推导，需逐动作核验（尤其跨工作区/无痕边界）。
- 检查脚本尚未接入 `pnpm verify` 硬门禁；本报告不提供 0/100 等猜测覆盖率。
