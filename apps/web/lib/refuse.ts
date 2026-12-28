import "server-only";
import { fill, type Dictionary } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/server";

export type RefusalKey = keyof Dictionary["common"]["actionErrors"];

/**
 * A server action saying no in the reader's own language. Screens print an
 * action's `message` as it is, so an English literal there reaches a Romanian
 * reader untranslated; the sentences live in common.actionErrors instead.
 */
export async function refuse(key: RefusalKey, values?: Record<string, string | number>): Promise<{ ok: false; message: string }> {
  const text = (await getI18n()).t.common.actionErrors[key];
  return { ok: false, message: values ? fill(text, values) : text };
}
