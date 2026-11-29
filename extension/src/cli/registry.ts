import type { Args, CommandOptions } from '../cliOptions';

/** Execution context passed to every registered CLI command. */
export interface CliContext {
  readonly command: string;
  readonly args: Args;
  readonly positional: string[];
  readonly flags: Set<string>;
  readonly value: (name: string) => string | undefined;
  readonly today?: string;
  readonly staleAfterDays?: number;
}

/** Declarative specification for one CLI command (and any legacy aliases). */
export interface CommandSpec {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly options?: CommandOptions;
  readonly run: (ctx: CliContext) => number | Promise<number>;
}

/** Registry mapping canonical command names and aliases to their `CommandSpec`. */
export class CommandRegistry {
  private readonly byName = new Map<string, CommandSpec>();

  constructor(specs: readonly CommandSpec[]) {
    for (const spec of specs) {
      this.byName.set(spec.name, spec);
      for (const alias of spec.aliases ?? []) this.byName.set(alias, spec);
    }
  }

  get(name: string | undefined): CommandSpec | undefined {
    return name === undefined ? undefined : this.byName.get(name);
  }

  names(): string[] {
    return [...this.byName.keys()];
  }
}
