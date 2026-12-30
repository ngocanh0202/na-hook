"use strict";
// Errors the desktop app can recognise: a stable code plus the original message.

const { RemoteError } = require("../remote/errors");

class AppError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/** {code, message, details?} for any thrown value. */
function describeError(error) {
  const message = String((error && error.message) || error);
  if (error instanceof AppError) return { code: error.code, message, ...(error.details !== undefined ? { details: error.details } : {}) };
  if (error instanceof RemoteError || (error && error.remote)) return { code: error.code, message };
  if (/^project write is locked/.test(message)) return { code: "PROJECT_LOCKED", message };
  return { code: "INTERNAL", message };
}

module.exports = { AppError, describeError };
