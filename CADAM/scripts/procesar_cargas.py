#!/usr/bin/env python3
"""Atiende los pedidos de la carga web de CADAM (revisar, publicar, deshacer).

Lo corre el servidor cada minuto adentro de un contenedor sin red (ver
CADAM/Dockerfile.cargas y scripts/servidor/procesar-cargas.sh), en dos
pasadas: «escribir» (latido, publicar, deshacer, descartar; no abre Excel) y,
solo si hace falta, «revisar» (abre los Excel con la base viva en solo
lectura). La lógica está en cadam/cargas.py.

    python3 procesar_cargas.py --datos /datos --codigo /codigo [--modo escribir|revisar|todo]

Imprime una línea JSON por cada pedido atendido (nada si no había). En modo
«escribir» sale con 10 si queda una revisión pendiente.
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from cadam import cargas  # noqa: E402

HAY_QUE_REVISAR = 10


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--datos", type=Path, required=True, help="el volumen de datos: cadam.db y cargas/")
    ap.add_argument("--codigo", type=Path, required=True, help="donde están CADAM/ y CADAM-DATA/")
    ap.add_argument("--modo", choices=["todo", "escribir", "revisar"], default="todo")
    args = ap.parse_args()
    if args.modo == "escribir":
        cargas.escribir_latido(args.datos)
        cargas.podar_trabajo(args.datos)
    acciones = {"todo": None, "escribir": cargas.ACCIONES_QUE_ESCRIBEN, "revisar": {"revisar"}}[args.modo]
    for atendido in cargas.procesar_pendientes(args.datos, args.codigo, acciones=acciones):
        print(json.dumps(atendido, ensure_ascii=False), flush=True)
    if args.modo == "escribir" and cargas.hay_pendiente(args.datos, "revisar"):
        sys.exit(HAY_QUE_REVISAR)


if __name__ == "__main__":
    main()
