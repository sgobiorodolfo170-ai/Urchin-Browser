/**
 * Electron 打包包装脚本（electron-builder --win --x64）
 *
 * 背景（2026-10-16，dev.109 打包失败排查）：
 * electron-builder 26.x 的依赖树收集器按「包管理器」选择实现。pnpm 分支执行
 * `pnpm list --prod --json --depth Infinity`，其嵌套 JSON 对每个共享子树按依赖边
 * 重复展开——实测本仓库输出量按层数约 ×4 膨胀：depth 3/4/5 = 2.9/12.5/43 MB，
 * depth 9+ 超过 8 GB → 子进程 OOM（exit 134），打包无法完成（@deepseek-ai/dsh
 * 依赖闭包过深触发；dsh 加入前树较浅未触发）。
 *
 * 对策：把 electron-builder 的包管理器检测伪装为 "traversal"——app-builder-lib
 * 内置的目录遍历收集器（上游供 bun / corepack 回退场景使用）：沿 dependencies/
 * optionalDependencies 用 Node 解析规则遍历 node_modules（pnpm realpath 可穿透），
 * 按 realpath 去重（天然免疫循环与指数膨胀），不执行任何外部命令。
 *
 * 生效路径：detectPackageManager 对 apps/desktop 找不到 lockfile（lock 在仓库根），
 * 字段检测不命中 → 落入「环境检测」分支读取 npm_config_user_agent。仅覆盖本进程
 * 环境，不影响其他工具。（不能改用 package.json 的 packageManager 字段：pnpm 对
 * 未知 PM 名直接报错——"Unsupported package manager specification (traversal@…)"。）
 *
 * 后续若 electron-builder 修复 pnpm 收集器在该树形上的指数膨胀，可移除本包装
 * 直接调用 electron-builder。
 *
 * dev.114 自动更新落地（用户指令：设置页更新按钮接入发布版更新路径）：
 * - 版本盖章：`--config.extraMetadata.version=<版本>` 注入 CHANGELOG 派生版本
 *   （build-version.mjs），不改工作区 package.json；产物名与 app.getVersion()
 *   同步——electron-updater 的 semver 比较以此为基准。
 * - `--publish never`：只在本地产出更新清单（dev.yml / latest.yml / 包内
 *   app-update.yml），上传由发布流程用 gh release 显式执行，本机不触发任何上传。
 *
 * dev.115 双通道治理（ADR-012）：
 * - 由 build-version 同时派生 channel / releaseType，经 `--config.publish.*`
 *   覆盖 electron-builder.yml 的 dev 默认值：dev → dev/prerelease（dev.yml），
 *   stable → latest/release（latest.yml）。
 * - 打包后强校验 yml 文件名、app-update.yml 的 channel/releaseType、exe/blockmap
 *   文件名，任一不符直接失败——避免「通道配错但安装包看似成功」的静默事故。
 *
 * dev.192 安装耗时实验开关（A3，opt-in `--nsis-zip`）：
 * - 追加 --config.nsis.differentialPackage=false --config.nsis.useZip=true，
 *   NSIS 载荷改用 zip 并关闭差分包——目标是省掉安装期「先解压整棵树到
 *   %TEMP%\ns*.tmp\7z-out 再 CopyFiles 到安装目录」的第二遍全树复制
 *   （dev.191 实测整装 329.4s / 28,908 文件，写放大 ×2 仍是主导）。
 * - **实测结论（2026-11-12，dev.192 同版 A/B）——证伪，保持默认关闭**：
 *   zip 载荷 exe 376.27 MB（7z 模式 295.20 MB，+27%）；静默安装（/S）在
 *   文件全部落盘（26,507 个）后弹出可见安装向导等待交互，1278.3s 仍未退出
 *   （exit -1 强杀，连卸载注册表键都未写入），而 7z 模式同版全程静默 203.5s
 *   完成。useZip 模板未正确处理静默模式，且「省一遍 CopyFiles」的前提未
 *   兑现——三重不利益（更大/更慢/破坏无人值守安装），勿再盲试；若上游
 *   修复 useZip 静默行为可用本开关复测。
 * - validateArtifacts 按开关切换 blockmap 期望：zip 模式断言 blockmap 不存在
 *   （反向防呆，防止配置只改了一半）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBuildInfo } from './build-version.mjs';
import { validateDshRuntime } from './validate-dsh.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = resolve(repoRoot, 'apps', 'desktop');
// 直接以 node 运行本脚本（不经 pnpm 脚本）时 PATH 不含 .bin，显式补齐
// （electron-builder 是 apps/desktop 的 devDependency，bin 在其 .bin 下）。
const binDirs = [
  resolve(desktopDir, 'node_modules', '.bin'),
  resolve(repoRoot, 'node_modules', '.bin'),
];
const env = {
  ...process.env,
  npm_config_user_agent: 'traversal/1.0.0',
  PATH: [...binDirs, process.env.PATH ?? ''].join(delimiter),
};

/** 读取 electron-builder 生成的简单单值 YAML 字段（避免为校验引入 YAML 依赖）。 */
function readYamlScalar(text, key) {
  const match = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(text);
  return match?.[1]?.trim().replace(/^['"]|['"]$/g, '');
}

/** 打包后校验：通道、清单、产物名必须与 build info 一致。 */
function validateArtifacts(info, { expectBlockmap = true } = {}) {
  const releaseDirs = readdirSync(desktopDir)
    .filter((name) => name.startsWith('release-'))
    .map((name) => resolve(desktopDir, name))
    .filter((path) => existsSync(join(path, 'win-unpacked')));

  const exeName = `Urchin-Browser-${info.version}-x64.exe`;
  const releaseDir = releaseDirs.find((path) => existsSync(join(path, exeName))) ?? releaseDirs[0];
  if (!releaseDir) {
    throw new Error('[package-win] 未找到 release-* 产物目录');
  }

  const expectedYml = `${info.channel}.yml`;
  const otherYml = info.channel === 'dev' ? 'latest.yml' : 'dev.yml';
  const expectedFiles = [exeName, expectedYml];
  if (expectBlockmap) expectedFiles.push(`${exeName}.blockmap`);
  for (const file of expectedFiles) {
    if (!existsSync(join(releaseDir, file))) {
      throw new Error(`[package-win] 缺少预期产物: ${join(releaseDir, file)}`);
    }
  }
  if (!expectBlockmap && existsSync(join(releaseDir, `${exeName}.blockmap`))) {
    throw new Error(
      '[package-win] zip 载荷模式下不应生成 blockmap（differentialPackage 已关闭，配置可能只改了一半）',
    );
  }
  if (existsSync(join(releaseDir, otherYml))) {
    throw new Error(`[package-win] 通道产物冲突: ${otherYml} 不应出现在 ${info.channel} 构建中`);
  }

  const appUpdatePath = join(releaseDir, 'win-unpacked', 'resources', 'app-update.yml');
  if (!existsSync(appUpdatePath)) {
    throw new Error(`[package-win] 缺少 app-update.yml: ${appUpdatePath}`);
  }

  // DSH 运行时完整性（2026-11-07 dev.158 事故门禁）：
  // 安装版 DeepSeek Harness 由外部纯 Node（resources/node/node.exe）直启
  // app.asar.unpacked 内的 @deepseek-ai/dsh；peerDependency 漏打会让 dsh 启动即
  // 退出且报错含糊（code=1）。此处对「运行时 + 首个被漏打的 peer 包」做存在性
  // 断言——afterPack 钩子（scripts/after-pack-dsh-peers.cjs）负责补齐。
  const expectedDshPaths = [
    ['便携 Node', join(releaseDir, 'win-unpacked', 'resources', 'node', 'node.exe')],
    [
      '@deepseek-ai/dsh 入口',
      join(
        releaseDir,
        'win-unpacked',
        'resources',
        'app.asar.unpacked',
        'node_modules',
        '@deepseek-ai',
        'dsh',
        'lib',
        'bin.js',
      ),
    ],
    [
      'peer 依赖 @deepseek-ai/cordis-plugin-group',
      join(
        releaseDir,
        'win-unpacked',
        'resources',
        'app.asar.unpacked',
        'node_modules',
        '@deepseek-ai',
        'cordis-plugin-group',
        'package.json',
      ),
    ],
  ];
  for (const [label, path] of expectedDshPaths) {
    if (!existsSync(path)) {
      throw new Error(
        `[package-win] DSH 运行时缺失：${label}（${path}）——检查 afterPack 钩子是否生效`,
      );
    }
  }

  // GenOffice 嵌入包模块类型标记（2026-11-07 dev.158 修复门禁）：
  // embed/index.js 是 CJS；产物目录向上若命中 "type": "module" 的 package.json
  // （仓库内 release-*/win-unpacked 会命中 apps/desktop/package.json），Node 会按
  // ESM 执行 → `exports is not defined in ES module scope` → GenOffice 整体降级。
  // 标记由 scripts/genoffice-build.mjs 3.55 生成，缺失即视为打包配置回退。
  const embedMarker = join(
    releaseDir,
    'win-unpacked',
    'resources',
    'genoffice',
    'embed',
    'package.json',
  );
  if (!existsSync(embedMarker)) {
    throw new Error(
      `[package-win] GenOffice 模块类型标记缺失：${embedMarker}——重跑 scripts/genoffice-build.mjs 并确认 extraResources 已映射`,
    );
  }
  const embedMarkerText = readFileSync(embedMarker, 'utf8');
  if (!/"type"\s*:\s*"commonjs"/.test(embedMarkerText)) {
    throw new Error(
      `[package-win] GenOffice 模块类型标记内容非法（应为 {"type":"commonjs"}）：${embedMarkerText.trim()}`,
    );
  }
  const appUpdate = readFileSync(appUpdatePath, 'utf8');
  const actual = {
    provider: readYamlScalar(appUpdate, 'provider'),
    channel: readYamlScalar(appUpdate, 'channel'),
    releaseType: readYamlScalar(appUpdate, 'releaseType'),
  };
  if (
    actual.provider !== 'github' ||
    actual.channel !== info.channel ||
    actual.releaseType !== info.releaseType
  ) {
    throw new Error(
      `[package-win] app-update.yml 与构建通道不一致: ${JSON.stringify(actual)} ` +
        `(期望 provider=github, channel=${info.channel}, releaseType=${info.releaseType})`,
    );
  }

  console.log(
    `[package-win] validated: version=${info.version} channel=${info.channel} ` +
      `releaseType=${info.releaseType} manifest=${expectedYml} ` +
      `payload=${expectBlockmap ? '7z+differential' : 'zip (differential off)'}`,
  );
  // 供打包后 DSH 运行时门禁使用（版本单一性 + 启动冒烟）。
  return releaseDir;
}

// A3 实验开关（opt-in，见文件头注释）：--nsis-zip 改用 zip 载荷并关闭差分包
const nsisZip = process.argv.includes('--nsis-zip');

// shell: true —— Windows 下经 cmd 解析 node_modules/.bin 中的 electron-builder.cmd
// （PATH 已由 pnpm 脚本环境注入）；stdio: inherit 保持日志直通。
const info = resolveBuildInfo();
console.log(
  `[package-win] build version: ${info.version} ` +
    `(channel=${info.channel}, releaseType=${info.releaseType})`,
);
console.log(
  `[package-win] payload: ${nsisZip ? 'zip (A3 experiment, differential off)' : '7z (default, differential on)'}`,
);

// cwd / preflight 防御（2026-10-27 stable v0.2.0 发布复盘留痕）：
// spawnSync 若不显式设 cwd，electron-builder 以调用者 cwd 为 projectDir。
// 经 `pnpm --filter @urchin/desktop package:win` 运行时 pnpm 把 cwd 设为
// apps/desktop，electron-builder.yml 可被找到；但直接 `node scripts/package-win.mjs`
// 时 cwd 为仓库根，electron-builder 找不到 yml → config 为空 → --config.publish.*
// 覆盖使 publish 变裸对象 → schema 拒绝（v0.2.0 发布时一度误判为 CLI 覆盖与
// electron-builder 26 不兼容，实为 cwd 缺失）。显式 cwd + yml 存在性 preflight
// 杜绝同类路径事故静默重演——CLI 覆盖机制本身正确（mergePublish 会把覆盖 deepAssign
// 到 yml publish 数组首元素，合并后仍是合法数组）。
if (!existsSync(join(desktopDir, 'electron-builder.yml'))) {
  throw new Error(
    `[package-win] electron-builder.yml not found in ${desktopDir} — ` +
      'cwd incorrect; refuse to build to avoid channel/publish misconfiguration.',
  );
}

// The UI plugin is x86 because the NSIS host is x86, even for the x64 app.
const installerUi = spawnSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(repoRoot, 'scripts/build-installer-ui.ps1'),
  ],
  { cwd: desktopDir, stdio: 'inherit' },
);
if ((installerUi.status ?? 1) !== 0) process.exit(installerUi.status ?? 1);

const builderArgs = [
  '--win',
  '--x64',
  '--publish',
  'never',
  `--config.extraMetadata.version=${info.version}`,
  `--config.publish.channel=${info.channel}`,
  `--config.publish.releaseType=${info.releaseType}`,
];
if (nsisZip) {
  builderArgs.push('--config.nsis.differentialPackage=false', '--config.nsis.useZip=true');
}

const result = spawnSync('electron-builder', builderArgs, {
  cwd: desktopDir,
  stdio: 'inherit',
  env,
  shell: true,
});

if ((result.status ?? 1) !== 0) {
  process.exit(result.status ?? 1);
}

try {
  const releaseDir = validateArtifacts(info, { expectBlockmap: !nsisZip });
  // dev.193 事故门禁（R4）：版本单一性 + dsh web 启动冒烟（stderr 零容忍）。
  // 排障可用 --skip-dsh-smoke 跳过冒烟，但版本检查始终执行。
  await validateDshRuntime(releaseDir, {
    skipSmoke: process.argv.includes('--skip-dsh-smoke'),
  });
} catch (error) {
  console.error(`[package-win] artifact validation failed: ${error.message}`);
  process.exit(1);
}
