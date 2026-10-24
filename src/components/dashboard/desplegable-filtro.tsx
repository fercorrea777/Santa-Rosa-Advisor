"use client";

import * as React from "react";
import { IconBuscar, IconChevron } from "@/components/icons";
import { conAlternado, listaAUrl, listaDeUrl, type OpcionFiltroValor } from "@/lib/filtro-lista";
import { useFiltroUrl } from "@/lib/filtro-url";
import { useI18n } from "@/lib/i18n/cliente";
import { cn } from "@/lib/utils";

export type ValorDesplegable = OpcionFiltroValor;

/** Desde cuántas opciones aparece el buscador del menú. */
const MINIMO_PARA_BUSCAR = 12;

const sinTildes = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Desplegable de filtro con casillas, como el de presentacion.santarosa.lat.
 *
 * Elegís varias opciones a la vez (el botón dice «3 elegidos»), cada opción
 * muestra cuántas unidades tiene con lo que dejan los otros filtros, y el pie
 * tiene «Todos» y «Ninguno». Igual que allá, **sin nada elegido es «Todos»**:
 * no hay un «filtro que no deja pasar nada», así que los dos botones del pie
 * hacen lo mismo — sacar el filtro. Lo elegido viaja a la URL en un solo
 * parámetro separado por comas (`?marca=TOYOTA,KIA`, ver lib/filtro-lista).
 *
 * Con `multiple={false}` es de elección única (radio): para las pantallas cuyo
 * dato no sabe de varios valores a la vez (el portafolio de UNA marca, la
 * planilla de acciones). Se ve igual, para que la barra de filtros sea una sola.
 *
 * Cada clic escribe en la URL y el servidor vuelve a consultar; el menú queda
 * abierto mientras tanto (el componente no se desmonta) y `useFiltroUrl` mantiene
 * lo elegido quieto hasta que llega la respuesta.
 */
