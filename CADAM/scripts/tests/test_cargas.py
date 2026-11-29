"""Pruebas de la carga de CADAM subida desde la web (cadam/cargas.py).

    cd CADAM/scripts && python3 -m unittest tests.test_cargas -v

Usan los Excel reales de CADAM-DATA y una copia de la base del repo, en
carpetas temporales: no tocan data/cadam.db ni CADAM/data/cadam.db.
"""
import hashlib
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

import openpyxl

SCRIPTS = Path(__file__).resolve().parents[1]
CADAM = SCRIPTS.parent
REPO = CADAM.parent
CADAM_DATA = REPO / "CADAM-DATA"
BASE_REPO = REPO / "data" / "cadam.db"
BASE_PIPELINE = CADAM / "data" / "cadam.db"
SEPTIEMBRE = CADAM_DATA / "SEPTIEMBRE 2026"
AGOSTO = CADAM_DATA / "AGOSTO 2026"
IMPORTACION_SEPTIEMBRE = ["base importacion.xlsx", "import nev.xlsx", "importacion camiones.xlsx"]

sys.path.insert(0, str(SCRIPTS))
from cadam import cargas  # noqa: E402


def sha(ruta: Path) -> str:
    return hashlib.sha256(Path(ruta).read_bytes()).hexdigest()


def copiar_base(destino: Path) -> Path:
    destino.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(BASE_REPO, destino)
    return destino


def quitar_snapshot(db: Path, periodo: str) -> None:
    """Vuelve la base a como estaba antes de cargar `periodo`."""
    con = sqlite3.connect(db)
    for (tabla,) in con.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall():
        columnas = {r[1] for r in con.execute(f"PRAGMA table_info({tabla})")}
        if "snapshot" in columnas:
            con.execute(f"DELETE FROM {tabla} WHERE snapshot = ?", (periodo,))
    con.execute("DELETE FROM snapshots WHERE periodo = ?", (periodo,))
    con.commit()
    con.close()


def consultar(db: Path, sql: str, *params):
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        return con.execute(sql, params).fetchall()
    finally:
        con.close()


def ultimo_mes(db: Path, vista: str) -> str:
    (v,), = consultar(db, f"SELECT MAX(anio * 100 + mes) FROM {vista}")
    return f"{v // 100}-{v % 100:02d}"


def crear_lote(datos: Path, lote: str, rutas: list, por="Angel Miño") -> Path:
    """Como lo deja la app: lote.json + archivos/ con nombres propios."""
    carpeta = datos / "cargas" / "lotes" / lote
    (carpeta / "archivos").mkdir(parents=True)
    archivos = []
    for i, ruta in enumerate(rutas, 1):
        nombre = ruta[1] if isinstance(ruta, tuple) else Path(ruta).name
        origen = Path(ruta[0] if isinstance(ruta, tuple) else ruta)
        guardado = f"{i:02d}.xlsx"
        shutil.copy(origen, carpeta / "archivos" / guardado)
        archivos.append({"guardado": guardado, "nombre": nombre, "bytes": origen.stat().st_size, "sha256": sha(origen)})
    (carpeta / "lote.json").write_text(json.dumps({
        "id": lote, "creado_en": "2026-11-29T10:00:00Z",
        "creado_por": {"id": 7, "nombre": por, "email": "amino@santarosa.com.py"}, "archivos": archivos,
    }), encoding="utf-8")
    return carpeta


def excel_inventado(destino: Path) -> Path:
    libro = openpyxl.Workbook()
    libro.active.append(["Cliente", "Teléfono"])
    libro.active.append(["Juan", "0981"])
    libro.save(destino)
    return destino


