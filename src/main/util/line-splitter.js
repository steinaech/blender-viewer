/**
 * Splits a stream of text chunks into lines, handling partial lines across chunks
 * and both LF and CRLF line endings.
 * @param {(line: string) => void} onLine
 * @param {{ maxPendingChars?: number }} [options]
 */
export function createLineSplitter(onLine, options = {}) {
  const maxPendingChars = options.maxPendingChars ?? Number.POSITIVE_INFINITY;
  let pending = '';
  return {
    /** @param {string} text */
    push(text) {
      pending += text;
      let newline = pending.indexOf('\n');
      while (newline !== -1) {
        const line = pending.slice(0, newline).replace(/\r$/, '');
        pending = pending.slice(newline + 1);
        onLine(line);
        newline = pending.indexOf('\n');
      }
      if (pending.length > maxPendingChars) {
        onLine(pending);
        pending = '';
      }
    },
    flush() {
      if (pending.length > 0) {
        const line = pending.replace(/\r$/, '');
        pending = '';
        onLine(line);
      }
    }
  };
}
