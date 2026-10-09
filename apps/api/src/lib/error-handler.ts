import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { Prisma } from '@aico/database';
import type { ErrorCode, ErrorResponse } from '@aico/shared';
import { AppError } from './errors.ts';
import { isLockConflictError, isUniqueConstraintError } from './prisma-errors.ts';

function errorBody(code: ErrorCode, message: string, details?: unknown): ErrorResponse {
  return {
    error: { code, message, ...(details === undefined ? {} : { details }) },
  };
}

function isPrismaError(error: unknown): error is Error {
  return (
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientInitializationError ||
    error instanceof Prisma.PrismaClientRustPanicError
  );
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) => reply.status(404).send(errorBody('NOT_FOUND', 'Route not found.')));

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const issues = error.validation.map((issue) => ({
        path: issue.instancePath,
        message: issue.message,
      }));
      return reply.status(400).send(errorBody('VALIDATION_FAILED', 'Request validation failed.', issues));
    }
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(errorBody(error.code, error.message, error.details));
    }
    if (isUniqueConstraintError(error)) {
      return reply.status(409).send(errorBody('CONFLICT', 'A record with these values already exists.'));
    }
    if (isLockConflictError(error)) {
      return reply.status(409).send(errorBody('CONFLICT', 'The system is busy with a conflicting change. Please retry.'));
    }
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      const code: ErrorCode = error.statusCode === 400 ? 'VALIDATION_FAILED' : 'BAD_REQUEST';
      const message = error.code?.startsWith('FST_') ? error.message : 'The request could not be processed.';
      return reply.status(error.statusCode).send(errorBody(code, message));
    }
    // Prisma errors can embed argument values (emails, tokens) in their messages; log only identifiers.
    if (isPrismaError(error)) {
      request.log.error(
        {
          err: {
            name: error.name,
            code: 'code' in error ? error.code : undefined,
          },
        },
        'Unhandled database error',
      );
    } else {
      request.log.error({ err: error }, 'Unhandled error');
    }
    return reply.status(500).send(errorBody('INTERNAL', 'Something went wrong. Try again later.'));
  });
}
