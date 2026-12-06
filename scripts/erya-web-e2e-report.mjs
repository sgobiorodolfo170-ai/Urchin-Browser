#!/usr/bin/env node
/**
 * F005 D3 网页写 e2e 成功率报告（本地/CI 通用，只读输入，不执行测试）。
 *
 * 规则：
 * - 只有 L1 进入门禁；L2/L3 只报告，不影响退出码。
 * - skip 不计通过；失败、超时与基础设施失败都保留在分母里。
 * - 未运行的场景单列 unrun，不进入分母；没有 L1 运行证据时门禁失败。
 * - 未跑样本不声称成功率：started=0 时 successRate=null。
 *
 * 用法：
 *   node scripts/erya-web-e2e-report.mjs \
 *     --scenarios=apps/desktop/tests/e2e/web-scenarios.json \
 *     --playwright-json=apps/desktop/test-results/playwright.json \
 *     --records=apps/desktop/tests/e2e/web-l2-l3-records.json \
 *     --out=apps/desktop/test-results/web-e2e-report.json
 *
 * 退出码：0 = L1 门禁通过或仅打印；1 = L1 门禁失败/输入无效。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const LAYERS = ['L1', 'L2', 'L3'];
const INFRA_FAILURE =
  /ECONNREFUSED|ECONNRESET|browserType\.launch|Target page, context or browser has been closed|electron\.launch/i;

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function flattenSuites(suites, out = []) {
  for (const suite of Array.isArray(suites) ? suites : []) {
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      for (const test of Array.isArray(spec.tests) ? spec.tests : []) out.push(test);
    }
    flattenSuites(suite.suites, out);
  }
  return out;
}

/** 把 Playwright JSON 报告压平成 L1 记录；重试全部保留。 */
export function parsePlaywrightReport(raw) {
  const tests = flattenSuites(raw?.suites);
  return tests.map((test, index) => {
    const results = Array.isArray(test.results) ? test.results : [];
    const statuses = results.map((result) => result.status);
    const final = statuses.at(-1) ?? 'skipped';
    const messages = results
      .map((result) => result.error?.message ?? '')
      .filter(Boolean)
      .join('\n');
    return {
      layer: 'L1',
      scenarioId: test.title ?? `l1-${index + 1}`,
      attempts: statuses.length ? statuses : ['skipped'],
      final,
      infraFailed: final !== 'passed' && INFRA_FAILURE.test(messages),
      handoffCount: (Array.isArray(test.annotations) ? test.annotations : []).filter(
        (annotation) => annotation?.type === 'handoff',
      ).length,
    };
  });
}

function normalizeRecord(record) {
  const attempts =
    Array.isArray(record.attempts) && record.attempts.length
      ? record.attempts
      : [record.status ?? 'skipped'];
  return {
    layer: record.layer,
    scenarioId: record.scenarioId,
    attempts,
    final: record.status ?? attempts.at(-1) ?? 'skipped',
    infraFailed: record.status === 'infra-failed' || record.infraFailed === true,
    handoffCount: Number(record.handoffCount ?? 0) || 0,
  };
}

function emptyBucket() {
  return {
    total: 0,
    unrun: 0,
    started: 0,
    firstPass: 0,
    finalPass: 0,
    expectedBlocked: 0,
    skipped: 0,
    infraFailed: 0,
    handoffCount: 0,
    failed: 0,
    timedOut: 0,
    successRate: null,
  };
}

