import type { Option } from "effect";

export type Inline =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "code"; readonly value: string }
  | { readonly kind: "break" }
  | { readonly kind: "emphasis"; readonly content: ReadonlyArray<Inline> }
  | { readonly kind: "strong"; readonly content: ReadonlyArray<Inline> }
  | { readonly kind: "strike"; readonly content: ReadonlyArray<Inline> }
  | {
      readonly kind: "link";
      readonly url: string;
      readonly title: Option.Option<string>;
      readonly content: ReadonlyArray<Inline>;
    }
  | { readonly kind: "image"; readonly url: string; readonly alt: string };

export type Alignment = "none" | "left" | "center" | "right";

export type AlertKind = "note" | "tip" | "important" | "warning" | "caution";

export interface ListItem {
  readonly checked: Option.Option<boolean>;
  readonly blocks: ReadonlyArray<Block>;
}

export type Block =
  | {
      readonly kind: "heading";
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly content: ReadonlyArray<Inline>;
    }
  | { readonly kind: "paragraph"; readonly content: ReadonlyArray<Inline> }
  | {
      readonly kind: "code";
      readonly language: Option.Option<string>;
      readonly meta: Option.Option<string>;
      readonly value: string;
      readonly open: boolean;
    }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly start: Option.Option<number>;
      readonly tight: boolean;
      readonly items: ReadonlyArray<ListItem>;
    }
  | {
      readonly kind: "quote";
      readonly alert: Option.Option<AlertKind>;
      readonly blocks: ReadonlyArray<Block>;
    }
  | { readonly kind: "rule" }
  | {
      readonly kind: "table";
      readonly alignments: ReadonlyArray<Alignment>;
      readonly header: ReadonlyArray<ReadonlyArray<Inline>>;
      readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<Inline>>>;
    };

export interface PlacedBlock {
  readonly block: Block;
  readonly startLine: number;
}

export interface MarkdownDocument {
  readonly blocks: ReadonlyArray<PlacedBlock>;
}
