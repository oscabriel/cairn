import { Option, Schema } from "effect";

export const SYSTEMD_UNIT_NAME = "cairn.service";

export const LAUNCHD_LABEL = "run.cairn.brain";

export const LAUNCHD_PLIST_NAME = `${LAUNCHD_LABEL}.plist`;

export const ServiceTarget = Schema.Literals(["systemd", "launchd"]);

export type ServiceTarget = typeof ServiceTarget.Type;

export interface SystemdUnitOptions {
  readonly nodePath: string;
  readonly entrypoint: string;
  readonly dataDir: string;
  readonly envFile: Option.Option<string>;
}

export interface LaunchdPlistOptions {
  readonly nodePath: string;
  readonly entrypoint: string;
  readonly dataDir: string;
  readonly logDir: string;
}

const SYSTEMD_SPECIAL = /[\s"\\$%;']/u;

export const systemdQuote = (word: string): string =>
  SYSTEMD_SPECIAL.test(word) || word.length === 0
    ? `"${word
        .replaceAll("\\", "\\\\")
        .replaceAll('"', '\\"')
        .replaceAll("$", "$$$$")
        .replaceAll("%", "%%")}"`
    : word;

export const systemdValue = (value: string): string =>
  value.replaceAll("%", "%%").replaceAll("\n", " ");

export const renderSystemdUnit = (options: SystemdUnitOptions): string => {
  const command = [
    options.nodePath,
    options.entrypoint,
    "up",
    "--data-dir",
    options.dataDir,
  ]
    .map(systemdQuote)
    .join(" ");
  const environment = [
    `Environment=${systemdQuote(`CAIRN_DATA_DIR=${options.dataDir}`)}`,
    ...Option.toArray(
      Option.map(
        options.envFile,
        (file) => `EnvironmentFile=-${systemdValue(file)}`
      )
    ),
  ];

  return [
    "[Unit]",
    "Description=Cairn brain",
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${command}`,
    ...environment,
    "Restart=on-failure",
    "RestartSec=5",
    "UMask=0077",
    "TimeoutStopSec=30",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
};

export const xmlEscape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const plistString = (value: string): string =>
  `<string>${xmlEscape(value)}</string>`;

export const renderLaunchdPlist = (options: LaunchdPlistOptions): string => {
  const argumentsList = [
    options.nodePath,
    options.entrypoint,
    "up",
    "--data-dir",
    options.dataDir,
  ].map((argument) => `    ${plistString(argument)}`);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  ${plistString(LAUNCHD_LABEL)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...argumentsList,
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>CAIRN_DATA_DIR</key>",
    `    ${plistString(options.dataDir)}`,
    "  </dict>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>ProcessType</key>",
    `  ${plistString("Background")}`,
    "  <key>Umask</key>",
    "  <integer>63</integer>",
    "  <key>StandardOutPath</key>",
    `  ${plistString(`${options.logDir}/brain.log`)}`,
    "  <key>StandardErrorPath</key>",
    `  ${plistString(`${options.logDir}/brain.err.log`)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
};

export const installHintFor = (target: ServiceTarget, file: string): string =>
  target === "systemd"
    ? `Enable it with: systemctl --user daemon-reload && systemctl --user enable --now ${SYSTEMD_UNIT_NAME} (the unit file belongs in ~/.config/systemd/user/, found at ${file})`
    : `Load it with: launchctl bootstrap gui/$(id -u) ${file} (the plist belongs in ~/Library/LaunchAgents/)`;
