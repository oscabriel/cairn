import { Option } from "effect";

export interface ZipEntry {
  readonly name: string;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
}

const END_OF_DIRECTORY = 0x06_05_4b_50;

const DIRECTORY_ENTRY = 0x02_01_4b_50;

const MAX_END_SEARCH = 22 + 0xff_ff;

const ZIP64_MARKER_32 = 0xff_ff_ff_ff;

const ZIP64_MARKER_16 = 0xff_ff;

const names = new TextDecoder("utf-8");

export const looksLikeZip = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 &&
  bytes[0] === 0x50 &&
  bytes[1] === 0x4b &&
  bytes[2] === 0x03 &&
  bytes[3] === 0x04;

const findEndOfDirectory = (view: DataView): Option.Option<number> => {
  const lowest = Math.max(0, view.byteLength - MAX_END_SEARCH);

  for (let offset = view.byteLength - 22; offset >= lowest; offset -= 1) {
    if (view.getUint32(offset, true) === END_OF_DIRECTORY) {
      return Option.some(offset);
    }
  }

  return Option.none();
};

export const readZipDirectory = (
  bytes: Uint8Array
): Option.Option<ReadonlyArray<ZipEntry>> => {
  if (!looksLikeZip(bytes) || bytes.length < 22) {
    return Option.none();
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEndOfDirectory(view);

  if (Option.isNone(end)) {
    return Option.none();
  }

  const count = view.getUint16(end.value + 10, true);
  const directorySize = view.getUint32(end.value + 12, true);
  const directoryOffset = view.getUint32(end.value + 16, true);

  if (
    count === ZIP64_MARKER_16 ||
    directorySize === ZIP64_MARKER_32 ||
    directoryOffset === ZIP64_MARKER_32 ||
    directoryOffset + directorySize > end.value
  ) {
    return Option.none();
  }

  const entries: Array<ZipEntry> = [];
  let offset = directoryOffset;

  for (let index = 0; index < count; index += 1) {
    if (
      offset + 46 > end.value ||
      view.getUint32(offset, true) !== DIRECTORY_ENTRY
    ) {
      return Option.none();
    }

    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const nameStart = offset + 46;

    if (
      compressedSize === ZIP64_MARKER_32 ||
      uncompressedSize === ZIP64_MARKER_32 ||
      nameStart + nameLength > end.value
    ) {
      return Option.none();
    }

    entries.push({
      name: names.decode(bytes.subarray(nameStart, nameStart + nameLength)),
      compressedSize,
      uncompressedSize,
    });

    offset = nameStart + nameLength + extraLength + commentLength;
  }

  return Option.some(entries);
};
