#!/usr/bin/env bash
# La carga web de CADAM, del lado del servidor (SRPY186).
#
# La app del Advisor solo recibe los Excel y anota lo que la persona pide
# (revisar, publicar, deshacer). Este script corre cada minuto por cron y lo
# atiende adentro de contenedores Python SIN RED, de solo lectura y sin
# privilegios (los Excel son datos de afuera), con el código de ingesta COPIADO
# DEL CONTENEDOR DESPLEGADO del Advisor: la misma versión que lee la base. La
# lógica está en CADAM/scripts/cadam/cargas.py.
#
# DOS PASADAS:
#   escribir  latido, publicar, deshacer, descartar. No abre ningún Excel.
#             Sale con 10 si queda algo para revisar.
#   revisar   abre los Excel. Todos los archivos del volumen (la base viva,
#             parametros.json, respaldos) van montados en SOLO LECTURA: solo
#             puede escribir en cargas/.
#
# ESTE SCRIPT NO LEE NI ESCRIBE NADA ADENTRO DEL VOLUMEN: un enlace plantado
# ahí solo existe adentro del contenedor y no puede llegar al disco del servidor.
#
# Instalación (una vez, desde la notebook; repetir el scp si cambian):
#     scp CADAM/Dockerfile.cargas srpy-servidor:advisor-cargas/Dockerfile.cargas
#     scp scripts/servidor/procesar-cargas.sh srpy-servidor:advisor-cargas/procesar.sh
#     crontab: * * * * * flock -n $HOME/advisor-cargas/candado $HOME/advisor-cargas/procesar.sh >> $HOME/advisor-cargas/registro.log 2>&1
set -euo pipefail

BASE="${ADVISOR_CARGAS_BASE:-$HOME/advisor-cargas}"
DATOS="${ADVISOR_DATOS:-$HOME/datos-advisor}"
UUID_APP="${ADVISOR_UUID:-eedh9bttlc0wn9hnbjq1oywy}"
IMAGEN="${ADVISOR_CARGAS_IMAGEN:-advisor-cargas:1}"
LIMITE="${ADVISOR_CARGAS_LIMITE:-900}"   # segundos por pasada

mkdir -p "$BASE"

# El registro no crece sin límite.
if [ -f "$BASE/registro.log" ] && [ "$(stat -c %s "$BASE/registro.log")" -gt 1000000 ]; then
  tail -n 500 "$BASE/registro.log" > "$BASE/registro.corto" && cat "$BASE/registro.corto" > "$BASE/registro.log"
  rm -f "$BASE/registro.corto"
fi

CT=$(docker ps --format '{{.Names}}' | grep "^${UUID_APP}" | head -1 || true)
if [ -z "$CT" ]; then
  echo "$(date '+%F %T') no está corriendo el contenedor del Advisor: se reintenta en la próxima corrida" >&2
  exit 1
fi

# La imagen puede desaparecer: la limpieza diaria de Coolify borra toda imagen
# sin contenedor y sin la marca coolify.managed=true (pasó el 29/11/2026). Se
# rearma con la receta copiada a mano en el servidor, nunca con la que viene
# adentro de la app: armar una imagen ejecuta lo que diga el Dockerfile.
if ! docker image inspect "$IMAGEN" >/dev/null 2>&1; then
  RECETA="$BASE/Dockerfile.cargas"
  if [ ! -f "$RECETA" ]; then
    echo "$(date '+%F %T') no está la imagen $IMAGEN y falta $RECETA para armarla" >&2
    exit 1
  fi
  echo "$(date '+%F %T') no está la imagen $IMAGEN: se arma de nuevo"
  # La receta entra por la entrada estándar: no se le pasa ninguna carpeta.
  if ! timeout --kill-after=20 "$LIMITE" docker build -q -t "$IMAGEN" - < "$RECETA"; then
    echo "$(date '+%F %T') no se pudo armar la imagen $IMAGEN: se reintenta en la próxima corrida" >&2
    exit 1
  fi
fi

# El código se copia solo cuando cambia la imagen desplegada.
IMG=$(docker inspect -f '{{.Image}}' "$CT")
if [ ! -d "$BASE/codigo" ] || [ "$(cat "$BASE/codigo.imagen" 2>/dev/null || true)" != "$IMG" ]; then
  rm -rf "$BASE/codigo.nuevo"
  mkdir -p "$BASE/codigo.nuevo"
  docker cp "$CT:/app/CADAM" "$BASE/codigo.nuevo/CADAM"
  docker cp "$CT:/app/CADAM-DATA" "$BASE/codigo.nuevo/CADAM-DATA"
  rm -rf "$BASE/codigo"
  mv "$BASE/codigo.nuevo" "$BASE/codigo"
  printf '%s' "$IMG" > "$BASE/codigo.imagen"
  echo "$(date '+%F %T') código de ingesta copiado de la versión desplegada"
fi

# correr MODO [montajes extra…] → devuelve el código de salida del contenedor.
correr() {
  local modo="$1" nombre codigo
  shift
  nombre="advisor-cargas-$modo"
  docker rm -f "$nombre" >/dev/null 2>&1 || true
  codigo=0
  # --init: sin él Python es el proceso 1 e ignora el SIGTERM de `timeout`.
  timeout --kill-after=20 "$LIMITE" docker run --rm --init --name "$nombre" \
    --label coolify.managed=false \
    --network none --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
    --read-only --tmpfs /tmp:rw,size=512m --memory 2g --cpus 2 --pids-limit 256 -e HOME=/tmp \
    -v "$DATOS:/datos" "$@" -v "$BASE/codigo:/codigo:ro" \
    "$IMAGEN" /codigo/CADAM/scripts/procesar_cargas.py --datos /datos --codigo /codigo --modo "$modo" || codigo=$?
  if [ "$codigo" = 124 ] || [ "$codigo" = 137 ]; then
    # Si hubo que matar al cliente, el contenedor puede seguir vivo.
    docker kill "$nombre" >/dev/null 2>&1 || true
    echo "$(date '+%F %T') la pasada «$modo» se pasó de $LIMITE s y se cortó" >&2
  fi
  return "$codigo"
}

estado=0
correr escribir || estado=$?
if [ "$estado" = 0 ]; then
  exit 0
elif [ "$estado" != 10 ]; then
  echo "$(date '+%F %T') la pasada «escribir» falló (código $estado)" >&2
  exit "$estado"
fi

# Para revisar: cada archivo de arriba del volumen, en solo lectura.
solo_lectura=()
for archivo in "$DATOS"/*; do
  if [ -f "$archivo" ] && [ ! -L "$archivo" ]; then
    solo_lectura+=(-v "$archivo:/datos/$(basename "$archivo"):ro")
  fi
done
if [ -L "$DATOS/cadam.db" ] || [ ! -f "$DATOS/cadam.db" ]; then
  echo "$(date '+%F %T') $DATOS/cadam.db no es un archivo: no se revisa" >&2
  exit 1
fi
echo "$(date '+%F %T') hay una carga para revisar"
correr revisar "${solo_lectura[@]}"
