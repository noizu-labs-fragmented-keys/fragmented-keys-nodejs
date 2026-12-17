/** Error codes of FK-SPEC 2.0 / TCK protocol section 2 that a library can raise. */
export type Fk2ErrorCode =
  | "bad_request"
  | "unknown_ref"
  | "invalid_input"
  | "conflict"
  | "backend_unavailable"
  | "not_integer"
  | "overflow"
  | "internal";

export class Fk2Error extends Error {
  readonly code: Fk2ErrorCode;

  constructor(code: Fk2ErrorCode, message: string) {
    super(message);
    this.name = "Fk2Error";
    this.code = code;
  }
}
