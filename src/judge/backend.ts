import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Judge backend: headless Claude Code (`claude -p`), with structured output (`--json-schema`).
 *
 * Isolation: run from an empty temporary folder (no project CLAUDE.md), with our own system
 * prompt, no settings sources, no MCP servers, and no tools except Read on the image folder when
 * there are images. With ANTHROPIC_API_KEY set, `--bare` is added (full isolation, API billing);
 * without it, the user's own Claude Code login is used ("subscription" mode), which is meant for
 * the user's individual use, not for running daredevil on behalf of others.
 */

export const JUDGE_MODEL = 'claude-opus-5-5';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type JudgeMode = 'api-key' | 'subscription';

export const judgeMode = (): JudgeMode => (process.env.ANTHROPIC_API_KEY ? 'api-key' : 'subscription');

export interface JudgeCall {
  system: string;
  prompt: string;
  schema: object;
  effort: Effort;
  /** Folder the judge may Read images from; no tools at all when absent. */
  imageDir?: string;
  maxUsd: number;
  timeoutMs: number;
}

export interface JudgeCallResult {
  output?: unknown;
  costUsd: number;
  turns?: number;
  error?: string;
}

export async function runJudgeCall(c: JudgeCall, bin = process.env.DAREDEVIL_CLAUDE_BIN ?? 'claude'): Promise<JudgeCallResult> {
  const cwd = await mkdtemp(join(tmpdir(), 'dd-judge-'));
  const args = [
    '-p',
    '--model', JUDGE_MODEL,
    '--effort', c.effort,
    '--output-format', 'json',
    '--json-schema', JSON.stringify(c.schema),
    '--system-prompt', c.system,
    '--strict-mcp-config',
    '--setting-sources', '',
    '--max-budget-usd', String(c.maxUsd),
    ...(c.imageDir
      ? ['--tools', 'Read', '--allowedTools', 'Read', '--add-dir', c.imageDir, '--permission-mode', 'dontAsk', '--max-turns', '40']
      : ['--tools', '', '--max-turns', '4']),
    ...(judgeMode() === 'api-key' ? ['--bare'] : []),
  ];
  try {
    return await new Promise<JudgeCallResult>((resolve) => {
      const child = spawn(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      const timer = setTimeout(() => child.kill('SIGTERM'), c.timeoutMs);
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ costUsd: 0, error: `could not start ${bin}: ${e.message}` });
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (signal) return resolve({ costUsd: 0, error: `stopped after ${c.timeoutMs / 1000} s (${signal})` });
        let j: { structured_output?: unknown; total_cost_usd?: number; num_turns?: number; is_error?: boolean; subtype?: string; result?: string };
        try {
          j = JSON.parse(out);
        } catch {
          return resolve({ costUsd: 0, error: `exit ${code}: ${(err || out).trim().split('\n')[0]?.slice(0, 200) ?? ''}` });
        }
        const costUsd = j.total_cost_usd ?? 0;
        if (j.is_error || j.structured_output === undefined) {
          return resolve({ costUsd, turns: j.num_turns, error: `${j.subtype ?? 'error'}: ${String(j.result ?? '').slice(0, 200)}` });
        }
        resolve({ output: j.structured_output, costUsd, turns: j.num_turns });
      });
      child.stdin.end(c.prompt);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
