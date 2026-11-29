"use client";

import * as React from "react";
import { ASPECTOS, COOKIE_ASPECTO, type Aspecto } from "@/lib/aspecto";
import { useAspecto } from "@/lib/use-aspecto";
import { useI18n } from "@/lib/i18n/cliente";
import { N_ } from "@/lib/i18n/traducir";
import { cn } from "@/lib/utils";

const NOMBRE: Record<Aspecto, string> = {
  tarjetas: N_("Tarjetas"),
  clasico: N_("Clásico"),
};

/** Cambia el marco en el acto y lo recuerda para la próxima carga. */
function aplicarAspecto(aspecto: Aspecto) {
  document.documentElement.dataset.aspecto = aspecto;
  document.cookie =
    `${COOKIE_ASPECTO}=${aspecto}; path=/; max-age=31536000; samesite=lax` +
    (window.location.protocol === "https:" ? "; secure" : "");
}

/**
 * «Aspecto: Tarjetas · Clásico», al pie del menú (DESIGN.md, «Dos aspectos»).
 * Cambia `<html data-aspecto>` en el acto y lo guarda en una cookie para que el
 * servidor dibuje lo mismo la próxima vez.
 */
export function SelectorAspecto() {
  const { t } = useI18n();
  const actual = useAspecto();
  const idRotulo = React.useId();

  return (
    <div className="flex items-center justify-between gap-2 px-3 pt-2.5">
      <span id={idRotulo} className="text-[11px] text-[var(--menu-tenue)]">
        {t("Aspecto")}
      </span>
      <div
        role="group"
        aria-labelledby={idRotulo}
        className="inline-flex rounded-full bg-[var(--menu-superficie)] p-0.5 ring-1 ring-inset ring-[var(--menu-borde)]"
      >
        {ASPECTOS.map((aspecto) => (
          <button
            key={aspecto}
            type="button"
            aria-pressed={aspecto === actual}
            onClick={() => aplicarAspecto(aspecto)}
            className={cn(
              "h-6 rounded-full px-2.5 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--menu-foco)] pointer-coarse:h-11 pointer-coarse:px-3.5",
              aspecto === actual
                ? "bg-[var(--menu-fuerte)] text-[var(--menu-fondo)]"
                : "text-[var(--menu-texto)] hover:text-[var(--menu-fuerte)]"
            )}
          >
            {t(NOMBRE[aspecto])}
          </button>
        ))}
      </div>
    </div>
  );
}
