"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { IconCheck, IconSubir } from "@/components/icons";
import { ETIQUETA_ESTADO, enMarcha, mes, nombreFuente, textoAviso, textoError } from "@/components/cargas/textos";
import { useI18n } from "@/lib/i18n/cliente";
import type { Accion, FuenteRevisada, Revision, VistaLote } from "@/lib/cargas/almacen";

/**
 * Cargar un mes de CADAM desde la web: elegir los Excel, ver qué cambia y
 * publicar. La app solo guarda y pide; revisa y publica el procesador del
 * servidor, así que mientras trabaja la pantalla consulta cada tres segundos.
 */

const MAX_BYTES = 9 * 1024 * 1024; // el mismo tope que el servidor
const CADA_MS = 3000;
/** Sin señal del procesador por más de esto, se avisa. Corre cada minuto. */
const LATIDO_VIEJO_MS = 3 * 60_000;
const EN_MARCHA = new Set(["en_cola", "procesando"]);
const CERRADAS = new Set(["publicada", "deshecha", "descartada"]);

interface Subida {
  nombre: string;
  error?: string;
}

/** La carga con la que se sigue trabajando al entrar: la abierta más nueva, o la
 *  recién publicada (para poder deshacerla). */
function elegirActual(lotes: VistaLote[]): VistaLote | null {
  const abierta = lotes.find((l) => !CERRADAS.has(l.estado));
  if (abierta) return abierta;
  const ultima = lotes[0];
  const publicada = ultima?.procesador.publicacion?.publicado_en;
  return ultima?.estado === "publicada" && publicada && Date.now() - Date.parse(publicada) < 24 * 3_600_000 ? ultima : null;
}

