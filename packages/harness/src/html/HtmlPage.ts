import {
  HOST_CONTEXT_CHANGED,
  HTML_RENDER_THEME_VARIABLES,
  OPEN_IMAGE,
  OPEN_LINK,
  PRESSED_ESCAPE,
  SIZE_CHANGED,
  THEME_FRAGMENT_KEY,
} from "@cairn/domain/HtmlRender";
import type {
  HtmlRenderAppearance,
  HtmlRenderTheme,
} from "@cairn/domain/HtmlRender";
import { Option } from "effect";

export const MIB = 1024 * 1024;

export const MAX_IMAGE_BYTES = 10 * MIB;

export const MAX_PAGE_BYTES = 25 * MIB;

export const MEASURE_FONTS = {
  sans: '"Liberation Sans", Arimo, Arial, Helvetica, sans-serif',
  mono: '"Liberation Mono", Cousine, Menlo, Consolas, monospace',
} as const;

const LIGHT_VARIABLES: Readonly<Record<string, string>> = {
  "--background": "#ffffff",
  "--foreground": "#14171f",
  "--card": "#f6f7f9",
  "--card-foreground": "#14171f",
  "--popover": "#ffffff",
  "--popover-foreground": "#14171f",
  "--primary": "#14171f",
  "--primary-foreground": "#ffffff",
  "--secondary": "rgb(15 23 42 / 0.058)",
  "--secondary-foreground": "#14171f",
  "--muted": "rgb(15 23 42 / 0.036)",
  "--muted-foreground": "#4b5263",
  "--accent": "rgb(15 23 42 / 0.058)",
  "--accent-foreground": "#14171f",
  "--border": "rgb(15 23 42 / 0.08)",
  "--input": "rgb(15 23 42 / 0.13)",
  "--ring": "rgb(37 99 235 / 0.55)",
  "--destructive": "#c23535",
  "--warning": "#b2690a",
  "--success": "#1e7f4f",
  "--info": "#2468c8",
  "--code-background": "#eef1f6",
  "--code-foreground": "#14171f",
  "--chart-1": "#2468c8",
  "--chart-2": "#0d9488",
  "--chart-3": "#d97706",
  "--chart-4": "#9333ea",
  "--chart-5": "#e11d48",
  "--chart-6": "#65a30d",
  "--radius": "0.625rem",
};

const DARK_VARIABLES: Readonly<Record<string, string>> = {
  "--background": "#191b20",
  "--foreground": "#f0f2f5",
  "--card": "#202229",
  "--card-foreground": "#f0f2f5",
  "--popover": "#22252d",
  "--popover-foreground": "#f0f2f5",
  "--primary": "#f0f2f5",
  "--primary-foreground": "#111215",
  "--secondary": "rgb(255 255 255 / 0.065)",
  "--secondary-foreground": "#f0f2f5",
  "--muted": "rgb(255 255 255 / 0.038)",
  "--muted-foreground": "#b4b9c4",
  "--accent": "rgb(255 255 255 / 0.065)",
  "--accent-foreground": "#f0f2f5",
  "--border": "rgb(255 255 255 / 0.075)",
  "--input": "rgb(255 255 255 / 0.12)",
  "--ring": "rgb(130 178 255 / 0.68)",
  "--destructive": "#f27272",
  "--warning": "#f0b24a",
  "--success": "#4ec48b",
  "--info": "#68a8ff",
  "--code-background": "#121418",
  "--code-foreground": "#f0f2f5",
  "--chart-1": "#68a8ff",
  "--chart-2": "#2dd4bf",
  "--chart-3": "#fbbf24",
  "--chart-4": "#c084fc",
  "--chart-5": "#fb7185",
  "--chart-6": "#a3e635",
  "--radius": "0.625rem",
};

export const pageTheme = (
  appearance: HtmlRenderAppearance,
  fonts: { readonly sans: string; readonly mono: string }
): HtmlRenderTheme => ({
  appearance,
  variables: {
    ...(appearance === "light" ? LIGHT_VARIABLES : DARK_VARIABLES),
    "--font-sans": fonts.sans,
    "--font-mono": fonts.mono,
  },
});