export function summarize({ scenarios, playwright = [], records = [] }) {
  const layers = Object.fromEntries(LAYERS.map((layer) => [layer, emptyBucket()]));
  const unrun = [];
  for (const layer of LAYERS) {
    const catalog = scenarios?.layers?.[layer]?.scenarios ?? [];
    layers[layer].total = catalog.length;
    if (layer !== 'L1') {
      const byId = new Map(
        records
          .filter((record) => record.layer === layer)
          .map((record) => [record.scenarioId, record]),
      );
      for (const scenario of catalog) {
        const record = byId.get(scenario.id);
        if (!record) {
          layers[layer].unrun += 1;
          unrun.push({ layer, scenarioId: scenario.id, title: scenario.title });
          continue;
        }
        bucket(record, layers[layer]);
      }
      layers[layer].successRate =
        layers[layer].started > 0 ? layers[layer].finalPass / layers[layer].started : null;
      continue;
    }
    const l1 = playwright.filter((record) => record.layer === 'L1');
    if (!l1.length) {
      layers.L1.unrun = catalog.length;
      for (const scenario of catalog)
        unrun.push({ layer, scenarioId: scenario.id, title: scenario.title });
      continue;
    }
    // Playwright 报告是 L1 的运行事实；目录只描述覆盖分组，不再按分组数虚构 unrun。
    layers.L1.total = l1.length;
    layers.L1.unrun = 0;
    for (const record of l1) bucket(record, layers.L1);
    layers.L1.successRate = layers.L1.started > 0 ? layers.L1.finalPass / layers.L1.started : null;
  }
  const gateFailures = [];
  const l1 = layers.L1;
  if (l1.started === 0) gateFailures.push('NO_L1_EVIDENCE');
  if (l1.failed > 0) gateFailures.push(`L1_FAILED:${l1.failed}`);
  if (l1.timedOut > 0) gateFailures.push(`L1_TIMED_OUT:${l1.timedOut}`);
  if (l1.infraFailed > 0) gateFailures.push(`L1_INFRA_FAILED:${l1.infraFailed}`);
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    complete: unrun.length === 0,
    layers,
    unrun,
    gate: {
      enforcedLayer: 'L1',
      passed: gateFailures.length === 0,
      failures: gateFailures,
    },
  };
}

function bucket(record, target) {
  target.started += 1;
  target.handoffCount += record.handoffCount ?? 0;
  if (record.attempts?.[0] === 'passed') target.firstPass += 1;
  const final = record.final;
  if (final === 'passed') {
    target.finalPass += 1;
    return;
  }
  if (final === 'skipped') {
    target.started -= 1;
    target.skipped += 1;
    return;
  }
  if (final === 'blocked-expected') {
    target.expectedBlocked += 1;
    return;
  }
  if (final === 'timedOut') {
    target.timedOut += 1;
    return;
  }
  if (record.infraFailed) {
    target.infraFailed += 1;
    return;
  }
  target.failed += 1;
}

function parseArgs(argv) {
  const args = {};
  for (const raw of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(raw);
    if (match) args[match[1]] = match[2];
  }
  return args;
}

function printReport(report) {
  for (const layer of LAYERS) {
    const value = report.layers[layer];
    const rate = value.successRate === null ? '未运行' : `${Math.round(value.successRate * 100)}%`;
    console.log(
      `[web-e2e] ${layer} started=${value.started} firstPass=${value.firstPass} finalPass=${value.finalPass} ` +
        `failed=${value.failed} timedOut=${value.timedOut} infraFailed=${value.infraFailed} ` +
        `expectedBlocked=${value.expectedBlocked} skipped=${value.skipped} unrun=${value.unrun} ` +
        `handoff=${value.handoffCount} successRate=${rate}`,
    );
  }
  console.log(
    `[web-e2e] gate=${report.gate.passed ? 'pass' : 'fail'} ${report.gate.failures.join(',') || ''}`.trim(),
  );
  if (!report.complete)
    console.log('[web-e2e] 仍有未运行场景；未跑样本不计入成功率，也不得对外声称成功率。');
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('erya-web-e2e-report.mjs')
) {
  const args = parseArgs(process.argv.slice(2));
  const scenarioPath = resolve(args.scenarios ?? 'apps/desktop/tests/e2e/web-scenarios.json');
  const scenarios = readJson(scenarioPath);
  if (scenarios?.version !== 1 || !scenarios.layers) throw Error('scenarios-invalid');
  const playwright = args['playwright-json']
    ? parsePlaywrightReport(readJson(resolve(args['playwright-json'])))
    : [];
  const rawRecords = args.records ? readJson(resolve(args.records)) : { records: [] };
  const records = (Array.isArray(rawRecords) ? rawRecords : (rawRecords.records ?? [])).map(
    normalizeRecord,
  );
  const report = summarize({ scenarios, playwright, records });
  printReport(report);
  if (args.out) {
    const out = resolve(args.out);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  }
  if (!report.gate.passed) process.exitCode = 1;
}