export function DesplegableFiltro({
  param,
  label,
  valores,
  multiple = true,
}: {
  param: string;
  label: string;
  valores: ValorDesplegable[];
  multiple?: boolean;
}) {
  const { t, fmt } = useI18n();
  const { leer, setParams } = useFiltroUrl();
  const id = React.useId();
  const [abierto, setAbierto] = React.useState(false);
  const [busqueda, setBusqueda] = React.useState("");
  const raiz = React.useRef<HTMLDivElement>(null);
  const boton = React.useRef<HTMLButtonElement>(null);
  const menu = React.useRef<HTMLDivElement>(null);

  const crudo = leer(param);
  const elegidos = React.useMemo(() => listaDeUrl(crudo) ?? [], [crudo]);

  const cerrar = React.useCallback((devolverFoco: boolean) => {
    setAbierto(false);
    setBusqueda("");
    if (devolverFoco) boton.current?.focus();
  }, []);

  // Un clic fuera lo cierra.
  React.useEffect(() => {
    if (!abierto) return;
    const fuera = (e: PointerEvent) => {
      if (!raiz.current?.contains(e.target as Node)) cerrar(false);
    };
    document.addEventListener("pointerdown", fuera);
    return () => document.removeEventListener("pointerdown", fuera);
  }, [abierto, cerrar]);

  // El menú nace pegado a la izquierda del botón; si así se sale de la pantalla
  // (el último filtro de la fila, en el celular) se pega a la derecha.
  React.useLayoutEffect(() => {
    const m = menu.current;
    const r = raiz.current;
    if (!abierto || !m || !r) return;
    const alDerecha = r.getBoundingClientRect().left + m.offsetWidth > window.innerWidth - 12;
    m.style.left = alDerecha ? "auto" : "0";
    m.style.right = alDerecha ? "0" : "auto";
  }, [abierto]);

  const etiquetaDe = (v: string) => valores.find((o) => o.valor === v)?.label ?? v;
  // De elección única, si la URL trae varias (venían de otra pantalla) la pantalla
  // usa la primera: eso es lo que dice el botón.
  const resumen =
    elegidos.length === 0
      ? t("Todos")
      : elegidos.length === 1 || !multiple
        ? etiquetaDe(elegidos[0])
        : t("{n} elegidos", { n: elegidos.length });

  const buscable = valores.length >= MINIMO_PARA_BUSCAR;
  const q = sinTildes(busqueda.trim());
  const visibles = q
    ? valores.filter((o) => sinTildes(o.label).includes(q) || sinTildes(o.valor).includes(q))
    : valores;

  const alternar = (valor: string) => {
    if (multiple) {
      setParams({ [param]: listaAUrl(conAlternado(elegidos, valor)) });
    } else {
      setParams({ [param]: valor });
      cerrar(true);
    }
  };
  const sacarFiltro = () => setParams({ [param]: null });

  return (
    <div
      ref={raiz}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && abierto) {
          e.stopPropagation();
          cerrar(true);
        }
      }}
      onBlur={(e) => {
        // El foco se fue a otro elemento de la página: se cierra. Un clic en
        // un hueco del menú (relatedTarget nulo) no lo cierra.
        if (abierto && e.relatedTarget && !raiz.current?.contains(e.relatedTarget as Node)) cerrar(false);
      }}
    >
      <button
        ref={boton}
        type="button"
        aria-haspopup="true"
        aria-expanded={abierto}
        aria-controls={abierto ? `${id}-menu` : undefined}
        aria-label={`${label}: ${resumen}`}
        onClick={() => (abierto ? cerrar(false) : setAbierto(true))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !abierto) {
            e.preventDefault();
            setAbierto(true);
          }
        }}
        className={cn(
          "input-base inline-flex w-full min-w-[8.5rem] items-center justify-between gap-2 text-left",
          elegidos.length > 0 && "border-primary/60 bg-primary/5"
        )}
      >
        <span className={cn("min-w-0 truncate", elegidos.length > 0 && "font-medium")}>{resumen}</span>
        <IconChevron
          size={14}
          className={cn("shrink-0 text-muted-foreground transition-transform duration-150", abierto && "rotate-180")}
        />
      </button>

      {abierto && (
        <div
          ref={menu}
          id={`${id}-menu`}
          role="group"
          aria-label={label}
          className="absolute top-[calc(100%+4px)] z-50 flex w-max min-w-[15rem] max-w-[min(22rem,calc(100vw-2rem))] flex-col rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          {buscable && (
            <div className="relative mb-1">
              <IconBuscar size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder={t("Buscar…")}
                aria-label={t("Buscar en {filtro}", { filtro: label })}
                // En un teléfono el foco automático abre el teclado y tapa la lista
                // que se quiere ver: ahí se enfoca solo si la persona toca el buscador.
                autoFocus={!window.matchMedia("(pointer: coarse)").matches}
                className="input-base w-full pl-8"
              />
            </div>
          )}

          <div className="max-h-[min(20rem,50vh)] overflow-y-auto overscroll-contain">
            {visibles.length === 0 && (
              <p className="px-2 py-3 text-center text-xs text-muted-foreground">{t("Sin resultados")}</p>
            )}
            {visibles.map((o) => (
              <label
                key={o.valor}
                className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-muted pointer-coarse:min-h-11"
              >
                <input
                  type={multiple ? "checkbox" : "radio"}
                  name={multiple ? undefined : `${id}-opcion`}
                  checked={elegidos.includes(o.valor)}
                  onChange={() => alternar(o.valor)}
                  className="size-4 shrink-0 accent-primary"
                />
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.conteo !== undefined && (
                  <small className="shrink-0 pl-3 text-xs tabular-nums text-muted-foreground">
                    {fmt.formatUnidades(o.conteo)}
                  </small>
                )}
              </label>
            ))}
          </div>

          <div className="mt-1 flex items-center justify-between border-t border-border pt-1.5">
            <button
              type="button"
              onClick={sacarFiltro}
              className="rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-muted pointer-coarse:min-h-11"
            >
              {t("Todos")}
            </button>
            {multiple && (
              <button
                type="button"
                onClick={sacarFiltro}
                className="rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-muted pointer-coarse:min-h-11"
              >
                {t("Ninguno")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
