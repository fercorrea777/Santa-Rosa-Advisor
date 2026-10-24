"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { SUAVE_BEZIER } from "@/lib/movimiento";
import { Button } from "@/components/ui/button";
import { Globito, type EstadoGlobito, type MiradaGlobito } from "@/components/ui/globito";
import { IconCopiloto } from "@/components/icons";
import { Consultando, Mensaje } from "@/components/copiloto/chat";
import { useConversacion } from "@/components/copiloto/use-conversacion";
import { useCampoConFoco } from "@/lib/foco-campo";
import { useI18n } from "@/lib/i18n/cliente";

/**
 * El globito flotante: el asistente del tablero, en una esquina de TODAS las
 * pantallas (pedido de Croman, 24/10/2026: «el globito interactivo, el que flota
 * con motion»).
 *
 * Es la misma mascota del acceso y del Copiloto (`ui/globito.tsx`), ahora como
 * botón: flota, sigue el puntero con la mirada, se pone atento cuando se le pasa
 * el mouse o se le escribe, piensa mientras consulta, salta cuando contesta y se
 * sacude si algo falla. Un clic abre un panel chico donde se le pregunta, y
 * contesta con la API de Claude Haiku (la misma ruta que el Copiloto de
 * pantalla completa: /api/copiloto, con `modo: "globito"`).
 *
 * DOS COSAS QUE LO DISTINGUEN DEL COPILOTO:
 *   - Sabe en qué pantalla está la persona (la ruta con sus filtros y el título
 *     de la pestaña, que se mandan con cada pregunta): «¿por qué cayó esto?»
 *     quiere decir algo.
 *   - Contesta corto: el panel es angosto. Si hay para más, «Seguir en el
 *     Copiloto» le pasa la charla a la pantalla completa.
 *
 * VIVE EN EL MARCO DE LA APP (`AppShell`), no en cada página: la charla sobrevive
 * a cambiar de pantalla (el estado no se desmonta) y a recargar (sessionStorage,
 * por pestaña). En el Copiloto de pantalla completa se esconde (`oculto`): ahí
 * ya está la charla entera.
 *
 * ACCESIBILIDAD. El globito en sí es decorativo (`aria-hidden`, ver globito.tsx);
 * lo que se puede operar es el BOTÓN que lo envuelve, con su nombre, su
 * `aria-expanded` y su `aria-controls`. El panel es un diálogo NO modal: la página
 * de atrás sigue usable (se puede leer una respuesta y mirar el gráfico a la vez).
 * Escape lo cierra y el foco vuelve al botón. Con `prefers-reduced-motion` no flota,
 * no sigue el puntero ni salta; el panel aparece sin animar.
 */

const ID_PANEL = "asistente-panel";
/** Dónde se deja la charla entre recargas (sessionStorage: por pestaña). */
const CLAVE_CHARLA = "advisor.globito.charla";
/** Para saludar UNA vez por sesión. */
const CLAVE_SALUDO = "advisor.globito.saludo";

