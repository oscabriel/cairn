# Third-party notices

Cairn includes code and assets from these projects under the MIT License. The permission notice below applies to each.

| Project | Copyright notice |
| --- | --- |
| pingdotgg/t3code | Copyright (c) 2026 T3 Tools Inc. |
| elidickinson/pi-claude-bridge | Copyright (c) 2026 Eli Dickinson |
| phosphor-icons/core | Copyright (c) 2020 Phosphor Icons |
| [libghostty-vt](https://lib.ghostty.org/vt/) | Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors |
| [Symbols Nerd Font Mono](https://github.com/ryanoasis/nerd-fonts) | Copyright (c) 2014 Ryan L McIntyre |

The web app and brain use the same [libghostty-vt 1.1.0 WebAssembly module](https://release.files.ghostty.org/libghostty-vt/1.1.0/ghostty-vt-1.1.0-small.wasm), stored as `packages/terminal/src/ghostty-vt.wasm`. Check it against the release's [SHA256SUMS](https://release.files.ghostty.org/libghostty-vt/1.1.0/SHA256SUMS) when updating. The browser adapter and its `ghostty-write-pty.wasm` callback come from T3 Code at `7e432625`. The font comes from T3 Code at `fe27e8e3`.

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
