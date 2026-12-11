import type { DocumentFailure } from '../documents/queue.ts';

export class CapacityDelay extends Error
{
  readonly until: number;

  constructor(until: number)
  {
    super('Provider capacity is temporarily limited.');

    this.until = until;
  }
}

export class IngestionError extends Error
{
  readonly code: DocumentFailure;
  readonly retryable: boolean;

  constructor(code: DocumentFailure, retryable = false)
  {
    super(code);

    this.code = code;

    this.retryable = retryable;
  }
}