export const THEME_GUIDE = [
  "Cairn sets its theme as CSS custom properties on :root, and they follow the reader's light or dark mode live:",
  `${HTML_RENDER_THEME_VARIABLES.join(", ")}.`,
  "--background is the thread's own background; --primary and --primary-foreground are for solid buttons; --chart-1 to --chart-6 are categorical series colors; --code-background and --code-foreground are for code.",
  "A base stylesheet sets the html background, color and font from these, sets body margin to 0 and hides the page scrollbar; your own CSS overrides it.",
].join(" ");

export const LAYOUT_GUIDE = [
  "The frame is borderless on the thread's background and as wide as the reply column: about 720px on a desktop, wider when the reader widens the chat, and about 350px on a phone. Its left edge lines up with your reply text.",
  "Leave html, body and the outermost element without a background color, so the page sits on the thread's background.",
  "Use a fluid width with no horizontal padding on the outermost element, and no outer card, border or banner title: the page is part of your reply.",
  "A box that needs its own background gets at least 16px of padding on every side and var(--radius) corners.",
  "Give charts fixed pixel heights, not heights that scale with the width.",
  "Let content set the page's height: the frame grows to fit the page, so vh, svh, lvh and dvh units are refused, and height:100% on html or body grows it without end.",
].join(" ");

export const PAGE_RULES =
  "Write one self-contained document with inline <style> and <script>. A local image named by absolute path (src=\"/abs/shot.png\", CSS url(/abs/bg.webp), or a path in a JS string) is inlined, when it lies inside the thread's folder or among the brain's attachments. Remote https URLs, such as a chart library from a CDN, load as they are.";

const BASE_CSS =
  "html{background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;scrollbar-width:none}" +
  "html::-webkit-scrollbar{display:none}body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}" +
  ":where(:focus-visible){outline:2px solid var(--ring)}:focus-visible{outline-width:2px!important;outline-offset:-2px!important}" +
  ":where(img:not(a[href] img,button img)){cursor:zoom-in}";

const text = JSON.stringify;

export const BOOTSTRAP_SCRIPT = [
  "(function(){",
  `var style=document.getElementById(${text(THEME_FRAGMENT_KEY)});if(!style)return;`,
  `var base=${text(BASE_CSS)},linkId=0;`,
  'function apply(theme){if(!theme||typeof theme!=="object"||!theme.variables||typeof theme.variables!=="object")return;',
  'var css=":root{color-scheme:"+(theme.appearance==="light"?"light":"dark")+";";',
  'for(var name in theme.variables){if(/^--[a-z0-9-]+$/.test(name))css+=name+":"+String(theme.variables[name]).replace(/[;{}<>]/g,"")+";";}',
  'style.textContent=css+"}"+base;}',
  `try{var found=/[#&]${THEME_FRAGMENT_KEY}=([^&]*)/.exec(location.hash);if(found){apply(JSON.parse(decodeURIComponent(found[1])));history.replaceState(history.state,"",location.pathname+location.search);}}catch(error){}`,
  `window.addEventListener("message",function(event){var data=event.data,params=data&&data.params;if(event.source===window.parent&&data&&data.jsonrpc==="2.0"&&data.method===${text(HOST_CONTEXT_CHANGED)}&&params&&params.styles)apply({appearance:params.theme,variables:params.styles.variables});});`,
  'document.addEventListener("click",function(event){var link=event.isTrusted?event.composedPath().find(function(node){return node&&node.matches&&node.matches("a[href]");}):null,url;if(!link)return;',
  'try{url=new URL(link.getAttribute("href"),document.baseURI);}catch(error){return;}',
  'if(!/^https?:$/.test(url.protocol)||url.href.split("#")[0]===location.href.split("#")[0])return;',
  `if(window.parent!==window){event.preventDefault();window.parent.postMessage({jsonrpc:"2.0",id:"cairn-link-"+(++linkId),method:${text(OPEN_LINK)},params:{url:url.href}},"*");}`,
  'else{link.setAttribute("target","_blank");link.setAttribute("rel","noopener");}},true);',
  "if(window.parent===window)return;",
  `document.addEventListener("keydown",function(event){if(event.key==="Escape"&&event.isTrusted&&!event.defaultPrevented&&!event.isComposing)window.parent.postMessage({jsonrpc:"2.0",method:${text(PRESSED_ESCAPE)}},"*");});`,
  "var last=0,pending=false;",
  "function measure(){pending=false;var root=document.documentElement,height=Math.ceil(root.scrollHeight>root.clientHeight?root.scrollHeight:root.getBoundingClientRect().height);",
  `if(height===last)return;last=height;window.parent.postMessage({jsonrpc:"2.0",method:${text(SIZE_CHANGED)},params:{height:height}},"*");}`,
  "function report(){if(pending)return;pending=true;requestAnimationFrame(measure);}",
  "if(window.ResizeObserver){var observer=new ResizeObserver(report);observer.observe(document.documentElement);}",
  'document.addEventListener("DOMContentLoaded",function(){if(observer&&document.body)observer.observe(document.body);report();});',
  'window.addEventListener("load",report);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(report);',
  'window.addEventListener("click",function(event){var target=event.composedPath()[0],src;',
  'if(!event.isTrusted||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||!target||target.tagName!=="IMG"||target.closest("a[href],button"))return;',
  `src=target.currentSrc||target.src;if(src)setTimeout(function(){if(!event.defaultPrevented)window.parent.postMessage({jsonrpc:"2.0",method:${text(OPEN_IMAGE)},params:{src:src,name:target.alt||target.title||""}},"*");});});`,
  "})();",
].join("");

