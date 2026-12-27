// ---------------------------------------------------------------------------
// example.ts — the example route's rule, with no HTTP and no SDK in it.
// Replace it with your own domain code.
// ---------------------------------------------------------------------------

/** The greeting used when the request names none. */
export const DEFAULT_MESSAGE = "Hello";

/** The longest message accepted, in characters. */
export const MAX_MESSAGE_CHARACTERS = 280;

/** The message is longer than {@link MAX_MESSAGE_CHARACTERS}. */
export class MessageTooLongError extends Error {
  constructor() {
    super(`message must be ${MAX_MESSAGE_CHARACTERS} characters or fewer`);
    this.name = "MessageTooLongError";
  }
}

/**
 * The greeting to answer with: the message without surrounding white space,
 * or the default when there is none.
 *
 * @throws {MessageTooLongError} When the trimmed message is too long.
 */
export function greet(message: string | undefined): string {
  const trimmed = (message ?? "").trim();
  if (trimmed === "") return DEFAULT_MESSAGE;
  // Count characters, not UTF-16 units, so every language gets the same room.
  if (Array.from(trimmed).length > MAX_MESSAGE_CHARACTERS) {
    throw new MessageTooLongError();
  }
  return trimmed;
}
