"use client";

import * as React from "react";
import { useI18n } from "@/lib/i18n/cliente";

export interface Turno {
  role: "user" | "assistant";
  content: string;
  /** Fuentes que el copiloto abrió para esa respuesta. Solo en las del
   *  asistente, y solo hacia adelante: los turnos viejos no las tienen. */
  fuentes?: string[];
}

/** `copiloto` es la pantalla completa; `globito` es el panel flotante, que le
 *  cuenta al servidor en qué pantalla está la persona y recibe respuestas más
 *  cortas (ver /api/copiloto). */
export type ModoConversacion = "copiloto" | "globito";

/** Dónde se deja la charla del globito para que la retome el Copiloto de
 *  pantalla completa («Seguir en el Copiloto»). Se lee UNA vez y se borra. */
export const CLAVE_TRASPASO = "advisor.copiloto.traspaso";

/** Cuántos turnos se guardan entre recargas: lo que cabe en una charla corta. */
const MAX_GUARDADOS = 24;

function esTurno(x: unknown): x is Turno {
  if (!x || typeof x !== "object") return false;
  const turno = x as Partial<Turno>;
  return (
    (turno.role === "user" || turno.role === "assistant") &&
    typeof turno.content === "string" &&
    (turno.fuentes === undefined || (Array.isArray(turno.fuentes) && turno.fuentes.every((f) => typeof f === "string")))
  );
}

/** sessionStorage puede no estar (modo privado, política del navegador) o
 *  fallar al escribir: la charla sigue andando, solo que sin memoria. */
function leerTurnos(clave: string, borrar = false): Turno[] | null {
  try {
    const crudo = sessionStorage.getItem(clave);
    if (borrar) sessionStorage.removeItem(clave);
    const guardado: unknown = JSON.parse(crudo ?? "null");
    return Array.isArray(guardado) && guardado.length && guardado.every(esTurno)
      ? guardado.slice(-MAX_GUARDADOS)
      : null;
  } catch {
    return null;
  }
}

/**
 * La conversación con el copiloto, compartida por la pantalla completa
 * (`ChatCopiloto`) y el globito flotante (`GlobitoFlotante`).
 *
 * El historial vive en el cliente: cada pregunta manda la conversación completa
 * a /api/copiloto, que consulta la base y devuelve la respuesta final.
 *
 * @param guardarEn  clave de sessionStorage donde se deja la charla para que
 *   sobreviva a una recarga (no a cerrar la pestaña). Sin ella, no se guarda.
 * @param traspasoDe  clave de la que se TOMA una charla armada en otro lado
 *   (el globito la deja al pasar al Copiloto). Se lee una vez y se borra.
 */