const rootRule = (theme: HtmlRenderTheme): string =>
  `:root{color-scheme:${theme.appearance};${Object.entries(theme.variables)
    .map(([name, value]) => `${name}:${value};`)
    .join("")}}`;

const bootstrapMarkup = (scan: string): string => {
  const dark = pageTheme("dark", MEASURE_FONTS);
  const light = pageTheme("light", MEASURE_FONTS);
  const css = `${rootRule(dark)}@media (prefers-color-scheme: light){${rootRule(light)}}${BASE_CSS}`;

  return [
    /<meta\s[^>]*charset/iu.test(scan.slice(0, 4096))
      ? ""
      : '<meta charset="utf-8">',
    /<meta\s[^>]*name\s*=\s*["']?viewport/iu.test(scan)
      ? ""
      : '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="${THEME_FRAGMENT_KEY}">${css}</style>`,
    `<script>${BOOTSTRAP_SCRIPT}</script>`,
  ].join("");
};

const INERT =
  /<!--[\s\S]*?(?:-->|$)|<(?<raw>script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)\b[\s\S]*?(?:<\/\k<raw>\s*>|$)|<plaintext\b[\s\S]*$/giu;

const TEMPLATE_TAG = /<(?<closing>\/?)template(?:\s[^>]*)?\/?>/giu;

const blankTemplates = (scan: string): string => {
  const parts: Array<string> = [];
  let depth = 0;
  let start = 0;
  let at = 0;

  for (const match of scan.matchAll(TEMPLATE_TAG)) {
    if (match.groups?.closing === "") {
      if (depth === 0) {
        start = match.index;
      }

      depth += 1;
    } else if (depth > 0) {
      depth -= 1;

      if (depth === 0) {
        const end = match.index + match[0].length;

        parts.push(scan.slice(at, start), " ".repeat(end - start));
        at = end;
      }
    }
  }

  if (depth > 0) {
    parts.push(scan.slice(at, start), " ".repeat(scan.length - start));
    at = scan.length;
  }

  parts.push(scan.slice(at));

  return parts.join("");
};

const blankNonMarkup = (html: string): string =>
  blankTemplates(html.replaceAll(INERT, (match) => " ".repeat(match.length)));

export const injectBootstrap = (html: string): string => {
  const scan = blankNonMarkup(html);
  const markup = bootstrapMarkup(scan);
  const head = /<head(?:\s[^>]*)?>/iu.exec(scan);

  if (head !== null) {
    const at = head.index + head[0].length;

    return html.slice(0, at) + markup + html.slice(at);
  }

  const root = /<html(?:\s[^>]*)?>/iu.exec(scan);

  if (root !== null) {
    const at = root.index + root[0].length;

    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }

  const doctype = /^\s*<!doctype[^>]*>/iu.exec(html);

  if (doctype !== null) {
    const at = doctype[0].length;

    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }

  return `<!doctype html><head>${markup}</head>${html}`;
};

const CSS_SOURCE =
  /<!--[\s\S]*?(?:-->|$)|<style\b[^>]*(?:>|$)(?<sheet>[\s\S]*?)(?:<\/style\s*>|$)|\sstyle\s*=\s*(?:"(?<double>[^"]*)(?:"|$)|'(?<single>[^']*)(?:'|$)|(?<bare>[^\s>]+))/giu;

const VIEWPORT_HEIGHT_UNIT =
  /(?<![\w.+/])(?:\d+(?:\.\d+)?|\.\d+)[sld]?vh(?![\w-])/iu;

export const viewportHeightUnitOf = (html: string): Option.Option<string> => {
  for (const match of html.matchAll(CSS_SOURCE)) {
    const css =
      match.groups?.sheet ??
      match.groups?.double ??
      match.groups?.single ??
      match.groups?.bare ??
      "";
    const found = VIEWPORT_HEIGHT_UNIT.exec(css);

    if (found !== null) {
      return Option.some(found[0]);
    }
  }

  return Option.none();
};

export const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

const IMAGE_EXTENSIONS = Object.keys(IMAGE_MIME_TYPES).join("|");

const LOCAL_IMAGE = new RegExp(
  String.raw`(["'\x60])(/(?!/)(?:(?!\1)[^\r\n]){0,2048}?\.(?:${IMAGE_EXTENSIONS}))\1` +
    String.raw`|url\(\s*(/(?!/)[^\s"'\x60()]{0,2048}?\.(?:${IMAGE_EXTENSIONS}))\s*\)`,
  "gidu"
);

export interface ImageReference {
  readonly start: number;
  readonly end: number;
  readonly path: string;
}

export const localImagesOf = (html: string): ReadonlyArray<ImageReference> =>
  [...html.matchAll(LOCAL_IMAGE)].flatMap((match) => {
    const span = match.indices?.[2] ?? match.indices?.[3];

    return span === undefined
      ? []
      : [{ start: span[0], end: span[1], path: html.slice(span[0], span[1]) }];
  });

export const dataUriPrefixOf = (file: string): string => {
  const extension = file.slice(file.lastIndexOf(".") + 1).toLowerCase();

  return `data:${IMAGE_MIME_TYPES[extension] ?? "application/octet-stream"};base64,`;
};

const latin1 = (bytes: Uint8Array, start: number, end: number): string =>
  String.fromCodePoint(...bytes.subarray(start, end));

const after = (source: string, token: string, from: number): number => {
  const at = source.indexOf(token, from);

  return at === -1 ? -1 : at + token.length;
};

const afterDoctype = (source: string, from: number): number => {
  let inSubset = false;
  let at = from;

  while (at !== -1 && at < source.length) {
    const char = source[at];

    if (char === '"' || char === "'") {
      at = after(source, char, at + 1);
    } else if (inSubset && source.startsWith("<!--", at)) {
      at = after(source, "-->", at + 4);
    } else if (inSubset && source.startsWith("<?", at)) {
      at = after(source, "?>", at + 2);
    } else if (char === ">" && !inSubset) {
      return at + 1;
    } else {
      if (char === "[") {
        inSubset = true;
      } else if (char === "]") {
        inSubset = false;
      }

      at += 1;
    }
  }

  return -1;
};

export const hasSvgRoot = (source: string): boolean => {
  let at = 0;

  while (at !== -1) {
    while (/\s/u.test(source.charAt(at))) {
      at += 1;
    }

    if (source.startsWith("<?", at)) {
      at = after(source, "?>", at + 2);
    } else if (source.startsWith("<!--", at)) {
      at = after(source, "-->", at + 4);
    } else if (source.slice(at, at + 9).toLowerCase() === "<!doctype") {
      at = afterDoctype(source, at + 9);
    } else {
      return /^<svg[ \t\r\n/>]/u.test(source.slice(at, at + 5));
    }
  }

  return false;
};

const decoder = new TextDecoder();

export const isImageBytes = (bytes: Uint8Array): boolean => {
  const head = latin1(bytes, 0, 12);

  if (
    head.startsWith("\u0089PNG") ||
    head.startsWith("\u00FF\u00D8\u00FF") ||
    head.startsWith("GIF8") ||
    head.startsWith("\0\0\u0001\0") ||
    (head.startsWith("BM") && head.slice(6, 10) === "\0\0\0\0") ||
    (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") ||
    /^ftyp(?:avif|avis|mif1)$/u.test(head.slice(4, 12))
  ) {
    return true;
  }

  return hasSvgRoot(decoder.decode(bytes.subarray(0, 4096)));
};

export const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;
