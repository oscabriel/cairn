import { BlockList, isIP } from "node:net";

import { Option } from "effect";

const loopback = new BlockList();

loopback.addSubnet("127.0.0.0", 8, "ipv4");

loopback.addAddress("::1", "ipv6");

const unbracketed = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

export const normalizePeerAddress = (address: string): string =>
  unbracketed(address.trim())
    .replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/iu, "")
    .toLowerCase();

export const isLoopbackAddress = (address: string): boolean => {
  const plain = normalizePeerAddress(address);
  const family = isIP(plain);

  if (family === 0) {
    return false;
  }

  return loopback.check(plain, family === 4 ? "ipv4" : "ipv6");
};

export const isTrustedPeer = (
  address: string,
  trusted: ReadonlyArray<string>
): boolean =>
  isLoopbackAddress(address) || trusted.includes(normalizePeerAddress(address));

export const hostOfHeader = (host: string): string => {
  const trimmed = host.trim().toLowerCase();

  if (trimmed.startsWith("[")) {
    const close = trimmed.indexOf("]");

    return close === -1 ? trimmed : trimmed.slice(0, close + 1);
  }

  const colon = trimmed.lastIndexOf(":");

  return colon === -1 || trimmed.indexOf(":") !== colon
    ? trimmed
    : trimmed.slice(0, colon);
};

export const isLoopbackHost = (host: string): boolean =>
  unbracketed(host).toLowerCase() === "localhost" || isLoopbackAddress(host);

export const hostOfOrigin = (origin: string): Option.Option<string> =>
  Option.liftThrowable(() => new URL(origin).hostname)();

export const isLoopbackOrigin = (origin: string): boolean =>
  Option.exists(hostOfOrigin(origin), isLoopbackHost);
