import { promises as fs } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAppConfig, type ProductService } from '@brook/core';
import { createService } from '../src/bootstrap.js';

/**
 * FR-12 minimal evaluation baseline. It replays the golden inputs through the
 * deterministic server candidate search (no live model), computes the four
 * metrics, and writes a visible report. A threshold can be set through
 * BROOK_RECOMMENDATION_EVAL_THRESHOLD; being below it never fails the test.
 */

interface GoldenSample {
  input: string;
  expect: { kind: 'workflow' | 'blueprint'; id: string } | 'clarify' | 'generate';
}

interface EvalMetrics {
  samples: number;
  first_accept_rate: number;
  clarify_rate: number;
  generate_ask_rate: number;
  false_recommend_rate: number;
  threshold: number | null;
  below_threshold: boolean;
  report_path: string;
  details: Array<{ input: string; expect: unknown; got: string | null }>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

async function withService<T>(run: (service: ProductService) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'brook-recommendation-eval-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const config = await loadAppConfig(dir);
  const { service } = await createService({
    appDataDir: dir,
    config,
    toolApiBase: 'http://127.0.0.1:1',
    log: () => undefined,
  });
  cleanups.push(() => service.shutdown());
  return run(service);
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

async function runEvaluation(service: ProductService): Promise<EvalMetrics> {
  const fixturePath = fileURLToPath(
    new URL('./fixtures/recommendation-golden.json', import.meta.url),
  );
  const golden = JSON.parse(await fs.readFile(fixturePath, 'utf8')) as {
    samples: GoldenSample[];
  };
  const reportPath = path.resolve('tmp/recommendation-eval-report.json');

  let acceptTotal = 0;
  let acceptHits = 0;
  let clarifyTotal = 0;
  let clarifyEmpty = 0;
  let generateTotal = 0;
  let generateEmpty = 0;
  let negativeTotal = 0;
  let falseRecommends = 0;
  const details: EvalMetrics['details'] = [];

  for (const sample of golden.samples) {
    const result = await service.startCandidates({ query: sample.input, limit: 3 });
    const top = result.candidates[0];
    const got = top ? `${top.kind}:${top.id}` : null;
    details.push({ input: sample.input, expect: sample.expect, got });
    if (typeof sample.expect === 'string') {
      negativeTotal += 1;
      if (top) falseRecommends += 1;
      if (sample.expect === 'clarify') {
        clarifyTotal += 1;
        if (!top) clarifyEmpty += 1;
      } else {
        generateTotal += 1;
        if (!top) generateEmpty += 1;
      }
    } else {
      acceptTotal += 1;
      if (top && top.kind === sample.expect.kind && top.id === sample.expect.id) acceptHits += 1;
    }
  }

  const rawThreshold = process.env.BROOK_RECOMMENDATION_EVAL_THRESHOLD;
  const threshold =
    rawThreshold !== undefined && rawThreshold.trim() !== '' && Number.isFinite(Number(rawThreshold))
      ? Number(rawThreshold)
      : null;
  const firstAcceptRate = acceptTotal === 0 ? 0 : acceptHits / acceptTotal;
  const falseRecommendRate = negativeTotal === 0 ? 0 : falseRecommends / negativeTotal;
  const metrics: EvalMetrics = {
    samples: golden.samples.length,
    first_accept_rate: round(firstAcceptRate),
    clarify_rate: round(clarifyTotal === 0 ? 0 : clarifyEmpty / clarifyTotal),
    generate_ask_rate: round(generateTotal === 0 ? 0 : generateEmpty / generateTotal),
    false_recommend_rate: round(falseRecommendRate),
    threshold,
    below_threshold:
      threshold !== null &&
      (firstAcceptRate < threshold || (negativeTotal > 0 && 1 - falseRecommendRate < threshold)),
    report_path: reportPath,
    details,
  };

  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  return metrics;
}

describe('recommendation evaluation baseline (FR-12)', () => {
  it('reports acceptance, clarify, generate and false-recommendation metrics', async () => {
    const metrics = await withService((service) => runEvaluation(service));
    expect(metrics.samples).toBeGreaterThan(0);
    for (const key of [
      'first_accept_rate',
      'clarify_rate',
      'generate_ask_rate',
      'false_recommend_rate',
    ] as const) {
      expect(typeof metrics[key]).toBe('number');
      expect(metrics[key]).toBeGreaterThanOrEqual(0);
      expect(metrics[key]).toBeLessThanOrEqual(1);
    }
    // The fixture targets the built-in library, so the top candidate matches.
    expect(metrics.first_accept_rate).toBe(1);
    expect(metrics.false_recommend_rate).toBe(0);
    const report = JSON.parse(await fs.readFile(metrics.report_path, 'utf8')) as EvalMetrics;
    expect(report.samples).toBe(metrics.samples);
    // Below-threshold runs report the gap but never fail the suite (AC-12.2).
    expect(typeof report.below_threshold).toBe('boolean');
    console.log('[recommendation-eval]', JSON.stringify({
      first_accept_rate: metrics.first_accept_rate,
      clarify_rate: metrics.clarify_rate,
      generate_ask_rate: metrics.generate_ask_rate,
      false_recommend_rate: metrics.false_recommend_rate,
      report_path: metrics.report_path,
    }));
  });
});
