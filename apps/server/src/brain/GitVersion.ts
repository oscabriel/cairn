import { Context } from "effect";

export class GitVersion extends Context.Service<
  GitVersion,
  { readonly line: string }
>()("cairn/server/brain/GitVersion") {}
