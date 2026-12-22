import { formatNumber } from "@earendil-works/pi-roam/v1";

import type { Limits, Spent } from "./line.ts";

export const dollarsText = (dollars: number): string =>
  formatNumber(dollars, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export const tokensText = (tokens: number): string =>
  formatNumber(tokens, { notation: "compact", maximumFractionDigits: 1 });

export const parsedDollars = (text: string): number | null | undefined => {
  if (text.trim() === "") {
    return null;
  }

  const amount = Number(text.trim().replace(/^\$/u, ""));

  return Number.isFinite(amount) && amount >= 0.01 && amount <= 1_000_000
    ? Math.round(amount * 100) / 100
    : undefined;
};

export const parsedTokens = (text: string): number | null | undefined => {
  if (text.trim() === "") {
    return null;
  }

  const amount = Number(text.trim().replaceAll(/[,_ ]/gu, ""));

  return Number.isSafeInteger(amount) && amount > 0 ? amount : undefined;
};

export const isTokenLine = (spent: Spent, line: Limits): boolean =>
  line.dollars === null ||
  (line.tokens !== null &&
    spent.tokens / line.tokens > spent.dollars / line.dollars);
