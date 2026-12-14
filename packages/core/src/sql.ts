import type { Tx } from "./db";

/**
 * A small SQL builder for raw queries: nested fragments, lists and raw pieces, with values always sent
 * as parameters. Prisma.sql isn't used here because Next.js can load a second copy of Prisma's Sql class
 * for transpiled packages, and then nested fragments are sent as values ("syntax error at or near $1").
 */
export class SqlFragment {
  constructor(
    readonly strings: readonly string[],
    readonly values: readonly unknown[],
  ) {}
}

export function sql(strings: TemplateStringsArray | readonly string[], ...values: unknown[]): SqlFragment {
  const outStrings: string[] = [strings[0] ?? ""];
  const outValues: unknown[] = [];
  values.forEach((v, i) => {
    const next = strings[i + 1] ?? "";
    if (v instanceof SqlFragment) {
      // splice the fragment in: its first string joins our current one, its last joins the next
      outStrings[outStrings.length - 1] += v.strings[0] ?? "";
      for (let k = 0; k < v.values.length; k++) {
        outValues.push(v.values[k]);
        outStrings.push(v.strings[k + 1] ?? "");
      }
      outStrings[outStrings.length - 1] += next;
    } else {
      outValues.push(v);
      outStrings.push(next);
    }
  });
  return new SqlFragment(outStrings, outValues);
}

/** a, b, c as parameters (or fragments), joined with `sep` */
export function join(items: readonly unknown[], sep = ", "): SqlFragment {
  if (!items.length) throw new Error("join() needs at least one item");
  const strings = ["", ...items.slice(1).map(() => sep), ""];
  return sql(strings, ...items);
}

/** Trusted SQL text, never user input. */
export function raw(text: string): SqlFragment {
  return new SqlFragment([text], []);
}

export function compile(q: SqlFragment): [string, unknown[]] {
  let text = q.strings[0] ?? "";
  for (let i = 0; i < q.values.length; i++) text += "$" + String(i + 1) + (q.strings[i + 1] ?? "");
  return [text, [...q.values]];
}

export function queryRows<T>(db: Pick<Tx, "$queryRawUnsafe">, q: SqlFragment): Promise<T[]> {
  const [text, values] = compile(q);
  return db.$queryRawUnsafe<T[]>(text, ...values);
}

export function execute(db: Pick<Tx, "$executeRawUnsafe">, q: SqlFragment): Promise<number> {
  const [text, values] = compile(q);
  return db.$executeRawUnsafe(text, ...values);
}