export function GlobitoFlotante({ oculto = false }: { oculto?: boolean }) {
  const { t } = useI18n();
  const reducido = !!useReducedMotion();
  const conv = useConversacion({ modo: "globito", guardarEn: CLAVE_CHARLA });
  const { turnos, cargando, error, respuestas, resultado } = conv;

  const [abiertoPedido, setAbierto] = React.useState(false);
  // En el Copiloto de pantalla completa el globito se esconde: el panel cuenta
  // como cerrado ahí, y al volver a otra pantalla reaparece como se lo dejó.
  const abierto = abiertoPedido && !oculto;
  const [texto, setTexto] = React.useState("");
  const [sobre, setSobre] = React.useState(false);
  const [saludo, setSaludo] = React.useState(false);
  /** Cuántas respuestas había al cerrar el panel por última vez. */
  const [vistas, setVistas] = React.useState(0);

  const lanzador = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLElement>(null);
  const entrada = React.useRef<HTMLInputElement>(null);
  const lista = React.useRef<HTMLDivElement>(null);

  const escribiendo = useCampoConFoco() === "asistente";
  // Llegó una respuesta con el panel cerrado: un punto en el botón avisa.
  const sinLeer = !abierto && respuestas > vistas;

  const abrir = React.useCallback(() => {
    setAbierto(true);
    setSaludo(false);
  }, []);
  const cerrar = React.useCallback(() => {
    setVistas(respuestas);
    setAbierto(false);
    lanzador.current?.focus({ preventScroll: true });
  }, [respuestas]);

  // Al abrir, el foco va a la pregunta (con mouse) o al panel (en el celular:
  // enfocar el campo levantaría el teclado y taparía las sugerencias).
  React.useEffect(() => {
    if (!abierto) return;
    const id = window.setTimeout(
      () => {
        if (window.matchMedia("(pointer: fine)").matches) entrada.current?.focus({ preventScroll: true });
        else panel.current?.focus({ preventScroll: true });
      },
      reducido ? 0 : 140
    );
    return () => window.clearTimeout(id);
  }, [abierto, reducido]);

  // La lista baja sola hasta lo último: de golpe al abrir el panel (no tiene
  // gracia ver cómo recorre una charla larga) y suave cuando algo se suma
  // —una pregunta, la respuesta, «consultando», un error—. Se mueve la lista y
  // no se usa scrollIntoView: éste puede arrastrar también el scroll de la página.
  React.useEffect(() => {
    const el = lista.current;
    if (el) el.scrollTo({ top: el.scrollHeight });
  }, [abierto]);
  React.useEffect(() => {
    const el = lista.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: reducido ? "auto" : "smooth" });
  }, [turnos, cargando, error, reducido]);

  // Un saludo, una sola vez por sesión, para que se sepa que está (y que
  // contesta). Se va solo a los nueve segundos. Nunca en el celular (tapa el
  // contenido) ni en el Copiloto.
  React.useEffect(() => {
    if (oculto) return;
    let visto = false;
    try {
      visto = sessionStorage.getItem(CLAVE_SALUDO) === "1";
    } catch {
      // Sin sessionStorage saludaría en cada pantalla: mejor no saludar.
      visto = true;
    }
    if (visto) return;
    const mostrar = window.setTimeout(() => {
      setSaludo(true);
      try {
        sessionStorage.setItem(CLAVE_SALUDO, "1");
      } catch {
        // Ya se decidió arriba.
      }
    }, 2800);
    const ocultarSaludo = window.setTimeout(() => setSaludo(false), 2800 + 9000);
    return () => {
      window.clearTimeout(mostrar);
      window.clearTimeout(ocultarSaludo);
    };
  }, [oculto]);

  if (oculto) return null;

  // Qué cara pone: piensa mientras consulta; salta cuando contesta y se sacude si
  // falla (por un instante); atento si se lo mira o se le escribe; si no, reposo.
  const estado: EstadoGlobito = cargando
    ? "pensando"
    : resultado === "ok"
      ? "feliz"
      : resultado === "fallo"
        ? "error"
        : sobre || escribiendo
          ? "atento"
          : "reposo";
  // Mientras se le escribe o piensa, mira hacia el panel (arriba a la izquierda);
  // si no, sigue el puntero.
  const mirada: MiradaGlobito | null =
    abierto && (escribiendo || cargando) ? { x: -0.6, y: cargando ? -0.85 : -0.55 } : null;

  const enviar = (pregunta: string) => {
    if (!pregunta.trim() || cargando) return;
    setTexto("");
    void conv.enviar(pregunta);
  };

  const vacio = turnos.length === 0;
  const sugerencias = [
    t("¿Qué estoy mirando en esta pantalla?"),
    t("¿Quién ganó y quién perdió market share este año?"),
    t("¿Qué versiones hay que pedir y cuáles empujar con promo?"),
    t("¿Qué marcas van atrasadas contra el presupuesto 2026?"),
  ];

  return (
    <div
      className="print:hidden"
      onKeyDown={(e) => {
        if (e.key === "Escape" && abierto) {
          e.stopPropagation();
          cerrar();
        }
      }}
    >
      <button
        ref={lanzador}
        type="button"
        aria-label={abierto ? t("Cerrar el asistente") : t("Abrir el asistente")}
        aria-expanded={abierto}
        aria-controls={ID_PANEL}
        onClick={() => (abierto ? cerrar() : abrir())}
        onPointerEnter={() => setSobre(true)}
        onPointerLeave={() => setSobre(false)}
        onFocus={() => setSobre(true)}
        onBlur={() => setSobre(false)}
        className="fixed bottom-4 right-4 z-40 grid size-[4.5rem] place-items-center rounded-full outline-none transition-[scale] duration-150 hover:scale-105 focus-visible:ring-3 focus-visible:ring-ring/60 active:scale-95 sm:bottom-5 sm:right-5"
      >
        <Globito estado={estado} mirada={mirada} tamano={64} />
        {sinLeer && (
          <span
            aria-hidden="true"
            className="absolute right-1 top-1 size-3.5 rounded-full bg-primary ring-2 ring-background"
          />
        )}
      </button>
      {/* El aviso para quien no ve el punto. */}
      <span role="status" className="sr-only">
        {sinLeer ? t("Tenés una respuesta del asistente") : ""}
      </span>

      <AnimatePresence>
        {abierto && (
          <motion.section
            key="panel"
            id={ID_PANEL}
            ref={panel}
            role="dialog"
            aria-modal="false"
            aria-label={t("Asistente")}
            tabIndex={-1}
            initial={reducido ? false : { opacity: 0, scale: 0.94, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reducido ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 10 }}
            transition={{ duration: reducido ? 0 : 0.18, ease: SUAVE_BEZIER }}
            style={{ transformOrigin: "bottom right" }}
            className="fixed inset-x-3 bottom-[6.25rem] top-[4.5rem] z-40 flex flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-[0_24px_60px_-18px_oklch(0.2_0.07_277/0.55)] outline-none sm:inset-x-auto sm:bottom-[6.5rem] sm:right-5 sm:top-auto sm:h-[min(34rem,calc(100dvh-8.5rem))] sm:w-[25rem]"
          >
            {/* Un div y no un <header>: dentro de un diálogo, un <header> cuenta
                como segundo landmark «banner» y se suma al de la barra de marca. */}
            <div className="flex items-start gap-2 border-b px-3.5 py-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold leading-tight">{t("Asistente")}</h2>
                <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                  {t("Responde con los datos del tablero y cita de dónde salen.")}
                </p>
              </div>
              <Button variant="ghost" size="icon" className="-mr-1.5 -mt-1 text-base leading-none" aria-label={t("Cerrar el asistente")} onClick={cerrar}>
                ✕
              </Button>
            </div>

            <div
              ref={lista}
              aria-live="polite"
              aria-relevant="additions"
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3"
            >
              {vacio ? (
                <div className="flex flex-col gap-3">
                  <p className="text-sm text-muted-foreground text-pretty">
                    {t("Preguntame lo que quieras sobre el mercado, nuestras ventas o la competencia. Si estás en una pantalla con filtros, la leo.")}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {sugerencias.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => enviar(s)}
                        disabled={cargando}
                        className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-left text-xs text-muted-foreground shadow-[var(--card-shadow)] transition-[color,border-color,scale] duration-150 hover:border-primary/40 hover:text-foreground active:scale-[0.98] disabled:opacity-50 pointer-coarse:min-h-11"
                      >
                        <IconCopiloto size={13} className="shrink-0 text-primary/70" />
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  {turnos.map((turno, i) => (
                    <Mensaje key={i} turno={turno} />
                  ))}
                </div>
              )}
              <AnimatePresence>{cargando && <Consultando key="consultando" />}</AnimatePresence>
              {error && (
                <p
                  role="alert"
                  className="mt-3 rounded-md border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-xs text-rose-700 dark:text-rose-400"
                >
                  {error}
                </p>
              )}
            </div>

            <div className="border-t px-3 pb-2.5 pt-3">
              <form
                // data-campo: de acá lee el globito qué campo tiene el foco.
                data-campo="asistente"
                onSubmit={(e) => {
                  e.preventDefault();
                  enviar(texto);
                }}
                className="flex gap-2"
              >
                <input
                  ref={entrada}
                  name="pregunta"
                  aria-label={t("Pregunta para el asistente")}
                  autoComplete="off"
                  enterKeyHint="send"
                  value={texto}
                  onChange={(e) => setTexto(e.target.value)}
                  placeholder={t("Preguntale al asistente…")}
                  disabled={cargando}
                  className="input-base h-10 min-w-0 flex-1 pointer-coarse:h-11"
                />
                <Button type="submit" size="lg" disabled={cargando || texto.trim().length === 0}>
                  {t("Enviar")}
                </Button>
              </form>
              <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                {vacio ? (
                  <span aria-hidden="true" />
                ) : (
                  <button
                    type="button"
                    onClick={conv.limpiar}
                    className="rounded px-1 py-0.5 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:min-h-9"
                  >
                    {t("Nueva conversación")}
                  </button>
                )}
                <Link
                  href="/copiloto"
                  onClick={() => {
                    conv.traspasar();
                    setVistas(respuestas);
                    setAbierto(false);
                  }}
                  className={cn(
                    "rounded px-1 py-0.5 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:inline-flex pointer-coarse:min-h-9 pointer-coarse:items-center"
                  )}
                >
                  {vacio ? t("Abrir el Copiloto") : t("Seguir en el Copiloto")} →
                </Link>
              </div>
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {saludo && !abierto && (
          <motion.button
            key="saludo"
            type="button"
            onClick={abrir}
            initial={reducido ? { opacity: 0 } : { opacity: 0, x: 12, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reducido ? 0 : 0.22, ease: SUAVE_BEZIER }}
            style={{ transformOrigin: "right center" }}
            className="fixed bottom-[2.6rem] right-[6.4rem] z-40 hidden rounded-2xl rounded-br-md border bg-card px-3.5 py-2 text-xs font-medium text-card-foreground shadow-[0_14px_34px_-14px_oklch(0.2_0.07_277/0.5)] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:block"
          >
            {t("¿Te ayudo con los datos?")}
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
