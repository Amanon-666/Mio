// =============================================================================
// agent-common — Shared types and error classes
// =============================================================================
export class KitError extends Error {
    code;
    statusCode;
    constructor(message, code = 'KIT_ERROR', statusCode = 500) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
        this.name = 'KitError';
    }
}
export class ValidationError extends KitError {
    constructor(message) {
        super(message, 'VALIDATION_ERROR', 400);
        this.name = 'ValidationError';
    }
}
export class NotFoundError extends KitError {
    constructor(resource, identifier) {
        super(identifier ? `${resource} not found: ${identifier}` : `${resource} not found`, 'NOT_FOUND', 404);
        this.name = 'NotFoundError';
    }
}
