export type ErrorCode =
  | "BAD_REQUEST_ERROR"
  | "AUTHENTICATION_ERROR"
  | "NOT_FOUND_ERROR"
  | "IDEMPOTENCY_ERROR"
  | "RATE_LIMIT_ERROR"
  | "GATEWAY_ERROR"
  | "SERVER_ERROR";

const STATUS: Record<ErrorCode, number> = {
  BAD_REQUEST_ERROR: 400,
  AUTHENTICATION_ERROR: 401,
  NOT_FOUND_ERROR: 404,
  IDEMPOTENCY_ERROR: 409,
  RATE_LIMIT_ERROR: 429,
  GATEWAY_ERROR: 502,
  SERVER_ERROR: 500,
};

export class ApiError extends Error {
  readonly statusCode: number;
  constructor(
    readonly code: ErrorCode,
    description: string,
    readonly field?: string,
    readonly reason?: string,
    statusOverride?: number,
  ) {
    super(description);
    this.statusCode = statusOverride ?? STATUS[code];
  }
  toJSON() {
    return {
      error: { code: this.code, description: this.message, field: this.field ?? null, reason: this.reason ?? null },
    };
  }
}

export const badRequest = (description: string, field?: string, reason?: string) =>
  new ApiError("BAD_REQUEST_ERROR", description, field, reason);
export const notFound = (what: string) => new ApiError("NOT_FOUND_ERROR", `${what} does not exist`);
export const unauthorized = (description = "Authentication failed") => new ApiError("AUTHENTICATION_ERROR", description);
