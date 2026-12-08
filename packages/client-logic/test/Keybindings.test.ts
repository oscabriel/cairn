import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import {
  formatShortcutLabel,
  KEYBINDINGS,
  parseKeybindingShortcut,
  shiftedShortcutKey,
  shortcutsFor,
} from "../src/Keybindings.ts";
import type { KeybindingShortcut } from "../src/Keybindings.ts";

const shortcut = (value: string): KeybindingShortcut =>
  Option.getOrThrow(parseKeybindingShortcut(value));

describe(parseKeybindingShortcut, () => {
  it("reads modifiers in any order and one key", () => {
    assert.deepStrictEqual(shortcut("mod+shift+["), {
      key: "[",
      metaKey: false,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
      modKey: true,
    });
    assert.deepStrictEqual(shortcut("Cmd+Option+Esc").key, "escape");
    assert.strictEqual(shortcut("mod++").key, "+");
    assert.strictEqual(shortcut("ctrl+space").key, " ");
  });

  it("refuses two keys, an empty token or no key", () => {
    assert.isTrue(Option.isNone(parseKeybindingShortcut("mod+a+b")));
    assert.isTrue(Option.isNone(parseKeybindingShortcut("mod++shift")));
    assert.isTrue(Option.isNone(parseKeybindingShortcut("mod+shift")));
  });
});

describe("the key binding table", () => {
  it("binds only the commands the shell answers, each key once", () => {
    assert.deepStrictEqual(
      KEYBINDINGS.map((binding) => [
        binding.command,
        formatShortcutLabel(binding.shortcut, true),
      ]),
      [
        ["chat.new", "⌘N"],
        ["chat.new", "⇧⌘O"],
        ["thread.previous", "⇧⌘["],
        ["thread.next", "⇧⌘]"],
      ]
    );
  });

  it("labels a command's keys for the platform", () => {
    assert.deepStrictEqual(
      shortcutsFor("thread.next").map((each) =>
        formatShortcutLabel(each, false)
      ),
      ["Ctrl+Shift+]"]
    );
    assert.deepStrictEqual(
      shortcutsFor("chat.new").map((each) => formatShortcutLabel(each, true)),
      ["⌘N", "⇧⌘O"]
    );
  });
});

describe(formatShortcutLabel, () => {
  it("formats labels for macOS and elsewhere, including the plus key", () => {
    assert.strictEqual(
      formatShortcutLabel(shortcut("mod+shift+d"), true),
      "⇧⌘D"
    );
    assert.strictEqual(
      formatShortcutLabel(shortcut("mod+shift+d"), false),
      "Ctrl+Shift+D"
    );
    assert.strictEqual(formatShortcutLabel(shortcut("mod++"), true), "⌘+");
    assert.strictEqual(formatShortcutLabel(shortcut("mod++"), false), "Ctrl++");
    assert.strictEqual(
      formatShortcutLabel(shortcut("alt+arrowup"), false),
      "Alt+Up"
    );
  });
});

describe(shiftedShortcutKey, () => {
  it("names shifted punctuation by the key the browser reports", () => {
    assert.strictEqual(shiftedShortcutKey(shortcut("mod+shift+[")), "{");
    assert.strictEqual(shiftedShortcutKey(shortcut("mod+shift+]")), "}");
    assert.strictEqual(shiftedShortcutKey(shortcut("mod+shift+s")), "s");
    assert.strictEqual(shiftedShortcutKey(shortcut("mod+alt+n")), "n");
    assert.strictEqual(shiftedShortcutKey(shortcut("mod++")), "+");
    assert.strictEqual(shiftedShortcutKey(shortcut("ctrl+space")), " ");
  });
});
