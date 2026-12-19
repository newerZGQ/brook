export type QuestionOutcome =
  | { status: 'answered'; answer: string }
  | { status: 'closed'; reason: string | null };

interface Waiter {
  resolve: (outcome: QuestionOutcome) => void;
  reject: (error: Error) => void;
}

/**
 * In-memory rendezvous between an agent's blocking question tool call and the
 * owner's answer. Terminal outcomes are stored briefly so an answer that wins a
 * race with waiter registration is still delivered to the waiting call.
 */
export class QuestionBroker {
  private readonly outcomes = new Map<string, QuestionOutcome>();
  private readonly waiters = new Map<string, Set<Waiter>>();

  resolve(questionId: string, outcome: QuestionOutcome): void {
    const waiting = this.waiters.get(questionId);
    if (waiting && waiting.size > 0) {
      this.waiters.delete(questionId);
      for (const waiter of waiting) waiter.resolve(outcome);
      return;
    }
    this.outcomes.set(questionId, outcome);
  }

  wait(questionId: string, signal?: AbortSignal): Promise<QuestionOutcome> {
    const existing = this.outcomes.get(questionId);
    if (existing) {
      this.outcomes.delete(questionId);
      return Promise.resolve(existing);
    }
    if (signal?.aborted) {
      return Promise.reject(new Error('question wait aborted'));
    }
    return new Promise<QuestionOutcome>((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        const waiting = this.waiters.get(questionId);
        waiting?.delete(waiter);
        if (waiting && waiting.size === 0) this.waiters.delete(questionId);
      };
      const onAbort = () => {
        cleanup();
        reject(new Error('question wait aborted'));
      };
      const waiter: Waiter = {
        resolve: (outcome) => {
          cleanup();
          resolve(outcome);
        },
        reject,
      };
      const waiting = this.waiters.get(questionId) ?? new Set<Waiter>();
      waiting.add(waiter);
      this.waiters.set(questionId, waiting);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
