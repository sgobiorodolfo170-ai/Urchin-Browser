import { describe, expect, it } from 'vitest';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const report = (await import(
  pathToFileURL(resolve('../../scripts/erya-web-e2e-report.mjs')).href
)) as {
  parsePlaywrightReport: (raw: unknown) => {
    layer: string;
    scenarioId: string;
    attempts: string[];
    final: string;
    infraFailed: boolean;
    handoffCount: number;
  }[];
  summarize: (input: {
    scenarios: unknown;
    playwright?: {
      layer: string;
      attempts: string[];
      final: string;
      infraFailed: boolean;
      handoffCount: number;
    }[];
    records?: {
      layer: string;
      scenarioId: string;
      attempts: string[];
      final: string;
      infraFailed: boolean;
      handoffCount: number;
    }[];
  }) => {
    layers: Record<
      string,
      {
        total: number;
        started: number;
        firstPass: number;
        finalPass: number;
        failed: number;
        timedOut: number;
        infraFailed: number;
        expectedBlocked: number;
        skipped: number;
        unrun: number;
        successRate: number | null;
      }
    >;
    unrun: unknown[];
    complete: boolean;
    gate: { passed: boolean; failures: string[] };
  };
};

const scenarios: unknown = JSON.parse(
  readFileSync(resolve('tests/e2e/web-scenarios.json'), 'utf8'),
);

function l1(attempts: string[], extra: { infraFailed?: boolean; handoffCount?: number } = {}) {
  return {
    layer: 'L1',
    scenarioId: attempts.join('-'),
    attempts,
    final: attempts.at(-1) ?? 'skipped',
    infraFailed: extra.infraFailed ?? false,
    handoffCount: extra.handoffCount ?? 0,
  };
}

describe('网页写 e2e 成功率报告', () => {
  it('L1 门禁统计保留重试与失败，skip 不计通过', () => {
    const result = report.summarize({
      scenarios,
      playwright: [
        l1(['passed']),
        l1(['failed', 'passed']),
        l1(['timedOut']),
        l1(['skipped']),
        l1(['failed'], { handoffCount: 1 }),
      ],
    });
    expect(result.layers.L1).toMatchObject({
      total: 5,
      started: 4,
      firstPass: 1,
      finalPass: 2,
      failed: 1,
      unrun: 0,
      successRate: 0.5,
    });
    expect(result.layers.L1!.skipped).toBe(1);
    expect(result.gate.passed).toBe(false);
    expect(result.gate.failures).toContain('L1_FAILED:1');
    expect(result.gate.failures).toContain('L1_TIMED_OUT:1');
  });

  it('没有 L1 证据时门禁失败，L2/L3 未跑不声称成功率', () => {
    const result = report.summarize({
      scenarios,
      records: [
        {
          layer: 'L2',
          scenarioId: 'l2-login-session',
          attempts: ['failed'],
          final: 'failed',
          infraFailed: false,
          handoffCount: 1,
        },
      ],
    });
    expect(result.gate.passed).toBe(false);
    expect(result.gate.failures).toContain('NO_L1_EVIDENCE');
    expect(result.layers.L1!.successRate).toBeNull();
    expect(result.layers.L2!.successRate).toBe(0);
    expect(result.layers.L3!.successRate).toBeNull();
    expect(result.complete).toBe(false);
    expect(result.unrun.length).toBeGreaterThan(0);
  });

  it('L2/L3 失败不影响门禁，基础设施失败与预期阻断单列', () => {
    const result = report.summarize({
      scenarios,
      playwright: [l1(['passed']), l1(['passed'])],
      records: [
        {
          layer: 'L2',
          scenarioId: 'l2-login-session',
          attempts: ['blocked-expected'],
          final: 'blocked-expected',
          infraFailed: false,
          handoffCount: 0,
        },
        {
          layer: 'L2',
          scenarioId: 'l2-otp',
          attempts: ['failed'],
          final: 'failed',
          infraFailed: true,
          handoffCount: 0,
        },
      ],
    });
    expect(result.gate.passed).toBe(true);
    expect(result.layers.L2!.expectedBlocked).toBe(1);
    expect(result.layers.L2!.infraFailed).toBe(1);
    expect(result.layers.L2!.finalPass).toBe(0);
  });

  it('解析 Playwright 报告：重试、超时与基础设施失败', () => {
    const parsed = report.parsePlaywrightReport({
      suites: [
        {
          specs: [
            {
              title: 'L1 网页写',
              tests: [
                { results: [{ status: 'failed' }, { status: 'passed' }] },
                {
                  results: [
                    {
                      status: 'failed',
                      error: { message: 'browserType.launch: executable does not exist' },
                    },
                  ],
                },
                { results: [{ status: 'skipped' }] },
              ],
            },
          ],
        },
      ],
    });
    expect(parsed.map((item) => item.final)).toEqual(['passed', 'failed', 'skipped']);
    expect(parsed[0]!.attempts).toEqual(['failed', 'passed']);
    expect(parsed[1]!.infraFailed).toBe(true);
  });
});
