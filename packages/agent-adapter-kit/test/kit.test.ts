import { describe, expect, it } from 'vitest';
import type { TaskPackage } from '@brook/agent-runtime';
import {
  answeredQuestionsLines,
  HealthCache,
  pickEnvironment,
  questionPolicyLines,
  skillLines,
  taskHeaderLines,
  instanceContextLines,
} from '../src/index.js';

function task(overrides: Partial<TaskPackage> = {}): TaskPackage {
  return {
    projectId: 'prj',
    projectName: 'Project',
    agentId: 'agent',
    agentTitle: 'Agent',
    round: 1,
    attempt: 1,
    passMethod: 'ai_ready',
    prompt: 'Do the work.',
    inputs: [],
    outputs: [],
    openComments: [],
    askUserLevel: 'medium',
    questionLimit: 3,
    questionsUsed: 1,
    answeredQuestions: [],
    skills: [],
    rules: [],
    ...overrides,
  };
}

describe('agent adapter kit', () => {
  it('renders shared task, question, and answered-question sections', () => {
    const header = taskHeaderLines(task());
    expect(header.join('\n')).toContain('Project: Project (prj)');
    const disabled = questionPolicyLines(task({ askUserLevel: 'off' }), 'workflow_ask_user');
    expect(disabled.join('\n')).toContain('disabled');
    const enabled = questionPolicyLines(task(), 'workflow_ask_user(question)');
    expect(enabled.join('\n')).toContain('Question policy: medium');
    expect(enabled.join('\n')).toContain('at most 3');
    expect(enabled.join('\n')).toContain('1 already used');
    const answered = answeredQuestionsLines(
      task({
        answeredQuestions: [
          { round: 1, attempt: 1, question: 'Which region?', answer: 'EU.' },
        ],
      }),
    );
    expect(answered.join('\n')).toContain('Previously answered owner questions');
    expect(answered.join('\n')).toContain('Which region?');
    expect(answered.join('\n')).toContain('EU.');
  });

  it('renders the shared instance prompt and application data path', () => {
    const lines = instanceContextLines({
      contextPrompt: 'Continuously improve the requirements and features of the repository.',
      appDataDir: '/srv/brook-data',
    });
    const text = lines.join('\n');
    expect(text).toContain('## Brook instance context');
    expect(text).toContain('Continuously improve the requirements and features of the repository.');
    expect(text).toContain('Application data directory: /srv/brook-data');
    expect(instanceContextLines({})).toEqual([]);
  });

  it('renders selected skill instructions with provenance', () => {
    const lines = skillLines(
      task({
        skills: [
          {
            id: 'review-rubric',
            name: 'Review Rubric',
            revision: 2,
            sha256: 'digest',
            instructions: 'Always list blocking issues first.',
          },
        ],
      }),
    );
    const text = lines.join('\n');
    expect(text).toContain('Review Rubric');
    expect(text).toContain('review-rubric');
    expect(text).toContain('revision 2');
    expect(text).toContain('Always list blocking issues first.');
  });

  it('filters child environments and caches health results', () => {
    const env = pickEnvironment(
      { PATH: '/bin', SECRET_TOKEN: 'nope' },
      ['PATH'],
      { EXTRA: 'yes' },
    );
    expect(env).toEqual({ PATH: '/bin', EXTRA: 'yes' });
    const cache = new HealthCache(100);
    cache.set('dsh', 'profile-a', { ok: true }, 0);
    expect(cache.get('dsh', 'profile-a', 50)?.ok).toBe(true);
    expect(cache.get('dsh', 'profile-b', 50)).toBeUndefined();
    expect(cache.get('dsh', 'profile-a', 101)).toBeUndefined();
  });
});
