"use client";

import * as React from "react";
import { ASPECTO_POR_DEFECTO, esAspecto, type Aspecto } from "@/lib/aspecto";

/** El aspecto vivo, leído de `<html data-aspecto>` (lo escribe el servidor y lo
 *  cambia el selector del menú sin recargar). */
function suscribir(avisar: () => void) {
  const observador = new MutationObserver(avisar);
  observador.observe(document.documentElement, { attributes: true, attributeFilter: ["data-aspecto"] });
  return () => observador.disconnect();
}

function leer(): Aspecto {
  const valor = document.documentElement.dataset.aspecto;
  return esAspecto(valor) ? valor : ASPECTO_POR_DEFECTO;
}

export function useAspecto(): Aspecto {
  return React.useSyncExternalStore(suscribir, leer, () => ASPECTO_POR_DEFECTO);
}
