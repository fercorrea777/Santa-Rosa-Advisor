"""La carga de CADAM subida desde la web: revisar, publicar, deshacer.

QUIÉN HACE QUÉ
--------------
La app (Advisor) solo recibe los Excel y escribe lo que la persona PIDE. Este
módulo, que corre aparte en el servidor (contenedor Python sin red, ver
CADAM/Dockerfile.cargas), hace el trabajo con el mismo ingest.py de siempre y
escribe cómo quedó. Cada archivo lo escribe un solo lado:

    <datos>/cadam.db                      la base publicada (la lee la app)
    <datos>/cargas/lotes/<id>/lote.json       app: quién subió qué
    <datos>/cargas/lotes/<id>/archivos/       app: los Excel, con nombres propios
    <datos>/cargas/lotes/<id>/pedido.json     app: revisar | publicar | deshacer | descartar
    <datos>/cargas/lotes/<id>/estado.json     procesador: cómo quedó
    <datos>/cargas/biblioteca/            el último Excel publicado de cada tipo
    <datos>/cargas/respaldos/             la base y la biblioteca de antes de publicar
    <datos>/cargas/trabajo/<id>/          la copia donde se ingesta al revisar

LAS REGLAS (todas aprendidas a los golpes)
------------------------------------------
- La app lee UN solo snapshot: la carga lleva los SEIS tipos. Lo que no se sube
  sale del último publicado (la biblioteca); si no, esa parte quedaría vacía.
- La etiqueta del snapshot es el último mes con datos de matriculación o
  importación. Una etiqueta anterior a la publicada se rechaza: ni siquiera se
  vería (la app lee el período más alto).
- Nada de lo publicado puede desaparecer: si una fuente termina antes o un mes
  con datos queda vacío, se bloquea.
- Publicar es reemplazar el archivo de una (os.replace) con respaldo de la base y
  la biblioteca anteriores; deshacer los devuelve, solo si nadie tocó la base
  después. Antes de tocar nada se anota un diario (publicacion.json): si algo
  falla se vuelve atrás, y si el proceso se corta, el reintento lo termina.
- Se publica la revisión que la persona vio (el pedido la nombra), y quién
  publicó o deshizo queda en cargas/historial.jsonl.
- Los archivos son datos de afuera: se mira que sean un xlsx sin bomba zip antes
  de abrirlos, y todo error termina en el estado, en castellano, para la persona.
  El detalle técnico va al registro del servidor, no a la pantalla.
- DOS PASADAS (scripts/servidor/procesar-cargas.sh): la que abre Excel tiene la
  base viva en solo lectura; la que publica no abre Excel. Por eso la que
  escribe nunca sigue un enlace: la otra pudo dejarlo.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import time
import traceback
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from . import detect
from .normalize import norm_txt

# Los seis informes que arman un snapshot completo (detect.FIRMAS).
TIPOS = ("matriculacion", "movilidad", "localidad", "importacion", "nev", "camion")
NOMBRE_TIPO = {
    "matriculacion": "matriculaciones",
    "movilidad": "matriculaciones por combustible",
    "localidad": "matriculaciones por localidad",
    "importacion": "importación",
    "nev": "importación de energía nueva (NEV)",
    "camion": "importación de camiones",
}
# Las fuentes que se comparan, en el orden en que se muestran.
FUENTES = (
    ("matriculacion", "matriculacion"),
    ("movilidad", "matriculacion_movilidad"),
    ("localidad", "matriculacion_localidad"),
    ("importacion", "importacion"),
    ("nev", "importacion_nev"),
    ("camion", "importacion_camion"),
)

ID_LOTE = re.compile(r"^\d{8}-\d{6}-[a-z0-9]{6}$")
NOMBRE_GUARDADO = re.compile(r"^\d{2}\.xlsx$")

MAX_BYTES = 9 * 1024 * 1024                 # igual que el tope de la app
MAX_BYTES_DESCOMPRIMIDO = 200 * 1024 * 1024
MAX_ENTRADAS_ZIP = 5000
RESPALDOS_A_GUARDAR = 10
# Un mes ya publicado que cambia más que esto pide confirmación expresa.
CAMBIO_UNIDADES = 20
CAMBIO_FRACCION = 0.05
INTENTOS_POR_PEDIDO = 2
# La pasada que escribe (sin abrir Excel). «revisar» es de la otra.
ACCIONES_QUE_ESCRIBEN = frozenset({"publicar", "deshacer", "descartar"})
# Una copia de trabajo de una revisión que nadie publicó se borra a la semana.
DIAS_TRABAJO = 7


class ErrorCarga(Exception):
    """Un problema que la persona puede entender y arreglar. Lleva un código y
    datos para que la pantalla lo muestre en su idioma."""

    def __init__(self, codigo: str, texto: str, **datos):
        super().__init__(texto)
        self.codigo = codigo
        self.texto = texto
        self.datos = datos

    def como_dict(self) -> dict:
        return {"codigo": self.codigo, "texto": self.texto, "datos": self.datos}


def _bloqueo(codigo: str, texto: str, **datos) -> dict:
    return ErrorCarga(codigo, texto, **datos).como_dict()


# --- utilidades -------------------------------------------------------------

def ahora() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256(ruta: Path) -> str:
    h = hashlib.sha256()
    with open(ruta, "rb") as f:
        for trozo in iter(lambda: f.read(1 << 20), b""):
            h.update(trozo)
    return h.hexdigest()


def leer_json(ruta: Path, defecto=None):
    try:
        with open(ruta, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return defecto


def exigir_real(datos: Path, ruta: Path) -> Path:
    """Ni la ruta ni ninguna carpeta entre `datos` y ella es un enlace."""
    esperada = os.path.join(os.path.realpath(datos), os.path.relpath(os.path.abspath(ruta), os.path.abspath(datos)))
    if os.path.realpath(ruta) != os.path.normpath(esperada):
        raise ErrorCarga("enlace", "Hay un enlace donde tendría que haber un archivo: no se toca. "
                                   "Avisá a quien administra el tablero.")
    return ruta


def _crear_nuevo(ruta: Path) -> int:
    """Crea un archivo que no existía: nunca escribe a través de un enlace."""
    return os.open(ruta, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)


def escribir_json(ruta: Path, valor) -> None:
    """Atómico: la app puede estar leyéndolo en este mismo momento."""
    ruta.parent.mkdir(parents=True, exist_ok=True)
    temporal = ruta.with_name(f"{ruta.name}.{secrets.token_hex(6)}.nuevo")
    with os.fdopen(_crear_nuevo(temporal), "w", encoding="utf-8") as f:
        json.dump(valor, f, ensure_ascii=False, indent=1)
    os.replace(temporal, ruta)


def reemplazar_archivo(origen: Path, destino: Path) -> None:
    """Copia al lado y renombra encima: quien lee ve la base vieja o la nueva,
    nunca una a medio escribir."""
    temporal = destino.with_name(f"{destino.name}.{secrets.token_hex(6)}.nueva")
    with open(origen, "rb") as de, os.fdopen(_crear_nuevo(temporal), "wb") as a:
        shutil.copyfileobj(de, a)
        a.flush()
        os.fsync(a.fileno())
    os.chmod(temporal, 0o644)
    os.replace(temporal, destino)


def nombre_limpio(nombre: str) -> str:
    base = re.split(r"[\\/]", str(nombre))[-1]
    base = re.sub(r"[\x00-\x1f\x7f]", "", base).strip().lstrip(".")
    return base[:120] or "archivo.xlsx"


def periodo_actual(db: Path) -> str | None:
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        fila = con.execute("SELECT periodo FROM v_snapshot_actual").fetchone()
        return fila[0] if fila else None
    finally:
        con.close()


# --- los archivos -----------------------------------------------------------

def validar_archivo(ruta: Path, nombre: str | None = None) -> None:
    """Es un .xlsx de verdad y no va a reventar la memoria al abrirlo."""
    nombre = nombre or ruta.name
    if ruta.stat().st_size > MAX_BYTES:
        raise ErrorCarga("muy_grande", f"«{nombre}» es demasiado grande (más de 9 MB).", archivo=nombre)
    if not zipfile.is_zipfile(ruta):
        raise ErrorCarga("no_es_excel", f"«{nombre}» no es un Excel (.xlsx).", archivo=nombre)
    try:
        with zipfile.ZipFile(ruta) as z:
            entradas = z.infolist()
    except zipfile.BadZipFile as e:
        raise ErrorCarga("no_es_excel", f"«{nombre}» no es un Excel (.xlsx): está dañado.", archivo=nombre) from e
    nombres = {e.filename for e in entradas}
    if "[Content_Types].xml" not in nombres or "xl/workbook.xml" not in nombres:
        raise ErrorCarga("no_es_excel", f"«{nombre}» no es un Excel (.xlsx).", archivo=nombre)
    if len(entradas) > MAX_ENTRADAS_ZIP or sum(e.file_size for e in entradas) > MAX_BYTES_DESCOMPRIMIDO:
        raise ErrorCarga("muy_grande", f"«{nombre}» es demasiado grande al descomprimirlo.", archivo=nombre)


def identificar(ruta: Path) -> tuple[str | None, str]:
    """-> (tipo, columnas que faltan). 'informe' = el informe estadístico."""
    with pd.ExcelFile(ruta, engine="openpyxl") as libro:
        if detect.es_informe_estadistico(libro.sheet_names):
            return "informe", ""
        cabecera = libro.parse(libro.sheet_names[0], nrows=5)
    tipo, _desc, faltan = detect.tipo_por_columnas(cabecera.columns)
    return tipo, ", ".join(sorted(faltan))


def ultimo_mes_de(ruta: Path) -> str | None:
    datos = pd.read_excel(ruta, engine="openpyxl")
    columna = next((c for c in datos.columns if norm_txt(c) == "FECHA"), None)
    if columna is None:
        return None
    fechas = pd.to_datetime(datos[columna], errors="coerce")
    return None if fechas.isna().all() else fechas.max().strftime("%Y-%m")


# --- la biblioteca (el último publicado de cada tipo) -------------------------

def _dir_biblioteca(datos: Path) -> Path:
    return datos / "cargas" / "biblioteca"


def leer_biblioteca(biblioteca: Path) -> dict:
    indice = leer_json(biblioteca / "biblioteca.json", {})
    return {t: v for t, v in indice.items() if (biblioteca / f"{t}.xlsx").is_file()}


def sembrar_biblioteca(biblioteca: Path, carpeta: Path) -> dict:
    """Arma la biblioteca desde una carpeta de CADAM-DATA (el arranque)."""
    nueva: dict[str, dict] = {}
    if biblioteca.exists():
        shutil.rmtree(biblioteca)
    biblioteca.mkdir(parents=True)
    for ruta in sorted(carpeta.glob("*.xlsx")):
        validar_archivo(ruta)
        tipo, _faltan = identificar(ruta)
        if tipo not in TIPOS:
            continue
        if tipo in nueva:
            raise ErrorCarga("duplicado", f"En «{carpeta.name}» hay dos archivos de {NOMBRE_TIPO[tipo]}.", tipo=tipo)
        shutil.copyfile(ruta, biblioteca / f"{tipo}.xlsx")
        nueva[tipo] = {"nombre": ruta.name, "sha256": sha256(ruta), "lote": "inicial", "desde": carpeta.name}
    escribir_json(biblioteca / "biblioteca.json", nueva)
    return nueva


def carpeta_inicial(codigo: Path) -> Path | None:
    """La carpeta de CADAM-DATA más nueva (la etiqueta sale del nombre)."""
    raiz = codigo / "CADAM-DATA"
    candidatas = []
    for carpeta in raiz.iterdir() if raiz.is_dir() else []:
        periodo = detect.periodo_de_texto(carpeta.name) if carpeta.is_dir() else None
        if periodo and any(carpeta.glob("*.xlsx")):
            candidatas.append((periodo, carpeta))
    return max(candidatas)[1] if candidatas else None


def _reparar_biblioteca(biblioteca: Path) -> None:
    """Un corte entre los dos renombres de _cambiar_biblioteca deja la vieja."""
    vieja = biblioteca.with_name("biblioteca.vieja")
    if not biblioteca.exists() and vieja.is_dir():
        os.rename(vieja, biblioteca)


def _cambiar_biblioteca(nueva: Path, biblioteca: Path) -> None:
    """Pone la biblioteca nueva en el lugar de la otra de una."""
    vieja = biblioteca.with_name("biblioteca.vieja")
    shutil.rmtree(vieja, ignore_errors=True)
    if biblioteca.exists():
        os.rename(biblioteca, vieja)
    os.rename(nueva, biblioteca)
    shutil.rmtree(vieja, ignore_errors=True)


def _restaurar_biblioteca(origen: Path, biblioteca: Path) -> None:
    _reparar_biblioteca(biblioteca)
    nueva = biblioteca.with_name("biblioteca.nueva")
    shutil.rmtree(nueva, ignore_errors=True)
    shutil.copytree(origen, nueva, symlinks=True)
    _cambiar_biblioteca(nueva, biblioteca)


def _actualizar_biblioteca(datos: Path, lote: str, publicacion: dict) -> None:
    """Suma a la biblioteca los archivos subidos de esta publicación."""
    biblioteca = _dir_biblioteca(datos)
    _reparar_biblioteca(biblioteca)
    nueva = biblioteca.with_name("biblioteca.nueva")
    shutil.rmtree(nueva, ignore_errors=True)
    shutil.copytree(biblioteca, nueva, symlinks=True)
    indice = leer_biblioteca(nueva)
    subidos = _dir_lote(datos, lote) / "archivos"
    for a in publicacion["archivos"]:
        if a["origen"] != "subido":
            continue
        origen = next(p for p in sorted(subidos.glob("*.xlsx")) if sha256(exigir_real(datos, p)) == a["sha256"])
        reemplazar_archivo(origen, nueva / f"{a['tipo']}.xlsx")
        indice[a["tipo"]] = {"nombre": a["nombre"], "sha256": a["sha256"], "lote": lote, "desde": publicacion["periodo"]}
    escribir_json(nueva / "biblioteca.json", indice)
    _cambiar_biblioteca(nueva, biblioteca)


def _asegurar_biblioteca(datos: Path, codigo: Path) -> dict:
    biblioteca = _dir_biblioteca(datos)
    _reparar_biblioteca(biblioteca)
    indice = leer_biblioteca(biblioteca)
    if indice:
        return indice
    inicial = carpeta_inicial(codigo)
    return sembrar_biblioteca(biblioteca, inicial) if inicial else {}


# --- comparar antes y después -----------------------------------------------

def _por_mes(db: Path, tabla: str, snapshot: str) -> dict[str, int]:
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        filas = con.execute(
            f"SELECT anio, mes, SUM(unidades) FROM {tabla} WHERE snapshot = ? GROUP BY anio, mes",
            (snapshot,),
        ).fetchall()
    finally:
        con.close()
    return {f"{a}-{m:02d}": int(u) for a, m, u in filas if u}


def _resumen(por_mes: dict[str, int], anio: str | None) -> dict:
    return {
        "hasta": max(por_mes) if por_mes else None,
        "anio": sum(u for m, u in por_mes.items() if anio and m.startswith(anio)),
    }


def comparar(base: Path, antes_snap: str, despues: Path, despues_snap: str) -> list[dict]:
    fuentes = []
    for clave, tabla in FUENTES:
        antes = _por_mes(base, tabla, antes_snap)
        luego = _por_mes(despues, tabla, despues_snap)
        anio = (max(luego) if luego else max(antes, default=""))[:4] or None
        fuentes.append({
            "clave": clave,
            "anio": anio,
            "antes": _resumen(antes, anio),
            "despues": _resumen(luego, anio),
            "nuevos": [[m, luego[m]] for m in sorted(luego) if m not in antes],
            "cambios": [[m, antes[m], luego[m]] for m in sorted(antes) if m in luego and antes[m] != luego[m]],
            "perdidos": [[m, antes[m]] for m in sorted(antes) if m not in luego],
        })
    return fuentes


def _revisar_fuentes(fuentes: list[dict]) -> tuple[list[dict], list[dict]]:
    bloqueos, confirmar = [], []
    for f in fuentes:
        nombre = NOMBRE_TIPO[f["clave"]]
        hoy, queda = f["antes"]["hasta"], f["despues"]["hasta"]
        if hoy and (not queda or queda < hoy):
            bloqueos.append(_bloqueo(
                "retrocede", f"Con estos archivos {nombre} terminaría en {queda or 'ningún mes'}, y hoy llega a {hoy}.",
                fuente=f["clave"], hasta=queda, hoy=hoy))
            continue
        if f["perdidos"]:
            mes = f["perdidos"][0][0]
            bloqueos.append(_bloqueo(
                "desaparece", f"Con estos archivos desaparece {mes} de {nombre} (hoy tiene {f['perdidos'][0][1]:,} unidades).",
                fuente=f["clave"], mes=mes, meses=len(f["perdidos"])))
        for mes, antes, luego in f["cambios"]:
            if abs(luego - antes) > max(CAMBIO_UNIDADES, antes * CAMBIO_FRACCION):
                confirmar.append(_bloqueo(
                    "mes_cambia", f"{nombre.capitalize()} de {mes} pasa de {antes:,} a {luego:,} unidades.",
                    fuente=f["clave"], mes=mes, antes=antes, despues=luego))
    if not any(f["nuevos"] or f["cambios"] or f["perdidos"] for f in fuentes):
        bloqueos.append(_bloqueo("sin_cambios", "No hay nada nuevo: con estos archivos los datos quedan iguales."))
    return bloqueos, confirmar


def _hallazgos(db: Path, snapshot: str) -> tuple[list[dict], list[dict], list[dict]]:
    """Lo que el ingest dejó en carga_log: -> (avisos, bloqueos, confirmar)."""
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        filas = con.execute(
            "SELECT nivel, categoria, mensaje, n, archivo FROM carga_log "
            "WHERE snapshot = ? AND nivel IN ('aviso', 'error') ORDER BY id", (snapshot,)).fetchall()
    finally:
        con.close()
    avisos, bloqueos, confirmar = [], [], []
    for nivel, categoria, mensaje, n, archivo in filas:
        if nivel == "aviso":
            avisos.append({"categoria": categoria, "texto": mensaje, "n": n})
        elif categoria == "descuadre_vs_informe":
            # El detalle no coincide con el informe oficial cargado: puede ser una
            # corrección legítima de CADAM, así que decide la persona.
            confirmar.append(_bloqueo("descuadre", mensaje))
        else:
            donde = f"«{archivo}»: " if archivo else ""
            bloqueos.append(_bloqueo("control", donde + mensaje, archivo=archivo))
    return avisos, bloqueos, confirmar


# Tablas que no son datos del mercado: registro de la ingesta y nombres de
# archivo (la pantalla los muestra como texto, no en gráficos).
SIN_CONTROL_DE_TEXTO = {"carga_log", "archivos", "informes", "snapshots"}


def _con_signos_de_html(db: Path, snapshot: str) -> list[dict]:
    """Ningún texto del mes nuevo puede traer < o >: marcas, modelos y
    localidades se muestran en tooltips (HTML). Ningún dato de CADAM los usa."""
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    bloqueos: list[dict] = []
    try:
        for (tabla,) in con.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall():
            columnas = con.execute(f'PRAGMA table_info("{tabla}")').fetchall()
            if tabla in SIN_CONTROL_DE_TEXTO or "snapshot" not in {c[1] for c in columnas}:
                continue
            for _, columna, *_resto in columnas:
                if columna == "snapshot":
                    continue
                fila = con.execute(
                    f'SELECT "{columna}" FROM "{tabla}" WHERE snapshot = ? AND typeof("{columna}") = \'text\' '
                    f'AND (instr("{columna}", \'<\') > 0 OR instr("{columna}", \'>\') > 0) LIMIT 1',
                    (snapshot,)).fetchone()
                if fila:
                    valor = str(fila[0])[:60]
                    bloqueos.append(_bloqueo(
                        "caracteres", f"«{valor}» trae los signos < o > ({tabla}.{columna}): corregilo en el Excel.",
                        valor=valor))
    finally:
        con.close()
    return bloqueos[:5]


# --- revisar ------------------------------------------------------------------

def _dir_lote(datos: Path, lote: str) -> Path:
    if not ID_LOTE.match(lote):
        raise ErrorCarga("lote", "Esa carga no existe.")
    carpeta = datos / "cargas" / "lotes" / lote
    if not (carpeta / "lote.json").is_file():
        raise ErrorCarga("lote", "Esa carga no existe.")
    return carpeta


def _dir_trabajo(datos: Path, lote: str) -> Path:
    return datos / "cargas" / "trabajo" / lote


def _subidos(carpeta: Path, info: dict) -> tuple[dict[str, dict], list[dict]]:
    subidos: dict[str, dict] = {}
    bloqueos: list[dict] = []
    for a in info.get("archivos", []):
        nombre = nombre_limpio(a.get("nombre", ""))
        guardado = str(a.get("guardado", ""))
        ruta = carpeta / "archivos" / guardado
        if not NOMBRE_GUARDADO.match(guardado) or not ruta.is_file() or sha256(ruta) != a.get("sha256"):
            bloqueos.append(_bloqueo("incompleto", f"«{nombre}» no llegó completo: subilo de nuevo.", archivo=nombre))
            continue
        try:
            validar_archivo(ruta, nombre)
            tipo, faltan = identificar(ruta)
        except ErrorCarga as e:
            bloqueos.append(e.como_dict())
            continue
        except Exception:  # noqa: BLE001 — un Excel roto de cualquier forma
            traceback.print_exc()
            bloqueos.append(_bloqueo(
                "no_se_abre", f"«{nombre}» no se pudo abrir: ¿está dañado o protegido con contraseña?", archivo=nombre))
            continue
        if tipo == "informe":
            bloqueos.append(_bloqueo(
                "informe", f"«{nombre}» es el informe estadístico de CADAM: acá van solo los archivos de detalle.",
                archivo=nombre))
        elif tipo is None:
            bloqueos.append(_bloqueo(
                "desconocido", f"No reconozco «{nombre}»: no es ninguno de los seis archivos de CADAM "
                               f"(le faltan columnas: {faltan}).", archivo=nombre, faltan=faltan))
        elif tipo in subidos:
            bloqueos.append(_bloqueo(
                "duplicado", f"Hay dos archivos de {NOMBRE_TIPO[tipo]}: «{subidos[tipo]['nombre']}» y «{nombre}». "
                             "Dejá solo uno.", tipo=tipo, archivos=[subidos[tipo]["nombre"], nombre]))
        else:
            subidos[tipo] = {"ruta": ruta, "nombre": nombre, "origen": "subido", "sha256": a["sha256"]}
    return subidos, bloqueos


def _ingestar(codigo: Path, trabajo: Path, periodo: str) -> str | None:
    """Corre el ingest.py de siempre sobre la copia. None = bien; si no, el motivo."""
    script = codigo / "CADAM" / "scripts" / "ingest.py"
    comando = [sys.executable, "-E", "-P", str(script), "--carpeta", str(trabajo / "CARGA"),
               "--periodo", periodo, "--db", str(trabajo / "cadam.db")]
    if (codigo / "CADAM" / "correcciones.sql").is_file():
        comando.append("--correcciones")
    r = subprocess.run(comando, capture_output=True, text=True, cwd=trabajo, timeout=600)
    with os.fdopen(_crear_nuevo(trabajo / "ingest.log"), "w", encoding="utf-8") as f:
        f.write(r.stdout + "\n--- errores ---\n" + r.stderr)
    if r.returncode == 0:
        return None
    print(r.stderr[-4000:], file=sys.stderr)
    lineas = [x for x in (r.stderr or r.stdout).strip().splitlines() if x.strip()]
    return _sin_rutas(lineas[-1])[:400] if lineas else f"código {r.returncode}"


def _sin_rutas(texto: str) -> str:
    """Las rutas del servidor no van a la pantalla: queda el nombre del archivo."""
    return re.sub(r"(?:/[^/\s'\"]+)+/", "", texto)


def revisar(datos: Path, codigo: Path, lote: str) -> dict:
    """Ingesta la carga sobre una copia de la base y dice qué cambiaría."""
    carpeta = _dir_lote(datos, lote)
    info = leer_json(carpeta / "lote.json", {})
    base = datos / "cadam.db"
    trabajo = _dir_trabajo(datos, lote)
    if trabajo.exists():
        shutil.rmtree(trabajo)
    trabajo.mkdir(parents=True)

    revision = {"lote": lote, "revisado_en": ahora(), "periodo": None, "periodo_actual": periodo_actual(base),
                "archivos": [], "fuentes": [], "avisos": [], "bloqueos": [], "confirmar": [],
                "base_sha256": sha256(base), "trabajo_sha256": None}

    def terminar() -> dict:
        escribir_json(trabajo / "revision.json", revision)
        return revision

    subidos, revision["bloqueos"] = _subidos(carpeta, info)
    if revision["bloqueos"]:
        return terminar()
    if not subidos:
        revision["bloqueos"].append(_bloqueo("vacia", "No hay ningún archivo en esta carga."))
        return terminar()

    biblioteca = _asegurar_biblioteca(datos, codigo)
    conjunto = dict(subidos)
    for tipo in TIPOS:
        if tipo in conjunto:
            continue
        if tipo in biblioteca:
            conjunto[tipo] = {"ruta": _dir_biblioteca(datos) / f"{tipo}.xlsx", "nombre": biblioteca[tipo]["nombre"],
                              "origen": "anterior", "sha256": biblioteca[tipo]["sha256"]}
        else:
            revision["bloqueos"].append(_bloqueo(
                "falta", f"Falta el archivo de {NOMBRE_TIPO[tipo]} y no hay uno anterior: subilo también.", tipo=tipo))
    if revision["bloqueos"]:
        return terminar()

    meses = {t: ultimo_mes_de(conjunto[t]["ruta"]) for t in TIPOS}
    revision["archivos"] = [
        {"tipo": t, "nombre": conjunto[t]["nombre"], "origen": conjunto[t]["origen"],
         "hasta": meses[t], "sha256": conjunto[t]["sha256"]}
        for t in TIPOS
    ]
    principales = [m for m in (meses["matriculacion"], meses["importacion"]) if m]
    if not principales:
        revision["bloqueos"].append(_bloqueo("sin_fechas", "No encontré fechas en los archivos de CADAM."))
        return terminar()
    periodo = max(principales)
    revision["periodo"] = periodo
    actual = revision["periodo_actual"]
    if actual and periodo < actual:
        revision["bloqueos"].append(_bloqueo(
            "anterior", f"Estos archivos llegan hasta {periodo}: son anteriores a lo que ya está publicado ({actual}).",
            periodo=periodo, actual=actual))
        return terminar()

    destino = trabajo / "CARGA" / periodo
    destino.mkdir(parents=True)
    usados: set[str] = set()
    for tipo in TIPOS:
        nombre = conjunto[tipo]["nombre"]
        if nombre.lower() in usados:
            nombre = f"{tipo} - {nombre}"
        if not nombre.lower().endswith(".xlsx"):
            nombre = f"{nombre}.xlsx"
        usados.add(nombre.lower())
        shutil.copyfile(conjunto[tipo]["ruta"], destino / nombre)
    shutil.copyfile(base, trabajo / "cadam.db")

    fallo = _ingestar(codigo, trabajo, periodo)
    if fallo:
        revision["bloqueos"].append(_bloqueo("ingest", f"La ingesta falló: {fallo}", detalle=fallo))
        return terminar()

    revision["fuentes"] = comparar(base, actual or periodo, trabajo / "cadam.db", periodo)
    revision["avisos"], de_controles, confirmar_controles = _hallazgos(trabajo / "cadam.db", periodo)
    de_fuentes, confirmar_fuentes = _revisar_fuentes(revision["fuentes"])
    revision["bloqueos"] = _con_signos_de_html(trabajo / "cadam.db", periodo) + de_controles + de_fuentes
    revision["confirmar"] = confirmar_controles + confirmar_fuentes
    revision["trabajo_sha256"] = sha256(trabajo / "cadam.db")
    return terminar()


# --- publicar y deshacer ------------------------------------------------------

def _respaldos(datos: Path) -> list[Path]:
    raiz = datos / "cargas" / "respaldos"
    return sorted(p for p in raiz.iterdir() if (p / "publicacion.json").is_file()) if raiz.is_dir() else []


def _publicacion_cortada(datos: Path, lote: str) -> tuple[Path, dict] | None:
    """Un diario «iniciada» de este lote cuya base ya es la nueva: hay que
    terminarlo. Si la base nunca se cambió, el diario no sirve y se borra."""
    for respaldo in reversed(_respaldos(datos)):
        diario = leer_json(respaldo / "publicacion.json", {})
        if diario.get("lote") != lote or diario.get("fase") != "iniciada" or (respaldo / "deshecho.json").exists():
            continue
        actual = sha256(datos / "cadam.db")
        if actual == diario.get("sha256"):
            return respaldo, diario
        if actual == sha256(respaldo / "cadam.db"):
            shutil.rmtree(respaldo)
            return None
        raise ErrorCarga("cambio", "La base publicada cambió después de revisar: revisá de nuevo.")
    return None


def _terminar_publicacion(datos: Path, lote: str, respaldo: Path, diario: dict) -> dict:
    _actualizar_biblioteca(datos, lote, diario)
    escribir_json(respaldo / "publicacion.json", {**diario, "fase": "completa"})
    for viejo in _respaldos(datos)[:-RESPALDOS_A_GUARDAR]:
        shutil.rmtree(viejo)
    shutil.rmtree(_dir_trabajo(datos, lote), ignore_errors=True)
    # Los archivos ya están en la biblioteca: no hace falta guardarlos dos veces.
    shutil.rmtree(_dir_lote(datos, lote) / "archivos", ignore_errors=True)
    return {k: diario[k] for k in ("lote", "publicado_en", "periodo", "sha256")}


def publicar(datos: Path, lote: str) -> dict:
    _dir_lote(datos, lote)
    cortada = _publicacion_cortada(datos, lote)
    if cortada:
        return _terminar_publicacion(datos, lote, *cortada)
    trabajo = _dir_trabajo(datos, lote)
    revision = leer_json(exigir_real(datos, trabajo / "revision.json"))
    if not revision:
        raise ErrorCarga("sin_revision", "Primero hay que revisar la carga.")
    if revision["bloqueos"]:
        raise ErrorCarga("bloqueada", "Esta carga no se puede publicar: " + revision["bloqueos"][0]["texto"])
    base = exigir_real(datos, datos / "cadam.db")
    nueva = exigir_real(datos, trabajo / "cadam.db")
    if sha256(base) != revision["base_sha256"] or not nueva.is_file() or sha256(nueva) != revision["trabajo_sha256"]:
        raise ErrorCarga("cambio", "La base publicada cambió después de revisar: revisá de nuevo.")

    marca = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    respaldo = datos / "cargas" / "respaldos" / f"{marca}-{lote}"
    respaldo.mkdir(parents=True)
    shutil.copyfile(base, respaldo / "cadam.db")
    biblioteca = _dir_biblioteca(datos)
    _reparar_biblioteca(biblioteca)
    shutil.copytree(biblioteca, respaldo / "biblioteca", symlinks=True)
    # El diario va ANTES de tocar la base: con él, un corte se puede terminar.
    diario = {"lote": lote, "publicado_en": ahora(), "periodo": revision["periodo"],
              "sha256": revision["trabajo_sha256"], "archivos": revision["archivos"], "fase": "iniciada"}
    escribir_json(respaldo / "publicacion.json", diario)
    try:
        reemplazar_archivo(nueva, base)
        return _terminar_publicacion(datos, lote, respaldo, diario)
    except Exception:
        # Un error (disco lleno, un archivo que falta) no deja nada a medias.
        reemplazar_archivo(respaldo / "cadam.db", base)
        _restaurar_biblioteca(respaldo / "biblioteca", biblioteca)
        shutil.rmtree(respaldo)
        raise


def deshacer(datos: Path, lote: str) -> dict:
    _dir_lote(datos, lote)
    vigentes = [p for p in _respaldos(datos) if not (p / "deshecho.json").exists()]
    if not vigentes or leer_json(vigentes[-1] / "publicacion.json", {}).get("lote") != lote:
        raise ErrorCarga("no_es_la_ultima", "Solo se puede deshacer la última publicación.")
    respaldo = vigentes[-1]
    publicacion = leer_json(respaldo / "publicacion.json")
    base = exigir_real(datos, datos / "cadam.db")
    actual = sha256(base)
    anterior = exigir_real(datos, respaldo / "cadam.db")
    # La segunda condición es un deshacer cortado: la base ya volvió.
    if actual != publicacion["sha256"] and actual != sha256(anterior):
        raise ErrorCarga("cambio_despues", "La base cambió después de esta publicación (por ejemplo, una carga "
                                           "hecha por fuera de la web): no se puede deshacer desde acá.")
    reemplazar_archivo(anterior, base)
    _restaurar_biblioteca(respaldo / "biblioteca", _dir_biblioteca(datos))
    deshecho = {"lote": lote, "deshecho_en": ahora()}
    escribir_json(respaldo / "deshecho.json", deshecho)
    return deshecho


def descartar(datos: Path, lote: str) -> None:
    carpeta = _dir_lote(datos, lote)
    shutil.rmtree(_dir_trabajo(datos, lote), ignore_errors=True)
    shutil.rmtree(carpeta / "archivos", ignore_errors=True)


# --- los pedidos de la app ------------------------------------------------------

def _atender(datos: Path, codigo: Path, lote: str, accion: str, estado: dict, pedido: dict) -> dict:
    anterior = estado.get("estado")
    if accion == "revisar":
        if anterior in ("publicada", "deshecha", "descartada"):
            raise ErrorCarga("cerrada", "Esta carga ya está cerrada: subí los archivos en una nueva.")
        revision = revisar(datos, codigo, lote)
        return {"estado": "bloqueada" if revision["bloqueos"] else "para_revisar", "revision": revision}
    if accion == "publicar":
        if anterior != "para_revisar":
            raise ErrorCarga("sin_revision", "Primero hay que revisar la carga.")
        vista = (estado.get("revision") or {}).get("trabajo_sha256")
        if not vista or pedido.get("revision") != vista:
            raise ErrorCarga("otra_revision", "La revisión cambió después de que la miraste: "
                                              "revisá de nuevo antes de publicar.")
        return {"estado": "publicada", "publicacion": publicar(datos, lote), "publicado_por": pedido.get("por"),
                "revision": estado.get("revision")}
    if accion == "deshacer":
        if anterior != "publicada":
            raise ErrorCarga("no_publicada", "Solo se puede deshacer una carga publicada.")
        return {"estado": "deshecha", "deshecho": deshacer(datos, lote), "deshecho_por": pedido.get("por"),
                "publicado_por": estado.get("publicado_por"),
                "publicacion": estado.get("publicacion"), "revision": estado.get("revision")}
    if accion == "descartar":
        if anterior in ("publicada", "deshecha"):
            raise ErrorCarga("cerrada", "Una carga publicada no se descarta: se deshace.")
        descartar(datos, lote)
        return {"estado": "descartada", "revision": estado.get("revision")}
    raise ErrorCarga("accion", f"Pedido desconocido: {accion}")


def _pendientes(datos: Path):
    """(carpeta, pedido, estado) de cada lote con un pedido sin atender."""
    raiz = datos / "cargas" / "lotes"
    for carpeta in sorted(raiz.iterdir()) if raiz.is_dir() else []:
        if not ID_LOTE.match(carpeta.name) or carpeta.is_symlink():
            continue
        pedido = leer_json(carpeta / "pedido.json")
        if not isinstance(pedido, dict) or not isinstance(pedido.get("n"), int):
            continue
        estado = leer_json(carpeta / "estado.json", {})
        if not isinstance(estado, dict) or pedido["n"] <= estado.get("pedido_atendido", 0):
            continue
        yield carpeta, pedido, estado


def hay_pendiente(datos: Path, accion: str) -> bool:
    return any(str(pedido.get("accion")) == accion for _c, pedido, _e in _pendientes(datos))


def escribir_latido(datos: Path) -> None:
    """La pantalla de carga avisa si el procesador dejó de correr."""
    escribir_json(datos / "cargas" / "procesador.json", {"latido": ahora()})


def podar_trabajo(datos: Path) -> None:
    """Borra las copias de trabajo de revisiones que nadie publicó en una semana."""
    raiz = datos / "cargas" / "trabajo"
    limite = time.time() - DIAS_TRABAJO * 86_400
    for carpeta in raiz.iterdir() if raiz.is_dir() else []:
        if ID_LOTE.match(carpeta.name) and not carpeta.is_symlink() and carpeta.stat().st_mtime < limite:
            shutil.rmtree(carpeta, ignore_errors=True)


def _anotar(datos: Path, linea: dict) -> None:
    """Quién pidió qué y cómo salió: una línea por pedido, solo se agrega."""
    fd = os.open(datos / "cargas" / "historial.jsonl", os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o644)
    try:
        os.write(fd, (json.dumps(linea, ensure_ascii=False) + "\n").encode("utf-8"))
    finally:
        os.close(fd)


def procesar_pendientes(datos: Path, codigo: Path, acciones=None) -> list[dict]:
    """Atiende, una sola vez cada uno, los pedidos que dejó la app. Con
    `acciones`, solo esas (las otras quedan para la otra pasada)."""
    atendidos = []
    for carpeta, pedido, estado in _pendientes(datos):
        accion = str(pedido.get("accion", ""))
        if acciones is not None and accion in {"revisar", *ACCIONES_QUE_ESCRIBEN} and accion not in acciones:
            continue
        ruta_estado = carpeta / "estado.json"
        previo = {**estado, "estado": estado.get("estado_previo", estado.get("estado"))}
        intentos = estado.get("intentos", 0) + 1 if estado.get("en_curso") == pedido["n"] else 1
        if intentos > INTENTOS_POR_PEDIDO:
            nuevo = _trabado(datos, carpeta.name, accion, previo, pedido)
        else:
            # Se anota ANTES de trabajar: si el proceso se corta (memoria, tiempo),
            # la próxima corrida sabe que este pedido ya se intentó.
            escribir_json(ruta_estado, {**_sin_error(estado), "en_curso": pedido["n"], "intentos": intentos,
                                        "estado_previo": previo.get("estado"),
                                        "estado": "procesando", "accion": accion, "actualizado_en": ahora()})
            try:
                nuevo = _atender(datos, codigo, carpeta.name, accion, previo, pedido)
            except ErrorCarga as e:
                nuevo = _con_error(previo, accion, e.codigo, e.texto, e.datos)
            except Exception:  # noqa: BLE001 — cualquier cosa queda escrita para la persona
                traceback.print_exc()
                nuevo = _con_error(previo, accion, "interno",
                                   "El procesador falló. El detalle quedó en el registro del servidor.", {})
        escribir_json(ruta_estado, {**_sin_transitorios(nuevo), "pedido_atendido": pedido["n"], "accion": accion,
                                    "actualizado_en": ahora()})
        _anotar(datos, {"en": ahora(), "lote": carpeta.name, "accion": accion, "estado": nuevo["estado"],
                        "codigo": nuevo.get("codigo"), "por": pedido.get("por")})
        atendidos.append({"lote": carpeta.name, "accion": accion, "estado": nuevo["estado"]})
    return atendidos


def _trabado(datos: Path, lote: str, accion: str, previo: dict, pedido: dict) -> dict:
    """Dos corridas cortadas. Si la publicación ya había cambiado la base, la
    carga queda publicada (así se puede deshacer), con el aviso."""
    texto = "El procesador falló dos veces con esta carga."
    if accion == "publicar":
        cortada = _publicacion_cortada(datos, lote)
        if cortada:
            diario = cortada[1]
            return {**_sin_error(previo), "estado": "publicada", "codigo": "trabado", "mensaje": texto,
                    "publicado_por": pedido.get("por"),
                    "publicacion": {k: diario[k] for k in ("lote", "publicado_en", "periodo", "sha256")}}
    return {**_sin_error(previo), "estado": "error", "codigo": "trabado", "mensaje": texto}


def _sin_transitorios(estado: dict) -> dict:
    """Sin las marcas de «lo estoy haciendo»."""
    return {k: v for k, v in estado.items() if k not in ("en_curso", "intentos", "estado_previo")}


def _sin_error(estado: dict) -> dict:
    """El error de un pedido anterior no se arrastra al siguiente."""
    return {k: v for k, v in _sin_transitorios(estado).items() if k not in ("codigo", "mensaje", "datos")}


def _con_error(previo: dict, accion: str, codigo: str, mensaje: str, datos: dict) -> dict:
    """Un deshacer que no se pudo deja la carga como estaba (publicada) y dice
    por qué; cualquier otro fallo la deja en error (se puede volver a revisar)."""
    estado = "publicada" if accion == "deshacer" and previo.get("estado") == "publicada" else "error"
    return {**_sin_error(previo), "estado": estado, "codigo": codigo, "mensaje": mensaje, "datos": datos}
