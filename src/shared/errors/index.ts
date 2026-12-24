/**
 * PayFlow Error Classes
 *
 * Custom error classes for different error categories.
 */

export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 500,
    public readonly code: string = 'INTERNAL_ERROR',
    public readonly metadata?: Record<string, unknown>
  ) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, public readonly fields?: Record<string, string[]>) {
    super(message, 400, 'VALIDATION_ERROR', { fields });
  }
}

export class AuthenticationError extends AppError {
  constructor(message = 'Authentication required') {
    super(message, 401, 'AUTHENTICATION_ERROR');
  }
}

export class AuthorizationError extends AppError {
  constructor(message = 'Insufficient permissions') {
    super(message, 403, 'AUTHORIZATION_ERROR');
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string, identifier?: string) {
    super(
      identifier ? `${resource} not found: ${identifier}` : `${resource} not found`,
      404,
      'NOT_FOUND',
      { resource, identifier }
    );
  }
}

export class ConflictError extends AppError {
  constructor(message: string, metadata?: Record<string, unknown>) {
    super(message, 409, 'CONFLICT', metadata);
  }
}

export class BusinessRuleError extends AppError {
  constructor(message: string, public readonly rule?: string, metadata?: Record<string, unknown>) {
    super(message, 422, 'BUSINESS_RULE_VIOLATION', { rule, ...metadata });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests', public readonly retryAfter?: number) {
    super(message, 429, 'RATE_LIMITED', { retryAfter });
  }
}

export class InsufficientFundsError extends BusinessRuleError {
  constructor(available: number, required: number) {
    super(
      `Insufficient funds: available ${available}, required ${required}`,
      'sufficient_balance',
      { available, required }
    );
    this.name = 'InsufficientFundsError';
  }
}

export class WalletFrozenError extends BusinessRuleError {
  constructor(walletId: string) {
    super(`Wallet is frozen`, 'wallet_active', { walletId });
    this.name = 'WalletFrozenError';
  }
}

export class WalletClosedError extends BusinessRuleError {
  constructor(walletId: string) {
    super(`Wallet is closed`, 'wallet_active', { walletId });
    this.name = 'WalletClosedError';
  }
}

export class IdempotencyError extends ConflictError {
  constructor(key: string, existingResponse?: unknown) {
    super(`Idempotency key already used: ${key}`, { key, existingResponse });
    this.name = 'IdempotencyError';
  }
}