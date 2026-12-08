import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";

import { folderNameOf, joinFolder } from "../src/FolderName.ts";
import { parseGitHubRepo } from "../src/GitHubRepo.ts";

const HTTPS = "https://github.com/garden/raised-beds.git";

const SSH = "git@github.com:garden/raised-beds.git";

const urlsOf = (address: string) =>
  Option.getOrNull(
    Option.map(parseGitHubRepo(address), (repo) => ({
      name: repo.name,
      cloneUrls: repo.cloneUrls,
    }))
  );

describe("a GitHub address", () => {
  it("names the same repo however it is written, trying the written form first", () => {
    const web = { name: "raised-beds", cloneUrls: [HTTPS, SSH] };
    const ssh = { name: "raised-beds", cloneUrls: [SSH, HTTPS] };

    expect({
      page: urlsOf("https://github.com/garden/raised-beds"),
      dotGit: urlsOf(" https://github.com/garden/raised-beds.git "),
      deepLink: urlsOf("https://github.com/garden/raised-beds/tree/main/docs"),
      bare: urlsOf("github.com/garden/raised-beds"),
      short: urlsOf("garden/raised-beds"),
      scp: urlsOf(SSH),
      sshUrl: urlsOf("ssh://git@github.com/garden/raised-beds.git"),
      dotted: urlsOf("garden/raised.beds")?.name,
    }).toStrictEqual({
      page: web,
      dotGit: web,
      deepLink: web,
      bare: web,
      short: web,
      scp: ssh,
      sshUrl: ssh,
      dotted: "raised.beds",
    });
  });

  it("is refused when it names no GitHub repo", () => {
    expect(
      [
        "",
        "raised-beds",
        "https://gitlab.com/garden/raised-beds",
        "https://github.com/garden",
        "/home/me/code/raised-beds",
        "garden/..",
        "--upload-pack=x/y",
        "garden/raised beds",
      ].map(urlsOf)
    ).toStrictEqual([null, null, null, null, null, null, null, null]);
  });
});

describe("a project's folder name", () => {
  it("keeps the title's words and drops what a folder name should not hold", () => {
    expect(
      [
        "Raised beds",
        "  garden.plan  ",
        "Café: été/hiver",
        "../etc",
        "v2 (draft)",
        "...",
        "",
      ].map((title) => Option.getOrNull(folderNameOf(title)))
    ).toStrictEqual([
      "Raised-beds",
      "garden.plan",
      "Café-été-hiver",
      "etc",
      "v2-draft",
      null,
      null,
    ]);
  });

  it("joins onto a parent with one separator", () => {
    expect([
      joinFolder("/home/me/code", "garden"),
      joinFolder("/", "garden"),
    ]).toStrictEqual(["/home/me/code/garden", "/garden"]);
  });
});
