import Anthropic from '@anthropic-ai/sdk';
import type { CatalogModel } from '../modelSelection';
import type { AgentLike, CreateAgentOptions, RunLike, RunResultLike, SendMessage } from './heldAgent';

// Room for a full board plus the model's thinking. Every listed model accepts this much when streaming.
const maxOutputTokens = 64000;
const effortLevels = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof effortLevels)[number];

// Models whose safety classifiers can decline a request and that accept a server-side fallback.
const fallbackModel = /^claude-(fable|mythos|opus)-5|^claude-sonnet-5-5/;

function effortOf(params: ReadonlyArray<{ id: string; value: string }> | undefined): Effort | undefined {
  const value = params?.find((item) => item.id === 'effort')?.value;
  return effortLevels.find((level) => level === value);
}

/** A short sentence the window can show. The SDK message is kept for anything unexpected. */
export function describeApiError(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) {
    return 'Anthropic rejected the API key.';
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return 'This API key may not use that model.';
  }
  if (error instanceof Anthropic.RateLimitError) {
    return 'The Anthropic rate limit was reached. Wait a moment, then press Continue.';
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return 'The Anthropic API could not be reached. Check the internet connection.';
  }
  if (error instanceof Anthropic.APIError) {
    return error.status ? `Anthropic API error ${error.status}: ${error.message}` : error.message;
  }
  return error instanceof Error && error.message !== '' ? error.message : 'The model call failed.';
}

function totalTokens(usage: Anthropic.Beta.BetaUsage): number {
  return (
    usage.input_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    usage.output_tokens
  );
}

/**
 * One pool slot's model caller. Every send is a single stateless Messages request: the prompt of each
 * section is self-contained, so nothing is carried from one section to the next and there is no
 * conversation to compact.
 */
export function createClaudeAgent(options: CreateAgentOptions): AgentLike {
  const client = new Anthropic({ apiKey: options.apiKey });
  let cumulativeTokens = 0;

  const send = async (
    message: SendMessage,
    sendOptions?: { model?: { id: string; params?: Array<{ id: string; value: string }> } },
  ): Promise<RunLike> => {
    const modelId = sendOptions?.model?.id ?? options.modelId;
    const effort = effortOf(sendOptions?.model?.params ?? options.modelParams);
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      ...(message.images ?? []).map(
        (image): Anthropic.Beta.BetaImageBlockParam => ({
          type: 'image',
          source: { type: 'base64', media_type: 'image/jpeg', data: image.data },
        }),
      ),
      { type: 'text', text: message.text },
    ];
    const withFallback = fallbackModel.test(modelId);
    const stream = client.beta.messages.stream({
      model: modelId,
      max_tokens: maxOutputTokens,
      messages: [{ role: 'user', content }],
      ...(effort ? { output_config: { effort } } : {}),
      // A declined request is re-run on the model Anthropic recommends instead of failing the section.
      ...(withFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    });
    let cancelled = false;
    const settled: Promise<RunResultLike> = (async (): Promise<RunResultLike> => {
      try {
        const reply = await stream.finalMessage();
        cumulativeTokens += totalTokens(reply.usage);
        const usage = { totalTokens: cumulativeTokens };
        if (reply.stop_reason === 'refusal') {
          return { status: 'error', error: { message: 'The model declined to process this section.' }, usage };
        }
        if (reply.stop_reason === 'max_tokens') {
          return { status: 'error', error: { message: 'The reply was cut off before it finished.' }, usage };
        }
        const text = reply.content
          .map((block) => (block.type === 'text' ? block.text : ''))
          .join('');
        return { status: 'finished', result: text, usage };
      } catch (error) {
        if (cancelled || error instanceof Anthropic.APIUserAbortError) {
          return { status: 'cancelled' };
        }
        return { status: 'error', error: { message: describeApiError(error) } };
      }
    })();
    return {
      supports: () => true,
      async cancel(): Promise<void> {
        cancelled = true;
        stream.abort();
      },
      wait: () => settled,
    };
  };

  return {
    send,
    // Nothing is held between sections, so the clear between them is immediate and free.
    async summarize(): Promise<RunLike> {
      return {
        supports: () => false,
        async cancel(): Promise<void> {},
        async wait(): Promise<RunResultLike> {
          return { status: 'finished', result: '' };
        },
      };
    },
    async [Symbol.asyncDispose](): Promise<void> {},
  };
}

function effortParameter(capabilities: Anthropic.ModelCapabilities | null): CatalogModel['parameters'] {
  const effort = capabilities?.effort;
  if (!effort?.supported) {
    return [];
  }
  const values = effortLevels.filter((level) => effort[level]?.supported === true);
  if (values.length === 0) {
    return [];
  }
  const names: Record<Effort, string> = {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra high',
    max: 'Maximum',
  };
  return [{ id: 'effort', displayName: 'Effort', values: values.map((value) => ({ value, displayName: names[value] })) }];
}

/** The models this key can use that read page images, newest first, each with its effort levels. */
export async function listClaudeModels(apiKey: string): Promise<CatalogModel[]> {
  const client = new Anthropic({ apiKey });
  const models: CatalogModel[] = [];
  for await (const model of client.models.list()) {
    if (model.lifecycle === 'retired' || model.capabilities?.image_input.supported === false) {
      continue;
    }
    const parameters = effortParameter(model.capabilities);
    // Complete extraction is the job, so a model that offers high effort starts there.
    const preferred = parameters[0]?.values.some((item) => item.value === 'high');
    models.push({
      id: model.id,
      displayName: model.display_name,
      parameters,
      variants: preferred ? [{ params: [{ id: 'effort', value: 'high' }], displayName: '', isDefault: true }] : [],
    });
  }
  return models;
}
