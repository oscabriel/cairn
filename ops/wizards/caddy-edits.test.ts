import { Result } from "effect";
import { describe, expect, it } from "vitest";

import {
  ownerMatcherLine,
  ownerOnly,
  streamCloseDelay,
} from "./caddy-edits.ts";
import type { Edited } from "./caddy-edits.ts";

const LIVE_CADDYFILE = `{
	email owner@example.com
}

*.gneiss.run {
	tls {
		dns cloudflare {env.CLOUDFLARE_API_TOKEN}
	}

	# Cairn brain (local to Beelink; ops/cairn in the cairn repo)
	@cairn host code.gneiss.run
	handle @cairn {
		forward_auth 127.0.0.1:3774 {
			uri /_cairn/auth
			header_up X-Cairn-Peer {remote_host}
			copy_headers X-Cairn-User
			lb_try_duration 3s
			lb_try_interval 250ms
		}
		reverse_proxy 127.0.0.1:3774 {
			header_up -X-Cairn-Peer
			lb_try_duration 3s
			lb_try_interval 250ms
		}
	}

	# Agent-generated HTML plans/reports
	@plans host plans.gneiss.run
	handle @plans {
		root * /home/u/Developer/agent-artifacts
		header Cache-Control "no-cache"
		file_server browse
	}

	@t3 host t3.gneiss.run
	handle @t3 {
		reverse_proxy 127.0.0.1:3773
	}

	@jellyfin host tv.gneiss.run
	handle @jellyfin {
		reverse_proxy 127.0.0.1:8096 {
			stream_close_delay 1m
		}
	}

	map {host} {dev_port} {
		3001.gneiss.run 3001
		default ""
	}
	@dev vars_regexp {dev_port} ^\\d+$
	handle @dev {
		reverse_proxy 127.0.0.1:{dev_port}
	}

	handle {
		respond "Service not found" 404
	}
}
`;

const ok = (result: Result.Result<Edited, string>) => {
  if (Result.isFailure(result)) {
    throw new Error(result.failure);
  }

  return result.success;
};

const allEdits = (text: string) =>
  ok(streamCloseDelay(ok(ownerOnly(text)).text)).text;

describe("Caddyfile edits", () => {
  it("guards plans at the site level, first in the block", () => {
    const { text } = ok(ownerOnly(LIVE_CADDYFILE));
    const lines = text.split("\n");
    const site = lines.indexOf("*.gneiss.run {");

    expect(lines[site + 3]).toBe(
      "\t@cairn_owner_only expression `{host}.matches('(?i)^plans\\\\.gneiss\\\\.run$') || {host}.matches('(?i)^[a-z0-9-]+--[a-z0-9-]+\\\\.gneiss\\\\.run$')`"
    );
    expect(lines[site + 4]).toBe(
      "\tforward_auth @cairn_owner_only 127.0.0.1:3774 {"
    );
    expect(text).toContain("\t\theader_up X-Cairn-Peer {remote_host}\n");
  });

  it("replaces an older, case-sensitive guard in place", () => {
    const legacy =
      "\t@cairn_owner_only expression `{host} == 'plans.gneiss.run' || {host}.matches('^[a-z0-9-]+--[a-z0-9-]+\\\\.gneiss\\\\.run$')`";

    const old = LIVE_CADDYFILE.replace(
      "\t# Cairn brain",
      () => `${legacy}\n\t# Cairn brain`
    );

    const { text, notes } = ok(ownerOnly(old));

    expect(notes).toStrictEqual([
      "owner-only guard now matches hosts in any letter case",
    ]);
    expect(text).toBe(old.replace(legacy, () => ownerMatcherLine("\t")));
    expect(ok(ownerOnly(text)).text).toBe(text);
  });

  it("adds stream_close_delay to the WebSocket proxies only", () => {
    const { text } = ok(streamCloseDelay(LIVE_CADDYFILE));

    expect(text).toContain(
      "\t\treverse_proxy 127.0.0.1:3774 {\n\t\t\tstream_close_delay 5m\n\t\t\theader_up -X-Cairn-Peer"
    );
    expect(text).toContain(
      "\t\treverse_proxy 127.0.0.1:3773 {\n\t\t\tstream_close_delay 5m\n\t\t}\n"
    );
    expect(text).toContain("\t\t\tstream_close_delay 1m\n");
    expect(text).not.toContain(
      "stream_close_delay 1m\n\t\t\tstream_close_delay"
    );
    expect(text.match(/stream_close_delay 5m/gu)).toHaveLength(2);
  });

  it("leaves the dev table alone and says what it did per handle", () => {
    const { text, notes } = ok(streamCloseDelay(LIVE_CADDYFILE));

    expect(text).toContain("\t\treverse_proxy 127.0.0.1:{dev_port}\n");
    expect(notes).toContain("@cairn: 1 added, 0 already set");
    expect(notes).toContain("@jellyfin: 0 added, 1 already set");
    expect(notes).toContain(
      "@ha: no handle in the *.gneiss.run block, skipped"
    );
  });

  it("every edit is idempotent", () => {
    const once = allEdits(LIVE_CADDYFILE);

    expect(allEdits(once)).toBe(once);
    expect(once.split("{")).toHaveLength(once.split("}").length);
  });

  it("refuses when an anchor is missing", () => {
    expect(Result.isFailure(ownerOnly("example.com {\n}\n"))).toBeTruthy();
  });
});