export function useConversacion({
  modo,
  guardarEn,
  traspasoDe,
}: {
  modo: ModoConversacion;
  guardarEn?: string;
  traspasoDe?: string;
}) {
  const { t } = useI18n();
  const [turnos, setTurnos] = React.useState<Turno[]>([]);
  const [cargando, setCargando] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  /** Cuenta las respuestas que fueron llegando: el globito avisa con un punto
   *  que hay una sin leer, sin tener que mirar qué dijo. */
  const [respuestas, setRespuestas] = React.useState(0);
  /** Cómo terminó la última pregunta, por un instante (`null` el resto del
   *  tiempo): es lo que hace saltar o sacudirse al globito. */
  const [resultado, setResultado] = React.useState<"ok" | "fallo" | null>(null);
  const [recuperado, setRecuperado] = React.useState(false);
  /** Cambia con «nueva conversación»: una respuesta que vuelve de una charla
   *  anterior se descarta en vez de aparecer en la nueva. */
  const epoca = React.useRef(0);
  const relojResultado = React.useRef<number | undefined>(undefined);

  /** Marca cómo terminó la pregunta y lo apaga a los pocos segundos. */
  const anotarResultado = React.useCallback((nuevo: "ok" | "fallo") => {
    window.clearTimeout(relojResultado.current);
    setResultado(nuevo);
    relojResultado.current = window.setTimeout(() => setResultado(null), nuevo === "ok" ? 1700 : 1500);
  }, []);
  React.useEffect(() => () => window.clearTimeout(relojResultado.current), []);

  // Recuperar la charla guardada (o la que traspasó el globito). Se hace DESPUÉS
  // de montar y no en el estado inicial: el servidor no tiene sessionStorage y
  // leerlo al dibujar desfasaría la hidratación. Va en un temporizador y no
  // directo en el efecto por dos motivos: React no quiere un setState síncrono
  // ahí, y en desarrollo (StrictMode) el efecto corre dos veces: leer DENTRO del
  // temporizador hace que la primera pasada, cancelada, no se coma el traspaso
  // (que se borra al leerlo).
  React.useEffect(() => {
    const id = window.setTimeout(() => {
      const traspasada = traspasoDe ? leerTurnos(traspasoDe, true) : null;
      const guardada = guardarEn ? leerTurnos(guardarEn) : null;
      const inicial = traspasada ?? guardada;
      if (inicial) setTurnos(inicial);
      setRecuperado(true);
    }, 0);
    return () => window.clearTimeout(id);
  }, [guardarEn, traspasoDe]);

  React.useEffect(() => {
    // Hasta haber leído lo guardado no se escribe: con la lista todavía vacía
    // se borraría la charla antes de recuperarla.
    if (!guardarEn || !recuperado) return;
    try {
      if (turnos.length) sessionStorage.setItem(guardarEn, JSON.stringify(turnos.slice(-MAX_GUARDADOS)));
      else sessionStorage.removeItem(guardarEn);
    } catch {
      // Sin memoria entre recargas; la charla sigue.
    }
  }, [guardarEn, recuperado, turnos]);

  const enviar = React.useCallback(
    async (pregunta: string): Promise<boolean> => {
      const limpia = pregunta.trim();
      if (!limpia || cargando) return false;
      const miEpoca = epoca.current;
      setError(null);
      const nuevos: Turno[] = [...turnos, { role: "user", content: limpia }];
      setTurnos(nuevos);
      setCargando(true);
      try {
        const res = await fetch("/api/copiloto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            // Solo role y content: `fuentes` es nuestro, el modelo no lo pidió y
            // mandárselo de vuelta sería ensuciarle el historial.
            mensajes: nuevos.map((turno) => ({ role: turno.role, content: turno.content })),
            // El globito dice dónde está la persona: el servidor se lo pasa al
            // modelo para que «esto» y «acá» quieran decir algo. El nombre de la
            // pantalla es su título (el h1 de la página); el de la pestaña es el
            // mismo en todas, así que solo sirve de respaldo.
            ...(modo === "globito"
              ? {
                  modo,
                  contexto: {
                    ruta: window.location.pathname + window.location.search,
                    titulo: document.querySelector("main h1")?.textContent?.trim() || document.title,
                  },
                }
              : {}),
          }),
        });
        let data: { respuesta?: string; fuentes?: unknown; truncada?: boolean; error?: string } = {};
        try {
          data = await res.json();
        } catch {
          // Una página de error del proxy no es JSON: se cae al mensaje de abajo.
        }
        if (miEpoca !== epoca.current) return false;
        if (!res.ok) {
          setError(data.error ?? t("Error {status}", { status: res.status }));
          anotarResultado("fallo");
          // La pregunta queda en el historial para poder reintentar.
          return false;
        }
        setTurnos([
          ...nuevos,
          {
            role: "assistant",
            content: data.respuesta ?? "",
            fuentes: Array.isArray(data.fuentes) ? data.fuentes.filter((f): f is string => typeof f === "string") : undefined,
          },
        ]);
        if (data.truncada) {
          setError(t("La respuesta se cortó por longitud. Pedí el detalle en partes."));
        }
        setRespuestas((n) => n + 1);
        anotarResultado("ok");
        return true;
      } catch {
        if (miEpoca === epoca.current) {
          setError(t("No se pudo contactar al servidor. ¿Sigue corriendo la app?"));
          anotarResultado("fallo");
        }
        return false;
      } finally {
        if (miEpoca === epoca.current) setCargando(false);
      }
    },
    [anotarResultado, cargando, modo, t, turnos]
  );

  /** Empezar de cero. Si había una pregunta en vuelo, su respuesta se descarta. */
  const limpiar = React.useCallback(() => {
    epoca.current += 1;
    setTurnos([]);
    setError(null);
    setCargando(false);
  }, []);

  /** Deja la charla para que la retome el Copiloto de pantalla completa. */
  const traspasar = React.useCallback(() => {
    try {
      if (turnos.length) sessionStorage.setItem(CLAVE_TRASPASO, JSON.stringify(turnos.slice(-MAX_GUARDADOS)));
    } catch {
      // Sin traspaso: el Copiloto abre vacío, que es el comportamiento de siempre.
    }
  }, [turnos]);

  return { turnos, cargando, error, enviar, limpiar, traspasar, respuestas, resultado };
}
