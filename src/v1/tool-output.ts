import type { Hooks } from '@opencode-ai/plugin';

export function adaptV1ToolOutput(hooks: Hooks): void {
  const after = hooks['tool.execute.after'];
  if (!after) return;
  hooks['tool.execute.after'] = async (input, output) => {
    output.output = normalizeToolOutput(output);
    await after(input, output);
  };
}

function normalizeToolOutput(output: unknown): string {
  const record =
    typeof output === 'object' && output !== null ? (output as Record<string, unknown>) : undefined;
  if (typeof record?.output === 'string') return record.output;
  const content = record?.content;
  if (Array.isArray(content)) {
    const text = content.flatMap((part) => {
      if (typeof part !== 'object' || part === null) return [];
      const item = part as Record<string, unknown>;
      return item.type === 'text' && typeof item.text === 'string' ? [item.text] : [];
    });
    if (text.length) return text.join('\n\n');
  }
  const value = record?.output ?? record?.structuredContent ?? record?.structured ?? content;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