export function SubirCadam({ lotesIniciales, latidoInicial }: { lotesIniciales: VistaLote[]; latidoInicial: string | null }) {
  const { t, fmt } = useI18n();
  const router = useRouter();
  const [lotes, setLotes] = React.useState(lotesIniciales);
  const [lote, setLote] = React.useState<VistaLote | null>(() => elegirActual(lotesIniciales));
  const [latido, setLatido] = React.useState(latidoInicial);
  const [subidas, setSubidas] = React.useState<Subida[]>([]);
  const [ocupado, setOcupado] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [ahora, setAhora] = React.useState<number | null>(null);

  /** Un pedido a la API de cargas; tira con el mensaje que mandó el servidor. */
  const api = React.useCallback(
    async <R,>(url: string, init?: RequestInit): Promise<R> => {
      let r: Response;
      try {
        r = await fetch(url, init);
      } catch {
        throw new Error(t("No se pudo contactar al servidor. ¿Hay conexión?"));
      }
      const cuerpo = (await r.json().catch(() => ({}))) as R & { error?: string };
      if (!r.ok) throw new Error(cuerpo.error ?? t("Error {status}", { status: r.status }));
      return cuerpo;
    },
    [t]
  );

  const aplicar = React.useCallback((nuevo: VistaLote) => {
    setLote(nuevo);
    setLotes((todos) => (todos.some((l) => l.id === nuevo.id) ? todos.map((l) => (l.id === nuevo.id ? nuevo : l)) : [nuevo, ...todos]));
  }, []);

  const consultar = React.useCallback(
    async (id: string) => {
      const r = await api<{ lote: VistaLote; latido: string | null }>(`/api/cargas/${id}`);
      aplicar(r.lote);
      setLatido(r.latido);
      setAhora(Date.now());
      // Descartada: la pantalla vuelve a empezar (queda en «Cargas anteriores»).
      if (r.lote.estado === "descartada") {
        setLote(null);
        setSubidas([]);
      }
      // Publicar o deshacer cambia también lo que dibuja el servidor (hasta qué
      // mes llegan los datos, en el encabezado): se vuelve a pedir la página.
      if (r.lote.estado === "publicada" || r.lote.estado === "deshecha") router.refresh();
    },
    [api, aplicar, router]
  );

  // El reloj de la pantalla (para saber si el latido está viejo) arranca en el
  // navegador: en el servidor no hay «ahora» de quien mira.
  React.useEffect(() => {
    const arranque = window.setTimeout(() => setAhora(Date.now()), 0);
    const reloj = window.setInterval(() => setAhora(Date.now()), 30_000);
    return () => {
      window.clearTimeout(arranque);
      window.clearInterval(reloj);
    };
  }, []);

  // Mientras el servidor trabaja, se pregunta cómo va.
  const esperando = !!lote && EN_MARCHA.has(lote.estado);
  const idEsperando = esperando ? lote.id : null;
  React.useEffect(() => {
    if (!idEsperando) return;
    const reloj = window.setInterval(() => {
      consultar(idEsperando).catch((e: Error) => setError(e.message));
    }, CADA_MS);
    return () => window.clearInterval(reloj);
  }, [idEsperando, consultar]);

  const elegir = async (archivos: FileList | File[]) => {
    const lista = Array.from(archivos);
    if (!lista.length || ocupado) return;
    setError(null);
    setOcupado(true);
    const malas: Subida[] = [];
    const buenas = lista.filter((f) => {
      if (!/\.xlsx$/i.test(f.name)) malas.push({ nombre: f.name, error: t("«{archivo}» no es un Excel (.xlsx).", { archivo: f.name }) });
      else if (f.size > MAX_BYTES) malas.push({ nombre: f.name, error: t("«{archivo}» pesa demasiado: el máximo es 9 MB.", { archivo: f.name }) });
      else return true;
      return false;
    });
    setSubidas([...buenas.map((f) => ({ nombre: f.name })), ...malas]);
    try {
      let actual = lote && !CERRADAS.has(lote.estado) ? lote : null;
      if (!actual && buenas.length) {
        actual = (await api<{ lote: VistaLote }>("/api/cargas", { method: "POST" })).lote;
        aplicar(actual);
      }
      for (const f of buenas) {
        try {
          const r = await api<{ lote: VistaLote }>(`/api/cargas/${actual!.id}/archivos?nombre=${encodeURIComponent(f.name)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" },
            body: f,
          });
          aplicar(r.lote);
          setSubidas((s) => s.filter((x) => x.nombre !== f.name || x.error));
        } catch (e) {
          setSubidas((s) => s.map((x) => (x.nombre === f.name && !x.error ? { ...x, error: (e as Error).message } : x)));
        }
      }
    } catch (e) {
      setError((e as Error).message);
      setSubidas(malas);
    } finally {
      setOcupado(false);
    }
  };

  const hacer = async (trabajo: () => Promise<VistaLote>) => {
    setError(null);
    setOcupado(true);
    try {
      aplicar(await trabajo());
    } catch (e) {
      setError((e as Error).message);
      // El estado pudo cambiar (otra pestaña, otra persona): se vuelve a leer.
      if (lote) consultar(lote.id).catch(() => {});
    } finally {
      setOcupado(false);
    }
  };

  const pedir = (accion: Accion, confirmado = false) =>
    hacer(async () => (await api<{ lote: VistaLote }>(`/api/cargas/${lote!.id}/pedido`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Publicar nombra la revisión que está en pantalla.
      body: JSON.stringify({ accion, confirmado, revision: accion === "publicar" ? lote!.procesador.revision?.trabajo_sha256 : undefined }),
    })).lote);

  const quitar = (guardado: string) =>
    hacer(async () => (await api<{ lote: VistaLote }>(`/api/cargas/${lote!.id}/archivos?guardado=${guardado}`, { method: "DELETE" })).lote);

  const nueva = () => {
    setLote(null);
    setSubidas([]);
    setError(null);
  };

  const latidoViejo = ahora !== null && (!latido || ahora - Date.parse(latido) > LATIDO_VIEJO_MS);
  const editable = !lote || !(EN_MARCHA.has(lote.estado) || CERRADAS.has(lote.estado));
  // El procesador guarda su última revisión y su último error aunque después
  // cambien los archivos: solo valen mientras el estado sea el que dejaron.
  const revision = lote && (lote.estado === "para_revisar" || lote.estado === "bloqueada") ? (lote.procesador.revision ?? null) : null;
  const errorProcesador = lote && (lote.estado === "error" || lote.estado === "publicada") ? textoError(lote, t) : null;
  const paso = lote && (lote.estado === "publicada" || lote.estado === "deshecha") ? 3 : revision || esperando ? 2 : 1;

  return (
    <div className="flex flex-col gap-4">
      {latidoViejo && (
        <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          {latido
            ? t("El procesador del servidor no da señales desde las {hora}. Los archivos quedan guardados y se revisan cuando vuelva.", { hora: fmt.formatFechaHora(latido) })
            : t("El procesador del servidor todavía no dio señales. Los archivos quedan guardados y se revisan cuando arranque.")}
        </p>
      )}

      <Pasos actual={paso} />

      {lote?.estado === "publicada" || lote?.estado === "deshecha" ? (
        <Publicada lote={lote} ocupado={ocupado} onDeshacer={() => pedir("deshacer")} onNueva={nueva} />
      ) : (
        <Card>
          <CardHeader className="gap-1">
            <CardTitle>{t("1 · Los archivos")}</CardTitle>
            <p className="max-w-[75ch] text-sm text-muted-foreground text-pretty">
              {t("CADAM manda seis: matriculaciones, matriculaciones por combustible, por localidad, base importación, import NEV e importación de camiones. Subí los que cambiaron: los demás salen de la última carga publicada.")}
            </p>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {editable && <ZonaArchivos ocupado={ocupado} onArchivos={elegir} />}
            <ListaArchivos lote={lote} subidas={subidas} editable={editable && !ocupado} onQuitar={quitar} />
            {/* Con una revisión a la vista, las acciones están en su tarjeta. */}
            {editable && !!lote?.archivos.length && !revision && (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="lg" disabled={ocupado} onClick={() => pedir("revisar")}>
                  {lote.estado === "borrador" ? t("Revisar qué cambia") : t("Revisar de nuevo")}
                </Button>
                <Button variant="ghost" disabled={ocupado} onClick={() => pedir("descartar")}>
                  {t("Descartar esta carga")}
                </Button>
              </div>
            )}
            {lote?.estado === "descartada" && (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-muted-foreground">{t("Esta carga se descartó.")}</p>
                <Button variant="outline" size="lg" onClick={nueva}>
                  {t("Cargar otros archivos")}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div aria-live="polite" className="flex flex-col gap-4 empty:hidden">
        {(error || errorProcesador) && (
          <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-800 dark:text-rose-300">
            {error ?? errorProcesador}
          </p>
        )}
        {esperando && lote && (
          <Card>
            <CardContent className="flex items-center gap-3 py-5 text-sm">
              <span aria-hidden="true" className="size-4 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent motion-reduce:animate-none" />
              <span>{enMarcha(lote, t)}</span>
            </CardContent>
          </Card>
        )}
        {lote && revision && (
          <VistaRevision
            key={`${lote.id}-${revision.revisado_en}`}
            revision={revision}
            publicable={lote.estado === "para_revisar"}
            ocupado={ocupado}
            onPublicar={(confirmado) => pedir("publicar", confirmado)}
            onDescartar={() => pedir("descartar")}
          />
        )}
      </div>

      <Historial lotes={lotes} actual={lote?.id ?? null} onElegir={(l) => { setLote(l); setSubidas([]); setError(null); }} />
    </div>
  );
}

function Pasos({ actual }: { actual: number }) {
  const { t } = useI18n();
  const pasos = [t("Archivos"), t("Revisión"), t("Publicado")];
  return (
    <ol className="flex flex-wrap items-center gap-2 text-xs font-medium">
      {pasos.map((p, i) => {
        const n = i + 1;
        const hecho = n < actual;
        return (
          <li
            key={p}
            aria-current={n === actual ? "step" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-full border px-3 py-1.5",
              n === actual ? "border-primary/60 bg-primary/10 text-foreground" : "border-border text-muted-foreground"
            )}
          >
            <span className={cn("grid size-5 place-items-center rounded-full text-[11px] tabular-nums", n <= actual ? "bg-primary text-primary-foreground" : "bg-muted")}>
              {hecho ? <IconCheck size={12} /> : n}
            </span>
            {p}
          </li>
        );
      })}
    </ol>
  );
}

function ZonaArchivos({ ocupado, onArchivos }: { ocupado: boolean; onArchivos: (f: FileList) => void }) {
  const { t } = useI18n();
  const [encima, setEncima] = React.useState(false);
  const id = React.useId();
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setEncima(true); }}
      onDragLeave={() => setEncima(false)}
      onDrop={(e) => { e.preventDefault(); setEncima(false); onArchivos(e.dataTransfer.files); }}
    >
      <input
        id={id}
        type="file"
        multiple
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={ocupado}
        onChange={(e) => { if (e.target.files) onArchivos(e.target.files); e.target.value = ""; }}
        className="peer sr-only"
      />
      <label
        htmlFor={id}
        className={cn(
          "flex min-h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors duration-150",
          "peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50 peer-disabled:cursor-progress peer-disabled:opacity-60",
          encima ? "border-primary bg-primary/10" : "border-border bg-muted/40 hover:border-primary/50"
        )}
      >
        <IconSubir size={22} className="text-primary" />
        <span className="text-sm font-medium">
          {ocupado ? t("Subiendo…") : t("Elegí los Excel de CADAM o arrastralos acá")}
        </span>
        <span className="text-xs text-muted-foreground">{t(".xlsx de hasta 9 MB cada uno")}</span>
      </label>
    </div>
  );
}

function ListaArchivos({ lote, subidas, editable, onQuitar }: {
  lote: VistaLote | null; subidas: Subida[]; editable: boolean; onQuitar: (guardado: string) => void;
}) {
  const { t, fmt } = useI18n();
  const archivos = lote?.archivos ?? [];
  if (!archivos.length && !subidas.length) return null;
  return (
    <ul className="flex flex-col divide-y rounded-xl border">
      {archivos.map((a) => (
        <li key={a.guardado} className="flex items-center gap-3 px-3 py-2">
          <IconCheck size={15} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span className="min-w-0 flex-1 truncate text-sm">{a.nombre}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {t("{n} KB", { n: fmt.formatUnidades(Math.max(1, Math.round(a.bytes / 1024))) })}
          </span>
          {editable && (
            <Button variant="ghost" size="icon" onClick={() => onQuitar(a.guardado)} aria-label={t("Quitar {archivo}", { archivo: a.nombre })}>
              ✕
            </Button>
          )}
        </li>
      ))}
      {subidas.map((s) => (
        <li key={`subida-${s.nombre}`} className="flex items-start gap-3 px-3 py-2">
          <span aria-hidden="true" className={cn("shrink-0 text-sm", s.error ? "text-rose-600 dark:text-rose-400" : "text-muted-foreground")}>
            {s.error ? "✕" : "…"}
          </span>
          <span className="min-w-0 flex-1 text-sm">
            <span className="block truncate">{s.nombre}</span>
            <span className={cn("block text-xs", s.error ? "text-rose-700 dark:text-rose-400" : "text-muted-foreground")}>
              {s.error ?? t("Subiendo…")}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

type OrigenArchivo = Revision["archivos"][number]["origen"];

/** De dónde sale el archivo de ese dato en esta carga. */
function Origen({ origen }: { origen?: OrigenArchivo }) {
  const { t } = useI18n();
  if (!origen) return null;
  return origen === "subido"
    ? <Badge className="h-5 px-1.5 text-[11px]">{t("recién subido")}</Badge>
    : <span className="text-xs font-normal text-muted-foreground">{t("de la carga anterior")}</span>;
}

/** Los meses que entran y las cifras ya publicadas que cambian. */
function Novedades({ f }: { f: FuenteRevisada }) {
  const { t, fmt } = useI18n();
  const nuevos = f.nuevos.map(([m, u]) => `${mes(m, fmt)}: ${fmt.formatUnidades(u)}`);
  return (
    <>
      {nuevos.length > 0 && <span className="block tabular-nums">{nuevos.join(" · ")}</span>}
      {f.cambios.length > 0 && (
        <span className="block text-xs text-muted-foreground">
          {f.cambios.length === 1 ? t("1 mes ya publicado cambia de cifra") : t("{n} meses ya publicados cambian de cifra", { n: f.cambios.length })}
        </span>
      )}
      {!nuevos.length && !f.cambios.length && !f.perdidos.length && <span className="block text-muted-foreground">{t("sin cambios")}</span>}
    </>
  );
}

/**
 * Qué cambia, dato por dato. Es lo que hay que mirar antes de publicar, así que
 * nunca queda cortado: con la caja angosta (el celular, o una notebook de
 * 1024 px con el menú abierto) cada dato es una ficha; con lugar, una tabla.
 * La medida es la de la caja, no la de la pantalla.
 */
function Comparacion({ revision }: { revision: Revision }) {
  const { t, fmt } = useI18n();
  const origen = new Map<string, OrigenArchivo>(revision.archivos.map((a) => [a.tipo, a.origen]));
  const cambia = (f: FuenteRevisada) => f.despues.hasta !== f.antes.hasta;
  return (
    <div className="@container">
      <ul className="flex flex-col divide-y rounded-xl border @2xl:hidden">
        {revision.fuentes.map((f) => (
          <li key={f.clave} className="flex flex-col gap-1 px-3 py-2.5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span className="font-medium">{nombreFuente(f.clave, t)}</span>
              <Origen origen={origen.get(f.clave)} />
            </div>
            <p className="tabular-nums">
              <span className="sr-only">{t("Hoy llega a")} </span>
              <span className="text-muted-foreground">{mes(f.antes.hasta, fmt)}</span>
              <span aria-hidden="true" className="px-1.5 text-muted-foreground">→</span>
              <span className="sr-only">{t("Con esta carga")} </span>
              <span className={cn(cambia(f) && "font-semibold")}>{mes(f.despues.hasta, fmt)}</span>
            </p>
            <div><Novedades f={f} /></div>
          </li>
        ))}
      </ul>
      <div className="hidden @2xl:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("Dato")}</TableHead>
              <TableHead>{t("Hoy llega a")}</TableHead>
              <TableHead>{t("Con esta carga")}</TableHead>
              <TableHead className="whitespace-normal">{t("Meses que se suman (unidades)")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {revision.fuentes.map((f) => (
              <TableRow key={f.clave}>
                <TableCell className="whitespace-normal">
                  <span className="block font-medium">{nombreFuente(f.clave, t)}</span>
                  <span className="mt-0.5 block"><Origen origen={origen.get(f.clave)} /></span>
                </TableCell>
                <TableCell className="tabular-nums text-muted-foreground">{mes(f.antes.hasta, fmt)}</TableCell>
                <TableCell className={cn("tabular-nums", cambia(f) && "font-semibold")}>{mes(f.despues.hasta, fmt)}</TableCell>
                <TableCell className="text-sm whitespace-normal"><Novedades f={f} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function VistaRevision({ revision, publicable, ocupado, onPublicar, onDescartar }: {
  revision: Revision; publicable: boolean; ocupado: boolean; onPublicar: (confirmado: boolean) => void; onDescartar: () => void;
}) {
  const { t, fmt } = useI18n();
  const [confirmado, setConfirmado] = React.useState(false);
  const porConfirmar = revision.confirmar.length > 0;
  return (
    <Card>
      <CardHeader className="gap-1">
        <CardTitle>{t("2 · Qué cambia")}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {revision.periodo
            ? t("Con estos archivos el tablero llega hasta {periodo}. Hoy llega a {actual}.", { periodo: mes(revision.periodo, fmt), actual: mes(revision.periodo_actual, fmt) })
            : t("No se pudo revisar la carga.")}
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {revision.bloqueos.length > 0 && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-800 dark:text-rose-300">
            <p className="font-semibold">{t("Así no se puede publicar:")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {revision.bloqueos.map((b, i) => <li key={i}>{textoAviso(b, t, fmt)}</li>)}
            </ul>
          </div>
        )}

        {revision.fuentes.length > 0 && <Comparacion revision={revision} />}

        {porConfirmar && publicable && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
            <p className="font-semibold">{t("Mirá esto antes de publicar:")}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {revision.confirmar.map((c, i) => <li key={i}>{textoAviso(c, t, fmt)}</li>)}
            </ul>
            <label className="mt-3 flex items-center gap-2 font-medium pointer-coarse:min-h-11">
              <input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} className="size-4 accent-[var(--primary)]" />
              {t("Revisé estas diferencias y quiero publicar igual")}
            </label>
          </div>
        )}

        {revision.avisos.length > 0 && (
          <details className="rounded-xl border px-4 py-2 text-sm">
            <summary className="cursor-pointer font-medium pointer-coarse:min-h-11">
              {revision.avisos.length === 1 ? t("1 aviso de la ingesta (no frena)") : t("{n} avisos de la ingesta (no frenan)", { n: revision.avisos.length })}
            </summary>
            {/* Son mensajes del procesamiento: quedan en castellano, como en Calidad de datos. */}
            <ul lang="es" className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              {revision.avisos.map((a, i) => <li key={i}>{a.texto}</li>)}
            </ul>
          </details>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {publicable && (
            <Button size="lg" disabled={ocupado || (porConfirmar && !confirmado)} onClick={() => onPublicar(confirmado)}>
              {t("Publicar en el tablero")}
            </Button>
          )}
          <Button variant="outline" size="lg" disabled={ocupado} onClick={onDescartar}>
            {t("Descartar esta carga")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function Publicada({ lote, ocupado, onDeshacer, onNueva }: {
  lote: VistaLote; ocupado: boolean; onDeshacer: () => void; onNueva: () => void;
}) {
  const { t, fmt } = useI18n();
  const [seguro, setSeguro] = React.useState(false);
  const publicacion = lote.procesador.publicacion;
  const deshecha = lote.estado === "deshecha";
  const publico = lote.procesador.publicado_por?.nombre ?? lote.creado_por.nombre;
  const deshizo = lote.procesador.deshecho_por?.nombre;
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3 py-6">
        <p className="flex items-center gap-2 text-lg font-semibold">
          {!deshecha && (
            <span className="grid size-7 place-items-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
              <IconCheck size={16} />
            </span>
          )}
          {deshecha
            ? t("Publicación deshecha: el tablero volvió a como estaba.")
            : t("Publicado: el tablero ya llega a {periodo}.", { periodo: mes(publicacion?.periodo, fmt) })}
        </p>
        <p className="text-sm text-muted-foreground">
          {deshecha && lote.procesador.deshecho
            ? deshizo
              ? t("La deshizo {nombre} el {fecha}.", { nombre: deshizo, fecha: fmt.formatFechaHora(lote.procesador.deshecho.deshecho_en) })
              : t("Deshecha el {fecha}.", { fecha: fmt.formatFechaHora(lote.procesador.deshecho.deshecho_en) })
            : publicacion
              ? t("La publicó {nombre} el {fecha}.", { nombre: publico, fecha: fmt.formatFechaHora(publicacion.publicado_en) })
              : null}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/mercado" className={buttonVariants({ size: "lg" })}>
            {t("Ver el resumen del mercado")}
          </Link>
          <Button variant="outline" size="lg" onClick={onNueva} disabled={ocupado}>
            {t("Cargar otros archivos")}
          </Button>
          {!deshecha && !seguro && (
            <Button variant="ghost" size="lg" onClick={() => setSeguro(true)} disabled={ocupado}>
              {t("Deshacer publicación")}
            </Button>
          )}
        </div>
        {!deshecha && seguro && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/5 px-4 py-3 text-sm">
            <span>{t("El tablero vuelve a mostrar los datos de antes de esta carga. ¿Deshacemos?")}</span>
            <Button variant="destructive" disabled={ocupado} onClick={() => { setSeguro(false); onDeshacer(); }}>
              {t("Sí, deshacer")}
            </Button>
            <Button variant="ghost" onClick={() => setSeguro(false)}>{t("No")}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Historial({ lotes, actual, onElegir }: { lotes: VistaLote[]; actual: string | null; onElegir: (l: VistaLote) => void }) {
  const { t, fmt } = useI18n();
  const conAlgo = lotes.filter((l) => l.pedido || l.archivos.length);
  if (!conAlgo.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Cargas anteriores")}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y">
          {conAlgo.map((l) => (
            <li key={l.id}>
              <button
                type="button"
                onClick={() => onElegir(l)}
                aria-current={l.id === actual ? "true" : undefined}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 text-left text-sm outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=true]:bg-muted/60 pointer-coarse:min-h-11"
              >
                <span className="tabular-nums">{fmt.formatFechaHora(l.creado_en)}</span>
                <span className="text-muted-foreground">{l.creado_por.nombre}</span>
                <span className="text-muted-foreground">{l.archivos.length === 1 ? t("1 archivo") : t("{n} archivos", { n: l.archivos.length })}</span>
                {l.procesador.publicacion && <span className="text-muted-foreground">{t("hasta {periodo}", { periodo: mes(l.procesador.publicacion.periodo, fmt) })}</span>}
                <Badge variant={l.estado === "publicada" ? "default" : "outline"} className="ml-auto">
                  {t(ETIQUETA_ESTADO[l.estado])}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
