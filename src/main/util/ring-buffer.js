/**
 * Bounded byte buffer that keeps only the most recent `capacityBytes` bytes.
 * Used to retain the tail of Blender stdout/stderr without unbounded memory.
 */
export class ByteRingBuffer {
  /** @param {number} capacityBytes */
  constructor(capacityBytes) {
    if (!Number.isInteger(capacityBytes) || capacityBytes <= 0) {
      throw new RangeError('capacityBytes must be a positive integer');
    }
    this.capacityBytes = capacityBytes;
    /** @type {Buffer[]} */
    this.chunks = [];
    this.size = 0;
    this.droppedBytes = 0;
  }

  /** @param {Buffer | string} chunk */
  push(chunk) {
    let buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (buffer.length === 0) return;
    if (buffer.length >= this.capacityBytes) {
      this.droppedBytes += this.size + (buffer.length - this.capacityBytes);
      buffer = buffer.subarray(buffer.length - this.capacityBytes);
      this.chunks = [Buffer.from(buffer)];
      this.size = buffer.length;
      return;
    }
    this.chunks.push(Buffer.from(buffer));
    this.size += buffer.length;
    while (this.size > this.capacityBytes) {
      const overflow = this.size - this.capacityBytes;
      const head = this.chunks[0];
      if (head.length <= overflow) {
        this.chunks.shift();
        this.size -= head.length;
        this.droppedBytes += head.length;
      } else {
        this.chunks[0] = head.subarray(overflow);
        this.size -= overflow;
        this.droppedBytes += overflow;
      }
    }
  }

  /** @returns {string} */
  toString() {
    return Buffer.concat(this.chunks, this.size).toString('utf8');
  }
}
