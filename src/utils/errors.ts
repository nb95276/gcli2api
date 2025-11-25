export class HttpError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly body?: string,
    public readonly parsedBody?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function assertCondition(
  condition: unknown,
  message: string,
  statusCode = 400,
): asserts condition {
  if (!condition) {
    throw new HttpError(message, statusCode);
  }
}
