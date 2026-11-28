/** Studio credit at the very bottom of the public pages. */
export function WorldmadeCredit({ locale, className = "" }: { locale: string; className?: string }) {
  return (
    <p className={`text-[11px] text-ink-faint ${className}`}>
      {locale === "ro" ? "Site gândit și creat de" : "Designed and built by"}{" "}
      <a href="https://www.worldmade.ro" target="_blank" rel="noopener" className="underline-offset-2 hover:text-ink hover:underline">
        worldmade.ro
      </a>
    </p>
  );
}
