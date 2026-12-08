import { firstJsonObject, readApiKey, type ComposeProgress, type ComposeSectionState } from './compose';
import { agentConcurrency, cancelWasRequested, sendOnSlot, summarizeSlot } from './heldAgent';
import type { ModelParameterValue } from '../modelSelection';

export type JobSection = { id: string; title: string; pageStart: number; pageEnd: number };

export type JobModel = { modelId: string; modelParams: ModelParameterValue[] };

export type AskResult = { json: unknown } | { failure: 'shape' | 'network' | 'cancelled'; detail?: string };

/**
 * One model call that must come back as a JSON object. A reply that `accept` rejects is asked once more
 * with the reason, the same way a board is.
 */
export async function askForJson(
  slot: number,
  model: JobModel,
  prompt: string,
  accept: (json: unknown) => string | undefined,
): Promise<AskResult> {
  const ask = async (text: string): Promise<AskResult> => {
    try {
      const reply = await sendOnSlot(slot, await readApiKey(), model.modelId, model.modelParams, { text });
      if (cancelWasRequested() || reply.status === 'cancelled') {
        return { failure: 'cancelled' };
      }
      if (reply.status === 'error') {
        return { failure: 'network', detail: reply.error?.message ?? 'the model call failed' };
      }
      const json = firstJsonObject(typeof reply.result === 'string' ? reply.result : '');
      if (json === undefined) {
        return { failure: 'shape', detail: 'the reply was not JSON' };
      }
      const problem = accept(json);
      return problem === undefined ? { json } : { failure: 'shape', detail: problem };
    } catch (error) {
      return { failure: 'network', detail: error instanceof Error ? error.message : String(error) };
    }
  };
  let outcome = await ask(prompt);
  if ('failure' in outcome && outcome.failure !== 'cancelled') {
    outcome = await ask(
      `${prompt}\n\nThe previous reply was rejected: ${outcome.detail ?? outcome.failure}. Reply with only the JSON object.`,
    );
  }
  return outcome;
}

/**
 * Runs `work` over the sections on the warm pool, a few at once, and reports progress in the same shape
 * Compose does. `work` resolves 'done' or 'skipped' when the section is settled and 'failed' or
 * 'cancelled' otherwise.
 */
export async function runSections<T extends JobSection>(
  sections: T[],
  work: (section: T, slot: number) => Promise<'done' | 'skipped' | 'failed' | 'cancelled'>,
  onProgress: (progress: ComposeProgress) => void,
): Promise<(phase: ComposeProgress['phase']) => ComposeProgress> {
  const states = new Map<string, ComposeSectionState>(sections.map((section) => [section.id, 'queued']));
  const span = (section: JobSection): number => section.pageEnd - section.pageStart + 1;
  const pagesTotal = sections.reduce((sum, section) => sum + span(section), 0);
  const emit = (phase: ComposeProgress['phase'] = 'reviewing'): ComposeProgress => {
    const progress: ComposeProgress = {
      phase,
      pagesDone: sections.reduce((sum, section) => sum + (states.get(section.id) === 'done' ? span(section) : 0), 0),
      pagesTotal,
      activeTitles: sections.filter((section) => states.get(section.id) === 'reviewing').map((section) => section.title),
      failedTitles: sections.filter((section) => states.get(section.id) === 'failed').map((section) => section.title),
      sections: sections.map((section) => ({
        id: section.id,
        title: section.title,
        pageStart: section.pageStart,
        pageEnd: section.pageEnd,
        state: states.get(section.id) ?? 'queued',
      })),
    };
    onProgress(progress);
    return progress;
  };
  let cursor = 0;
  const worker = async (slot: number): Promise<void> => {
    while (!cancelWasRequested() && cursor < sections.length) {
      const section = sections[cursor]!;
      cursor += 1;
      states.set(section.id, 'reviewing');
      emit();
      let result: 'done' | 'skipped' | 'failed' | 'cancelled';
      try {
        result = await work(section, slot);
      } catch {
        result = 'failed';
      }
      states.set(section.id, result === 'failed' ? 'failed' : result === 'cancelled' ? 'queued' : 'done');
      emit();
      if (result === 'cancelled') {
        return;
      }
      if (result === 'done' && !cancelWasRequested()) {
        await summarizeSlot(slot);
      }
    }
  };
  emit();
  await Promise.all(Array.from({ length: Math.min(agentConcurrency(), sections.length) }, (_unused, slot) => worker(slot)));
  return emit;
}
