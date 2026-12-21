/**
 * Clones a Uint8Array into a fresh transferable buffer so transferring it to a
 * Web Worker never detaches the caller's original `workingBytes.buffer`.
 */
export function cloneBufferForTransfer(bytes: Uint8Array): {
  readonly copy: Uint8Array;
  readonly buffer: ArrayBuffer;
  readonly transferables: Transferable[];
} {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return {
    copy,
    buffer: copy.buffer,
    transferables: [copy.buffer],
  };
}

/**
 * Ensures an input Uint8Array has not been detached (`byteLength === 0` after transfer).
 */
export function cloneWorkingBytesNonDetaching(workingBytes: Uint8Array): Uint8Array {
  const cloned = new Uint8Array(workingBytes.byteLength);
  cloned.set(workingBytes);
  return cloned;
}
