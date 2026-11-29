#!/usr/bin/env python3
"""Atiende los pedidos de la carga web de CADAM (revisar, publicar, deshacer).

Lo corre el servidor cada minuto cuando hay algo pendiente, adentro de un
contenedor sin red (ver CADAM/Dockerfile.cargas y
scripts/servidor/procesar-cargas.sh). La lógica está en cadam/cargas.py.

    python3 procesar_cargas.py --datos /datos --codigo /codigo

Imprime una línea JSON por cada pedido atendido (nada si no había).
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from cadam import cargas  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--datos", type=Path, required=True, help="el volumen de datos: cadam.db y cargas/")
    ap.add_argument("--codigo", type=Path, required=True, help="donde están CADAM/ y CADAM-DATA/")
    args = ap.parse_args()
    for atendido in cargas.procesar_pendientes(args.datos, args.codigo):
        print(json.dumps(atendido, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
