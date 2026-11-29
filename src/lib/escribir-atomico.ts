import { randomBytes } from "node:crypto";
import fs from "node:fs";

/**
 * Escribe `texto` en `ruta` de una (temporal + rename). El temporal tiene nombre
 * al azar y se crea solo si no existe: en el volumen de datos escribe también el
 * procesador de cargas, y un enlace plantado con un nombre previsible desviaba
 * la escritura de la app, que corre como root. `rename` reemplaza un enlace en
 * `ruta`, no lo sigue.
 */
export function escribirAtomico(ruta: string, texto: string): void {
  const temporal = `${ruta}.${randomBytes(8).toString("hex")}.tmp`;
  fs.writeFileSync(temporal, texto, { encoding: "utf-8", flag: "wx" });
  fs.renameSync(temporal, ruta);
}
