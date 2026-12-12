import { getEncoding } from 'js-tiktoken';
import type { ModelEvidence, ModelHistory } from './model.ts';

const encoding = getEncoding('o200k_base');

// Encode special-looking document strings as ordinary untrusted text.
export function countTokens(value: unknown) {
  return encoding.encode(JSON.stringify(value), [], []).length;
}

export function boundHistory<T extends ModelHistory>(history: T[], budget: number) {
  const selected = [...history];

  while (selected.length && countTokens(selected) > budget) selected.shift();

  return selected;
}

// Pack complete sentences or labelled table rows; never slice a factual unit.
export function prepareEvidence(evidence: ModelEvidence[], budget: number) {
  const selected: ModelEvidence[] = [];

  for (const [index, item] of evidence.entries()) {
    // Leave a share for later parents so one large table cannot consume all context.
    const available = budget - Math.floor(budget / evidence.length) * (evidence.length - index - 1);

    const clean = { id: item.id, name: item.name, text: item.text, coverage: item.coverage };

    if (countTokens([...selected, clean]) <= available) {
      selected.push(clean);

      continue;
    }

    const units = item.tableRows ?? [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(item.text)].map((part) => part.segment);

    const kept: string[] = [];

    for (const unit of units) {
      const text = item.tableRows ? [...kept, unit].join('\n\n') : [...kept, unit].join('');

      const candidate = { ...clean, text, coverage: 'partial' as const };

      if (countTokens([...selected, candidate]) <= available) kept.push(unit);
    }

    if (kept.length) selected.push({
      ...clean, text: kept.join(item.tableRows ? '\n\n' : ''), coverage: 'partial',
    });
  }

  // Restore complete parents when the other selected evidence leaves enough room.
  for (const item of evidence) {
    const index = selected.findIndex((entry) => entry.id === item.id);

    if (index < 0 || selected[index].coverage !== 'partial') continue;

    const expanded = [...selected];

    expanded[index] = { id: item.id, name: item.name, text: item.text, coverage: item.coverage };

    if (countTokens(expanded) <= budget) selected[index] = expanded[index];
  }

  return selected;
}
