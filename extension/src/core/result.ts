/** Internal typed Result union for core/host modules (`CE7`), avoiding tri-state `T | undefined | null`. */

export interface CodedError {
  readonly code: string;
  readonly message: string;
}

export type Result<T, E extends CodedError = CodedError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

export const err = <E extends CodedError>(error: E): Result<never, E> => ({ ok: false, error });
