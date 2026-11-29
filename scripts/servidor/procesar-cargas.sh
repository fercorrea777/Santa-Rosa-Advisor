#!/usr/bin/env bash
# La carga web de CADAM, del lado del servidor (SRPY186).
#
# La app del Advisor solo recibe los Excel y anota lo que la persona pide
# (revisar, publicar, deshacer). Este script corre cada minuto por cron y, si hay
# algo pendiente, lo atiende adentro de un contenedor Python SIN RED, de solo
# lectura y sin privilegios (los Excel son datos de afuera), con el código de
# ingesta COPIADO DEL CONTENEDOR DESPLEGADO del Advisor: la misma versión que
# lee la base. La lógica está en CADAM/scripts/cadam/cargas.py.
#
# Instalación (una vez, desde la notebook):
#     docker build -t advisor-cargas:1 - < CADAM/Dockerfile.cargas      (en el servidor)
#     scp scripts/servidor/procesar-cargas.sh srpy-servidor:advisor-cargas/procesar.sh
#     crontab: * * * * * flock -n $HOME/advisor-cargas/candado $HOME/advisor-cargas/procesar.sh >> $HOME/advisor-cargas/registro.log 2>&1
set -euo pipefail

BASE="${ADVISOR_CARGAS_BASE:-$HOME/advisor-cargas}"
DATOS="${ADVISOR_DATOS:-$HOME/datos-advisor}"
UUID_APP="${ADVISOR_UUID:-eedh9bttlc0wn9hnbjq1oywy}"
IMAGEN="${ADVISOR_CARGAS_IMAGEN:-advisor-cargas:1}"

mkdir -p "$BASE" "$DATOS/cargas"

# El latido: la pantalla de carga avisa si el procesador dejó de correr.
printf '{"latido":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DATOS/cargas/.procesador.nuevo"
mv "$DATOS/cargas/.procesador.nuevo" "$DATOS/cargas/procesador.json"

# ¿Hay algo para hacer? Mirarlo es barato; levantar el contenedor, no.
PENDIENTES=$(python3 -I - "$DATOS" <<'PY'
import json, pathlib, sys
raiz = pathlib.Path(sys.argv[1]) / "cargas" / "lotes"
def leer(ruta):
    try:
        return json.loads(ruta.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
n = 0
for lote in raiz.iterdir() if raiz.is_dir() else []:
    pedido = leer(lote / "pedido.json")
    if isinstance(pedido.get("n"), int) and pedido["n"] > leer(lote / "estado.json").get("pedido_atendido", 0):
        n += 1
print(n)
PY
)
[ "$PENDIENTES" = "0" ] && exit 0

# El registro no crece sin límite.
if [ -f "$BASE/registro.log" ] && [ "$(stat -c %s "$BASE/registro.log")" -gt 1000000 ]; then
  tail -n 500 "$BASE/registro.log" > "$BASE/registro.corto" && cat "$BASE/registro.corto" > "$BASE/registro.log"
  rm -f "$BASE/registro.corto"
fi
echo "$(date '+%F %T') pendientes: $PENDIENTES"

CT=$(docker ps --format '{{.Names}}' | grep "^${UUID_APP}" | head -1 || true)
if [ -z "$CT" ]; then
  echo "no está corriendo el contenedor del Advisor: se reintenta en la próxima corrida" >&2
  exit 1
fi

rm -rf "$BASE/codigo.nuevo"
mkdir -p "$BASE/codigo.nuevo"
docker cp "$CT:/app/CADAM" "$BASE/codigo.nuevo/CADAM"
docker cp "$CT:/app/CADAM-DATA" "$BASE/codigo.nuevo/CADAM-DATA"
rm -rf "$BASE/codigo"
mv "$BASE/codigo.nuevo" "$BASE/codigo"

docker run --rm --name advisor-cargas \
  --network none --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
  --read-only --tmpfs /tmp:rw,size=512m --memory 2g --cpus 2 --pids-limit 256 -e HOME=/tmp \
  -v "$DATOS:/datos" -v "$BASE/codigo:/codigo:ro" \
  "$IMAGEN" /codigo/CADAM/scripts/procesar_cargas.py --datos /datos --codigo /codigo
