// workerd's Buffer#utf8Write(string, offset) defaults `length` to the whole buffer, then rejects it as
// out of range; Node defaults it to the space left. protobufjs makes that two-argument call for every
// string of 40+ characters, so Baileys failed with "All encryptions failed" on any longer message.
type Utf8Write = (this: Uint8Array, value: string, offset?: number, length?: number) => number;

export function withDefaultLength(write: Utf8Write): Utf8Write {
  return function (this: Uint8Array, value: string, offset = 0, length = this.length - offset) {
    return write.call(this, value, offset, length);
  };
}

const proto = Buffer.prototype as unknown as { utf8Write?: Utf8Write };
if (proto.utf8Write) proto.utf8Write = withDefaultLength(proto.utf8Write);