class ConDatos(unittest.TestCase):
    """Una carpeta de datos como la de producción, en el estado de AGOSTO:
    matriculación hasta julio, importación hasta agosto (desde el informe)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.datos = self.dir / "datos"
        self.db = copiar_base(self.datos / "cadam.db")
        quitar_snapshot(self.db, "2026-09")
        cargas.sembrar_biblioteca(self.datos / "cargas" / "biblioteca", AGOSTO)


class TestIngestOtraBase(unittest.TestCase):
    def test_ingest_escribe_en_la_base_que_se_le_pasa_y_no_toca_la_del_repo(self):
        with tempfile.TemporaryDirectory() as d:
            carpeta = Path(d) / "CARGA" / "2026-09"
            shutil.copytree(CADAM_DATA / "SEPTIEMBRE 2026", carpeta)
            destino = copiar_base(Path(d) / "otra.db")
            repo_antes = (sha(BASE_REPO), sha(BASE_PIPELINE))

            r = subprocess.run(
                [sys.executable, str(SCRIPTS / "ingest.py"), "--carpeta", str(Path(d) / "CARGA"),
                 "--periodo", "2026-09", "--db", str(destino)],
                capture_output=True, text=True, cwd=d, timeout=600,
            )

            self.assertEqual(r.returncode, 0, r.stderr[-3000:])
            self.assertEqual((sha(BASE_REPO), sha(BASE_PIPELINE)), repo_antes, "el ingest tocó la base del repo")
            con = sqlite3.connect(destino)
            self.addCleanup(con.close)
            carpeta_registrada = con.execute("SELECT carpeta FROM snapshots WHERE periodo='2026-09'").fetchone()[0]
            self.assertEqual(Path(carpeta_registrada), carpeta, "la carga no quedó registrada en la base pedida")


class TestArchivos(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def test_un_excel_de_verdad_pasa(self):
        cargas.validar_archivo(SEPTIEMBRE / "base importacion.xlsx")

    def test_un_texto_renombrado_a_xlsx_se_rechaza(self):
        falso = self.dir / "falso.xlsx"
        falso.write_text("no soy un excel", encoding="utf-8")
        with self.assertRaisesRegex(cargas.ErrorCarga, "no es un Excel"):
            cargas.validar_archivo(falso)

    def test_un_zip_que_no_es_excel_se_rechaza(self):
        zipeado = self.dir / "fotos.xlsx"
        with zipfile.ZipFile(zipeado, "w") as z:
            z.writestr("foto.jpg", b"jpg")
        with self.assertRaisesRegex(cargas.ErrorCarga, "no es un Excel"):
            cargas.validar_archivo(zipeado)

    def test_una_bomba_zip_se_rechaza_sin_descomprimirla(self):
        bomba = self.dir / "bomba.xlsx"
        with zipfile.ZipFile(bomba, "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr("[Content_Types].xml", "<Types/>")
            z.writestr("xl/workbook.xml", "<workbook/>")
            with z.open("xl/relleno.bin", "w", force_zip64=True) as f:
                trozo = bytes(1024 * 1024)
                for _ in range(260):
                    f.write(trozo)
        self.assertLess(bomba.stat().st_size, 2 * 1024 * 1024)
        with self.assertRaisesRegex(cargas.ErrorCarga, "demasiado grande"):
            cargas.validar_archivo(bomba)


class TestRevisar(ConDatos):
    def test_completa_lo_que_no_se_subio_y_muestra_lo_nuevo_sin_tocar_la_base(self):
        antes = sha(self.db)
        crear_lote(self.datos, "20261129-100000-aaaaaa", [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])

        rev = cargas.revisar(self.datos, REPO, "20261129-100000-aaaaaa")

        self.assertEqual(rev["bloqueos"], [])
        self.assertEqual(rev["periodo"], "2026-09")
        self.assertEqual(
            {a["tipo"]: a["origen"] for a in rev["archivos"]},
            {"importacion": "subido", "nev": "subido", "camion": "subido",
             "matriculacion": "anterior", "movilidad": "anterior", "localidad": "anterior"},
        )
        fuentes = {f["clave"]: f for f in rev["fuentes"]}
        self.assertEqual(fuentes["importacion"]["antes"]["hasta"], "2026-08")
        self.assertEqual(fuentes["importacion"]["despues"]["hasta"], "2026-09")
        self.assertEqual(fuentes["importacion"]["nuevos"], [["2026-09", 5334]])
        self.assertEqual([m for m, _ in fuentes["nev"]["nuevos"]], ["2026-08", "2026-09"])
        self.assertEqual(fuentes["matriculacion"]["despues"]["hasta"], "2026-07")
        self.assertEqual(fuentes["matriculacion"]["perdidos"], [])
        self.assertEqual(sha(self.db), antes, "revisar no puede tocar la base publicada")

    def test_un_archivo_que_no_es_de_cadam_bloquea_y_dice_cual(self):
        malo = excel_inventado(self.dir / "clientes.xlsx")
        crear_lote(self.datos, "20261129-100000-bbbbbb", [SEPTIEMBRE / "base importacion.xlsx", malo])

        rev = cargas.revisar(self.datos, REPO, "20261129-100000-bbbbbb")

        self.assertTrue(any(b["codigo"] == "desconocido" and "No reconozco «clientes.xlsx»" in b["texto"] for b in rev["bloqueos"]), rev["bloqueos"])

    def test_dos_archivos_del_mismo_tipo_bloquean(self):
        crear_lote(self.datos, "20261129-100000-cccccc",
                   [SEPTIEMBRE / "base importacion.xlsx", (AGOSTO / "base importacion.xlsx", "importacion vieja.xlsx")])

        rev = cargas.revisar(self.datos, REPO, "20261129-100000-cccccc")

        self.assertTrue(any(b["codigo"] == "duplicado" and "dos archivos de importación" in b["texto"] for b in rev["bloqueos"]), rev["bloqueos"])

    def test_archivos_viejos_sobre_datos_nuevos_se_bloquean(self):
        copiar_base(self.db)  # vuelve a septiembre
        cargas.sembrar_biblioteca(self.datos / "cargas" / "biblioteca", SEPTIEMBRE)
        crear_lote(self.datos, "20261129-100000-dddddd", sorted(AGOSTO.glob("*.xlsx")))

        rev = cargas.revisar(self.datos, REPO, "20261129-100000-dddddd")

        self.assertTrue(any(b["codigo"] == "anterior" and "anteriores a lo que ya está publicado" in b["texto"] for b in rev["bloqueos"]), rev["bloqueos"])

    def test_subir_lo_que_ya_esta_publicado_no_deja_publicar(self):
        copiar_base(self.db)
        cargas.sembrar_biblioteca(self.datos / "cargas" / "biblioteca", SEPTIEMBRE)
        crear_lote(self.datos, "20261129-100000-eeeeee", [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])

        rev = cargas.revisar(self.datos, REPO, "20261129-100000-eeeeee")

        self.assertEqual([b["codigo"] for b in rev["bloqueos"]], ["sin_cambios"], rev["bloqueos"])


class TestTextoPeligroso(ConDatos):
    def test_un_dato_con_signos_de_html_bloquea_la_carga(self):
        """Marcas y modelos se muestran en los gráficos: un `<img onerror>` en una celda no puede entrar."""
        adulterado = self.dir / "import nev adulterado.xlsx"
        libro = openpyxl.load_workbook(SEPTIEMBRE / "import nev.xlsx")
        hoja = libro.active
        encabezado = [str(c.value or "").strip().upper() for c in hoja[1]]
        columna = encabezado.index("MARCA") + 1
        hoja.cell(row=2, column=columna).value = "<img src=x onerror=alert(1)>"
        libro.save(adulterado)
        rutas = [SEPTIEMBRE / "base importacion.xlsx", (adulterado, "import nev.xlsx"),
                 SEPTIEMBRE / "importacion camiones.xlsx"]
        crear_lote(self.datos, "20261129-100000-xxxxxx", rutas)
        revision = cargas.revisar(self.datos, REPO, "20261129-100000-xxxxxx")
        codigos = [b["codigo"] for b in revision["bloqueos"]]
        self.assertIn("caracteres", codigos, revision["bloqueos"])
        self.assertIn("<", next(b for b in revision["bloqueos"] if b["codigo"] == "caracteres")["datos"]["valor"])


class TestPublicarYDeshacer(ConDatos):
    LOTE = "20261129-110000-aaaaaa"

    def setUp(self):
        super().setUp()
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.original = sha(self.db)
        self.rev = cargas.revisar(self.datos, REPO, self.LOTE)

    def test_publicar_cambia_la_base_guarda_respaldo_y_actualiza_la_biblioteca(self):
        resultado = cargas.publicar(self.datos, self.LOTE)

        self.assertEqual(ultimo_mes(self.db, "v_importacion"), "2026-09")
        self.assertNotIn("respaldo", resultado, "la ruta del respaldo no va a la pantalla")
        self.assertEqual(sha(respaldo_de(self.datos) / "cadam.db"), self.original)
        biblioteca = json.loads((self.datos / "cargas" / "biblioteca" / "biblioteca.json").read_text())
        self.assertEqual(biblioteca["importacion"]["sha256"], sha(SEPTIEMBRE / "base importacion.xlsx"))
        self.assertEqual(biblioteca["matriculacion"]["sha256"], sha(AGOSTO / "matriculaciones.xlsx"))

    def test_si_la_base_cambio_despues_de_revisar_pide_revisar_de_nuevo(self):
        con = sqlite3.connect(self.db)
        con.execute("UPDATE snapshots SET n_filas = n_filas + 1")
        con.commit()
        con.close()
        cambiada = sha(self.db)

        with self.assertRaisesRegex(cargas.ErrorCarga, "revisá de nuevo"):
            cargas.publicar(self.datos, self.LOTE)
        self.assertEqual(sha(self.db), cambiada)

    def test_deshacer_deja_la_base_y_la_biblioteca_como_estaban(self):
        cargas.publicar(self.datos, self.LOTE)

        cargas.deshacer(self.datos, self.LOTE)

        self.assertEqual(sha(self.db), self.original)
        biblioteca = json.loads((self.datos / "cargas" / "biblioteca" / "biblioteca.json").read_text())
        self.assertEqual(biblioteca["importacion"]["sha256"], sha(AGOSTO / "base importacion.xlsx"))

    def test_no_publica_una_carga_bloqueada(self):
        malo = excel_inventado(self.dir / "clientes.xlsx")
        crear_lote(self.datos, "20261129-110000-bbbbbb", [malo])
        cargas.revisar(self.datos, REPO, "20261129-110000-bbbbbb")

        with self.assertRaisesRegex(cargas.ErrorCarga, "no se puede publicar"):
            cargas.publicar(self.datos, "20261129-110000-bbbbbb")


def respaldo_de(datos: Path) -> Path:
    return sorted((datos / "cargas" / "respaldos").iterdir())[-1]


class TestPublicacionCortada(ConDatos):
    """Publicar a medias no puede dejar datos nuevos en vivo sin forma de volver."""
    LOTE = "20261129-115000-aaaaaa"

    def setUp(self):
        super().setUp()
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.original = sha(self.db)
        self.rev = cargas.revisar(self.datos, REPO, self.LOTE)

    def fallar_en_la_biblioteca(self, excepcion):
        real = cargas._actualizar_biblioteca

        def rota(*_a, **_k):
            raise excepcion

        cargas._actualizar_biblioteca = rota
        self.addCleanup(setattr, cargas, "_actualizar_biblioteca", real)
        return real

    def test_si_publicar_falla_a_mitad_vuelve_todo_atras(self):
        self.fallar_en_la_biblioteca(OSError("disco lleno"))

        with self.assertRaises(OSError):
            cargas.publicar(self.datos, self.LOTE)

        self.assertEqual(sha(self.db), self.original, "la base quedó con los datos nuevos")
        self.assertEqual(list((self.datos / "cargas" / "respaldos").iterdir()), [])

    def test_si_el_proceso_se_corta_el_reintento_termina_la_publicacion(self):
        real = self.fallar_en_la_biblioteca(SystemExit("cortado"))
        with self.assertRaises(SystemExit):
            cargas.publicar(self.datos, self.LOTE)
        self.assertNotEqual(sha(self.db), self.original)
        cargas._actualizar_biblioteca = real

        publicacion = cargas.publicar(self.datos, self.LOTE)

        self.assertEqual(publicacion["periodo"], "2026-09")
        biblioteca = json.loads((self.datos / "cargas" / "biblioteca" / "biblioteca.json").read_text())
        self.assertEqual(biblioteca["importacion"]["sha256"], sha(SEPTIEMBRE / "base importacion.xlsx"))
        cargas.deshacer(self.datos, self.LOTE)
        self.assertEqual(sha(self.db), self.original)

    def test_un_deshacer_cortado_se_puede_terminar(self):
        cargas.publicar(self.datos, self.LOTE)
        real = cargas._restaurar_biblioteca

        def rota(*_a, **_k):
            raise SystemExit("cortado")

        cargas._restaurar_biblioteca = rota
        with self.assertRaises(SystemExit):
            cargas.deshacer(self.datos, self.LOTE)
        cargas._restaurar_biblioteca = real

        cargas.deshacer(self.datos, self.LOTE)

        self.assertEqual(sha(self.db), self.original)
        biblioteca = json.loads((self.datos / "cargas" / "biblioteca" / "biblioteca.json").read_text())
        self.assertEqual(biblioteca["importacion"]["sha256"], sha(AGOSTO / "base importacion.xlsx"))


class TestEnlacesPlantados(ConDatos):
    """El que lee los Excel no puede dejar trampas para el que escribe."""
    LOTE = "20261129-116000-aaaaaa"

    def setUp(self):
        super().setUp()
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.trampa = self.dir / "victima.txt"
        self.trampa.write_text("intacta")

    def test_reemplazar_no_escribe_a_traves_de_un_enlace_con_el_nombre_temporal(self):
        (self.datos / "cadam.db.nueva").symlink_to(self.trampa)
        origen = self.dir / "origen.db"
        origen.write_bytes(b"nueva")

        cargas.reemplazar_archivo(origen, self.datos / "cadam.db")

        self.assertEqual(self.trampa.read_text(), "intacta")
        self.assertEqual((self.datos / "cadam.db").read_bytes(), b"nueva")

    def test_escribir_estado_no_sigue_un_enlace_con_el_nombre_temporal(self):
        lote = self.datos / "cargas" / "lotes" / self.LOTE
        (lote / "estado.json.nuevo").symlink_to(self.trampa)

        cargas.escribir_json(lote / "estado.json", {"ok": 1})

        self.assertEqual(self.trampa.read_text(), "intacta")

    def test_no_publica_si_la_copia_de_trabajo_es_un_enlace(self):
        cargas.revisar(self.datos, REPO, self.LOTE)
        trabajo = self.datos / "cargas" / "trabajo" / self.LOTE
        falsa = self.dir / "falsa.db"
        shutil.copyfile(trabajo / "cadam.db", falsa)
        (trabajo / "cadam.db").unlink()
        (trabajo / "cadam.db").symlink_to(falsa)

        with self.assertRaisesRegex(cargas.ErrorCarga, "enlace"):
            cargas.publicar(self.datos, self.LOTE)


class TestPedidos(ConDatos):
    LOTE = "20261129-120000-aaaaaa"

    def estado(self):
        return json.loads((self.datos / "cargas" / "lotes" / self.LOTE / "estado.json").read_text())

    def pedir(self, n, accion, revision=None, por="Angel Miño"):
        pedido = {"n": n, "accion": accion, "por": {"id": 7, "nombre": por}, "en": "2026-11-29T12:00:00Z"}
        if revision:
            pedido["revision"] = revision
        (self.datos / "cargas" / "lotes" / self.LOTE / "pedido.json").write_text(json.dumps(pedido))

    def test_atiende_cada_pedido_una_vez_y_deja_el_estado(self):
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.pedir(1, "revisar")

        self.assertEqual(len(cargas.procesar_pendientes(self.datos, REPO)), 1)
        self.assertEqual(self.estado()["estado"], "para_revisar")
        self.assertEqual(self.estado()["pedido_atendido"], 1)
        self.assertEqual(cargas.procesar_pendientes(self.datos, REPO), [])

        self.pedir(2, "publicar", revision=self.estado()["revision"]["trabajo_sha256"])
        cargas.procesar_pendientes(self.datos, REPO)
        self.assertEqual(self.estado()["estado"], "publicada")
        self.assertEqual(ultimo_mes(self.db, "v_importacion"), "2026-09")

    def test_publicar_una_revision_que_no_se_vio_se_rechaza(self):
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.pedir(1, "revisar")
        cargas.procesar_pendientes(self.datos, REPO)
        original = sha(self.db)

        self.pedir(2, "publicar", revision="0" * 64)
        cargas.procesar_pendientes(self.datos, REPO)

        self.assertEqual(self.estado()["codigo"], "otra_revision")
        self.assertEqual(sha(self.db), original)

    def test_el_historial_dice_quien_publico_y_quien_deshizo(self):
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.pedir(1, "revisar")
        cargas.procesar_pendientes(self.datos, REPO)
        self.pedir(2, "publicar", revision=self.estado()["revision"]["trabajo_sha256"], por="Angel Miño")
        cargas.procesar_pendientes(self.datos, REPO)
        self.pedir(3, "deshacer", por="Carlos Román")
        cargas.procesar_pendientes(self.datos, REPO)

        lineas = [json.loads(l) for l in (self.datos / "cargas" / "historial.jsonl").read_text().splitlines()]

        self.assertEqual([(l["accion"], l["por"]["nombre"], l["estado"]) for l in lineas[1:]],
                         [("publicar", "Angel Miño", "publicada"), ("deshacer", "Carlos Román", "deshecha")])
        self.assertEqual(self.estado()["publicado_por"]["nombre"], "Angel Miño")

    def test_la_pasada_que_escribe_no_abre_excel_y_avisa_que_falta_revisar(self):
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.pedir(1, "revisar")

        self.assertEqual(cargas.procesar_pendientes(self.datos, REPO, acciones=cargas.ACCIONES_QUE_ESCRIBEN), [])
        self.assertTrue(cargas.hay_pendiente(self.datos, "revisar"))
        cargas.procesar_pendientes(self.datos, REPO, acciones={"revisar"})
        self.assertFalse(cargas.hay_pendiente(self.datos, "revisar"))
        self.assertEqual(self.estado()["estado"], "para_revisar")

    def test_los_errores_no_muestran_rutas_del_servidor(self):
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        self.pedir(1, "revisar")
        real = cargas.revisar

        def rota(*_a, **_k):
            raise RuntimeError(f"no pude leer {self.datos}/cadam.db en /codigo/CADAM")

        cargas.revisar = rota
        self.addCleanup(setattr, cargas, "revisar", real)
        cargas.procesar_pendientes(self.datos, REPO)

        self.assertEqual(self.estado()["codigo"], "interno")
        self.assertNotIn(str(self.datos), json.dumps(self.estado()))
        self.assertNotIn("/codigo", json.dumps(self.estado()))

    def test_un_error_queda_escrito_en_el_estado_y_no_tira_el_procesador(self):
        crear_lote(self.datos, self.LOTE, [SEPTIEMBRE / "base importacion.xlsx"])
        self.pedir(1, "publicar")  # sin haber revisado

        cargas.procesar_pendientes(self.datos, REPO)

        self.assertEqual(self.estado()["estado"], "error")
        self.assertIn("revisar", self.estado()["mensaje"])

    def test_ignora_carpetas_que_no_son_un_lote(self):
        (self.datos / "cargas" / "lotes" / "basura").mkdir(parents=True)
        (self.datos / "cargas" / "lotes" / "basura" / "pedido.json").write_text(json.dumps({"n": 1, "accion": "revisar"}))

        self.assertEqual(cargas.procesar_pendientes(self.datos, REPO), [])


class TestLineaDeComandos(ConDatos):
    def test_atiende_los_pedidos_y_dice_que_hizo_en_una_linea_por_carga(self):
        lote = "20261129-140000-aaaaaa"
        carpeta = crear_lote(self.datos, lote, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        (carpeta / "pedido.json").write_text(json.dumps({"n": 1, "accion": "revisar"}))

        # -I como en el contenedor... pero con el site del usuario, donde está pandas en esta máquina.
        r = subprocess.run([sys.executable, "-E", "-P", str(SCRIPTS / "procesar_cargas.py"),
                            "--datos", str(self.datos), "--codigo", str(REPO)],
                           capture_output=True, text=True, cwd=self.dir, timeout=600)

        self.assertEqual(r.returncode, 0, r.stderr[-3000:])
        lineas = [json.loads(x) for x in r.stdout.splitlines() if x.startswith("{")]
        self.assertEqual(lineas, [{"lote": lote, "accion": "revisar", "estado": "para_revisar"}])

    def test_en_modo_escribir_deja_el_latido_y_sale_con_10_si_hay_que_revisar(self):
        lote = "20261129-140000-bbbbbb"
        carpeta = crear_lote(self.datos, lote, [SEPTIEMBRE / n for n in IMPORTACION_SEPTIEMBRE])
        (carpeta / "pedido.json").write_text(json.dumps({"n": 1, "accion": "revisar"}))
        orden = [sys.executable, "-E", "-P", str(SCRIPTS / "procesar_cargas.py"),
                 "--datos", str(self.datos), "--codigo", str(REPO), "--modo", "escribir"]

        r = subprocess.run(orden, capture_output=True, text=True, cwd=self.dir, timeout=600)

        self.assertEqual(r.returncode, 10, r.stderr[-3000:])
        self.assertIn("latido", json.loads((self.datos / "cargas" / "procesador.json").read_text()))
        self.assertFalse((carpeta / "estado.json").exists())


if __name__ == "__main__":
    unittest.main()
